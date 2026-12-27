import path from 'node:path'
import { createApp } from '../app.ts'
import { SessionStore } from '../host-sessions/store.ts'
import { GrokElsewhere } from './elsewhere.ts'
import { createFakeGrok } from './fake-grok.ts'
import { createFakeGrokWindows } from './fake-window.ts'
import type { GrokProcess } from './records.ts'
import { GrokSession } from './session.ts'

/** For the tests: one Grok with its folder and its tmux, and as many SparkMans in a row as somebody wants. */
export function createFakeHost(dir: string, opts: { signedOut?: boolean; idleMs?: number; allowBypass?: boolean } = {}) {
  const home = path.join(dir, 'home')
  const ends: (() => void)[] = []
  const first = createFakeGrok({ home, delayMs: 3, ...opts })
  const { records } = first
  const tmux = createFakeGrokWindows(records, { delayMs: 4, freshMs: 0, tickMs: 5, everyMs: 10, typeMs: 3 })
  ends.push(tmux.quit)
  const sparkman = (grok = createFakeGrok({ home, delayMs: 3, records: first.records, ...opts }), running: GrokProcess[] = []) => {
    const { host } = grok
    const windows = (host.windows = tmux.again())
    const store = new SessionStore({ dir, defaultCwd: dir, defaultMode: 'default', allowBypass: true, factory: (summary, events, hooks) => new GrokSession(summary, events, { ...hooks, host, arriveMs: 200, filesDir: path.join(dir, 'files', summary.id), ...(opts.idleMs ? { idleMs: opts.idleMs } : {}) }) })
    const ended: number[] = []
    const elsewhere = new GrokElsewhere({ store, records: host.records, windows, processes: () => [...running], tickMs: 5, end: (pid) => (ended.push(pid), running.splice(0)), alive: (pid) => running.some((p) => p.pid === pid) })
    windows.follow = (id) => elsewhere.follow(id)
    windows.looked = () => elsewhere.look()
    windows.before = () => store.list().flatMap((s) => (s.threadId ? [s.threadId] : []))
    const app = createApp({ store: new SessionStore({ dir: path.join(dir, 'claude'), defaultCwd: dir, factory: () => { throw new Error('not here') } }), grok: { store, models: host.models, plans: host.plans, windows, elsewhere }, allowedUsers: [], defaultCwd: dir, fake: true, allowBypass: opts.allowBypass ?? false })
    const env = { incoming: { socket: { remoteAddress: '127.0.0.1', remotePort: 1, remoteFamily: 'IPv4' } } }
    const call = async <T>(at: string, body?: object, method = body ? 'POST' : 'GET'): Promise<{ status: number; body: T }> => {
      const r = await app.request(`http://localhost/api/grok${at}`, body ? { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : { method }, env)
      return { status: r.status, body: (await r.json()) as T }
    }
    const quit = [windows.watch(15), () => store.closeAll()]
    const stop = () => quit.splice(0).forEach((fn) => fn())
    ends.push(stop)
    return { ...grok, host, store, windows, elsewhere, running, ended, call, get: async <T>(at: string) => (await call<T>(at)).body, stop }
  }
  return { records, tmux, sparkman, first, end: () => ends.splice(0).reverse().forEach((fn) => fn()) }
}

export * from '../host-sessions/fake-said.ts'
