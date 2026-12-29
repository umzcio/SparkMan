import type {
  AgentUpdates,
  AgentVersions,
  HostInfo,
  UpdateAnswer,
  HostMode,
  Capabilities,
  ClaudeProfile,
  ContextUsage,
  ContextWindow,
  CreateSessionBody,
  Effort,
  HealthResponse,
  FileAttachment,
  FileView,
  ImageAttachment,
  McpActionBody,
  McpServerInfo,
  ModelOption,
  OtherHost,
  PastSession,
  SetModeBody,
  PermissionDecisionBody,
  PickModelBody,
  MarksBody,
  PlanOfLogin,
  PlanUsage,
  PluginActionBody,
  PluginInfo,
  RestartBody,
  RewindResult,
  SendMessageBody,
  SessionDetail,
  SessionSummary,
  SlashCommandInfo,
  StartInTmuxBody,
  SubagentInfo,
  TakenBack,
  TerminalAnswerBody,
  TerminalScreen,
  TerminalSession,
  TmuxWindow,
  TranscriptDetail,
} from './protocol'
import { commandIn } from './shell'

export async function request<T>(base: string, path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${base}${path}`, {
    ...init,
    headers: init?.body ? { 'content-type': 'application/json', ...init.headers } : init?.headers,
  })
  const body = (await res.json().catch(() => ({}))) as { error?: string }
  if (!res.ok) throw new Error(body.error ?? `${res.status} ${res.statusText}`)
  return body as T
}

/** A file of a conversation: by what it was called there, or one that came with a message. */
export type FileRef = { name: string; attached?: undefined } | { attached: string; name?: undefined }

const fileQuery = (ref: FileRef, agent?: string, download = false) =>
  new URLSearchParams({ ...(ref.attached === undefined ? { name: ref.name } : { attached: ref.attached }), ...(agent === undefined ? {} : { agent }), ...(download ? { download: '1' } : {}) })

/** A message for a host: a command for the shell when it begins with `!`. */
export const messageOf = (text: string, images: ImageAttachment[] = [], files: FileAttachment[] = []): SendMessageBody => ({
  text, ...(images.length + files.length === 0 && commandIn(text) !== null ? { shell: true } : {}), ...(images.length ? { images } : {}), ...(files.length ? { files } : {}),
})

const transcriptPath = (id: string, agent?: string) => `/transcripts/${id}${agent === undefined ? '' : `/agents/${agent}`}`

/** HTTP client for one host agent's session API (Claude Code at /api/claude, Codex at /api/codex, omp at /api/omp, Antigravity at /api/antigravity, Kimi at /api/kimi, Grok at /api/grok). */
export function createSessionApi(base: string) {
  const call = <T>(path: string, init?: RequestInit) => request<T>(base, path, init)
  const post = <T>(path: string, body: unknown) => call<T>(path, { method: 'POST', body: JSON.stringify(body) })
  return {
    health: () => call<HealthResponse>('/health'),
    /** Claude only: the logins on the host */
    profiles: () => call<ClaudeProfile[]>('/profiles'),
    /** what a session can start with; Claude: with a login */
    models: (profile?: string) => call<ModelOption[]>(`/models${profile === undefined ? '' : `?${new URLSearchParams({ profile })}`}`),
    listSessions: () => call<SessionSummary[]>('/sessions'),
    createSession: (body: CreateSessionBody) => post<SessionSummary>('/sessions', body),
    getSession: (id: string) => call<SessionDetail>(`/sessions/${id}`),
    sendMessage: (id: string, text: string, images: ImageAttachment[] = [], files: FileAttachment[] = []) =>
      post<{ ok: true }>(`/sessions/${id}/messages`, messageOf(text, images, files)),
    /** a picture or file that came with a message, or a picture the agent (or its subagent `agent`) looked at */
    fileUrl: (id: string, name: string, agent?: string) => `${base}/sessions/${id}/files/${encodeURIComponent(name.replace(/\p{Surrogate}/gu, '_'))}${agent === undefined ? '' : `?agent=${encodeURIComponent(agent)}`}`,
    /** which of these names in a conversation are files on the host, and where */
    findFiles: (id: string, names: string[], agent?: string) => post<Record<string, string>>(`/sessions/${id}/files/find`, { names, agent }),
    viewFile: (id: string, ref: FileRef, agent?: string) => call<FileView>(`/sessions/${id}/file?${fileQuery(ref, agent)}`),
    rawFileUrl: (id: string, ref: FileRef, agent?: string, download?: boolean) => `${base}/sessions/${id}/file/raw?${fileQuery(ref, agent, download)}`,
    // Claude only: sessions in terminals on the host; those in tmux can be written to and answered where they are
    terminals: () => call<TerminalSession[]>('/terminals'),
    startInTmux: (body: StartInTmuxBody) => post<TerminalSession>('/terminals', body),
    sendToTerminal: (id: string, text: string, images: ImageAttachment[] = [], files: FileAttachment[] = []) =>
      post<{ ok: true }>(`/terminals/${id}/messages`, messageOf(text, images, files)),
    /** ends the command somebody runs in it */
    stopShell: (id: string) => post<{ ok: true }>(`/shell/${id}/stop`, {}),
    /** allows something auto mode refused to be tried again */
    retryBlocked: (id: string, call: string) => post<{ ok: true }>(`/blocked/${id}/${encodeURIComponent(call)}/retry`, {}),
    screen: (id: string) => call<TerminalScreen>(`/terminals/${id}/screen`),
    contextWindow: (id: string) => call<ContextWindow>(`/terminals/${id}/context-window`),
    /** the models its login can pick */
    terminalModels: (id: string) => call<ModelOption[]>(`/terminals/${id}/models`),
    /** what can be typed after a `/` in its window */
    terminalCommands: (id: string) => call<SlashCommandInfo[]>(`/terminals/${id}/commands`),
    pickModel: (id: string, body: PickModelBody) => post<{ ok: true }>(`/terminals/${id}/model`, body),
    answerTerminal: (id: string, body: TerminalAnswerBody) => post<TerminalScreen>(`/terminals/${id}/answer`, body),
    setTerminalMode: (id: string, mode: HostMode) => post<TerminalScreen>(`/terminals/${id}/mode`, { mode } satisfies SetModeBody),
    stopTerminal: (id: string) => post<{ ok: true }>(`/terminals/${id}/stop`, {}),
    take: (id: string, wait: boolean) => post<{ ok: true }>(`/terminals/${id}/take`, { wait }),
    /** Claude: sessions that ended, in Claude Code's history */
    past: () => call<PastSession[]>('/past'),
    resume: (id: string) => post<SessionSummary>(`/past/${id}/resume`, {}),
    resumeInTmux: (id: string) => post<TmuxWindow>(`/past/${id}/terminal`, {}),
    cancelTake: (id: string) => post<{ ok: true }>(`/terminals/${id}/cancel`, {}),
    subagents: (id: string) => call<SubagentInfo[]>(`/terminals/${id}/subagents`),
    terminalCommand: (id: string) => call<{ command: string }>(`/sessions/${id}/terminal`),
    /** Codex: open it in tmux as well */
    openWindow: (id: string) => post<TmuxWindow>(`/sessions/${id}/window`, {}),
    toTerminal: (id: string) => post<TmuxWindow>(`/sessions/${id}/terminal`, {}),
    transcript: (id: string, agent?: string) => call<TranscriptDetail>(transcriptPath(id, agent)),
    transcriptStreamUrl: (id: string, agent: string | undefined, after: number) => `${base}${transcriptPath(id, agent)}/stream?after=${after}`,
    decide: (id: string, requestId: string, body: PermissionDecisionBody) => post<{ ok: true }>(`/sessions/${id}/permissions/${requestId}`, body),
    setMode: (id: string, mode: HostMode) => post<SessionSummary>(`/sessions/${id}/mode`, { mode }),
    setEffort: (id: string, effort: Effort) => post<SessionSummary>(`/sessions/${id}/effort`, { effort }),
    setModel: (id: string, model: string) => post<SessionSummary>(`/sessions/${id}/model`, { model }),
    setProfile: (id: string, profile: string) => post<SessionSummary>(`/sessions/${id}/profile`, { profile }),
    setThinking: (id: string, enabled: boolean) => post<SessionSummary>(`/sessions/${id}/thinking`, { enabled }),
    /** what waits until the agent gets to it, so that it can be written anew */
    takeBack: (id: string) => post<TakenBack>(`/sessions/${id}/take-back`, {}),
    takeBackInTerminal: (id: string) => post<TakenBack>(`/terminals/${id}/take-back`, {}),
    interrupt: (id: string) => post<{ ok: true }>(`/sessions/${id}/interrupt`, {}),
    capabilities: (id: string) => call<Capabilities>(`/sessions/${id}/capabilities`),
    context: (id: string) => call<ContextUsage>(`/sessions/${id}/context`),
    usage: (id: string) => call<PlanUsage>(`/sessions/${id}/usage`),
    /** Claude: how much of its plan each login has used; `fresh`: not a number from a few minutes ago */
    plans: (fresh = false) => call<PlanOfLogin[]>(`/plans${fresh ? '?fresh=1' : ''}`),
    // in the list: pinned, hidden, looked at, and another name
    mark: (id: string, marks: MarksBody) => post<{ ok: true }>(`/marks/${id}`, marks),
    /** closes it in its window and opens the same conversation there again; `never`: not any more */
    restart: (id: string, when: RestartBody['when']) => post<{ ok: true }>(`/restart/${id}`, { when } satisfies RestartBody),
    rename: (id: string, title: string) => post<{ ok: true }>(`/names/${id}`, { title }),
    mcp: (id: string) => call<McpServerInfo[]>(`/sessions/${id}/mcp`),
    mcpAction: (id: string, name: string, action: McpActionBody['action']) => post<McpServerInfo[]>(`/sessions/${id}/mcp/${encodeURIComponent(name)}`, { action }),
    reloadSkills: (id: string) => post<{ skills: string[] }>(`/sessions/${id}/skills/reload`, {}),
    stopTask: (id: string, taskId: string) => post<{ ok: true }>(`/sessions/${id}/tasks/${encodeURIComponent(taskId)}/stop`, {}),
    toBackground: (id: string, toolUseId: string) => post<{ ok: true }>(`/sessions/${id}/tools/${encodeURIComponent(toolUseId)}/background`, {}),
    rewind: (id: string, userUuid: string, dryRun: boolean) => post<RewindResult>(`/sessions/${id}/rewind`, { userUuid, dryRun }),
    fork: (id: string, atUuid: string) => post<SessionSummary>(`/sessions/${id}/fork`, { atUuid }),
    plugins: (id: string) => call<PluginInfo[]>(`/sessions/${id}/plugins`),
    pluginAction: (id: string, pluginId: string, action: PluginActionBody['action']) => post<PluginInfo[]>(`/sessions/${id}/plugins/${encodeURIComponent(pluginId)}`, { action }),
    streamUrl: (id: string, after: number) => `${base}/sessions/${id}/stream?after=${after}`,
  }
}

export type SessionApi = ReturnType<typeof createSessionApi>

export const claudeApi = createSessionApi('/api/claude')
export const codexApi = createSessionApi('/api/codex')
export const ompApi = createSessionApi('/api/omp')
export const antigravityApi = createSessionApi('/api/antigravity')
export const kimiApi = createSessionApi('/api/kimi')
export const grokApi = createSessionApi('/api/grok')

/** Folders on the host, for where a session runs. */
const foldersAt = (base: string) => ({
  /** those a path that is being typed can go on with */
  like: (typed: string) => request<string[]>(base, `?${new URLSearchParams({ like: typed })}`),
  /** those of them that are still there */
  there: (folders: string[]) => request<string[]>(base, '/there', { method: 'POST', body: JSON.stringify({ folders }) }),
})
export const foldersApi = foldersAt('/api/folders')

/** Other machines whose agents are shown here, too. */
const at = (host?: string) => (host === undefined ? '/api/host' : `/api/hosts/${host}/host`)

export const hostsApi = {
  list: () => request<OtherHost[]>('/api/hosts', ''),
  /** this machine, and the versions of the agents on it or on another one */
  here: () => request<HostInfo>('/api/host', ''),
  agents: (host?: string) => request<AgentVersions>(at(host), '/agents'),
  /** which of the agents there have a later version; `fresh`: not what was found within the last hour */
  agentUpdates: (host?: string, fresh = false) => request<AgentUpdates>(at(host), `/agents/updates${fresh ? '?fresh=1' : ''}`),
  updateAgent: (host: string | undefined, agent: string, force: boolean) => request<UpdateAnswer>(at(host), `/agents/${agent}/update`, { method: 'POST', body: JSON.stringify({ force }) }),
  update: (host: string, force: boolean) => request<UpdateAnswer>(`/api/hosts/${host}`, '/update', { method: 'POST', body: JSON.stringify({ force }) }),
  agent: (host: string, agent: string): SessionApi => createSessionApi(`/api/hosts/${host}/${agent}`),
  folders: (host: string | undefined) => (host === undefined ? foldersApi : foldersAt(`/api/hosts/${host}/folders`)),
}

