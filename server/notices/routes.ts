import type { Hono } from 'hono'
import { streamSSE } from 'hono/streaming'
import type { NoticeSettings } from '../../src/notices/protocol.ts'
import type { NoticeEvent, Notices } from './notices.ts'
import { settingsError } from './store.ts'

const HEARTBEAT_MS = 15_000

/** What the Mac app and the pages listen to, and what somebody wants to be told. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function mountNotices(app: Hono<any>, notices: Notices): void {
  app.get('/api/notices/settings', (c) => c.json<NoticeSettings>(notices.settings))
  app.put('/api/notices/settings', async (c) => {
    const body: unknown = await c.req.json().catch(() => null)
    const wrong = settingsError(body)
    if (wrong) return c.json({ error: wrong }, 400)
    return c.json<NoticeSettings>(notices.change(body as Partial<NoticeSettings>))
  })
  app.post('/api/notices/test', (c) => {
    notices.test()
    return c.json({ ok: true })
  })

  // `after`: the last one a listener has, for those it missed while it was away. Without it, only what comes from now on
  app.get('/api/notices/stream', (c) =>
    streamSSE(c, async (stream) => {
      const after = Number(c.req.header('last-event-id') ?? c.req.query('after') ?? NaN)
      const queue: NoticeEvent[] = Number.isFinite(after) ? notices.after(after).map((notice) => ({ type: 'notice', notice })) : []
      let wake: (() => void) | null = null
      const off = notices.subscribe((e) => {
        queue.push(e)
        wake?.()
      })
      stream.onAbort(() => {
        off()
        wake?.()
      })
      try {
        // the number to come back with
        await stream.writeSSE({ event: 'hello', id: String(Number.isFinite(after) ? after : notices.last), data: '{}' })
        while (!stream.aborted) {
          while (queue.length && !stream.aborted) {
            const e = queue.shift()!
            await stream.writeSSE(e.type === 'notice' ? { event: 'notice', id: String(e.notice.id), data: JSON.stringify(e.notice) } : { event: 'gone', data: JSON.stringify({ about: e.about }) })
          }
          if (stream.aborted) break
          const woke = await new Promise<boolean>((resolve) => {
            const timer = setTimeout(() => resolve(false), HEARTBEAT_MS)
            wake = () => {
              clearTimeout(timer)
              resolve(true)
            }
            if (queue.length) wake()
          })
          wake = null
          if (!woke && !stream.aborted) await stream.writeSSE({ event: 'ping', data: '' })
        }
      } finally {
        off()
      }
    }),
  )
}
