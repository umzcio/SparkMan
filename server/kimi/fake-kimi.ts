import { mkdtempSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createKimiHost, type KimiHost, type Usage } from './host.ts'
import { FAKE_MODELS, FakeTalk } from './fake-talk.ts'
import { FakeRecords } from './fake-records.ts'
import { KimiRecords } from './records.ts'
import { KimiError, KimiServer, type StartKimi } from './rpc.ts'

const PID = 7

export interface FakeKimi {
  host: KimiHost
  records: FakeRecords
  /** everything it was asked */
  seen: { method: string; at: string; body: unknown }[]
  talk: (id: string) => FakeTalk | undefined
  /** its server ends, as if it had crashed */
  crash: () => void
  /** whether its server runs */
  up: () => boolean
}

const SKILLS = [{ name: 'tidy-notes', description: 'Sorts the notes in a folder', source: 'custom', enabled: true }]
const used = (usedRatio: number, hours: number) => ({ usedRatio, resetAt: new Date(Date.now() + hours * 3_600_000).toISOString() })

/** Scripted stand-in for `kimi web`, so that tests and the e2e suite need neither Kimi nor a login. */
export function createFakeKimi(opts: { delayMs?: number; home?: string; signedOut?: boolean; idleMs?: number } = {}): FakeKimi {
  const { delayMs = 0, home = mkdtempSync(path.join(os.tmpdir(), 'sparkman-fake-kimi-')) } = opts
  const records = new FakeRecords(home)
  const seen: FakeKimi['seen'] = []
  const talks = new Map<string, FakeTalk>()
  const enabled = new Map([['files', true], ['tickets', true]])
  const plugins = new Set(['browser'])
  let on: { frame: (f: Record<string, unknown>) => void; end: (reason: string) => void } | null = null
  const heard = new Set<string>()

  const talk = (id: string): FakeTalk => {
    if (!records.has(id)) throw new KimiError(40401, 'session not found')
    let t = talks.get(id)
    if (!t) talks.set(id, (t = new FakeTalk(id, records, delayMs, (f) => heard.has(id) && on?.frame(f as unknown as Record<string, unknown>))))
    return t
  }
  const ALL = [{ id: 'browser', display_name: 'Browser', short_description: 'Opens pages and fills in forms', version: '1.2.0', origin: 'marketplace' }, { id: 'sheets', display_name: 'Sheets', short_description: 'Reads and writes spreadsheets', version: '0.9.1', origin: 'marketplace' }]

  const answer = (method: string, at: string, body: Record<string, unknown>): unknown => {
    if (at === '/models') return { items: opts.signedOut ? [] : FAKE_MODELS }
    if (at === '/config') return { default_model: FAKE_MODELS[0].model }
    if (at === '/oauth/usage') return (opts.signedOut ? { kind: 'error', status: 401 } : { kind: 'ok', quota: { usages: { limit5h: used(0.27, 3), limit7d: used(0.41, 90) } } }) satisfies Usage
    if (at === '/oauth/userinfo') return opts.signedOut ? { kind: 'error', status: 401 } : { kind: 'ok', userInfo: { nickname: 'you', userLevelName: 'Allegretto' } }
    if (at === '/skills' || at.endsWith('/skills')) return { skills: SKILLS }
    if (at === '/mcp/entries') return { servers: [...enabled].map(([name, its]) => ({ name, source: 'custom', scope: 'global', enabled: its, editable: true })) }
    if (at === '/mcp/entries:set-enabled') return void enabled.set(String(body.name), body.enabled === true)
    if (at === '/mcp/servers:test') return body.name === 'files' ? { success: true, output: 'Connected to MCP server "files".\nAvailable tools: 2\n  - read: Reads a file\n  - list: Lists a folder' } : { success: false, output: 'connect ECONNREFUSED' }
    if (at === '/plugins/marketplace') return { entries: ALL }
    if (at === '/plugins' && method === 'GET') return { plugins: ALL.filter((p) => plugins.has(p.id)).map((p) => ({ ...p, enabled: true })) }
    if (at === '/plugins') return void plugins.add(String(body.marketplace_id))
    const removed = /^\/plugins\/(\w+):remove$/.exec(at)
    if (removed) return void plugins.delete(removed[1])
    if (at === '/sessions') {
      const id = records.create(String(body.workspace_root), String(body.title ?? ''))
      talk(id).set({ model: FAKE_MODELS[0].model, thinking: 'medium', ...(body.agent_config as object) })
      return { id }
    }
    const m = /^\/sessions\/([\w-]+)([/:])([\w:]+)(?:\/([\w-]+))?(?::(\w+))?/.exec(at)
    if (!m) throw new KimiError(40400, `no such thing: ${method} ${at}`)
    const [, id, , what, name] = m
    const t = talk(id)
    switch (what) {
      case 'profile':
        if (body.title) records.state(id, { title: body.title })
        t.set((body.agent_config ?? {}) as Parameters<FakeTalk['set']>[0])
        return {}
      case 'prompts': {
        const content = body.content as { type: string; text?: string }[]
        t.say({ id: name, text: content.flatMap((c) => c.text ?? []).join('\n'), images: content.filter((c) => c.type === 'image').length }, body.delivery === 'steer')
        return {}
      }
      case 'skills':
        t.say({ id: String(body.prompt_id), text: `/${name} ${String(body.args ?? '')}`.trim() })
        return {}
      case 'cancel':
        t.stop()
        return {}
      case 'compact':
        void t.compact()
        return {}
      case 'reload':
        return {}
      case 'fork': {
        const lines = records.lines(id)
        const last = lines.findIndex((l) => l.type === 'turn.ended' && l.turnId === body.turn_index)
        const copy = records.create(String(records.state(id).cwd), String(body.title))
        for (const l of lines.slice(1, last + 1)) records.write(copy, l)
        return { id: copy }
      }
      case 'context':
        return { tokens: { used: 12_240, max: 262_144 }, groups: [{ role: 'system', tokens: 2100 }, { role: 'definition', tokens: 8800 }, { role: 'user', tokens: 240 }, { role: 'assistant', tokens: 700 }, { role: 'tool', tokens: 400 }] }
      case 'interactions': {
        if (method === 'GET') return { items: t.interactions() }
        const ask = t.asks.find((a) => a.id === name)
        if (!ask) throw new KimiError(40404, 'interaction not found')
        if (body.kind === 'approval') ask.answer({ decision: String(body.decision), ...(body.scope ? { scope: String(body.scope) } : {}), ...(body.feedback ? { feedback: String(body.feedback) } : {}), ...(body.selected_label ? { selectedLabel: String(body.selected_label) } : {}) })
        else if (body.dismissed) ask.answer(null)
        else if ('questions' in ask.request) {
          const { questions } = ask.request
          const given = body.answers as Record<string, { option_id?: string; option_ids?: string[]; text?: string; other_text?: string }>
          ask.answer({
            answers: Object.fromEntries(
              questions.map((q, i) => {
                const a = given[`q_${i}`] ?? {}
                const ids = [...(a.option_ids ?? []), ...(a.option_id ? [a.option_id] : [])]
                return [q.question, [...ids.map((o) => q.options[Number(o.split('_').at(-1))].label), a.text ?? a.other_text ?? ''].filter(Boolean).join(', ')]
              }),
            ),
          })
        }
        return {}
      }
      default:
        throw new KimiError(40400, `no such thing: ${method} ${at}`)
    }
  }

  const start: StartKimi = async (events) => {
    on = events
    return {
      request: async <T>(method: string, at: string, body?: unknown): Promise<T> => {
        seen.push({ method, at, body })
        await new Promise((r) => setImmediate(r))
        return answer(method, at, (body ?? {}) as Record<string, unknown>) as T
      },
      send: (f) => {
        const id = String(f.session_id)
        const say = (code: number, msg = '') => queueMicrotask(() => events.frame({ type: 'response', request_id: f.request_id, code, msg }))
        if (!records.has(id)) return say(40401, 'session not found')
        if (f.type === 'subscribe') records.open(id, PID, Boolean(heard.add(id)))
        else if (f.type === 'unsubscribe') records.open(id, PID, !heard.delete(id))
        else if (f.type === 'task.background') talk(id).background(String(f.task_id))
        else if (f.type === 'task.stop') talk(id).end(String(f.task_id))
        // a window can have gone on with it
        if (f.type === 'unsubscribe') talks.delete(id)
        say(0)
      },
      close: () => {
        on = null
        heard.clear()
        talks.clear()
      },
    }
  }
  const host = createKimiHost(new KimiServer(start, opts.idleMs), new KimiRecords(home, 100), '2.11.1-fake')
  return {
    host,
    records,
    seen,
    talk: (id) => talks.get(id),
    crash: () => {
      const was = on
      on = null
      heard.clear()
      for (const t of talks.values()) t.halt()
      talks.clear()
      was?.end('it ended with code 1')
    },
    up: () => on !== null,
  }
}
