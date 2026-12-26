// The part of the Agent Client Protocol that SparkMan speaks with `agy acp` (agentclientprotocol.com, version 1).

/** One of its settings: the model, how hard it thinks, the mode. */
export interface AcpOption {
  id: string
  currentValue: string
  options?: { value: string; name: string }[]
}

/** The answer to a new or a resumed session. */
export interface AcpStarted {
  sessionId: string
  configOptions?: AcpOption[]
  _meta?: { antigravity?: { tier?: { name?: string } } }
}

export interface AcpCommand {
  name: string
  description?: string
  input?: { hint?: string } | null
}

export type AcpContent =
  | { type: 'content'; content: { type: string; text?: string; data?: string; mimeType?: string } }
  | { type: 'diff'; path: string; oldText?: string | null; newText: string }

/** A call of a tool, or what has changed about it. */
export interface AcpCall {
  toolCallId: string
  /** Antigravity's own name of the tool */
  name?: string
  title?: string
  kind?: string
  status?: 'pending' | 'in_progress' | 'completed' | 'failed'
  rawInput?: Record<string, unknown>
  rawOutput?: unknown
  content?: AcpContent[]
}

export type AcpUpdate =
  | { sessionUpdate: 'agent_message_chunk' | 'agent_thought_chunk'; content: { type: string; text?: string }; messageId?: string }
  | ({ sessionUpdate: 'tool_call' | 'tool_call_update' } & AcpCall)
  | { sessionUpdate: 'usage_update'; used: number; size: number }
  | { sessionUpdate: 'available_commands_update'; availableCommands: AcpCommand[] }
  | { sessionUpdate: 'current_mode_update'; currentModeId: string }
  | { sessionUpdate: 'session_info_update' | 'user_message_chunk' | 'config_option_update' | 'plan' }

export interface AcpPermission {
  toolCall: AcpCall
  options: { optionId: string; name: string; kind: string }[]
}

/** A form it wants filled in: its questions, each with a field of its own and one for another answer. */
export interface AcpForm {
  mode?: string
  message?: string
  url?: string
  toolCallId?: string
  requestedSchema?: { properties?: Record<string, AcpField> }
}

export interface AcpField {
  type?: string
  title?: string
  description?: string
  oneOf?: { const: string; title?: string; description?: string }[]
  items?: { anyOf?: { const: string; title?: string; description?: string }[] }
}

export interface AcpDone {
  stopReason: string
  usage?: { totalTokens?: number }
}
