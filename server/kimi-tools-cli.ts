/**
 * SparkMan's read-only tools for Kimi on this host, on its page and in terminals:
 *   pnpm kimi:tools on       puts them into Kimi's own settings (~/.kimi-code)
 *   pnpm kimi:tools off      takes them out again
 *   pnpm kimi:tools status
 * Run it as the user SparkMan runs as, after SparkMan has started once.
 */
import { existsSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { ENTRY_FILE, KEY_FILE, type McpEntry } from './claude/fleet-mcp.ts'
import { shareTools } from './kimi/share.ts'

const want = process.argv[2]
if (want !== 'on' && want !== 'off' && want !== 'status') {
  console.error('usage: pnpm kimi:tools on | off | status')
  process.exit(2)
}
const dirs = process.env.SPARKMAN_DATA_DIR ? [process.env.SPARKMAN_DATA_DIR] : ['/var/lib/sparkman/host-sessions', path.join(os.homedir(), '.sparkman', 'host-sessions')]
const dir = dirs.find((d) => existsSync(path.join(d, ENTRY_FILE)) && existsSync(path.join(d, KEY_FILE)))
// Kimi would write a key down: it starts a program that knows where the key is
const server = dir ? { command: process.execPath, args: [fileURLToPath(new URL('./claude/fleet-bridge.mjs', import.meta.url)), (JSON.parse(readFileSync(path.join(dir, ENTRY_FILE), 'utf8')) as McpEntry).url, path.join(dir, KEY_FILE)] } : null
try {
  console.log(shareTools(want, { home: process.env.KIMI_CODE_HOME ?? path.join(os.homedir(), '.kimi-code'), server }) ? 'on' : 'off')
  if (want === 'on') console.log('Every Kimi session that starts from now on has them.')
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err))
  process.exit(1)
}
