import type { Options, Query, SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'

/** The slice of the SDK's Query object the server uses (the real Query satisfies it; the fake implements it). */
export type AgentQuery = AsyncIterable<SDKMessage> &
  Pick<
    Query,
    | 'setPermissionMode'
    | 'interrupt'
    | 'close'
    | 'setModel'
    | 'applyFlagSettings'
    | 'setMaxThinkingTokens'
    | 'initializationResult'
    | 'supportedCommands'
    | 'mcpServerStatus'
    | 'toggleMcpServer'
    | 'setMcpServers'
    | 'reconnectMcpServer'
    | 'getContextUsage'
    | 'reloadSkills'
    | 'stopTask'
    | 'backgroundTasks'
    | 'rewindFiles'
    | 'usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET'
  > & {
    /** Takes a message back that Claude hasn't got to; false when it has. In the SDK, but not in its types. */
    cancelAsyncMessage?: (uuid: string) => Promise<boolean>
  }

/** What Claude Code says about each message it was sent. Not in the SDK's types either. */
export interface MessageState {
  type: 'command_lifecycle'
  command_uuid: string
  state: 'queued' | 'started' | 'completed' | 'cancelled'
}

export type QueryFn = (params: { prompt: AsyncIterable<SDKUserMessage>; options: Options }) => AgentQuery
