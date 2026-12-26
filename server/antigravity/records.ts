import { readdirSync, readFileSync, readlinkSync, statSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import type { SubagentInfo } from '../../src/host-sessions/protocol.ts'
import { AgyFeed, readRecord } from './feed.ts'

const ID = /^[\w-]{1,80}$/

/** What Antigravity's list of conversations says about one. */
export interface Conversation {
  id: string
  title: string
  cwd: string
  /** the one it is a subagent of */
  parent: string | null
  agent: string
  steps: number
  state: 'working' | 'waiting' | 'idle'
  /** when something was last done in it */
  at: number
}

/** An Antigravity somebody started in a terminal, with the conversation on its screen. */
export interface AgyProcess {
  pid: number
  conversation: string
}

const childrenOf = (pid: number): number[] => {
  try {
    return readFileSync(`/proc/${pid}/task/${pid}/children`, 'utf8').split(' ').filter(Boolean).map(Number)
  } catch {
    return []
  }
}

/**
 * The conversation on the screen of a process, or of one it started. Antigravity keeps a lock open for that one, from
 * its start on, and changes to another one with /clear and /resume; the files of the conversations it closes and opens as it likes.
 */
export function conversationOn(pid: number, home: string): string | null {
  const left = [pid]
  for (let n = 0; left.length > 0 && n < 50; n++) {
    const p = left.shift()!
    left.push(...childrenOf(p))
    try {
      for (const fd of readdirSync(`/proc/${p}/fd`)) {
        try {
          const m = /^(.*)\/presence\/([\w-]+)\.lock$/.exec(readlinkSync(`/proc/${p}/fd/${fd}`))
          if (m?.[1] === home) return m[2]
        } catch {
          // closed meanwhile
        }
      }
    } catch {
      // ended meanwhile, or somebody else's
    }
  }
  return null
}

/** Those that run with a terminal and have a conversation. `acp` is what other programs, such as this one, run. */
export function agyProcesses(home: string): AgyProcess[] {
  const mine = process.getuid?.()
  return readdirSync('/proc').flatMap((name): AgyProcess[] => {
    const pid = Number(name)
    if (!Number.isInteger(pid)) return []
    try {
      if (readFileSync(`/proc/${pid}/comm`, 'utf8').trim() !== 'agy' || statSync(`/proc/${pid}`).uid !== mine) return []
      if (readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0')[1] === 'acp' || !/^\/dev\/(pts\/|tty)/.test(readlinkSync(`/proc/${pid}/fd/0`))) return []
      const conversation = conversationOn(pid, home)
      return conversation ? [{ pid, conversation }] : []
    } catch {
      return []
    }
  })
}

const folderOf = (uris: string): string => {
  try {
    const [first] = JSON.parse(uris) as string[]
    return first?.startsWith('file://') ? fileURLToPath(first) : ''
  } catch {
    return ''
  }
}

/** What Antigravity keeps about the conversations on this host, whoever had them. It is only read. */
export class AgyRecords {
  readonly home: string
  private readonly pollMs?: number
  private stamp = ''
  private known = new Map<string, Conversation>()
  private readonly feeds = new Map<string, AgyFeed>()

  constructor(home: string, pollMs?: number) {
    this.home = home
    this.pollMs = pollMs
  }

  log(id: string): string {
    if (!ID.test(id)) throw new Error('Unknown conversation')
    return path.join(this.home, 'brain', id, '.system_generated', 'logs', 'transcript_full.jsonl')
  }

  /** When something was last written down; 0 for one without a record. */
  writtenAt(id: string): number {
    try {
      return statSync(this.log(id)).mtimeMs
    } catch {
      return 0
    }
  }

  all(): Map<string, Conversation> {
    const file = path.join(this.home, 'conversation_summaries.db')
    const stampOf = (f: string) => {
      try {
        const { mtimeMs, size } = statSync(f)
        return `${mtimeMs}:${size}`
      } catch {
        return '-'
      }
    }
    const stamp = `${stampOf(file)} ${stampOf(`${file}-wal`)}`
    if (stamp === this.stamp) return this.known
    if (stamp.startsWith('-')) return new Map()
    let db: DatabaseSync | null = null
    try {
      db = new DatabaseSync(file, { readOnly: true, timeout: 500 })
      const rows = db.prepare('select conversation_id id, title, preview, step_count steps, last_modified_time at, workspace_uris uris, status, agent_name agent, parent_conversation_id parent, spawner_conversation_id spawner, non_top_level sub, has_waiting_steps waits from conversation_summaries').all() as Record<string, string | number>[]
      this.known = new Map(rows.map((r) => {
        const parent = String(r.spawner || r.parent)
        return [String(r.id), {
          id: String(r.id),
          title: String(r.title || r.preview).split('\n')[0].trim(),
          cwd: folderOf(String(r.uris)),
          // one whose parent isn't said is still nobody's session
          parent: parent || (r.sub ? '?' : null),
          agent: String(r.agent),
          steps: Number(r.steps),
          state: r.waits ? 'waiting' : /RUNNING|BUSY|CANCELING/.test(String(r.status)) ? 'working' : 'idle',
          at: Date.parse(String(r.at).replace(' ', 'T').replace(/(\.\d{3})\d+/, '$1')) || 0,
        } satisfies Conversation]
      }))
      this.stamp = stamp
    } catch (err) {
      // a list of another version, or one that is being changed: what was known before is as good
      if (this.stamp !== `failed ${stamp}`) console.warn(`[antigravity] its list of conversations couldn’t be read: ${err instanceof Error ? err.message : String(err)}`)
      this.stamp = `failed ${stamp}`
    } finally {
      db?.close()
    }
    return this.known
  }

  of(id: string): Conversation | undefined {
    return this.all().get(id)
  }

  /** What was said in one so far. `over`: nothing works on it any more. */
  read(id: string, over: boolean) {
    return readRecord(this.log(id), this.of(id)?.cwd ?? '/', over)
  }

  feed(id: string): AgyFeed | null {
    if (!ID.test(id)) return null
    const c = this.of(id)
    if (!c) return null
    let feed = this.feeds.get(id)
    if (!feed) {
      feed = new AgyFeed(this.log(id), c.cwd, { agent: c.parent !== null, ...(this.pollMs ? { pollMs: this.pollMs } : {}) })
      if (!feed.there) return null
      this.feeds.set(id, feed)
      // the ones that were read first go first
      if (this.feeds.size > 50) this.feeds.delete(this.feeds.keys().next().value!)
    }
    return feed
  }

  /** The subagents of a conversation, and theirs. */
  subagents(id: string, running: boolean): SubagentInfo[] {
    const all = [...this.all().values()]
    const out: SubagentInfo[] = []
    const add = (parent: string, deep: number) => {
      const mine = all.filter((c) => c.parent === parent)
      if (mine.length === 0 || deep > 5) return
      const calls = this.spawned(parent)
      for (const c of mine) {
        const by = calls.get(c.id)
        out.push({ id: c.id, name: by?.role || c.title || 'Subagent', type: c.agent === 'self' ? 'general' : c.agent, state: c.state === 'idle' ? 'done' : running ? 'running' : 'stopped', startedAt: by?.at ?? c.at, lastAt: Math.max(c.at, this.writtenAt(c.id)), ...(by ? { toolUseId: by.call } : {}) })
        add(c.id, deep + 1)
      }
    }
    add(id, 0)
    return out.sort((a, b) => b.startedAt - a.startedAt)
  }

  private readonly made = new Map<string, { at: number; calls: Map<string, { call: string; role: string; at: number }> }>()

  /** Which call of a conversation started which subagent: what the call gave back names it. */
  private spawned(id: string): Map<string, { call: string; role: string; at: number }> {
    const at = this.writtenAt(id)
    const known = this.made.get(id)
    if (known?.at === at) return known.calls
    const calls = new Map<string, { call: string; role: string; at: number }>()
    const open = new Map<string, string>()
    for (const { ts, event: e } of at ? this.read(id, false).events : []) {
      if (e.kind === 'tool_use' && e.name === 'Agent') open.set(e.toolUseId, String((e.input as { description?: unknown }).description ?? ''))
      else if (e.kind === 'tool_result' && open.has(e.toolUseId)) for (const m of String(e.content).matchAll(/"conversationId":\s*"([\w-]+)"/g)) calls.set(m[1], { call: e.toolUseId, role: open.get(e.toolUseId)!, at: ts })
    }
    this.made.set(id, { at, calls })
    return calls
  }
}
