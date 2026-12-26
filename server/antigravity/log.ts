import { closeSync, fstatSync, openSync, readFileSync, readSync } from 'node:fs'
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

const read = (line: string): LogLine[] => {
  if (!line.trim()) return []
  try {
    const l = JSON.parse(line) as unknown
    return typeof l === 'object' && l !== null ? [l] : []
  } catch {
    return [{}]
  }
}

/** How many lines there are by now. */
export function linesIn(file: string): number {
  try {
    return readFileSync(file, 'utf8').split('\n').length - 1
  } catch {
    return 0
  }
}

/** Follows the record from one of its lines on. */
export class LogTail {
  private readonly file: string
  private at = 0
  private rest: Buffer = Buffer.alloc(0)
  private skip: number

  constructor(file: string, after: number) {
    this.file = file
    this.skip = after
  }

  /** What has come since the last time; an unfinished line is left for the next. */
  next(): LogLine[] {
    let fd: number
    try {
      fd = openSync(this.file, 'r')
    } catch {
      return []
    }
    try {
      const { size } = fstatSync(fd)
      if (size <= this.at) return []
      const more = Buffer.alloc(size - this.at)
      const got = readSync(fd, more, 0, more.length, this.at)
      this.at += got
      const all = Buffer.concat([this.rest, more.subarray(0, got)])
      const end = all.lastIndexOf(10) + 1
      this.rest = all.subarray(end)
      const lines = all.subarray(0, end).toString('utf8').split('\n').slice(0, -1)
      const old = Math.min(this.skip, lines.length)
      this.skip -= old
      return lines.slice(old).flatMap((l) => read(l || '{}'))
    } finally {
      closeSync(fd)
    }
  }
}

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
  for (const l of text.split('\n').slice(0, lines).flatMap(read)) {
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
  const at = lines.findIndex((l) => read(l || '{}').some((x) => x.type === 'USER_INPUT' && Date.parse(x.created_at ?? '') > time))
  return at < 0 ? lines.length : at
}
