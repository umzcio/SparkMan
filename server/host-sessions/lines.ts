import { closeSync, fstatSync, openSync, readSync } from 'node:fs'
import type { EventEnvelope, SessionLine } from '../../src/host-sessions/protocol.ts'
import { labelOf, labelText } from '../../src/host-sessions/steps.ts'
import { askText, plain, shorten } from '../notices/text.ts'

type Tool = { name: string; input: Record<string, unknown> }

const MOST = 160
/** enough of the end of a log to see what was done and said last */
const TAIL = 1024 * 1024

/** Follows what one conversation says, for the line below its name in the list. */
export class Line {
  /** what it has done or said last since somebody wrote */
  private doing: { at: number; tool?: Tool; text?: string } | null = null
  private said: { at: number; text: string } | null = null
  /** what waits for an answer, by the name it was asked under */
  private readonly asks = new Map<string, { at: number; tool: Tool }>()
  /** when somebody wrote last */
  wroteAt: number | null = null

  next({ event: e, ts: at }: Pick<EventEnvelope, 'event' | 'ts'>): void {
    if (e.kind === 'user') {
      this.wroteAt = at
      this.doing = null
      this.asks.clear()
    } else if (e.kind === 'assistant_text') this.doing = this.said = { at, text: e.text }
    else if (e.kind === 'error') this.said = { at, text: e.message }
    else if (e.kind === 'tool_use') this.doing = { at, tool: { name: e.name, input: e.input } }
    else if (e.kind === 'permission_request') this.asks.set(e.requestId, { at, tool: { name: e.toolName, input: e.input } })
    else if (e.kind === 'permission_resolved') this.asks.delete(e.requestId)
    else if (e.kind === 'turn_end') {
      this.doing = null
      this.asks.clear()
    }
  }

  /** when it said something last */
  get saidAt(): number | null {
    return this.said?.at ?? null
  }

  now(state: 'asks' | 'working' | 'idle'): SessionLine | undefined {
    const { doing, said } = this
    if (state === 'asks') {
      const ask = [...this.asks.values()].at(-1)
      // a terminal only says that it waits: it is for what it called last
      return { kind: 'asks', text: shorten(askText(ask?.tool ?? doing?.tool ?? null), MOST), at: ask?.at ?? doing?.at ?? this.wroteAt ?? 0 }
    }
    if (state === 'working') return { kind: 'doing', text: (doing && shorten(doing.tool ? labelText(labelOf(doing.tool)) : plain(doing.text ?? ''), MOST)) || 'Thinking…', at: doing?.at ?? this.wroteAt ?? 0 }
    const text = said && shorten(plain(said.text), MOST)
    return text ? { kind: 'said', text, at: said.at } : undefined
  }
}

/** The last events in a session's log. */
export function lastEvents(file: string): EventEnvelope[] {
  let fd: number | null = null
  try {
    fd = openSync(file, 'r')
    const { size } = fstatSync(fd)
    const buf = Buffer.alloc(Math.min(TAIL, size))
    const lines = buf.toString('utf8', 0, readSync(fd, buf, 0, buf.length, size - buf.length)).split('\n')
    return lines.flatMap((l) => {
      try {
        return [JSON.parse(l) as EventEnvelope]
      } catch {
        return [] // cut off at the start, or still being written
      }
    })
  } catch {
    return []
  } finally {
    if (fd !== null) closeSync(fd)
  }
}
