import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { AccountSummary, McpServerInfo, ModelOption, PlanOfLogin, PlanUsage, PluginInfo, SlashCommandInfo } from '../../src/host-sessions/protocol.ts'
import { kept } from '../host-sessions/kept.ts'
import { linesIn } from '../host-sessions/tail.ts'
import { isEffort } from './reader.ts'
import type { KimiRecords } from './records.ts'
import { KimiServer, spawnKimi, type StartKimi } from './rpc.ts'
import type { KapModel } from './types.ts'
import type { KimiWindows } from './windows.ts'

/** What all Kimi sessions here share. */
export interface KimiHost {
  version: string
  server: KimiServer
  records: KimiRecords
  models: () => Promise<ModelOption[]>
  /** how many tokens a model takes at once */
  contextOf: (model: string | null) => Promise<number>
  /** how many lines the record of a conversation has */
  written: (conversation: string) => number
  /** the limits of its plan: one row, or none for a login that has no plan */
  plans: (fresh?: boolean) => Promise<PlanOfLogin[]>
  account: () => Promise<AccountSummary | null>
  /** its own commands and skills, which a session can have more of */
  commands: (session?: string) => Promise<SlashCommandInfo[]>
  mcpServers: () => Promise<McpServerInfo[]>
  mcpAction: (name: string, on: boolean | null) => Promise<void>
  plugins: () => Promise<PluginInfo[]>
  pluginAction: (id: string, action: 'install' | 'uninstall') => Promise<void>
  /** the terminals its sessions can be open in; none on a host that has no tmux */
  windows?: KimiWindows
}

export const SIGN_IN = 'Kimi isn’t signed in on this host. Run “kimi login” in a terminal there, then try again.'

/** What it has as commands in a terminal, and its server as requests of their own. */
export const COMMANDS: SlashCommandInfo[] = [
  { name: 'compact', description: 'Summarize the conversation to make room.', argumentHint: '[what to keep]', builtin: true },
  { name: 'goal', description: 'Work on until a goal is reached. Alone it shows the goal; pause, resume and clear change it.', argumentHint: '<goal> | pause | resume | clear', builtin: true },
]
export const isBuiltin = (name: string) => COMMANDS.some((c) => c.name === name)

/** What of the environment goes on to it and the commands it runs: no keys of this program. */
const PASSED = ['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL', 'TZ', 'TMPDIR', 'SSH_AUTH_SOCK', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS', 'KIMI_CODE_HOME', 'KIMI_DISABLE_TELEMETRY']

export const toModel = (m: KapModel, usual?: string): ModelOption => {
  const efforts = (m.support_efforts ?? []).filter(isEffort)
  return {
    value: m.model,
    id: m.model,
    displayName: m.display_name || m.model.split('/').at(-1)!,
    description: '',
    from: /kimi|moonshot/i.test(m.provider) ? 'kimi' : 'other',
    ...(efforts.length > 0 ? { supportedEffortLevels: efforts } : {}),
    ...(isEffort(m.default_effort) ? { defaultEffort: m.default_effort } : {}),
    ...(m.model === usual ? { usual: true } : {}),
  }
}

interface Used {
  usedRatio?: number
  resetAt?: string | number
}
export type Usage = { kind: 'ok'; quota: { usages?: { limit5h?: Used; limit7d?: Used; monthTotal?: Used; monthCode?: Used } } } | { kind: 'error'; message?: string; status?: number }

const WINDOWS = [
  { of: 'limit5h', label: '5 hours', key: 'five_hour' },
  { of: 'limit7d', label: 'Weekly', key: 'seven_day' },
  { of: 'monthTotal', label: 'Monthly' },
  { of: 'monthCode', label: 'Monthly, for code' },
] as const

export function toUsage(u: Usage): PlanUsage {
  const usages = u.kind === 'ok' ? (u.quota.usages ?? {}) : {}
  const windows = WINDOWS.flatMap(({ of, label, ...key }) => {
    const w = usages[of]
    if (typeof w?.usedRatio !== 'number') return []
    const at = typeof w.resetAt === 'number' ? w.resetAt : Date.parse(w.resetAt ?? '')
    return [{ label, ...key, utilization: Math.min(100, Math.max(0, w.usedRatio * 100)), resetsAt: Number.isNaN(at) ? null : at }]
  })
  return { available: windows.length > 0, subscriptionType: null, windows }
}

interface Skill {
  name: string
  description?: string
  source?: string
  enabled?: boolean
  scopes?: string[]
  disable_model_invocation?: boolean
}

interface McpEntry {
  name: string
  source: 'custom' | 'plugin' | 'managed'
  scope: 'global' | 'project'
  enabled: boolean
  editable: boolean
  plugin?: { name: string }
}

/** What it says when it tried a server: `Connected to MCP server "x".\nAvailable tools: 1\n  - look: Looks something up` */
export function readTest({ success, output }: { success: boolean; output: string }): Pick<McpServerInfo, 'status' | 'error' | 'tools'> {
  if (!success) return { status: /\b(?:oauth|unauthori[sz]ed|401|log ?in|sign ?in)\b/i.test(output) ? 'needs-auth' : 'failed', error: output.trim().split('\n')[0], tools: [] }
  return { status: 'connected', tools: [...output.matchAll(/^\s*- ([\w.:/-]+)(?::\s*(.*))?$/gm)].map(([, name, description]) => ({ name, ...(description ? { description } : {}) })) }
}

interface Plugin {
  id: string
  display_name: string
  short_description?: string
  version?: string
  enabled: boolean
  managed?: boolean
  origin?: string
}

const MODELS_MS = 10 * 60_000
const USAGE_MS = 5 * 60_000
const SKILLS_MS = 60_000
const MCP_MS = 30_000
/** when somebody looks at it */
const FRESH_MS = 20_000

/** What the server says about the host, asked for no more often than it is likely to change. */
export function createKimiHost(server: KimiServer, records: KimiRecords, version: string): KimiHost {
  const get = <T>(path: string) => server.request<T>('GET', path)
  const sizes = new Map<string, number>()
  const models = kept(async () => {
    const [{ items }, config] = await Promise.all([get<{ items: KapModel[] }>('/models'), get<{ default_model?: string }>('/config').catch(() => null)])
    if (items.length === 0) throw new Error(SIGN_IN)
    for (const m of items) sizes.set(m.model, m.max_context_size ?? 0)
    return items.map((m) => toModel(m, config?.default_model))
  })
  const usage = kept(async () => toUsage(await get<Usage>('/oauth/usage')))
  const account = kept(async () => {
    const u = await get<{ kind: 'ok'; userInfo: { email?: string; nickname?: string; userLevelName?: string } } | { kind: 'error' }>('/oauth/userinfo')
    if (u.kind !== 'ok') return null
    const { email, nickname, userLevelName } = u.userInfo
    return { ...(email || nickname ? { email: email || nickname } : {}), ...(userLevelName ? { subscriptionType: userLevelName } : {}) }
  })
  const skills = kept(async () => (await get<{ skills: Skill[] }>('/skills')).skills.filter((s) => s.enabled !== false))
  const servers = kept(async () => {
    const entries = (await get<{ servers: McpEntry[] }>('/mcp/entries')).servers
    return Promise.all(
      entries.map(async (e): Promise<McpServerInfo> => {
        const its = { name: e.name, scope: e.plugin ? `plugin ${e.plugin.name}` : e.scope === 'global' ? 'user' : e.scope }
        if (!e.enabled) return { ...its, status: 'disabled', tools: [] }
        return { ...its, ...(await server.request<{ success: boolean; output: string }>('POST', '/mcp/servers:test', { name: e.name }).then(readTest, (err: unknown) => ({ status: 'failed' as const, error: err instanceof Error ? err.message : String(err), tools: [] }))) }
      }),
    )
  })
  let changed = 0
  return {
    version,
    server,
    records,
    models: () => models(MODELS_MS),
    contextOf: async (model) => {
      await models(MODELS_MS)
      return (model === null ? undefined : sizes.get(model)) ?? 0
    },
    written: (conversation) => linesIn(records.log(conversation)),
    plans: async (fresh = false) => {
      const [its, who] = await Promise.all([usage(fresh ? FRESH_MS : USAGE_MS), account(MODELS_MS).catch(() => null)])
      return its.available ? [{ profile: 'Kimi', ...(who?.subscriptionType ? { plan: who.subscriptionType } : {}), usage: its }] : []
    },
    account: () => account(MODELS_MS).catch(() => null),
    commands: async (session) => {
      const all = session ? (await get<{ skills: Skill[] }>(`/sessions/${session}/skills`)).skills : await skills(SKILLS_MS)
      return [
        ...COMMANDS,
        // the same one can be there for the user and for the project
        ...all.filter((s, i) => !isBuiltin(s.name) && (s.scopes ?? ['web']).includes('web') && all.findIndex((o) => o.name === s.name) === i).map((s) => ({ name: s.name, description: s.description ?? '', argumentHint: '', ...(s.source === 'builtin' ? { builtin: true } : {}) })),
      ]
    },
    mcpServers: () => servers(Date.now() - changed < MCP_MS ? Date.now() - changed : MCP_MS),
    mcpAction: async (name, on) => {
      if (on !== null) await server.request('POST', '/mcp/entries:set-enabled', { target: { scope: 'global' }, name, enabled: on })
      changed = Date.now()
    },
    plugins: async () => {
      const [{ plugins }, market] = await Promise.all([get<{ plugins: Plugin[] }>('/plugins'), get<{ entries: Plugin[] }>('/plugins/marketplace').catch(() => ({ entries: [] }))])
      const toInfo = (p: Plugin, installed: boolean): PluginInfo => ({ id: p.id, name: p.display_name, marketplace: p.origin === 'custom' ? 'own' : 'Kimi', ...(p.short_description ? { description: p.short_description } : {}), installed, enabled: installed && p.enabled, ...(p.version ? { version: p.version } : {}) })
      return [...plugins.map((p) => toInfo(p, true)), ...market.entries.filter((e) => !plugins.some((p) => p.id === e.id)).map((e) => toInfo(e, false))]
    },
    pluginAction: async (id, action) => {
      if (action === 'install') await server.request('POST', '/plugins', { marketplace_id: id })
      else await server.request('POST', `/plugins/${encodeURIComponent(id)}:remove`, {})
    },
  }
}

/** Kimi Code on this host, with the login and the settings it has there. */
export async function openKimi(opts: { bin: string; cwd: string; records: KimiRecords; env?: NodeJS.ProcessEnv; start?: StartKimi }): Promise<KimiHost> {
  const { bin, cwd, records } = opts
  const from = opts.env ?? process.env
  const env: NodeJS.ProcessEnv = {
    ...Object.fromEntries(PASSED.flatMap((k) => (from[k] === undefined ? [] : [[k, from[k]!]]))),
    // somebody updates it, and not in the middle of a conversation
    KIMI_CODE_NO_AUTO_UPDATE: '1',
  }
  const { stdout } = await promisify(execFile)(bin, ['--version'], { timeout: 20_000, env, cwd })
  return createKimiHost(new KimiServer(opts.start ?? spawnKimi(bin, cwd, env)), records, stdout.trim().split(/\s+/).at(-1) ?? '')
}
