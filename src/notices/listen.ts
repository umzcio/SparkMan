import { pageOf } from '@/host-sessions/old-pages'
import { onScreen } from '@/host-sessions/on-screen'
import { noticesApi } from './api'
import { inFront } from './phone'
import type { Notice } from './protocol'

const NAME = 'sparkman-notices'
/** how long the other tabs have to say that somebody is looking at it */
const ANSWER_MS = 150
const RETRY_MS = 5000
/** a page that loads anew, or a tab that takes over, catches up on this much; whoever opens SparkMan later doesn't */
const CATCH_UP_MS = 60_000

/** The last one that any tab heard, and when that tab was last connected. */
function heard(): string | null {
  const [id, at] = (localStorage.getItem(`${NAME}.last`) ?? '').split(' ')
  return id && Date.now() - Number(at) < CATCH_UP_MS ? id : null
}

/** Whether this page shows what a notice leads to. */
export function shows(path: string): boolean {
  const to = new URL(path, window.location.origin)
  const session = to.searchParams.get('session')
  const wanted = pageOf(to.pathname)
  if (wanted !== window.location.pathname) return false
  const page = onScreen()
  return session === null || (page?.page === wanted && page.seen.includes(session))
}

const looking = (path: string) => inFront() && shows(path)

type Word = { ask: number; path: string } | { yes: number }

/** Every tab says when somebody looks at what a notice is about; returns how to ask the others. */
function askOthers(): { ask: (path: string) => Promise<boolean>; stop: () => void } {
  if (!('BroadcastChannel' in window)) return { ask: async (path) => looking(path), stop: () => undefined }
  const channel = new BroadcastChannel(NAME)
  const asked = new Map<number, () => void>()
  channel.onmessage = (m: MessageEvent<Word>) => {
    if ('yes' in m.data) asked.get(m.data.yes)?.()
    else if (looking(m.data.path)) channel.postMessage({ yes: m.data.ask } satisfies Word)
  }
  return {
    ask: (path) =>
      new Promise((resolve) => {
        if (looking(path)) return resolve(true)
        const n = Math.random()
        const done = (yes: boolean) => {
          asked.delete(n)
          resolve(yes)
        }
        asked.set(n, () => done(true))
        channel.postMessage({ ask: n, path } satisfies Word)
        setTimeout(() => done(false), ANSWER_MS)
      }),
    stop: () => channel.close(),
  }
}

/**
 * Hears what SparkMan tells: in one tab, however many are open. When somebody looks at it in one of them, the host gets to
 * know, and calls no phone. Otherwise it is shown as a notification of this browser; `open` is null where they come another
 * way.
 */
export function listen(open: ((path: string) => void) | null): () => void {
  // several tabs can't agree on one without locks, and too many listeners leave a browser no connection for the rest
  if (!open && !('locks' in navigator)) return () => undefined
  const others = askOthers()
  const shown = new Map<string, Notification>()
  const over = new AbortController()

  const show = async (n: Notice) => {
    // nobody has to know when that fails: then a phone rings
    if (n.about !== 'test' && (await others.ask(n.path))) return void noticesApi.seen(n.about).catch(() => undefined)
    if (!open || over.signal.aborted) return
    const it = new Notification(n.title, { body: n.body, tag: n.about, icon: '/icon-512.png', silent: n.quiet === true })
    it.onclick = () => {
      window.focus()
      open(n.path)
      it.close()
    }
    it.onclose = () => shown.get(n.about) === it && shown.delete(n.about)
    shown.set(n.about, it)
  }

  const follow = () =>
    new Promise<void>((resolve) => {
      let source: EventSource | null = null
      let retry: ReturnType<typeof setTimeout> | undefined
      let last = heard()
      const hear = (id = last) => {
        last = id
        if (last !== null) localStorage.setItem(`${NAME}.last`, `${last} ${Date.now()}`)
      }
      const connect = () => {
        const es = new EventSource(`/api/notices/stream${last === null ? '' : `?after=${last}`}`)
        source = es
        es.addEventListener('hello', (m) => hear(m.lastEventId))
        es.addEventListener('ping', () => hear())
        es.addEventListener('notice', (m) => {
          hear(m.lastEventId)
          void show(JSON.parse(m.data as string) as Notice).catch(() => undefined)
        })
        es.addEventListener('gone', (m) => shown.get((JSON.parse(m.data as string) as { about: string }).about)?.close())
        // it comes back by itself, unless the host said no: it may be restarting
        es.onerror = () => {
          if (es.readyState === EventSource.CLOSED && !over.signal.aborted) retry = setTimeout(connect, RETRY_MS)
        }
      }
      over.signal.addEventListener('abort', () => {
        clearTimeout(retry)
        source?.close()
        resolve()
      })
      if (!over.signal.aborted) connect()
    })

  // whoever has the lock listens; when that tab closes, another one gets it
  if ('locks' in navigator) void navigator.locks.request(NAME, { signal: over.signal }, follow).catch(() => undefined)
  else void follow()
  return () => {
    over.abort()
    others.stop()
  }
}
