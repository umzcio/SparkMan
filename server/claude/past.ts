import { closeSync, fstatSync, openSync, readdirSync, readSync } from 'node:fs'
import path from 'node:path'
import type { PastSession } from '../../src/host-sessions/protocol.ts'
import { plain, shorten } from '../notices/text.ts'
import type { ClaudeProfiles } from './profiles.ts'

/** Transcripts up to this are read whole. A single line in them can have a hundred KB. */
const WHOLE = 1024 * 1024
/** so much of the start and the end of longer ones: Claude Code repeats a session's name near the end */
const PART = 256 * 1024
const NAME = /^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.jsonl$/

type Line = Record<string, unknown>

const names = (dir: string): string[] => {
  try {
    return readdirSync(dir)
  } catch {
    return []
  }
}

const parse = (text: string): Line[] =>
  text.split('\n').flatMap((l) => {
    try {
      const line: unknown = JSON.parse(l)
      return typeof line === 'object' && line !== null ? [line as Line] : []
    } catch {
      return [] // cut off where the part begins or ends
    }
  })

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')

/** What somebody wrote; null for a command, or what Claude Code put there itself. */
function words(line: Line): string | null {
  if (line.type !== 'user' || line.isMeta === true || line.isSidechain === true) return null
  const content = (line.message as Line | undefined)?.content
  const text = typeof content === 'string' ? content : Array.isArray(content) ? str((content as Line[]).find((b) => b.type === 'text')?.text) : ''
  return text && !text.startsWith('<') ? text.replace(/\s+/g, ' ').slice(0, 80) : null
}

/** The last thing Claude said to somebody. */
function lastWords(lines: Line[]): PastSession['line'] {
  for (const l of [...lines].reverse()) {
    if (l.type !== 'assistant' || l.isSidechain === true) continue
    const content = (l.message as Line | undefined)?.content
    const text = Array.isArray(content) ? str((content as Line[]).findLast((b) => b.type === 'text')?.text) : ''
    if (text) return { kind: 'said', text: shorten(plain(text), 160), at: Date.parse(str(l.timestamp)) || 0 }
  }
  return undefined
}

/** What a list says about a transcript, from all of it or from its start and end; null when a program ran it, or nobody got an answer in it. */
export function describe(start: string, end = ''): Pick<PastSession, 'title' | 'cwd' | 'line'> | null {
  const [first, last] = [parse(start), parse(end)]
  const all = [...first, ...last]
  const by = all.flatMap((l) => str(l.entrypoint) || [])
  if (by.length > 0 && by.every((e) => e.startsWith('sdk'))) return null
  // where it was started: Claude Code only finds it from there
  const cwd = str(first.find((l) => str(l.cwd))?.cwd)
  // a long one has answers, also when none is in these parts
  if (!cwd || (!end && !all.some((l) => l.type === 'assistant'))) return null
  const named = (type: string, key: string) => str(all.findLast((l) => l.type === type && str(l[key]))?.[key])
  const title = named('custom-title', 'customTitle') || named('agent-name', 'agentName') || named('ai-title', 'aiTitle') || all.map(words).find(Boolean) || path.basename(cwd) || cwd
  const line = lastWords(all)
  return { title, cwd, ...(line ? { line } : {}) }
}

function read(file: string, known: (stamp: string) => boolean): { stamp: string; updatedAt: number; start: string; end: string } | null {
  let fd: number | null = null
  try {
    fd = openSync(file, 'r')
    const { size, mtimeMs } = fstatSync(fd)
    const stamp = `${mtimeMs}:${size}`
    if (known(stamp)) return null
    const part = (at: number, length: number) => {
      const buffer = Buffer.alloc(length)
      return buffer.toString('utf8', 0, readSync(fd!, buffer, 0, buffer.length, at))
    }
    return { stamp, updatedAt: Math.round(mtimeMs), ...(size <= WHOLE ? { start: part(0, size), end: '' } : { start: part(0, PART), end: part(size - PART, PART) }) }
  } catch {
    return null
  } finally {
    if (fd !== null) closeSync(fd)
  }
}

/** The sessions Claude Code's histories on this host have, whoever ran them. */
export class PastSessions {
  private readonly profiles: ClaudeProfiles
  private readonly seen = new Map<string, { stamp: string; session: PastSession | null }>()

  constructor(profiles: ClaudeProfiles) {
    this.profiles = profiles
  }

  /** The last ones first, without those that are somewhere else already. */
  list(elsewhere: (id: string) => boolean): PastSession[] {
    const out = new Map<string, PastSession>()
    const files = new Set<string>()
    for (const { name: profile, history } of this.profiles.list()) {
      for (const project of names(history)) {
        for (const f of names(path.join(history, project))) {
          const id = NAME.exec(f)?.[1]
          const file = path.join(history, project, f)
          // logins can share a history: the first one is as good as any
          if (!id || files.has(file)) continue
          files.add(file)
          const session = elsewhere(id) ? null : this.of(file, id, profile)
          if (session && session.updatedAt > (out.get(id)?.updatedAt ?? 0)) out.set(id, session)
        }
      }
    }
    for (const file of this.seen.keys()) if (!files.has(file)) this.seen.delete(file)
    return [...out.values()].sort((a, b) => b.updatedAt - a.updatedAt)
  }

  private of(file: string, id: string, profile: string): PastSession | null {
    const now = read(file, (stamp) => this.seen.get(file)?.stamp === stamp)
    if (now) {
      const about = describe(now.start, now.end)
      this.seen.set(file, { stamp: now.stamp, session: about && { id, ...about, profile, updatedAt: now.updatedAt } })
    }
    return this.seen.get(file)?.session ?? null
  }
}
