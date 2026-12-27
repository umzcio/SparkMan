import { readFileSync } from 'node:fs'
import { LineTail, objectIn } from '../host-sessions/tail.ts'
import type { AcpCall } from './types.ts'

/** A line of Antigravity's own record of a conversation (transcript_full.jsonl): one for each finished step. */
export interface LogLine {
  step_index?: number
  source?: string
  type?: string
  status?: string
  created_at?: string
  model?: string
  input_tokens?: number
  cache_read_tokens?: number
  output_tokens?: number
  thinking?: string
  content?: string
  exit_code?: number
  tool_calls?: { name?: string; args?: Record<string, unknown> }[]
}

/** Follows the record from one of its lines on. */
export class LogTail extends LineTail<LogLine> {}

/** What somebody wrote, without what Antigravity adds for the model. */
export const wordsOf = (l: LogLine): string => (/<USER_REQUEST>\n?([\s\S]*?)\n?<\/USER_REQUEST>/.exec(l.content ?? '')?.[1] ?? l.content ?? '').trim()

/** The calls in a line, by names that stay the same however often it is read. */
export const callsIn = (l: LogLine): AcpCall[] => (l.tool_calls ?? []).map((c, i) => ({ toolCallId: `step-${l.step_index ?? 0}-${i}`, name: c.name ?? 'tool', rawInput: c.args ?? {}, status: 'in_progress' }))

/** What the line says a call gave back. */
export function resultIn(l: LogLine, call: AcpCall): AcpCall {
  const canceled = l.status === 'CANCELED'
  const text = canceled ? 'Stopped before it was done.' : (l.content ?? '').replace(/^Created At: [^\n]*\n(?:Completed At: [^\n]*\n)?/, '')
  return { ...call, status: canceled || l.status === 'ERROR' ? 'failed' : 'completed', content: [{ type: 'content', content: { type: 'text', text } }], ...(l.exit_code === undefined ? {} : { rawOutput: { exit_code: l.exit_code } }) }
}

/** The calls that hadn't given anything back after so many lines. */
export function openCalls(file: string, lines: number): AcpCall[] {
  let open: AcpCall[] = []
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    return []
  }
  for (const l of text.split('\n').slice(0, lines).flatMap(objectIn<LogLine>)) {
    if (l.type === 'USER_INPUT') open = []
    else if (l.type === 'PLANNER_RESPONSE') open.push(...callsIn(l))
    else if (l.source === 'MODEL') open.shift()
  }
  return open
}

/** The place of the first message in a record that was sent after a time, in ms; its end when there is none. */
export function messageAfter(file: string, time: number): number {
  let lines: string[]
  try {
    lines = readFileSync(file, 'utf8').split('\n').slice(0, -1)
  } catch {
    return 0
  }
  const at = lines.findIndex((l) => objectIn<LogLine>(l || '{}').some((x) => x.type === 'USER_INPUT' && Date.parse(x.created_at ?? '') > time))
  return at < 0 ? lines.length : at
}
