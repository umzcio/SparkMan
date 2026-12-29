import type { SavedFile } from './files.ts'
import type {
  Capabilities,
  ContextUsage,
  Effort,
  EventEnvelope,
  HostMode,
  ImageAttachment,
  McpActionBody,
  McpServerInfo,
  PermissionDecisionBody,
  PlanUsage,
  PluginActionBody,
  PluginInfo,
  RewindResult,
  SessionSummary,
  TakenBack,
} from '../../src/host-sessions/protocol.ts'

/** A capability this agent doesn't have (the HTTP layer answers 501). */
export class UnsupportedError extends Error {
  constructor(what: string) {
    super(`${what} isn’t available for this agent`)
  }
}

/** Something that has to end before this can be done (the HTTP layer answers 409). */
export class BusyError extends Error {}

/** Store-provided persistence hooks every session gets. */
export interface SessionHooks {
  now?: () => number
  /** persist one event (live-only events are never persisted) */
  persist: (sessionId: string, env: EventEnvelope) => void
  /** summary changed (title, state, mode, cost, model) */
  onChange: (summary: SessionSummary) => void
}

/** What the HTTP layer needs from a host agent session (Claude Code or Codex). */
export interface HostSession {
  readonly summary: SessionSummary
  readonly id: string
  /** `ended`: this object is closed, and the session goes on in another one or in a terminal */
  subscribe(fn: (env: EventEnvelope) => void, ended?: () => void): () => void
  eventsAfter(after: number): EventEnvelope[]
  allEvents(): EventEnvelope[]
  /** `saved`: what came with it and is on this host now */
  send(text: string, images?: ImageAttachment[], saved?: { pictures: string[]; files: SavedFile[] }): void
  /** the messages that wait until the agent gets to them, so that they can be written anew; left out by an agent that has none */
  takeBack?(): Promise<TakenBack>
  decide(requestId: string, body: PermissionDecisionBody): boolean
  setMode(mode: HostMode): Promise<void>
  setModel(model: string): Promise<void>
  /** counts from the next answer on */
  setEffort(effort: Effort): Promise<void>
  /** go on under another login; the conversation stays */
  setProfile(profile: string): Promise<void>
  setShowThinking(enabled: boolean): Promise<void>
  interrupt(): Promise<void>
  capabilities(): Promise<Capabilities>
  mcpServers(): Promise<McpServerInfo[]>
  mcpAction(name: string, action: McpActionBody['action']): Promise<void>
  context(): Promise<ContextUsage>
  planUsage(): Promise<PlanUsage>
  reloadSkills(): Promise<string[]>
  stopTask(taskId: string): Promise<void>
  /** a tool call that is at work goes on in the background, and the agent goes on beside it; false when it has ended */
  toBackground(toolUseId: string): Promise<boolean>
  rewind(userUuid: string, dryRun: boolean): Promise<RewindResult>
  plugins(): Promise<PluginInfo[]>
  pluginAction(id: string, action: PluginActionBody['action']): Promise<void>
  /** what the list shows of a session at work */
  readonly activity: { asks: boolean; /** when its process started; null without one */ since: number | null; /** what it runs in the background */ tasks: number }
  /** gets the conversation ready to be opened in another program too, and says what it is called there; left out by an agent that can't */
  share?(): Promise<string>
  /** it is open in a window, which is the one that works on it then */
  readonly windowed?: boolean
  /** its window closes only to open again */
  restarting?: boolean
  /** it has another title now */
  renamed?(): void
  /** end its process (it must be idle), so that something else can go on with the conversation */
  release(): Promise<void>
  close(): void
}
