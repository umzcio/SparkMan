// The part of omp's RPC protocol that SparkMan speaks (omp --mode rpc; the whole of it is rpc-wire.schema.json in omp's repository).

/** A line to or from omp. */
export interface OmpFrame {
  type: string
  id?: string
  [key: string]: unknown
}

export type OmpBlock =
  | { type: 'text'; text: string }
  | { type: 'thinking'; thinking: string }
  | { type: 'toolCall'; id: string; name: string; arguments: Record<string, unknown> }
  | { type: 'image'; data: string; mimeType: string }

export interface OmpUsage {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  totalTokens: number
}

export interface OmpMessage {
  role: string
  content: OmpBlock[] | string
  usage?: OmpUsage
  stopReason?: string
  errorMessage?: string
  attribution?: string
}

export interface OmpCommand {
  name: string
  description?: string
  aliases?: string[]
  input?: { hint?: string }
  source?: string
}

export interface OmpQuestion {
  question: string
  header?: string
  multiSelect?: boolean
  options: { label: string; description?: string }[]
}

/** A tool omp may call that SparkMan runs. */
export interface HostTool {
  name: string
  label: string
  description: string
  parameters: Record<string, unknown>
}
