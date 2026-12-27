import { randomBytes, timingSafeEqual } from 'node:crypto'
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { McpSdkServerConfigWithInstance } from '@anthropic-ai/claude-agent-sdk'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'

/** Where Claude Code in a terminal on this host finds the tools. */
export const MCP_PATH = '/mcp'
/** What to put into Claude Code's own settings for that; beside it is the key, which is never copied anywhere. */
export const ENTRY_FILE = 'claude-tools.json'
export const KEY_FILE = 'claude-tools-key.json'

export interface McpEntry {
  type: 'http'
  url: string
  /** a command: Claude Code runs it when it connects, and sends what it prints */
  headersHelper: string
}

/**
 * SparkMan's read-only tools for the Claude Code sessions people run in terminals on this host. Whoever can read the key
 * may use them: SparkMan's own user, and root. Each request stands on its own, so a restart of SparkMan goes unnoticed.
 */
export class FleetMcp {
  private readonly key: Buffer
  private readonly make: () => McpSdkServerConfigWithInstance | null
  private readonly url: string
  private readonly keyFile: string

  constructor(opts: { dir: string; port: number; make: () => McpSdkServerConfigWithInstance | null }) {
    const file = path.join(opts.dir, KEY_FILE)
    this.keyFile = file
    this.key = Buffer.from(readOrCreateKey(file))
    this.make = opts.make
    this.url = `http://127.0.0.1:${opts.port}${MCP_PATH}`
    const entry: McpEntry = { type: 'http', url: this.url, headersHelper: `cat '${file.replaceAll("'", `'\\''`)}'` }
    write(path.join(opts.dir, ENTRY_FILE), entry)
  }

  /** For agents other than Claude Code, which keep what they are given: a program that knows where the key is. */
  bridge(name: string): { name: string; command: string; args: string[]; env: [] } {
    return { name, command: process.execPath, args: [fileURLToPath(new URL('./fleet-bridge.mjs', import.meta.url)), this.url, this.keyFile], env: [] }
  }

  async handle(req: Request): Promise<Response> {
    const sent = Buffer.from(req.headers.get('authorization') ?? '')
    if (sent.length !== this.key.length || !timingSafeEqual(sent, this.key)) return Response.json({ error: 'The key for SparkMan’s tools is missing or wrong.' }, { status: 401 })
    // it has nothing to say on its own, and there is no session to end
    if (req.method !== 'POST') return new Response(null, { status: 405, headers: { allow: 'POST' } })
    const tools = this.make()
    if (!tools) return Response.json({ error: 'SparkMan’s tools are switched off.' }, { status: 404 })
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
    await tools.instance.connect(transport)
    try {
      return await transport.handleRequest(req)
    } finally {
      await tools.instance.close()
    }
  }
}

function write(file: string, content: unknown): void {
  mkdirSync(path.dirname(file), { recursive: true })
  const next = `${file}.next`
  writeFileSync(next, `${JSON.stringify(content)}\n`, { mode: 0o600 })
  chmodSync(next, 0o600)
  renameSync(next, file)
}

/** What stands behind `Authorization:`, the same for as long as the file is there. */
function readOrCreateKey(file: string): string {
  try {
    const { Authorization } = JSON.parse(readFileSync(file, 'utf8')) as { Authorization?: unknown }
    if (typeof Authorization === 'string' && Authorization.length > 40) return Authorization
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT' && !(err instanceof SyntaxError)) throw err
  }
  const Authorization = `Bearer ${randomBytes(32).toString('base64url')}`
  write(file, { Authorization })
  return Authorization
}
