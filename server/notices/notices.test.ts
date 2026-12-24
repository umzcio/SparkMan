// @vitest-environment node
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Incident } from '../../src/api/types.ts'
import type { Notice, NoticeSettings } from '../../src/notices/protocol.ts'
import { IncidentNotices } from './incidents.ts'
import { Notices, type NoticeEvent } from './notices.ts'
import { mountNotices } from './routes.ts'
import { NoticeStore } from './store.ts'

let dir: string
let now = 1_800_000_000_000
const file = () => path.join(dir, 'notices.json')
const make = () => {
  const notices = new Notices(new NoticeStore(file(), () => now))
  const heard: NoticeEvent[] = []
  notices.subscribe((e) => heard.push(e))
  return { notices, heard, told: () => heard.flatMap((e) => (e.type === 'notice' ? [e.notice] : [])) }
}
const answer = (session: string, body = 'Done.'): Omit<Notice, 'id' | 'at'> => ({ kind: 'answer', title: `${session} answered`, body, path: `/claude?session=${session}`, about: `session:${session}` })

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'notices-'))
  now = 1_800_000_000_000
})
afterEach(() => {
  vi.useRealTimers()
  rmSync(dir, { recursive: true, force: true })
})

describe('what is told', () => {
  it('goes to everybody who listens, and is kept for those who were away: the last one about each thing', () => {
    const { notices, told } = make()
    notices.tell(answer('a', 'One.'))
    now += 1000
    notices.tell(answer('b'))
    now += 1000
    notices.tell(answer('a', 'Two.'))
    expect(told().map((n) => n.body)).toEqual(['One.', 'Done.', 'Two.'])
    expect(notices.after(0).map((n) => n.body)).toEqual(['Done.', 'Two.'])
    expect(notices.after(told()[1].id).map((n) => n.body)).toEqual(['Two.'])
    // also after a restart, in a file only its owner reads
    expect(make().notices.after(0)).toHaveLength(2)
    expect(statSync(file()).mode & 0o777).toBe(0o600)
    now += 25 * 3_600_000
    expect(notices.after(0)).toEqual([])
  })

  it('gets a higher number each time, also within a millisecond', () => {
    const { notices, told } = make()
    for (const s of ['a', 'b', 'c']) notices.tell(answer(s))
    const ids = told().map((n) => n.id)
    expect(new Set(ids).size).toBe(3)
    expect([...ids].sort((a, b) => a - b)).toEqual(ids)
  })

  it('is only what somebody wants to hear, and nothing from a silent conversation', () => {
    const { notices, told } = make()
    notices.change({ answer: false })
    notices.tell(answer('a'))
    notices.change({ answer: true, muted: ['a', 'a'] })
    notices.tell(answer('a'))
    expect(told()).toEqual([])
    notices.tell(answer('b'))
    expect(told()).toHaveLength(1)
    expect(make().notices.settings).toMatchObject({ answer: true, warning: false, muted: ['a'] })
  })

  it('isn’t told again after a restart', () => {
    const { notices } = make()
    notices.tell(answer('a'), now - 1000)
    const again = make()
    again.notices.tell(answer('a'), now - 1000)
    expect(again.told()).toEqual([])
    now += 5000
    again.notices.tell(answer('a'), now - 1000)
    expect(again.told()).toHaveLength(1)
  })

  it('is taken back once it isn’t news any more', () => {
    const { notices, heard } = make()
    notices.forget('session:a')
    expect(heard).toEqual([])
    notices.tell(answer('a'))
    notices.forget('session:a')
    expect(heard.at(-1)).toEqual({ type: 'gone', about: 'session:a' })
    expect(notices.after(0)).toEqual([])
  })

  it('starts anew when its file can’t be read', () => {
    writeFileSync(file(), '{"settings": 3')
    const { notices, told } = make()
    expect(notices.settings.answer).toBe(true)
    notices.tell(answer('a'))
    expect(told()).toHaveLength(1)
    expect(JSON.parse(readFileSync(file(), 'utf8'))).toMatchObject({ recent: [{ about: 'session:a' }] })
  })
})

describe('incidents', () => {
  const inc = (n: number, severity: Incident['severity'] = 'critical'): Incident => ({ id: `inc-${n}`, title: `Fan ${n} stalled`, severity, status: 'ongoing', nodeId: null, ruleId: 'rule-fan-stall', startedAt: now, resolvedAt: null, timeline: [{ ts: now, text: '0 RPM at 40%' }] })

  it('that open together ring once', () => {
    vi.useFakeTimers()
    const { notices, told } = make()
    const incidents = new IncidentNotices(notices, { now: () => now })
    incidents.opened(inc(1))
    incidents.opened(inc(2))
    expect(told()).toEqual([])
    vi.advanceTimersByTime(2000)
    expect(told()).toMatchObject([{ kind: 'incident', title: '2 critical incidents', body: 'Fan 1 stalled, Fan 2 stalled', path: '/alerts', about: 'incident:inc-1' }])
    // a minute later: it is added without a sound
    now += 60_000
    incidents.opened(inc(3))
    vi.advanceTimersByTime(2000)
    expect(told().at(-1)).toMatchObject({ title: '3 critical incidents', about: 'incident:inc-1', quiet: true })
    // and much later it is another one
    now += 121_000
    incidents.opened(inc(4))
    vi.advanceTimersByTime(2000)
    expect(told().at(-1)).toMatchObject({ title: 'Fan 4 stalled', body: '0 RPM at 40%', path: '/alerts?incident=inc-4', about: 'incident:inc-4' })
    expect(told().at(-1)?.quiet).toBeUndefined()
  })

  it('that are warnings only ring when somebody wants them', () => {
    vi.useFakeTimers()
    const { notices, told } = make()
    const incidents = new IncidentNotices(notices, { now: () => now })
    incidents.opened(inc(1, 'warning'))
    vi.advanceTimersByTime(2000)
    expect(told()).toEqual([])
    notices.change({ warning: true, critical: false })
    incidents.opened(inc(2, 'warning'))
    incidents.opened(inc(3))
    vi.advanceTimersByTime(2000)
    expect(told()).toMatchObject([{ title: 'Fan 2 stalled' }])
  })
})

describe('the way to it', () => {
  const app = (notices: Notices) => {
    const a = new Hono()
    mountNotices(a, notices)
    return a
  }
  const put = (a: Hono, body: unknown) => a.request('/api/notices/settings', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  /** What a stream says until `done`. */
  async function read(res: Response, done: (text: string) => boolean): Promise<string> {
    const reader = res.body!.getReader()
    const decoder = new TextDecoder()
    let text = ''
    while (!done(text)) {
      const { value, done: over } = await reader.read()
      if (over) break
      text += decoder.decode(value, { stream: true })
    }
    await reader.cancel()
    return text
  }

  it('checks what somebody wants to change', async () => {
    const { notices } = make()
    const a = app(notices)
    expect((await (await put(a, { warning: true })).json()) as NoticeSettings).toMatchObject({ warning: true, answer: true })
    for (const wrong of [null, [], { answer: 'yes' }, { loud: true }, { muted: 'a' }, { muted: ['../x'] }, { muted: Array.from({ length: 201 }, (_, i) => `s${i}`) }]) expect((await put(a, wrong)).status).toBe(400)
    expect(notices.settings).toMatchObject({ warning: true, answer: true, muted: [] })
  })

  it('says what is new, and first what somebody missed', async () => {
    const { notices } = make()
    const a = app(notices)
    notices.tell(answer('old'))
    now += 1000
    notices.tell(answer('missed'))
    const [old, missed] = notices.after(0)
    // without a number: only from now on, and the number to come back with
    const fresh = await a.request('/api/notices/stream')
    setTimeout(() => notices.tell(answer('new')), 20)
    const text = await read(fresh, (t) => t.includes('new answered'))
    expect(text).toContain(`id: ${missed.id}`)
    expect(text).not.toContain('missed answered')
    const back = await read(await a.request('/api/notices/stream', { headers: { 'last-event-id': String(old.id) } }), (t) => t.includes('new answered'))
    expect(back).toContain('missed answered')
    expect(back).not.toContain('old answered')
    const gone = await a.request(`/api/notices/stream?after=${notices.last}`)
    setTimeout(() => notices.forget('session:new'), 20)
    expect(await read(gone, (t) => t.includes('event: gone'))).toContain('"about":"session:new"')
  })

  it('can be tried, whatever is switched off', async () => {
    const { notices, told } = make()
    notices.change({ answer: false, critical: false })
    await app(notices).request('/api/notices/test', { method: 'POST' })
    expect(told()).toMatchObject([{ about: 'test', path: '/settings?section=notifications' }])
    expect(notices.after(0)).toEqual([])
  })
})
