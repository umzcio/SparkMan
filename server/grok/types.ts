// The part of the Agent Client Protocol that SparkMan speaks with `grok agent stdio` (agentclientprotocol.com, version 1), and what Grok adds to it.

export interface GrokModel {
  modelId: string
  name: string
  _meta?: { totalContextTokens?: number; supportsReasoningEffort?: boolean; reasoningEffort?: string; reasoningEfforts?: ({ id?: string; value?: string } | string)[] }
}

export interface AcpCommand {
  name: string
  description?: string
  input?: { hint?: string } | null
  _meta?: { scope?: string } | null
}

/** The answer to `initialize`. */
export interface Greeting {
  _meta?: { agentVersion?: string; defaultAuthMethodId?: string | null; modelState?: { currentModelId?: string; availableModels?: GrokModel[] }; availableCommands?: AcpCommand[] }
}

/** One of a session's settings: the model, how hard it thinks. */
export interface AcpOption {
  id: string
  currentValue: string
  options?: { value: string; name: string }[]
}

/** The answer to a new or a resumed session. */
export interface AcpStarted {
  sessionId?: string
  modes?: { currentModeId?: string }
  configOptions?: AcpOption[]
}

export type AcpContent =
  | { type: 'content'; content: { type: string; text?: string } }
  | { type: 'diff'; path: string; oldText?: string | null; newText: string }

/** A call of a tool, or what has changed about it. */
export interface AcpCall {
  toolCallId: string
  title?: string
  kind?: string
  status?: 'pending' | 'in_progress' | 'completed' | 'failed'
  rawInput?: Record<string, unknown>
  rawOutput?: unknown
  content?: AcpContent[]
  _meta?: { 'x.ai/tool'?: { name?: string } }
}

export type AcpUpdate =
  | { sessionUpdate: 'agent_message_chunk' | 'agent_thought_chunk' | 'user_message_chunk'; content: { type: string; text?: string; _meta?: { taskCallId?: string } }; _meta?: { taskCallId?: string } }
  | ({ sessionUpdate: 'tool_call' | 'tool_call_update' } & AcpCall)
  | { sessionUpdate: 'available_commands_update'; availableCommands: AcpCommand[] }
  | { sessionUpdate: 'current_mode_update'; currentModeId: string }
  | { sessionUpdate: 'session_info_update' | 'config_option_update' | 'plan' }

export interface AcpPermission {
  sessionId: string
  toolCall: AcpCall
  options: { optionId: string; name: string; kind: string }[]
  /** what a subagent is to do */
  _meta?: { subagentInput?: Record<string, unknown> }
}

export interface GrokQuestion {
  question?: string
  options?: { label?: string; description?: string }[]
  multiSelect?: boolean
}

export interface AcpDone {
  stopReason: string
  _meta?: { promptId?: string; totalTokens?: number; usage?: { totalTokens?: number } }
}

/** What Grok says beside the protocol, by `sessionUpdate`. */
export interface GrokNews {
  sessionUpdate?: string
  prompt_id?: string
  stop_reason?: string
  subagent_id?: string
  child_session_id?: string
  subagent_type?: string
  description?: string
  model?: string
  status?: string
  output?: string
  error?: string
  type?: string
  attempt?: number
  reason?: string
  tokens_after?: number
  tool_call_id?: string
  task_id?: string
  command?: string
  task_snapshot?: { task_id?: string; exit_code?: number | null; signal?: string | null }
}

export interface GrokGoal {
  goal: { objective: string; status: string } | null
  ended?: unknown
  notCreated?: boolean
}
