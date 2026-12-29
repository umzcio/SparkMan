import { execFile } from 'node:child_process'
import { readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { AgentUpdate, AgentUpdates, AgentVersions, UpdateAnswer } from '../../src/host-sessions/protocol.ts'

export type AgentName = keyof AgentVersions
export type Exec = (bin: string, args: string[], ms: number) => Promise<string>
export type Get = (url: string) => Promise<string>

/** How one agent's program is brought up to date: by itself, with the command it has for that. */
export interface Updater {
  latest(bin: string): Promise<string | null>
  args: string[]
  /** what of its would be cut off, and by what the update ends with */
  cuts?: () => string[]
  /** for one that has a server running, which would go on as it was */
  after?: () => Promise<void>
}

const HOUR = 60 * 60_000
const CHECK_MS = 30_000
const UPDATE_MS = 10 * 60_000

const numbers = (v: string) => v.split(/[-+]/)[0].split('.').map(Number)
/** Is `a` a later version than `b`? One that is only a trial of the same version isn't. */
export function later(a: string, b: string): boolean {
  const [x, y] = [numbers(a), numbers(b)]
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0)
  return !a.includes('-') && b.includes('-')
}

const VERSION = /\d+\.\d+[\w.+-]*/
const versionIn = (text: string): string | null => VERSION.exec(text)?.[0] ?? null

const exec: Exec = (bin, args, ms) =>
  new Promise((resolve, reject) => {
    const child = execFile(bin, args, { timeout: ms, maxBuffer: 8 * 1024 * 1024, cwd: os.homedir(), env: { ...process.env, NO_COLOR: '1', CI: '1' } }, (err, stdout, stderr) => {
      const said = `${stdout}\n${stderr}`
      if (!err) return resolve(said)
      reject(new Error(err.killed ? 'It took too long.' : (lastLine(said) ?? err.message)))
    })
    // one that asks something gets no answer, rather than waiting for one
    child.stdin?.end()
  })

// eslint-disable-next-line no-control-regex
const lastLine = (text: string): string | undefined => text.replace(/\u001b\[[\d;?]*[a-z]/gi, '').split(/[\r\n]+/).map((l) => l.trim()).filter(Boolean).at(-1)?.slice(0, 300)

const get: Get = async (url) => {
  const res = await fetch(url, { signal: AbortSignal.timeout(CHECK_MS) })
  if (!res.ok) throw new Error(`${new URL(url).host} answered ${res.status}`)
  return res.text()
}

/** Where each agent's own updater looks, too, or what it says itself when it can look without installing. */
export function createUpdaters(run: Exec = exec, ask: Get = get, home = os.homedir()): Record<AgentName, Updater> {
  const claudeChannel = () => {
    try {
      const { autoUpdatesChannel } = JSON.parse(readFileSync(path.join(home, '.claude', 'settings.json'), 'utf8')) as { autoUpdatesChannel?: string }
      return autoUpdatesChannel === 'stable' ? 'stable' : 'latest'
    } catch {
      return 'latest'
    }
  }
  return {
    claude: { args: ['update'], latest: async () => versionIn(await ask(`https://downloads.claude.ai/claude-code-releases/${claudeChannel()}`)) },
    codex: { args: ['update'], latest: async () => versionIn((JSON.parse(await ask('https://api.github.com/repos/openai/codex/releases/latest')) as { tag_name: string }).tag_name) },
    // `New version available: 19.8.16`, or only the current one
    omp: { args: ['update'], latest: async (bin) => { const said = await run(bin, ['update', '--check'], CHECK_MS); return versionIn(/available:\s*(\S+)/i.exec(said)?.[1] ?? said) } },
    antigravity: { args: ['update'], latest: async () => (JSON.parse(await ask('https://antigravity.google/api/releases.json')) as { latest: { cli?: { version?: string } } }).latest.cli?.version ?? null },
    kimi: { args: ['upgrade', '--yes'], latest: async () => versionIn(await ask('https://code.kimi.com/kimi-code/latest')) },
    // it has channels, and only the program knows which one it is on
    grok: { args: ['update'], latest: async (bin) => { const said = await run(bin, ['update', '--check', '--json'], CHECK_MS); return (JSON.parse(said.slice(said.indexOf('{'), said.lastIndexOf('}') + 1)) as { latestVersion?: string }).latestVersion ?? null } },
  }
}

export interface AgentUpdatesOptions {
  versions: (again?: AgentName) => Promise<AgentVersions>
  /** the programs there are here */
  bins: Partial<Record<AgentName, () => string | null | undefined>>
  updaters: Record<AgentName, Updater>
  run?: Exec
  /** another version is there now */
  changed?: () => void
  /** how long a new version may take to be there once the update has ended */
  settleMs?: number
}

/** Which agents on this machine have an update, and getting it. Nothing is looked up until somebody asks. */
export class AgentPrograms {
  private readonly opts: AgentUpdatesOptions
  private readonly found = new Map<AgentName, { at: number; latest: Promise<string | null> }>()
  private readonly now = new Map<AgentName, Pick<AgentUpdate, 'updating' | 'failed' | 'was'>>()

  constructor(opts: AgentUpdatesOptions) {
    this.opts = opts
  }

  private latest(agent: AgentName, bin: string, maxAge: number): Promise<string | null> {
    const known = this.found.get(agent)
    if (known && Date.now() - known.at < maxAge) return known.latest
    const latest = this.opts.updaters[agent].latest(bin)
    const entry = { at: Date.now(), latest }
    this.found.set(agent, entry)
    // one that couldn't be looked up is looked up again the next time
    latest.catch(() => this.found.get(agent) === entry && this.found.delete(agent))
    return latest
  }

  async list(fresh = false): Promise<AgentUpdates> {
    const versions = await this.opts.versions()
    const all = (Object.keys(versions) as AgentName[]).map(async (agent) => {
      const bin = this.opts.bins[agent]?.()
      if (!bin) return []
      const its = this.now.get(agent) ?? {}
      const latest = await this.latest(agent, bin, fresh ? 0 : HOUR).catch((err: unknown) => (err instanceof Error ? err : new Error(String(err))))
      const version = versions[agent]
      return [[agent, { ...its, ...(latest instanceof Error ? { unknown: latest.message } : latest && version && later(latest, version) ? { latest } : {}) }] as const]
    })
    return Object.fromEntries((await Promise.all(all)).flat())
  }

  /** `force`: also when it cuts something off. */
  async update(agent: AgentName, force: boolean): Promise<UpdateAnswer | { error: string }> {
    const bin = this.opts.bins[agent]?.()
    const updater = this.opts.updaters[agent]
    if (!bin) return { error: 'That agent isn’t on this host.' }
    if (this.now.get(agent)?.updating) return { ok: true }
    const busy = force ? [] : (updater.cuts?.() ?? [])
    if (busy.length > 0) return { busy }
    this.now.set(agent, { updating: true })
    void this.bring(agent, bin).then(
      (was) => this.now.set(agent, was ? { was } : {}),
      (err: unknown) => {
        const failed = err instanceof Error ? err.message : String(err)
        console.warn(`  ${agent} couldn’t be updated: ${failed}`)
        this.now.set(agent, { failed })
      },
    )
    return { ok: true }
  }

  private async bring(agent: AgentName, bin: string): Promise<string | null> {
    const before = (await this.opts.versions())[agent]
    const said = await (this.opts.run ?? exec)(bin, this.opts.updaters[agent].args, UPDATE_MS)
    this.found.delete(agent)
    let after = (await this.opts.versions(agent))[agent]
    // Kimi puts the new one in its place when it is started the next time, which asking for the version is
    for (const until = Date.now() + (this.opts.settleMs ?? 10_000); after === before && Date.now() < until; after = (await this.opts.versions(agent))[agent]) await new Promise((r) => setTimeout(r, 500))
    if (after === before) {
      const latest = await this.latest(agent, bin, HOUR).catch(() => null)
      if (latest && before && later(latest, before)) throw new Error(`It is still ${before}. The last thing it said: ${lastLine(said) ?? 'nothing'}`)
      return null
    }
    console.log(`  ${agent}: ${before ?? 'unknown'} → ${after ?? 'unknown'}`)
    this.opts.changed?.()
    await this.opts.updaters[agent].after?.()
    return before ?? null
  }
}
