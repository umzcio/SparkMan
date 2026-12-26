import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { AccountSummary, Effort, ModelOption, PlanOfLogin, PlanUsage } from '../../src/host-sessions/protocol.ts'
import { spawnAgy, type AcpTransport } from './rpc.ts'
import type { AcpCommand } from './types.ts'
import type { AntigravityWindows } from './windows.ts'

/** What all Antigravity sessions here share. */
export interface AntigravityHost {
  version: string
  start: (cwd: string) => AcpTransport
  models: () => Promise<ModelOption[]>
  /** the limits of its plan, a row for each group of models that has some of its own */
  plans: (fresh?: boolean) => Promise<PlanOfLogin[]>
  account: () => Promise<AccountSummary | null>
  /** Google's name of the plan, which it only says when a session starts */
  tier: string | null
  /** the commands it said it knows when it last started; before that, COMMANDS */
  commands: readonly AcpCommand[]
  /** the terminals its sessions can be open in; none on a host that has no tmux */
  windows?: AntigravityWindows
  /** what it can look up here, and the tools of that by name, which only read and so run without asking */
  lookups?: () => { server: { name: string }; tools: readonly string[] } | null
}

/** The ones it brings itself, until it has said more. */
export const COMMANDS: readonly AcpCommand[] = [
  { name: 'goal', description: 'Run until the specified goal is completely finished.' },
  { name: 'compact', description: 'Compact the conversation now (summarize history to free up the context window).' },
  { name: 'plan', description: 'Plan carefully before executing a task.' },
  { name: 'grill-me', description: 'Interview me to align on a plan.' },
  { name: 'usage', description: 'Show the context and what is left of the plan.' },
]

/** its own, as opposed to somebody's skills */
export const BUILTIN: ReadonlySet<string> = new Set([...COMMANDS.map((c) => c.name), 'schedule', 'browser', 'teamwork', 'learn', 'boost', 'swarm', 'run-workflow', 'agy-customizations', 'antigravity-guide'])

/** What of the environment goes on to it and the commands it runs: no keys of this program. */
const PASSED = ['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL', 'TZ', 'TMPDIR', 'SSH_AUTH_SOCK', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS']

export const SIGN_IN = 'Antigravity isn’t signed in on this host. Run “agy login” in a terminal there, then try again.'
const LEVEL = /-(low|medium|high|xhigh|max)$/
const ORDER: Effort[] = ['low', 'medium', 'high', 'xhigh', 'max']

/** `agy models`: a line for each model and level, "gemini-4-neon-high⇥Gemini Neon (High)", made into one entry per model. */
export function readModels(text: string): ModelOption[] {
  const all = new Map<string, ModelOption>()
  for (const line of text.split('\n')) {
    const [id, name] = line.split('\t').map((s) => s.trim())
    if (!id || !name || !/^[\w.:-]+$/.test(id)) continue
    const level = LEVEL.exec(id)?.[1] as Effort | undefined
    const value = level ? id.replace(LEVEL, '') : id
    const from = value.startsWith('claude') ? 'claude' : value.startsWith('gemini') ? 'gemini' : 'other'
    const m = all.get(value) ?? { value, id: value, displayName: level ? name.replace(/\s*\([^()]*\)$/, '') : name, description: '', from }
    if (level) m.supportedEffortLevels = ORDER.filter((l) => l === level || m.supportedEffortLevels?.includes(l))
    all.set(value, m)
  }
  // the level it uses by itself, which the list doesn't say
  return [...all.values()].map((m) => (m.supportedEffortLevels ? { ...m, defaultEffort: m.from !== 'claude' && m.supportedEffortLevels.includes('high') ? 'high' : m.supportedEffortLevels.includes('medium') ? 'medium' : m.supportedEffortLevels[0] } : m))
}

interface UsageGroup {
  name: string
  buckets?: { id: string; name: string; window?: string; remaining_fraction?: number; reset_time?: string }[]
}

const WINDOWS: Record<string, { key: string; label: string; at: number }> = { '5h': { key: 'five_hour', label: '5 hours', at: 0 }, weekly: { key: 'seven_day', label: 'Weekly', at: 1 } }

/** `agy usage --json` */
export function readUsage(text: string): PlanOfLogin[] {
  const { command } = JSON.parse(text) as { command?: { data?: { groups?: UsageGroup[] } } }
  return (command?.data?.groups ?? []).map((g) => ({
    profile: g.name.replace(/ models$/i, ''),
    usage: {
      available: true,
      subscriptionType: null,
      windows: (g.buckets ?? [])
        .filter((b) => typeof b.remaining_fraction === 'number')
        .map((b) => {
          const w = WINDOWS[b.window ?? '']
          const resetsAt = b.reset_time ? Date.parse(b.reset_time) : NaN
          return { label: w?.label ?? b.name, ...(w ? { key: w.key } : {}), utilization: Math.min(100, Math.max(0, (1 - b.remaining_fraction!) * 100)), resetsAt: Number.isNaN(resetsAt) ? null : resetsAt }
        })
        .sort((a, b) => (a.key === 'five_hour' ? 0 : 1) - (b.key === 'five_hour' ? 0 : 1)),
    },
  }))
}

/** The limits of one session. */
export const usageOf = (plan: PlanOfLogin | null | undefined, tier: string | null): PlanUsage => ({ available: (plan?.usage?.windows.length ?? 0) > 0, subscriptionType: tier, windows: plan?.usage?.windows ?? [] })

const MODELS_MS = 10 * 60_000
const USAGE_MS = 5 * 60_000
/** when somebody looks at it */
const FRESH_MS = 20_000

/** Asked for anew after a while; one that failed is forgotten at once. */
function kept<T>(get: () => Promise<T>): (maxAge: number) => Promise<T> {
  let last: { at: number; value: Promise<T> } | null = null
  return (maxAge) => {
    if (last && Date.now() - last.at < maxAge) return last.value
    const mine = { at: Date.now(), value: get() }
    last = mine
    mine.value.catch(() => {
      if (last === mine) last = null
    })
    return mine.value
  }
}

/** Google's Antigravity CLI on this host, with the login and the settings it has there. */
export async function createAntigravityHost(opts: { bin: string; cwd: string; env?: NodeJS.ProcessEnv }): Promise<AntigravityHost> {
  const { bin, cwd } = opts
  const from = opts.env ?? process.env
  const env = Object.fromEntries(PASSED.flatMap((k) => (from[k] === undefined ? [] : [[k, from[k]!]])))
  const run = async (args: string[]): Promise<string> => {
    const p = promisify(execFile)(bin, args, { timeout: 20_000, env, cwd, maxBuffer: 4 * 1024 * 1024 })
    p.child.stdin?.end()
    try {
      return (await p).stdout
    } catch (err) {
      const said = `${(err as { stdout?: string }).stdout ?? ''}\n${(err as { stderr?: string }).stderr ?? ''}`
      throw new Error(/not signed in|authentication required|log ?in to/i.test(said) ? SIGN_IN : `Antigravity didn’t answer (agy ${args[0]}).`)
    }
  }
  const version = (await run(['--version'])).trim()
  const models = kept(async () => {
    const list = readModels(await run(['models']))
    if (list.length === 0) throw new Error(SIGN_IN)
    return list
  })
  const usage = kept(async () => readUsage(await run(['usage', '--json'])))
  const account = kept(async () => /signed in as (\S+@\S+)/i.exec(await run(['login', '--status']))?.[1] ?? null)
  const host: AntigravityHost = {
    version,
    start: (dir) => spawnAgy(bin, dir, env),
    models: () => models(MODELS_MS),
    plans: async (fresh = false) => (await usage(fresh ? FRESH_MS : USAGE_MS)).map((p) => ({ ...p, ...(host.tier ? { plan: host.tier } : {}) })),
    account: async () => {
      const email = await account(MODELS_MS).catch(() => null)
      return email ? { email, ...(host.tier ? { subscriptionType: host.tier } : {}) } : null
    },
    tier: null,
    commands: COMMANDS,
  }
  return host
}
