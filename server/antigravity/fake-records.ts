import { appendFileSync, mkdirSync, utimesSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'

export interface FakeConversation {
  id: string
  title: string
  cwd: string
  parent?: string
  agent?: string
  status?: 'RUNNING' | 'IDLE'
  at?: number
  lines?: Record<string, unknown>[]
}

/** The list of conversations and the records the CLI keeps in its folder. */
export class FakeRecords {
  readonly home: string
  private readonly db: DatabaseSync

  constructor(home: string) {
    this.home = home
    mkdirSync(home, { recursive: true })
    this.db = new DatabaseSync(path.join(home, 'conversation_summaries.db'))
    this.db.exec('create table if not exists conversation_summaries (conversation_id text primary key, title text, preview text, step_count integer, last_modified_time text, workspace_uris text, status text, agent_name text, parent_conversation_id text, spawner_conversation_id text, non_top_level integer, has_waiting_steps integer)')
  }

  write(c: FakeConversation): void {
    const { id, title, cwd, parent = '', agent = '', status = 'IDLE', at = Date.now(), lines = [] } = c
    const dir = path.join(this.home, 'brain', id, '.system_generated', 'logs')
    const file = path.join(dir, 'transcript_full.jsonl')
    mkdirSync(dir, { recursive: true })
    appendFileSync(file, lines.map((l, i) => `${JSON.stringify({ step_index: i, status: 'DONE', created_at: new Date(at - (lines.length - i) * 1000).toISOString(), ...l })}\n`).join(''))
    if (lines.length > 0) utimesSync(file, at / 1000, at / 1000)
    this.db.prepare('insert or replace into conversation_summaries values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)').run(id, title, title, Math.max(1, lines.length), new Date(at).toISOString().replace('T', ' '), JSON.stringify([pathToFileURL(cwd).href]), `CASCADE_RUN_STATUS_${status}`, agent, parent, parent, parent ? 1 : 0)
  }
}

export const asked = (text: string) => ({ source: 'USER_EXPLICIT', type: 'USER_INPUT', content: `<USER_REQUEST>\n${text}\n</USER_REQUEST>` })
export const said = (content: string, more: Record<string, unknown> = {}) => ({ source: 'MODEL', type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-high', input_tokens: 2000, cache_read_tokens: 10_000, output_tokens: 100, content, ...more })
export const gave = (content: string) => ({ source: 'MODEL', type: 'GENERIC', content: `Created At: 2026-01-01T10:00:00Z\nCompleted At: 2026-01-01T10:00:01Z\n${content}` })
const told = (from: string, text: string) => ({ source: 'SYSTEM', type: 'SYSTEM_MESSAGE', content: `<SYSTEM_MESSAGE>\n[Message] timestamp=2026-01-01T10:00:00Z sender=${from} priority=MESSAGE_PRIORITY_HIGH content=${text}\n</SYSTEM_MESSAGE>` })

const DAY = 24 * 3600_000

/** What somebody did in terminals before: one that ended, with a subagent, and one that is open outside tmux. */
export function writeSome(records: FakeRecords, cwd: string): { open: string } {
  const [ended, helper, open] = ['b1d7f0aa-0001-4000-8000-000000000001', 'b1d7f0aa-0002-4000-8000-000000000002', 'b1d7f0aa-0003-4000-8000-000000000003']
  records.write({ id: ended, title: 'Check the nightly backup', cwd, at: Date.now() - DAY, lines: [
    asked('Did the backup run last night? Let a helper read the log.'),
    said('', { tool_calls: [{ name: 'invoke_subagent', args: { Prompt: 'Read the backup log and say how it ended.', Role: 'Log reader', TypeName: 'self' } }] }),
    gave(`Created the following subagent:\n{\n  "conversationId":  "${helper}"\n}`),
    told(helper, 'It ended without errors at 2:14 AM.'),
    said('It ran: the log says it ended **without errors** at 2:14 AM.'),
  ] })
  records.write({ id: helper, title: '', cwd, parent: ended, agent: 'self', at: Date.now() - DAY, lines: [
    told(ended, 'Read the backup log and say how it ended.'),
    said('It ended without errors at 2:14 AM.'),
  ] })
  records.write({ id: open, title: 'Look through the web logs', cwd, at: Date.now() - 600_000, lines: [asked('Which page had the most errors today?'), said('The search page: 12 of 19 errors.')] })
  return { open }
}
