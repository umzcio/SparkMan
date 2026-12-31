import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { ModelOption, PlanOfLogin, PlanUsage } from '../../src/host-sessions/protocol.ts'
import { AcpClient, AcpError, spawnAcp, type AcpTransport } from '../host-sessions/acp.ts'
import { kept } from '../host-sessions/kept.ts'
import { isEffort } from './reader.ts'
import type { GrokRecords } from './records.ts'
import type { AcpCommand, GrokModel, Greeting } from './types.ts'
import type { GrokWindows } from './windows.ts'

/** What all Grok sessions here share. */
export interface GrokHost {
  version: string
  start: (cwd: string) => AcpTransport
  records: GrokRecords
  models: () => Promise<ModelOption[]>
  /** how many tokens a model takes at once */
  contextOf: (model: string | null) => Promise<number>
  /** the limit of its plan: one row, or none for a login that has no plan */
  plans: (fresh?: boolean) => Promise<PlanOfLogin[]>
  /** the commands and skills it said it knows when it last started; before that, COMMANDS */
  commands: readonly AcpCommand[]
  /** the terminals its sessions can be open in; none on a host that has no tmux */
  windows?: GrokWindows
  /** what it can look up here, and the tools of that by name, which only read and so run without asking */
  lookups?: () => { server: { name: string }; tools: readonly string[] } | null
}

export const SIGN_IN = 'Grok isn’t signed in on this host. Run “grok login” in a terminal there, then try again.'
/** what it answers when somebody has to sign in */
export const NO_LOGIN = -32000

/** What it brings itself and is of use here, until it has said more. */
export const COMMANDS: readonly AcpCommand[] = [
  { name: 'compact', description: 'Summarize the conversation to make room.' },
  { name: 'goal', description: 'Work on until a goal is reached. status shows it; pause, resume and clear change it.', input: { hint: '<goal> | status | pause | resume | clear' } },
  { name: 'code-review', description: 'Run a strict review of the code.' },
  { name: 'deep-research', description: 'Research a question, cross-check what it finds, and write a report.', input: { hint: '<question>' } },
]
/** The page has something of its own for these, or they aren't for a page. */
const HIDDEN = new Set(['always-approve', 'context', 'session-info', 'feedback', 'statusline'])
export const isHidden = (word: string, all: readonly AcpCommand[]): boolean => HIDDEN.has(word) && all.some((c) => c.name === word)
/** Those for the menu. It takes its own skills by their short names, too: /builtin:loop is /loop. */
export const usable = (all: readonly AcpCommand[]): AcpCommand[] => all.filter((c) => !HIDDEN.has(c.name)).map((c) => ({ ...c, name: c.name.replace(/^builtin:/, '') }))
/** its own, as opposed to somebody's skills */
export const isBuiltin = (c: AcpCommand): boolean => !['user', 'project', 'local'].includes(c._meta?.scope ?? '')

/** What of the environment goes on to it and the commands it runs: no keys of this program. */
const PASSED = ['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL', 'TZ', 'TMPDIR', 'SSH_AUTH_SOCK', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS', 'GROK_HOME']

/** whose model it is, by its name */
const MAKERS = { grok: /grok/, claude: /claude/, openai: /\b(?:gpt|codex)\b/, gemini: /gemini/, kimi: /kimi/ }
const makerOf = (name: string) => (Object.keys(MAKERS) as (keyof typeof MAKERS)[]).find((maker) => MAKERS[maker].test(name))

export function toModel(m: GrokModel, usual?: string): ModelOption {
  const said = (m._meta?.reasoningEfforts ?? []).map((e) => (typeof e === 'string' ? e : (e.value ?? e.id))).filter(isEffort)
  const efforts = said.length > 0 ? said : m._meta?.supportsReasoningEffort ? (['low', 'medium', 'high', 'xhigh'] as const) : []
  return {
    value: m.modelId,
    id: m.modelId,
    displayName: m.name || m.modelId,
    description: '',
    from: makerOf(`${m.modelId} ${m.name}`.toLowerCase()) ?? (m.modelId === 'default' ? 'grok' : 'other'),
    ...(efforts.length > 0 ? { supportedEffortLevels: [...efforts] } : {}),
    ...(isEffort(m._meta?.reasoningEffort) ? { defaultEffort: m._meta.reasoningEffort } : {}),
    ...(m.modelId === usual ? { usual: true } : {}),
  }
}

export interface Usage {
  kind?: string
  /** what it is called: Ultra */
  plan?: string
  period?: string
  usedPercent?: number
  resetsAtMs?: number
}

export function toUsage(u: Usage | null): PlanUsage {
  const windows = typeof u?.usedPercent === 'number' ? [{ ...(u.period === 'weekly' ? { label: 'Weekly', key: 'seven_day' } : { label: u.period === 'monthly' ? 'Monthly' : 'Plan' }), utilization: Math.min(100, Math.max(0, u.usedPercent)), resetsAt: u.resetsAtMs ?? null }] : []
  return { available: windows.length > 0, subscriptionType: null, windows }
}

export const HELLO = { protocolVersion: 1, clientInfo: { name: 'SparkMan', version: '1' }, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } }

const MODELS_MS = 10 * 60_000
const USAGE_MS = 5 * 60_000
/** when somebody looks at it */
const FRESH_MS = 20_000

/** What Grok says about itself, asked for no more often than it is likely to change. */
export function createGrokHost(opts: { version: string; cwd: string; records: GrokRecords; start: GrokHost['start'] }): GrokHost {
  const { version, cwd, records, start } = opts
  /** a process of its own for a moment: it takes one to ask */
  const ask = async <T>(what: (client: AcpClient, hello: Greeting) => Promise<T> | T): Promise<T> => {
    const client = new AcpClient('Grok', start(cwd), { update: () => {}, ask: () => false, end: () => {} })
    try {
      return await what(client, await client.request<Greeting>('initialize', HELLO))
    } finally {
      client.close()
    }
  }
  const sizes = new Map<string, number>()
  const models = kept(() =>
    ask((_, hello) => {
      const { availableModels = [], currentModelId } = hello._meta?.modelState ?? {}
      if (hello._meta?.availableCommands) host.commands = hello._meta.availableCommands
      // without a login there is only a name for whatever it would pick
      if (availableModels.length === 0 || (availableModels.length === 1 && availableModels[0].modelId === 'default' && !hello._meta?.defaultAuthMethodId)) throw new Error(SIGN_IN)
      for (const m of availableModels) sizes.set(m.modelId, m._meta?.totalContextTokens ?? 0)
      return availableModels.map((m) => toModel(m, currentModelId))
    }),
  )
  const usage = kept(() => ask((client) => client.request<Usage>('_x.ai/account/usage', {}).catch((err: unknown) => {
    if (err instanceof AcpError && err.code === NO_LOGIN) return null
    throw err
  })))
  const host: GrokHost = {
    version,
    start,
    records,
    models: () => models(MODELS_MS),
    contextOf: async (model) => {
      await models(MODELS_MS)
      return (model === null ? undefined : sizes.get(model)) ?? 0
    },
    plans: async (fresh = false) => {
      const said = await usage(fresh ? FRESH_MS : USAGE_MS)
      const its = toUsage(said)
      return its.available ? [{ profile: 'Grok', ...(said?.plan ? { plan: said.plan } : {}), usage: its }] : []
    },
    commands: COMMANDS,
  }
  return host
}

/** Grok Build on this host, with the login and the settings it has there. */
export async function openGrok(opts: { bin: string; cwd: string; records: GrokRecords; env?: NodeJS.ProcessEnv }): Promise<GrokHost> {
  const { bin, cwd, records } = opts
  const from = opts.env ?? process.env
  // somebody updates it, and not in the middle of a conversation
  const env = { ...Object.fromEntries(PASSED.flatMap((k) => (from[k] === undefined ? [] : [[k, from[k]!]]))), GROK_DISABLE_AUTOUPDATER: '1' }
  const { stdout } = await promisify(execFile)(bin, ['--version'], { timeout: 20_000, env, cwd })
  return createGrokHost({ version: /\d+\.\d+\.\d+\S*/.exec(stdout)?.[0] ?? stdout.trim(), cwd, records, start: (dir) => spawnAcp(bin, ['agent', 'stdio'], dir, env) })
}
