// The part of the Kimi Agent Protocol (KAP 1.0) that SparkMan speaks with Kimi Code's own local server.

export type KimiPermission = 'manual' | 'yolo' | 'auto'

export interface KapSession {
  id: string
  cwd: string
  title: string
  created_at: string
  updated_at: string
  activity: 'idle' | 'turn' | 'background'
  pending_interaction?: 'none' | 'approval' | 'question'
  archived?: boolean
  last_prompt?: string
}

/** What an agent of a session is set to, and whether it is at work. */
export interface KapAgent {
  status: 'idle' | 'running' | 'compacting' | 'ended'
  compacting: boolean
  model?: string
  missing_model?: string
  thinking?: string
  permission_mode?: KimiPermission
  plan_mode: boolean
  /** settings only count when this isn't lower than that of the last ones */
  profile_revision?: number
}

export interface KapUsage {
  input_other: number
  output: number
  input_cache_read: number
  input_cache_creation: number
}

interface ItemBase {
  item_id: string
  status: 'running' | 'ended'
  outcome?: string
  created_at: string
}

export interface KapToolCall extends ItemBase {
  type: 'tool_call'
  name: string
  stage?: 'input' | 'awaiting_approval' | 'executing'
  /** as the model writes it: JSON that isn't complete yet */
  input_text?: string
  input?: Record<string, unknown>
  output?: unknown
  error?: unknown
  display?: Record<string, unknown>
  interaction_id?: string
  agent_refs?: unknown
}

export type KapItem =
  | (ItemBase & { type: 'user_message'; text: string; prompt_ids: string[]; placement?: string; origin?: { kind: string } })
  | (ItemBase & { type: 'assistant_message' | 'reasoning'; text: string })
  | KapToolCall
  | (ItemBase & { type: 'notification' | 'system'; kind?: string; text?: string; error?: { message?: string } })

export interface KapTurn {
  turn_id: string
  ordinal: number
  kind: 'agent' | 'system'
  status: 'running' | 'ended'
  outcome?: 'completed' | 'interrupted' | 'failed'
  end_reason?: string
  continuation?: 'turn' | 'background' | 'none'
  error?: { message?: string }
  started_at: string
  ended_at?: string
  duration_ms?: number
  usage?: KapUsage
  steps: unknown[]
  items?: KapItem[]
}

export interface KapQuestion {
  id: string
  question: string
  header?: string
  multi_select?: boolean
  options: { id: string; label: string; description?: string }[]
}

export type KapInteraction = { interaction_id: string; agent_id: string; tool_call_id?: string; status?: 'pending' | 'ended'; outcome?: string } & (
  | { kind: 'approval'; request: { tool_name: string; action: string; tool_input_display?: Record<string, unknown> } }
  | { kind: 'question'; request: { questions: KapQuestion[] } }
)

export interface KapTask {
  task_id: string
  kind: string
  status: string
  /** nobody waits for it: it runs in the background */
  detached: boolean
  description?: string
  parent_tool_call_id?: string
  command?: string
}

/** What it says about one agent of a session that somebody here follows. */
export type KapFrame = { session_id: string; agent_id: string; event_created_at: string } & (
  | { type: 'turns'; turns: KapTurn[]; has_more: boolean }
  | { type: 'turns.failed'; code: number; msg: string }
  | { type: 'turns.removed'; turn_ids?: string[] }
  | { type: 'turn.started' | 'turn.ended'; turn: KapTurn }
  | { type: 'turn.updated'; turn_id: string }
  | { type: 'item.started' | 'item.ended'; turn_id: string; item: KapItem }
  | { type: 'item.updated'; turn_id: string; item_id: string; set: Partial<KapToolCall> }
  | { type: 'item.delta'; turn_id: string; item_id: string; field: string; delta: string }
  | { type: 'item.removed'; turn_id: string; item_id: string }
  | ({ type: 'agent' } & KapAgent)
  | { type: 'context'; context_tokens: number; max_context_tokens: number }
  | { type: 'queue'; inputs: { prompt_id: string }[]; canceled_prompt_ids?: string[] }
  | { type: 'task.list'; tasks: KapTask[] }
  | ({ type: 'task' } & KapTask)
  | ({ type: 'interaction' } & KapInteraction)
  | { type: 'notice'; level?: 'warning' | 'error'; title?: string; message?: string }
  | { type: 'goal' | 'todo' }
)

export interface KapModel {
  provider: string
  model: string
  display_name?: string
  max_context_size?: number
  capabilities?: string[]
  support_efforts?: string[]
  default_effort?: string
}

// ---- its own record of a conversation, which it writes for every program that has one open ----

export interface WireUsage {
  inputOther?: number
  output?: number
  inputCacheRead?: number
  inputCacheCreation?: number
}

export type WirePart = { type: 'text'; text: string } | { type: 'think'; think: string } | { type: 'image_url' | 'video_url' | 'audio_url' }

export interface WireOrigin {
  kind: string
  name?: string
  skillName?: string
  skillArgs?: string
  /** in a window, where it is part of what somebody wrote */
  skillActivations?: { skillName: string; skillArgs?: string }[]
  commandName?: string
  commandArgs?: string
  phase?: 'input' | 'output'
  isError?: boolean
}

/** What a tool is about to do, as its own window shows it. */
export type WireDisplay = { kind: string } & Record<string, unknown>

export interface WireQuestion {
  question: string
  header?: string
  options: { label: string; description?: string }[]
  multiSelect?: boolean
}

export type WireRequest = { kind: 'approval'; request: { toolName: string; action?: string; display?: WireDisplay } } | { kind: 'question'; request: { questions: WireQuestion[] } }

export interface WireTask {
  taskId: string
  description?: string
  status?: string
  kind?: string
  command?: string
  parentToolCallId?: string
}

export type WireLoopEvent =
  | { type: 'step.begin' | 'step.end'; uuid: string; usage?: WireUsage }
  | { type: 'content.part'; stepUuid: string; block: number; part: WirePart }
  | { type: 'tool.call'; toolCallId: string; name: string; args?: Record<string, unknown>; display?: WireDisplay }
  | { type: 'tool.result'; toolCallId: string; result: { output?: unknown; isError?: boolean } }

/** The lines SparkMan reads; there are more. */
export type WireLine = { time?: number } & (
  | { type: 'turn.prompt'; input: WirePart[]; origin?: WireOrigin; promptId?: string; turnId: number }
  | { type: 'turn.ended'; turnId: number; reason: 'completed' | 'cancelled' | 'failed' | 'blocked'; durationMs?: number; continuation?: 'turn' | 'background' | 'none'; error?: { message?: string } }
  | { type: 'context.append_message'; message: { content: WirePart[]; origin?: WireOrigin } }
  | { type: 'context.append_loop_event'; event: WireLoopEvent }
  | { type: 'usage.record'; usage: WireUsage }
  | ({ type: 'interaction.request'; id: string; toolCallId?: string } & WireRequest)
  | { type: 'interaction.resolved'; id: string; response: { decision?: string; scope?: string; answers?: Record<string, unknown>; cancelled?: boolean } | null }
  | { type: 'context.undone'; turns: number }
  | { type: 'permission.set_mode'; mode: KimiPermission }
  | { type: 'plan_mode.enter' | 'plan_mode.exit' | 'plan_mode.cancel' }
  | { type: 'config.update' | 'profile.bind'; modelAlias?: string; thinkingEffort?: string }
  | { type: 'full_compaction.begin' | 'full_compaction.complete' }
  | { type: 'full_compaction.cancel'; error?: { message?: string } }
  | { type: 'task.started' | 'task.terminated'; info: WireTask }
  | { type: 'subagent.spawned'; subagentId: string; subagentName?: string; parentToolCallId?: string; description?: string; model?: string; taskId?: string; runInBackground?: boolean }
  | { type: 'subagent.completed'; subagentId: string; resultSummary?: string }
  | { type: 'subagent.failed'; subagentId: string; error?: string }
  | { type: 'subagent.cancelled' | 'subagent.suspended' | 'subagent.started'; subagentId: string }
  | { type: 'goal.create'; objective: string }
  | { type: 'goal.update'; status?: 'active' | 'paused' | 'blocked' | 'complete'; reason?: string }
  | { type: 'goal.clear' }
)
