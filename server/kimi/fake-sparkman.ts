import path from 'node:path'
import { expect, vi } from 'vitest'
import type { AgentEvent, PermissionDecisionBody } from '../../src/host-sessions/protocol.ts'
import { createApp } from '../app.ts'
import { SessionStore } from '../host-sessions/store.ts'
import { KimiElsewhere } from './elsewhere.ts'
import { createFakeKimi } from './fake-kimi.ts'
import { createFakeKimiWindows } from './fake-window.ts'
import type { KimiProcess } from './records.ts'
import { KimiSession } from './session.ts'

/** For the tests: one Kimi with its folder and its tmux, and as many SparkMans in a row as somebody wants. */
export function createFakeHost(dir: string, opts: { signedOut?: boolean; idleMs?: number; allowBypass?: boolean } = {}) {
  const home = path.join(dir, 'home')
  const ends: (() => void)[] = []
  const first = createFakeKimi({ home, delayMs: 3, ...opts })
  const { records } = first
  const tmux = createFakeKimiWindows(records, { delayMs: 4, freshMs: 0, tickMs: 5, everyMs: 10, typeMs: 3 })
  ends.push(tmux.quit)
  const sparkman = (kimi = createFakeKimi({ home, delayMs: 3, ...opts }), running: KimiProcess[] = []) => {
    const { host } = kimi
    const windows = (host.windows = tmux.again())
    const store = new SessionStore({ dir, defaultCwd: dir, defaultMode: 'manual', allowBypass: true, factory: (summary, events, hooks) => new KimiSession(summary, events, { ...hooks, host, pollMs: 5, arriveMs: 200, filesDir: path.join(dir, 'files', summary.id), ...(opts.idleMs ? { idleMs: opts.idleMs } : {}) }) })
    const ended: number[] = []
    const elsewhere = new KimiElsewhere({ store, records: host.records, windows, processes: () => [...running], tickMs: 5, end: (pid) => (ended.push(pid), running.splice(0)), alive: (pid) => running.some((p) => p.pid === pid) })
    windows.follow = (id) => elsewhere.follow(id)
    windows.looked = () => elsewhere.look()
    windows.before = () => store.list().flatMap((s) => (s.threadId ? [s.threadId] : []))
    const app = createApp({ store: new SessionStore({ dir: path.join(dir, 'claude'), defaultCwd: dir, factory: () => { throw new Error('not here') } }), kimi: { store, models: host.models, plans: host.plans, windows, elsewhere }, allowedUsers: [], defaultCwd: dir, fake: true, allowBypass: opts.allowBypass ?? false })
    const env = { incoming: { socket: { remoteAddress: '127.0.0.1', remotePort: 1, remoteFamily: 'IPv4' } } }
    const call = async <T>(at: string, body?: object, method = body ? 'POST' : 'GET'): Promise<{ status: number; body: T }> => {
      const r = await app.request(`http://localhost/api/kimi${at}`, body ? { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : { method }, env)
      return { status: r.status, body: (await r.json()) as T }
    }
    const quit = [windows.watch(15), () => store.closeAll(), () => host.server.close()]
    const stop = () => quit.splice(0).forEach((fn) => fn())
    ends.push(stop)
    return { ...kimi, host, store, windows, elsewhere, running, ended, call, get: async <T>(at: string) => (await call<T>(at)).body, stop }
  }
  return { records, tmux, sparkman, first, end: () => ends.splice(0).reverse().forEach((fn) => fn()) }
}

export const wait = <T>(fn: () => T | Promise<T>) => vi.waitFor(fn, { timeout: 4000, interval: 5 })
export const said = (s: KimiSession) => s.allEvents().map((e) => e.event)
export const kinds = (s: KimiSession) => said(s).map((e) => e.kind)
export const users = (s: KimiSession) => said(s).flatMap((e) => (e.kind === 'user' ? [e.text] : []))
export const answers = (s: KimiSession) => said(s).flatMap((e) => (e.kind === 'assistant_text' ? [e.text] : []))
export const notices = (s: KimiSession) => said(s).flatMap((e) => (e.kind === 'notice' ? [e.text] : []))
export const idle = (s: KimiSession) => wait(() => expect(s.summary.state).toBe('idle'))
export const turns = (s: KimiSession, n: number) =>
  wait(() => {
    expect(said(s).filter((e) => e.kind === 'turn_end')).toHaveLength(n)
    expect(s.summary.state).toBe('idle')
  })

type Asked = Extract<AgentEvent, { kind: 'permission_request' }>
export const ask = (s: KimiSession): Promise<Asked> =>
  wait(() => {
    const over = new Set(said(s).flatMap((e) => (e.kind === 'permission_resolved' ? [e.requestId] : [])))
    const one = said(s).find((e): e is Asked => e.kind === 'permission_request' && !over.has(e.requestId))
    if (!one) throw new Error('nothing is asked')
    return one
  })
export const answer = async (s: KimiSession, body: PermissionDecisionBody) => s.decide((await ask(s)).requestId, body)
