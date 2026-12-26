// The slice of the `codex app-server` v2 protocol SparkMan uses. Generated bindings
// (`codex app-server generate-ts`) are the source of truth; keep these in step with them.

export type SandboxMode = 'read-only' | 'workspace-write' | 'danger-full-access'
export type AskForApproval = 'untrusted' | 'on-request' | 'never'
export type SandboxPolicy =
  | { type: 'dangerFullAccess' }
  | { type: 'readOnly'; networkAccess: boolean }
  | { type: 'workspaceWrite'; writableRoots: string[]; networkAccess: boolean; excludeTmpdirEnvVar: boolean; excludeSlashTmp: boolean }

export type UserInput = { type: 'text'; text: string; text_elements: [] } | { type: 'image'; url: string } | { type: 'skill'; name: string; path: string }

export type ThreadStatus = { type: 'notLoaded' | 'idle' | 'systemError' } | { type: 'active'; activeFlags: ('waitingOnApproval' | 'waitingOnUserInput')[] }

export interface Thread {
  id: string
  model: string | null
  status?: ThreadStatus
}

/** One of `thread/list`, or what `thread/read` gives. */
export interface ListedThread extends Thread {
  name: string | null
  /** mostly the first message */
  preview: string
  cwd: string
  /** a title being made, for example: never kept */
  ephemeral: boolean
  /** the thread that started this one as its subagent */
  parentThreadId: string | null
  agentNickname: string | null
  agentRole: string | null
  /** a word, or an object for what Codex started itself */
  source: string | Record<string, unknown>
  /** in seconds */
  createdAt: number
  updatedAt: number
}

export interface ThreadStartResponse {
  thread: Thread
  model: string
  cwd: string
}

/** What a thread goes on with; `thread/settings/updated` has the policy as `sandboxPolicy`, a resumed thread as `sandbox`. */
export interface ThreadSettings {
  model: string
  approvalPolicy: AskForApproval | Record<string, unknown>
  sandboxPolicy: { type: string }
  effort: string | null
}

export interface ThreadResumeResponse extends ThreadStartResponse {
  approvalPolicy: ThreadSettings['approvalPolicy']
  sandbox: { type: string }
  reasoningEffort: string | null
}

/** One entry of `thread/items/list`. */
export interface ListedItem {
  turnId: string
  item: ThreadItem
  startedAtMs?: number | null
  completedAtMs?: number | null
}

export type TurnStatus = 'completed' | 'interrupted' | 'failed' | 'inProgress'

export interface Turn {
  id: string
  status: TurnStatus
  error: { message: string } | null
  durationMs: number | null
  /** in seconds */
  completedAt?: number | null
}

export interface FileUpdateChange {
  path: string
  kind: { type: 'add' } | { type: 'delete' } | { type: 'update'; move_path: string | null }
  diff: string
}

export type ThreadItem =
  | { type: 'userMessage'; id: string; /** what it was called by the program that sent it */ clientId?: string | null; content?: { type: string; text?: string }[] }
  | { type: 'agentMessage'; id: string; text: string }
  | { type: 'reasoning'; id: string; summary: string[]; content: string[] }
  | { type: 'plan'; id: string; text: string }
  | { type: 'commandExecution'; id: string; command: string; cwd: string; status: 'inProgress' | 'completed' | 'failed' | 'declined'; aggregatedOutput: string | null; exitCode: number | null }
  | { type: 'fileChange'; id: string; changes: FileUpdateChange[]; status: string }
  | { type: 'mcpToolCall'; id: string; server: string; tool: string; status: string; arguments: unknown; result?: unknown; error?: { message: string } | null }
  | { type: 'dynamicToolCall'; id: string; tool: string; arguments: unknown; status: string }
  | { type: 'collabAgentToolCall'; id: string; tool: string; status: string; prompt: string | null; receiverThreadIds: string[] }
  | { type: 'webSearch'; id: string; query: string }
  | { type: 'contextCompaction'; id: string }
  | { type: string; id: string }

export interface TokenUsageBreakdown {
  totalTokens: number
  inputTokens: number
  cachedInputTokens: number
  outputTokens: number
  reasoningOutputTokens: number
}

export interface ThreadTokenUsage {
  total: TokenUsageBreakdown
  last: TokenUsageBreakdown
  modelContextWindow: number | null
}

export interface TurnPlanStep {
  step: string
  status: 'pending' | 'inProgress' | 'completed'
}

export interface UserInputQuestion {
  id: string
  header: string
  question: string
  isOther: boolean
  isSecret: boolean
  options: { label: string; description: string }[] | null
}

export interface Model {
  id: string
  model: string
  displayName: string
  description: string
  hidden: boolean
  isDefault: boolean
  supportedReasoningEfforts: { reasoningEffort: string; description: string }[]
}

export interface RateLimitWindow {
  usedPercent: number
  windowDurationMins: number | null
  resetsAt: number | null
}

export interface RateLimitSnapshot {
  primary: RateLimitWindow | null
  secondary: RateLimitWindow | null
  planType: string | null
}

export interface PluginSummary {
  id: string
  name: string
  installed: boolean
  enabled: boolean
  version: string | null
  localVersion: string | null
  interface: { displayName: string | null; shortDescription: string | null } | null
}

export interface PluginMarketplaceEntry {
  name: string
  path: string | null
  plugins: PluginSummary[]
}

export interface SkillMetadata {
  name: string
  description: string
  shortDescription?: string | null
  interface?: { shortDescription?: string | null } | null
  path: string
  enabled: boolean
}

/** What a thread works on until it is reached, one turn after the other. */
export interface ThreadGoal {
  objective: string
  status: 'active' | 'paused' | 'blocked' | 'usageLimited' | 'budgetLimited' | 'complete'
  tokensUsed: number
  timeUsedSeconds: number
}

export interface McpServerStatus {
  name: string
  runtimeStatus: 'notStarted' | 'starting' | 'connected' | 'authenticationRequired' | 'failed' | 'cancelled' | 'disabled' | null
  serverInfo: { version?: string } | null
  tools: Record<string, { name: string; description?: string; annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean } } | undefined>
  toolsError?: string | null
  authStatus?: 'unknown' | 'unsupported' | 'notLoggedIn' | 'bearerToken' | 'oAuth'
}

export type Account = { type: 'apiKey' } | { type: 'chatgpt'; email: string | null; planType: string } | { type: 'amazonBedrock' }
