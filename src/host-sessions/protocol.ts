// Wire protocol between the SparkMan host agent server and the UI.
// Kept free of SDK imports so the browser bundle never pulls in the Agent SDK.

export type ClaudeMode = 'default' | 'acceptEdits' | 'plan' | 'auto' | 'dontAsk' | 'bypassPermissions'

export const CLAUDE_MODES: { value: ClaudeMode; label: string; hint: string }[] = [
  { value: 'default', label: 'Default', hint: 'Ask before edits and commands' },
  { value: 'acceptEdits', label: 'Accept edits', hint: 'Auto-approve file edits; ask for commands' },
  { value: 'plan', label: 'Plan', hint: 'Explore and plan; no changes' },
  { value: 'auto', label: 'Auto', hint: 'A classifier approves routine actions' },
  { value: 'dontAsk', label: "Don't ask", hint: 'Deny anything not pre-approved' },
  { value: 'bypassPermissions', label: 'Bypass', hint: 'No permission checks at all' },
]

/** What a session in a terminal can be switched to from here: the ones Claude Code goes through there, but never without any checks. */
export const TERMINAL_MODES: readonly ClaudeMode[] = ['default', 'acceptEdits', 'plan', 'auto']

/** Codex approval presets: a sandbox plus an approval policy (mapped in server/codex). */
export type CodexMode = 'read-only' | 'auto' | 'untrusted' | 'full-access'

export const CODEX_MODES: { value: CodexMode; label: string; hint: string }[] = [
  { value: 'read-only', label: 'Read only', hint: 'Read files; ask before any change or network use' },
  { value: 'auto', label: 'Auto', hint: 'Edit and run in the workspace; ask for anything outside it' },
  { value: 'untrusted', label: 'Ask every time', hint: 'Ask before running any command that isn’t read-only' },
  { value: 'full-access', label: 'Full access', hint: 'No sandbox, no approvals' },
]

export const isCodexMode = (v: unknown): v is CodexMode => CODEX_MODES.some((m) => m.value === v)

/** omp asks about everything but reading; these say what SparkMan answers by itself (server/omp). */
export type OmpMode = 'ask' | 'edits' | 'never-ask'

export const OMP_MODES: { value: OmpMode; label: string; hint: string }[] = [
  { value: 'ask', label: 'Ask first', hint: 'Read files; ask before edits and commands' },
  { value: 'edits', label: 'Accept edits', hint: 'Change files without asking; ask for commands' },
  { value: 'never-ask', label: 'Never ask', hint: 'Only ask about protected folders and commands that can do serious damage' },
]

export const isOmpMode = (v: unknown): v is OmpMode => OMP_MODES.some((m) => m.value === v)

/** Antigravity's own modes, by its own names. */
export type AntigravityMode = 'default' | 'accept-edits' | 'plan'

export const ANTIGRAVITY_MODES: { value: AntigravityMode; label: string; hint: string }[] = [
  { value: 'default', label: 'Default', hint: 'Ask before edits and commands' },
  { value: 'accept-edits', label: 'Accept edits', hint: 'Change files without asking; ask for commands' },
  { value: 'plan', label: 'Plan', hint: 'Look around and write a plan first' },
]

export const isAntigravityMode = (v: unknown): v is AntigravityMode => ANTIGRAVITY_MODES.some((m) => m.value === v)

/** Kimi's own permission modes by its own names, and its plan mode, which goes with any of them. */
export type KimiMode = 'manual' | 'yolo' | 'auto' | 'plan'

export const KIMI_MODES: { value: KimiMode; label: string; hint: string }[] = [
  { value: 'manual', label: 'Always ask', hint: 'Read files and run harmless commands; ask about the rest' },
  { value: 'yolo', label: 'Ask when needed', hint: 'Edit and run by itself; ask about what is risky' },
  { value: 'plan', label: 'Plan', hint: 'Look around and write a plan first' },
  { value: 'auto', label: 'Never ask', hint: 'Do and decide everything by itself, its questions too' },
]

export const isKimiMode = (v: unknown): v is KimiMode => KIMI_MODES.some((m) => m.value === v)

/** Grok Build's modes (default, plan, ask), and with the first of them how much it asks about, by its own names. */
export type GrokMode = 'default' | 'auto-review' | 'plan' | 'ask' | 'always-approve'

export const GROK_MODES: { value: GrokMode; label: string; hint: string }[] = [
  { value: 'default', label: 'Always ask', hint: 'Read files and run harmless commands; ask about the rest' },
  { value: 'auto-review', label: 'Ask when needed', hint: 'Edit and run by itself; what a second look finds risky isn’t done' },
  { value: 'plan', label: 'Plan', hint: 'Look around and write a plan first' },
  { value: 'ask', label: 'Only answer', hint: 'Look around and answer questions; change nothing' },
  { value: 'always-approve', label: 'Never ask', hint: 'Do everything by itself' },
]

export const isGrokMode = (v: unknown): v is GrokMode => GROK_MODES.some((m) => m.value === v)

/** An agent's permission mode. */
export type HostMode = ClaudeMode | CodexMode | OmpMode | AntigravityMode | KimiMode | GrokMode

export interface ModeOption {
  value: HostMode
  label: string
  hint: string
}

export type SessionState = 'idle' | 'running'

/** One Claude Code login on the host. */
export interface ClaudeProfile {
  /** its config folder without the dot: `claude`, `claude-work` */
  name: string
  email?: string
  /** left out for a personal plan */
  organization?: string
  plan?: string
  /** folder its conversations are kept in: a session can move between profiles that share it */
  history: string
}

export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max'
export const EFFORTS: Effort[] = ['low', 'medium', 'high', 'xhigh', 'max']

/** Claude Code steps in with one of these while the session's own model is overloaded. */
export const FALLBACK_MODELS = ['opus', 'sonnet', 'haiku'] as const
export type FallbackModel = (typeof FALLBACK_MODELS)[number]
/** What Claude Code loads at the start counts too, and that alone is about 20,000. */
export const MIN_TOKEN_BUDGET = 50_000

/** What a session starts with; only the effort can be changed later. */
export interface SessionOptions {
  effort?: Effort
  maxBudgetUsd?: number
  /** Claude: tokens the whole session should get by with. The model sees how many are left; nothing is cut off */
  tokenBudget?: number
  fallbackModel?: FallbackModel
  /** Claude: commands only reach the folders and websites they are allowed to */
  sandbox?: boolean
  /** Claude: false = it can't look things up in SparkMan (switched off in the MCP tab) */
  lookup?: boolean
  /** Claude: it can look things up in SparkMan and nothing else: no commands, no files, no other servers, none of the host's own settings */
  lookupOnly?: boolean
  additionalDirectories?: string[]
}

export interface ImageAttachment {
  mediaType: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp'
  /** base64, no data: prefix */
  data: string
}

/** Any other file, on its way to the host. */
export interface FileAttachment {
  name: string
  /** base64 */
  data: string
}

/** A file that came with a message, as the chat shows it. */
export interface AttachedFile {
  name: string
  size: number
}

export const MAX_ATTACHMENTS = 10
/** the API takes 5 MB of base64 per picture, about 3.7 MB of file */
export const MAX_IMAGE_BASE64 = 5 * 1024 * 1024
export const MAX_FILE_BYTES = 25 * 1024 * 1024

export type TaskStatus = 'running' | 'completed' | 'failed' | 'stopped'
export type NoticeLevel = 'info' | 'warning' | 'error'

/** What Claude Code offers to allow from now on, so that it doesn't ask again. */
export interface AlwaysAllow {
  /** `git status`, `WebFetch(domain:example.com)` */
  rules: string[]
  /** folders it may work in */
  directories: string[]
  /** every edit in those and the session's own */
  edits: boolean
  /** the folder those have to be in, where it isn't all of them */
  within?: string
  /** until this session ends, for every session in this folder, or on this host */
  lasts: 'session' | 'folder' | 'host'
}

/** The name goes with what a window in tmux shows, when it isn't known which tool that is about: `text` has it. */
export const ON_SCREEN = 'OnScreen'

/** The name an MCP server's request for input goes by among the permission requests. */
export const ELICITATION = 'McpElicitation'

export interface UserMessage {
  text: string
  uuid?: string
  images?: number
  /** names the pictures were saved under */
  pictures?: string[]
  files?: AttachedFile[]
}

/** Messages that waited and don't any more, to be written anew: what they said, and the names of what came with them. */
export interface TakenBack {
  text: string
  files: string[]
}

/** A text somebody writes often, a click away from the message box. */
export interface Prompt {
  id: string
  title: string
  text: string
}

/** `at`: its place in the list, from 0; the first nine have a key */
export type PromptBody = Pick<Prompt, 'title' | 'text'> & { at?: number }

export const MAX_PROMPTS = 200
export const MAX_PROMPT_TITLE = 80
export const MAX_PROMPT_TEXT = 20_000

/** What stands on SparkCode's screen, under a name: a tab at the top of the page. */
export interface SavedView {
  id: string
  name: string
  /** as in the address of the page */
  open: { session: string; beside?: string; layout?: string }
  /** for those that run in tmux, the name of the tmux session: another conversation may go on in it later */
  tmux?: Record<string, string>
}

/** `at`: its place among the tabs, from 0; the first nine have a key */
export type ViewBody = Pick<SavedView, 'name' | 'open' | 'tmux'> & { at?: number }

export const MAX_VIEWS = 30
export const MAX_VIEW_NAME = 40

/** A command somebody runs in a session: until the conversation has it, or for good when it was stopped. */
export interface ShellRun {
  id: string
  command: string
  /** the end of what it has printed so far */
  output: string
  /** there was more before that */
  cut?: boolean
  /** when it began */
  at: number
  /** the agent's own program runs it, and is at nothing else meanwhile */
  window?: boolean
  /** `untold`: it is done, but the agent couldn't be told */
  state: 'running' | 'stopped' | 'untold'
  /** why it couldn't */
  error?: string
}

/** Something auto mode refused to do, for as long as it didn't happen after all. */
export interface BlockedCall {
  /** of the tool call */
  id: string
  tool: string
  /** the command, or what else the tool was given */
  command: string
  description?: string
  /** the rule auto mode named */
  reason: string
  /** the subagent that wanted it */
  agent?: string
  at: number
  /** `allowed`: somebody allowed it to be tried again; auto mode looks at it again then */
  state: 'blocked' | 'allowed'
  /** it had been allowed before */
  again?: boolean
}

export type AgentEvent =
  | { kind: 'session'; cwd: string; model: string; mode: HostMode; version: string }
  | ({ kind: 'user' } & UserMessage)
  | { kind: 'text_delta'; messageId: string; text: string }
  | { kind: 'assistant_text'; messageId: string; text: string }
  | { kind: 'tool_use'; toolUseId: string; name: string; input: Record<string, unknown> }
  | { kind: 'tool_result'; toolUseId: string; content: string; isError: boolean; /** names of the pictures in it, which are asked for like those of a message */ pictures?: string[] }
  | { kind: 'permission_request'; requestId: string; toolUseId: string; toolName: string; input: Record<string, unknown>; reason?: string; /** the subagent that asks */ agentId?: string; /** what can be allowed for good along with it */ always?: AlwaysAllow; /** in tmux: only somebody at the window can answer */ onlyThere?: boolean }
  | { kind: 'permission_resolved'; requestId: string; behavior: 'allow' | 'deny'; /** it won't be asked again */ always?: boolean; /** answered in another program, and what the answer was isn't known here */ elsewhere?: boolean }
  | { kind: 'mode'; mode: HostMode }
  | { kind: 'status'; state: SessionState }
  | { kind: 'turn_end'; costUsd: number; durationMs: number; isError: boolean; numTurns: number; /** somebody stopped it */ stopped?: boolean; /** Codex: tokens used by the thread so far (no dollar cost on a ChatGPT plan) */ tokens?: number }
  | { kind: 'error'; message: string }
  | { kind: 'thinking'; messageId: string; text: string }
  | { kind: 'tool_progress'; toolUseId: string; elapsedSeconds: number }
  | { kind: 'task'; taskId: string; status: TaskStatus; description: string; summary?: string; subagentType?: string; lastTool?: string; toolUseId?: string }
  | { kind: 'notice'; level: NoticeLevel; source: string; text: string }
  /** a message that waits until Claude gets to it; `on: false` when it no longer waits, all of them without a text. `message`: the rest of it, in a session of SparkMan's own */
  | { kind: 'queued'; on: boolean; text?: string; message?: Omit<UserMessage, 'text'> }
  | { kind: 'command_output'; text: string }
  | { kind: 'suggestion'; text: string }
  | { kind: 'commands_changed' }
  /** the conversation is being summarized to make room */
  | { kind: 'compacting'; on: boolean }
  | { kind: 'shell'; run: ShellRun | null }
  | { kind: 'blocked'; calls: BlockedCall[] }
  | { kind: 'model'; model: string }
  /** how many tokens Claude's last answer took up, and how hard it thought; `tokens: null` until the next answer says */
  | { kind: 'context'; tokens: number | null; effort?: string }
  /** somebody picked another model (by its name) or effort in a terminal, which no answer has shown yet; neither once one has */
  | { kind: 'picked'; model?: string; effort?: string }
  | { kind: 'effort'; effort: Effort }
  /** the session goes on under another Claude Code login */
  | { kind: 'profile'; profile: string }
  | { kind: 'show_thinking'; enabled: boolean }
  | { kind: 'checkpoint'; assistantUuid: string }
  | { kind: 'rewound'; userUuid: string; filesChanged: string[] }

/** Live-only events reuse the current seq, are never persisted, and are never deduped by seq. */
export const isLiveOnly = (e: AgentEvent): boolean =>
  e.kind === 'text_delta' || e.kind === 'tool_progress' || e.kind === 'suggestion' || e.kind === 'commands_changed' || e.kind === 'compacting' || e.kind === 'picked' || e.kind === 'shell' || e.kind === 'blocked'

export interface EventEnvelope {
  seq: number
  ts: number
  event: AgentEvent
  /** omp in a window: which of its lines this came from, so that a SparkMan that was away can go on after it */
  from?: string
}

/** The line below a session's name in the list. */
export interface SessionLine {
  /** what it waits for, what it is at, or the start of its last answer */
  kind: 'asks' | 'doing' | 'said'
  text: string
  /** when it asked, began or said that */
  at: number
}

/** What a list of sessions says beside the session itself. */
/** A later version of its agent is on the machine than the one that runs in its window. */
export interface SessionUpdate {
  from: string
  to: string
  /** it is about to close and open again: once it is done, or right now */
  restart?: 'waiting' | 'now'
}

/** `done`: as soon as nothing of it is at work; `never`: not any more */
export interface RestartBody {
  when: 'now' | 'done' | 'never'
}

export interface Listed {
  line?: SessionLine
  /** left out when somebody doesn't want to hear about that version */
  update?: SessionUpdate
  /** why it couldn't be closed and opened again */
  restartFailed?: string
  /** it has said something since somebody last looked at it here */
  unread?: boolean
  pinned?: boolean
  hidden?: boolean
}

/** `seen`: somebody looks at it right now */
export type MarksBody = { pinned?: boolean; hidden?: boolean; seen?: boolean; /** nothing more about this version of its agent */ skip?: string }

export const MAX_TITLE = 100

export interface SessionSummary extends Listed {
  id: string
  title: string
  cwd: string
  model: string | null
  mode: HostMode
  state: SessionState
  createdAt: number
  updatedAt: number
  costUsd: number
  showThinking: boolean
  options: SessionOptions
  /** set on forks: the session this one branched from */
  forkedFrom?: string
  /** set on forks until their first turn starts: the parent assistant message uuid to resume at */
  forkAt?: string
  /** Codex: the app-server thread this session drives; omp: the file it keeps the conversation in; Antigravity, Kimi and Grok: its conversation */
  threadId?: string
  /** Claude: the login it runs as (none on sessions from before there was a choice: the host's own) */
  profile?: string
  /** Claude: the tmux window it was taken over from */
  tmux?: TmuxWindow
  /** Codex, omp, Antigravity, Kimi and Grok: the tmux window it is open in as well (only in the list) */
  window?: TmuxWindow
  /** omp: somebody started it in a terminal, and it asks as it is set up there until a mode is picked here */
  ownRules?: boolean
  /** Claude: its conversation went on in a terminal, so what is kept here is out of date */
  inTerminal?: boolean
  /** Claude: sent to tmux, and not seen running there yet */
  starting?: boolean
  /** Claude: how far its transcript had been read when it last came from a terminal; Antigravity and Kimi: how many lines of its record are here (Antigravity: while a terminal has it); Grok: the time up to which its record is here, in microseconds, while a terminal has it */
  transcriptSeq?: number
  /** Claude: subagents at work right now (only in the list) */
  subagents?: number
  /** something waits for an answer (only in the list) */
  asks?: boolean
  /** when somebody wrote what it is at (only in the list) */
  since?: number
}

export interface TmuxWindow {
  session: string
  /** tmux's own id of the pane, such as %3 */
  pane: string
}

/** A Claude Code session running in a terminal on the host. */
export interface TerminalSession extends Listed {
  id: string
  title: string
  profile: string
  cwd: string
  /** none when it runs outside tmux */
  tmux?: TmuxWindow
  /** `waiting`: for an answer in the terminal; `background`: Claude is done, something it started isn't */
  state: 'working' | 'waiting' | 'background' | 'idle'
  /** when it got into that state */
  since: number
  subagents: number
  /** it moves here as soon as Claude is done */
  taking: boolean
  /** of the Claude Code that runs in it */
  version?: string
  /** started from here a moment ago: Claude Code isn't up yet, or asks something first, such as whether to trust the folder */
  starting?: boolean
  /** what it is told as soon as it is up */
  first?: string
  /** why it couldn't be told */
  firstFailed?: string
}

/** A Claude Code session that isn't running: what Claude Code's history on the host still has of it. */
export interface PastSession extends Listed {
  id: string
  title: string
  cwd: string
  /** a login that has it in its history */
  profile: string
  /** when something was last said in it */
  updatedAt: number
}

/** The keys that move around in what a terminal shows; an option is picked by its number. */
export const TERMINAL_KEYS = ['Escape', 'Up', 'Down', 'Left', 'Right', 'Space', 'Tab', 'Enter'] as const
export type TerminalKey = (typeof TERMINAL_KEYS)[number]

export interface TerminalOption {
  /** the number that picks it, `row:<n>` in a list without numbers, or `at:<n>` where it only moves the mark there; `next` goes on from a list where several can be picked */
  key: string
  label: string
  /** what stands below it in the terminal */
  hint?: string
  /** the terminal stands on it: Enter is all it takes */
  here?: boolean
  /** in a list where several can be picked */
  checked?: boolean
  /** ticked to be tried again right away, in the list of blocked commands */
  retry?: boolean
  /** picking it asks for some words of one's own */
  words?: boolean
}

/** What a session's tmux window shows right now. */
export interface TerminalScreen {
  /** its message box is there; if not, something has to be answered or closed first */
  ready: boolean
  /** changes with what it shows: an answer only counts for what it was given to */
  id: string
  lines: string[]
  options: TerminalOption[]
  /** how many of the lines come before the options, or before the line to write into; left out when the options don't say all that follows */
  asked?: number
  /** what it is, where Claude asks nothing: somebody opened it */
  title?: string
  /** its pages; one of them is picked with `tab:<n>` */
  tabs?: Array<{ label: string; here?: boolean }>
  /** all of what the marked line stands for: a blocked command */
  detail?: string
  /** how many lines of its list are further down */
  more?: number
  /** what its keys do right now; Escape can do more than close it */
  acts?: Array<{ key: string; label: string }>
  /** it has a line to write or paste into: what stands above that */
  field?: string
  /** the page it wants opened, whole: a window breaks a long address in two */
  link?: string
  /** why nothing can be written into it right now, whatever it shows */
  blocked?: string
  /** the permission mode, which stands below the message box */
  mode?: ClaudeMode
  /** the ones somebody tried to switch to that its window doesn't offer */
  lacks?: ClaudeMode[]
}

/** the `key` that writes `words` into the line of a screen with a `field`, and sends them */
export const TERMINAL_WRITE = 'write'

export interface TerminalAnswerBody {
  /** `id` of the screen it answers */
  screen: string
  /** the key of an option, one of TERMINAL_KEYS, or TERMINAL_WRITE */
  key: string
  words?: string
}

/** One subagent of a session. */
export interface SubagentInfo {
  id: string
  name: string
  type: string
  model?: string
  state: 'running' | 'done' | 'stopped'
  startedAt: number
  /** when it last did something */
  lastAt: number
  /** the tool call that started it */
  toolUseId?: string
}

/** A file on this host that came up in a conversation, as far as it is shown. */
export interface FileView {
  path: string
  name: string
  size: number
  /** when it was last changed */
  modified: number
  /** `page`: HTML; `other`: nothing a browser can show */
  kind: 'markdown' | 'text' | 'page' | 'pdf' | 'picture' | 'other'
  text?: string
  /** `text` is only the start of it */
  cut?: true
}

/** A conversation read from Claude Code's own transcript. */
export interface TranscriptDetail {
  events: EventEnvelope[]
}

export interface TakeOverBody {
  /** false: stop what Claude is doing and take it now */
  wait: boolean
}

export interface SessionDetail {
  session: SessionSummary
  events: EventEnvelope[]
}

export interface CreateSessionBody {
  cwd?: string
  mode?: HostMode
  options?: SessionOptions
  /** Claude: the login to run as */
  profile?: string
  /** the model to start with; Claude and Codex have one of their own without it */
  model?: string
  /** Codex, omp, Antigravity, Kimi and Grok: open it in a tmux session of its own as well, by this name or the folder's */
  tmux?: { name?: string }
}

/** Claude: a new session in a tmux session of its own. */
export interface StartInTmuxBody extends Pick<CreateSessionBody, 'cwd' | 'mode' | 'profile'> {
  /** what a terminal's Claude Code can be started with */
  options?: Pick<SessionOptions, 'effort' | 'fallbackModel' | 'additionalDirectories'>
  /** of the tmux session and of the conversation; without one, the folder's */
  name?: string
  model?: string
  /** what it is told as soon as it is up, also when it asks something before that */
  first?: SendMessageBody
}

export interface SendMessageBody {
  /** with `shell`, a command behind a `!`: a host that doesn't know of that takes it for a message */
  text: string
  shell?: boolean
  images?: ImageAttachment[]
  files?: FileAttachment[]
}

export interface PermissionDecisionBody {
  behavior: 'allow' | 'deny'
  message?: string
  /** replaces the tool input on allow (AskUserQuestion answers) */
  updatedInput?: Record<string, unknown>
  /** switch permission mode as part of the decision (plan approval) */
  mode?: ClaudeMode | KimiMode | GrokMode
  /** Kimi: which of the ways in its plan to go */
  choice?: string
  /** Codex and Kimi: approve this and similar requests for the rest of the session */
  forSession?: boolean
  /** Claude: allow what the request says can be allowed for good */
  always?: boolean
}

// ---- capabilities & live info (pass-throughs of the Agent SDK control API) ----

export interface SlashCommandInfo {
  name: string
  description: string
  argumentHint: string
  aliases?: string[]
  builtin?: boolean
}

export interface ModelOption {
  value: string
  displayName: string
  description: string
  /** the model a short name such as `opus` stands for */
  resolved?: string
  supportedEffortLevels?: Effort[]
  /** what a new session starts with when nobody picked one */
  usual?: boolean
  /** how hard it thinks when nobody picked anything */
  defaultEffort?: Effort
  /** the group it is listed in: who serves it here, or whose it is */
  from?: 'sparkman' | 'ollama' | 'gemini' | 'claude' | 'openai' | 'kimi' | 'grok' | 'other'
  /** what a program asks for it by, where `displayName` is another one */
  id?: string
}

/** `claude-opus-5-5` → "Opus 5.5" */
export function modelLabel(model: string): string {
  const m = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?!\d)/.exec(model)
  if (!m) return /^gpt-\d/.test(model) ? model.replace(/^gpt|-[a-z]/g, (x) => x.toUpperCase()) : model.charAt(0).toUpperCase() + model.slice(1)
  return `${m[1].charAt(0).toUpperCase()}${m[1].slice(1)} ${m[2]}${m[3] ? `.${m[3]}` : ''}`
}

export interface AgentDef {
  name: string
  description: string
  model?: string
}

export interface AccountSummary {
  email?: string
  organization?: string
  subscriptionType?: string
  apiProvider?: string
}

export interface Capabilities {
  commands: SlashCommandInfo[]
  /** commands that only make sense in a terminal (hidden in the menu) */
  terminalCommands: string[]
  skills: string[]
  models: ModelOption[]
  agents: AgentDef[]
  account: AccountSummary | null
  outputStyle: string | null
}

export interface McpServerInfo {
  name: string
  status: 'connected' | 'failed' | 'needs-auth' | 'pending' | 'disabled'
  error?: string
  scope?: string
  version?: string
  tools: { name: string; description?: string; readOnly?: boolean; destructive?: boolean }[]
}

/** How much fits into the context of a session in a terminal; null when Claude Code didn't say. */
export interface ContextWindow {
  maxTokens: number | null
}

export interface ContextUsage {
  model: string
  totalTokens: number
  maxTokens: number
  percentage: number
  categories: { name: string; tokens: number; color: string }[]
  memoryFiles: { path: string; tokens: number }[]
  mcpTools: { name: string; serverName: string; tokens: number }[]
}

export interface PlanUsage {
  available: boolean
  subscriptionType: string | null
  windows: { label: string; utilization: number; resetsAt: number | null; /** Claude: Claude Code's name for it, such as `five_hour` */ key?: string }[]
}

/** How much of its plan a login has used. */
export interface PlanOfLogin {
  profile: string
  plan?: string
  /** null when Claude Code can't say */
  usage: PlanUsage | null
}

export interface RewindResult {
  canRewind: boolean
  error?: string
  filesChanged: string[]
  insertions: number
  deletions: number
}

export interface SetModeBody {
  mode: HostMode
}

export interface PluginInfo {
  id: string
  name: string
  marketplace: string
  description?: string
  installed: boolean
  enabled: boolean
  version?: string
}

export interface PluginActionBody {
  action: 'install' | 'uninstall'
}

export interface SetModelBody {
  model: string
}

export interface SetEffortBody {
  effort: Effort
}

/** For a session in tmux; what is left out stays as it is. */
export interface PickModelBody {
  /** its `displayName`: that is what the list in the window shows */
  model?: string
  effort?: Effort
}

export interface SetProfileBody {
  profile: string
}

export interface SetThinkingBody {
  enabled: boolean
}

export interface McpActionBody {
  action: 'enable' | 'disable' | 'reconnect'
}

export interface RewindBody {
  userUuid: string
  dryRun: boolean
}

export interface ForkBody {
  /** assistant message uuid the fork resumes at (from a `checkpoint` event) */
  atUuid: string
}

/** The machine the agents run on. */
export interface HostInfo {
  name: string
  /** its system by its short name: `ubuntu`, `debian`, `macos` */
  os: string
  /** what its server runs; one from before 12/2026 doesn't say */
  build?: Build
  /** SparkMan's version there */
  version?: string
  /** when its server started */
  since?: number
}

/** What a server for the agents was started from. */
export interface Build {
  /** the same on two machines when what their agents run through is the same */
  code: string
  commit?: string
  /** of the commit */
  date?: string
}

/** The agents' own programs on a machine: only those it has, null for one that doesn't say its version. */
export type AgentVersions = Partial<Record<'claude' | 'codex' | 'omp' | 'antigravity' | 'kimi' | 'grok', string | null>>

/** An agent's program on a machine, and a later version of it. */
export interface AgentUpdate {
  /** only when it is a later one than the one there */
  latest?: string
  /** why nobody knows whether there is one */
  unknown?: string
  updating?: boolean
  /** why the last update from here didn't work */
  failed?: string
  /** the version before the last update from here */
  was?: string
}
export type AgentUpdates = Partial<Record<keyof AgentVersions, AgentUpdate>>

/** Another machine whose coding agents SparkCode shows. */
export interface OtherHost extends HostInfo {
  id: string
  /** its helper answers */
  online: boolean
  /** why it doesn't */
  why?: string
  /** its helper isn't the same as this SparkMan */
  outdated?: boolean
  updating?: boolean
  /** why the last update from here didn't work */
  updateFailed?: string
}

/** What came of asking for an update: it began, or it would cut off these conversations and wants to be told so. */
export type UpdateAnswer = { ok: true } | { busy: string[] }

export interface HealthResponse {
  ok: true
  user: string | null
  fake: boolean
  defaultCwd: string
  allowBypass: boolean
  /** Claude: sessions can look things up in SparkMan */
  lookups?: boolean
  /** Codex, omp, Antigravity, Kimi and Grok: sessions can be open in tmux and here at the same time */
  windows?: boolean
  /** Claude: why commands can't run in a sandbox on this host */
  sandboxOff?: string
  /** Claude: they can, but the administrator should look at this */
  sandboxNote?: string
  host?: HostInfo
}

export const isClaudeMode = (v: unknown): v is ClaudeMode => CLAUDE_MODES.some((m) => m.value === v)
