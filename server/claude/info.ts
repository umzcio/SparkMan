import type { McpServerStatus, PermissionUpdate, RewindFilesResult, SDKControlGetContextUsageResponse, SDKControlGetUsageResponse, SDKControlInitializeResponse, SlashCommand } from '@anthropic-ai/claude-agent-sdk'
import type { AlwaysAllow, Capabilities, ContextUsage, Effort, McpServerInfo, ModelOption, PlanUsage, RewindResult, SlashCommandInfo } from '../../src/host-sessions/protocol.ts'

/** Maps from Agent SDK control-API shapes to the UI wire protocol (keeps SDK types off the wire). */

export const toCommand = (c: SlashCommand): SlashCommandInfo => ({
  name: c.name.replace(/^\//, ''),
  description: c.description,
  argumentHint: c.argumentHint,
  ...(c.aliases?.length ? { aliases: c.aliases } : {}),
  ...(c.builtin !== undefined ? { builtin: c.builtin } : {}),
})

/** Commands Claude Code only has in a terminal, as far as what they open there can be used from the page. */
const TERMINAL_ONLY: SlashCommandInfo[] = [
  { name: 'plan', argumentHint: '[what to plan]', description: 'Plan first, before anything is changed' },
  { name: 'btw', argumentHint: '<question>', description: 'Ask something on the side, without interrupting Claude' },
  { name: 'rewind', argumentHint: '', description: 'Go back to an earlier message: the files, the conversation or both', aliases: ['checkpoint'] },
  { name: 'resume', argumentHint: '', description: 'Open an earlier session in this window', aliases: ['continue'] },
  { name: 'branch', argumentHint: '[name]', description: 'Go on in a copy of this conversation; the original stays as it is' },
  { name: 'permissions', argumentHint: '', description: 'Which tools may run without asking', aliases: ['allowed-tools'] },
  { name: 'memory', argumentHint: '', description: 'CLAUDE.md files and what Claude remembers' },
  { name: 'tasks', argumentHint: '', description: 'What runs in the background in this session' },
  { name: 'skills', argumentHint: '', description: 'The skills this session has' },
  { name: 'hooks', argumentHint: '', description: 'The hooks that are set up' },
  { name: 'plugin', argumentHint: '', description: 'Manage Claude Code plugins' },
  { name: 'add-dir', argumentHint: '[path]', description: 'Let Claude work in another folder, too' },
  { name: 'status', argumentHint: '', description: 'Version, account, model and connections' },
  { name: 'export', argumentHint: '', description: 'Write the conversation into a file' },
  { name: 'restart', argumentHint: '', description: 'Restart Claude Code and keep the session, for a new version' },
].map((c) => ({ ...c, builtin: true }))

/** Not worth offering: Claude Code's own plumbing, what would end the session, and what is in the menu below the message box (typed, `/model` changes the default for new sessions, too). */
const NOT_OFFERED = /^(?:__.*|workflow-launch-exec|heapdump|exit|design-consent|design-revoke|model|effort)$/

/** What can be typed after a `/` in a terminal: the person's own skills and commands first, as Claude Code lists them. */
export function toTerminalCommands(commands: SlashCommand[]): SlashCommandInfo[] {
  const own = commands.map(toCommand).filter((c) => !NOT_OFFERED.test(c.name) && !/^\(removed\)|^Renamed to /.test(c.description))
  const names = new Set(own.map((c) => c.name))
  return [...own, ...TERMINAL_ONLY.filter((c) => !names.has(c.name))]
}

export const toModels = (models: SDKControlInitializeResponse['models']): ModelOption[] =>
  models.map((m) => ({
    value: m.value,
    displayName: m.displayName,
    description: m.description,
    ...(m.resolvedModel ? { resolved: m.resolvedModel } : {}),
    ...(m.supportedEffortLevels ? { supportedEffortLevels: m.supportedEffortLevels as Effort[] } : {}),
  }))

export function toCapabilities(init: SDKControlInitializeResponse, extra: { skills: string[]; terminalCommands: string[]; commands?: SlashCommand[] }): Capabilities {
  return {
    commands: (extra.commands ?? init.commands).map(toCommand),
    terminalCommands: extra.terminalCommands.map((n) => n.replace(/^\//, '')),
    // the raw init message (first turn) names skills; before that, non-builtin commands are skills and custom commands
    skills: extra.skills.length ? extra.skills : (extra.commands ?? init.commands).filter((c) => c.builtin !== true).map((c) => toCommand(c).name),
    models: toModels(init.models),
    agents: init.agents.map((a) => ({ name: a.name, description: a.description, ...(a.model ? { model: a.model } : {}) })),
    account: init.account
      ? { email: init.account.email, organization: init.account.organization, subscriptionType: init.account.subscriptionType, apiProvider: init.account.apiProvider }
      : null,
    outputStyle: init.output_style ?? null,
  }
}

export const toMcpServer = (s: McpServerStatus): McpServerInfo => ({
  name: s.name,
  status: s.status,
  ...(s.error ? { error: s.error } : {}),
  ...(s.scope ? { scope: s.scope } : {}),
  ...(s.serverInfo?.version ? { version: s.serverInfo.version } : {}),
  tools: (s.tools ?? []).map((t) => ({ name: t.name, description: t.description, readOnly: t.annotations?.readOnly, destructive: t.annotations?.destructive })),
})

export const toContextUsage = (u: SDKControlGetContextUsageResponse): ContextUsage => ({
  model: u.model,
  totalTokens: u.totalTokens,
  maxTokens: u.maxTokens,
  percentage: u.percentage,
  // deferred tools aren't loaded into the window, and free space is the remainder
  categories: u.categories.filter((c) => c.tokens > 0 && !c.name.includes('(deferred)') && c.name !== 'Free space').map((c) => ({ name: c.name, tokens: c.tokens, color: c.color })),
  memoryFiles: u.memoryFiles.map((f) => ({ path: f.path, tokens: f.tokens })),
  mcpTools: u.mcpTools.map((t) => ({ name: t.name, serverName: t.serverName, tokens: t.tokens })),
})

/** Plan windows worth showing (the endpoint also returns internal / per-app windows). */
const PLAN_WINDOWS: Record<string, string> = {
  five_hour: 'Current session (5-hour)',
  seven_day: 'Weekly · all models',
  seven_day_opus: 'Weekly · Opus',
  seven_day_sonnet: 'Weekly · Sonnet',
}

export function toPlanUsage(u: SDKControlGetUsageResponse): PlanUsage {
  const windows: PlanUsage['windows'] = []
  const limits = (u.rate_limits ?? {}) as Record<string, { utilization?: number | null; resets_at?: string | null } | null | undefined>
  for (const [key, label] of Object.entries(PLAN_WINDOWS)) {
    const w = limits[key]
    if (!w || typeof w.utilization !== 'number') continue
    const resets = typeof w.resets_at === 'string' ? Date.parse(w.resets_at) : NaN
    // utilization is a percentage, 0-100
    windows.push({ key, label, utilization: Math.min(100, Math.max(0, w.utilization)), resetsAt: Number.isNaN(resets) ? null : resets })
  }
  return { available: u.rate_limits_available, subscriptionType: u.subscription_type, windows }
}

export const toRewind = (r: RewindFilesResult): RewindResult => ({
  canRewind: r.canRewind,
  ...(r.error ? { error: r.error } : {}),
  filesChanged: r.filesChanged ?? [],
  insertions: r.insertions ?? 0,
  deletions: r.deletions ?? 0,
})

/** What a permission request says can be allowed for good: how to show it, and what to answer for that. */
export function toAlways(suggestions: PermissionUpdate[] = []): { offer: AlwaysAllow; updates: PermissionUpdate[] } | null {
  const rules = suggestions.flatMap((u) => (u.type === 'addRules' && u.behavior === 'allow' ? [u] : []))
  const directories = suggestions.flatMap((u) => (u.type === 'addDirectories' ? [u] : []))
  // a rule says what was asked for; a mode beside it would allow much more
  const edits = rules.length > 0 ? [] : suggestions.flatMap((u) => (u.type === 'setMode' && u.mode === 'acceptEdits' ? [u] : []))
  const updates = [...rules, ...directories, ...edits]
  if (updates.length === 0) return null
  const to = new Set(updates.map((u) => u.destination))
  return {
    updates,
    offer: {
      rules: rules.flatMap((u) => u.rules.map((r) => (r.ruleContent === undefined ? r.toolName : r.toolName === 'Bash' ? r.ruleContent : `${r.toolName}(${r.ruleContent})`))),
      directories: directories.flatMap((u) => u.directories),
      edits: edits.length > 0,
      lasts: to.has('userSettings') ? 'host' : to.has('localSettings') || to.has('projectSettings') ? 'folder' : 'session',
    },
  }
}
