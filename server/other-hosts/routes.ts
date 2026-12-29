import { PassThrough, Readable } from 'node:stream'
import type { ReadableStream as NodeStream } from 'node:stream/web'
import type { Context, Hono } from 'hono'
import type { OtherHost, UpdateAnswer } from '../../src/host-sessions/protocol.ts'
import type { OtherHosts } from './hosts.ts'

/** what a page may ask another machine for: its agents, their versions, and folders for them */
const OPEN = /^\/(?:(?:claude|codex|omp|antigravity|kimi|grok)\/|folders(?:\/there)?$|host\/agents(?:\/updates|\/\w+\/update)?$)/
/** what goes along with an answer; cookies and the rest don't */
const ALONG = ['content-type', 'content-length', 'content-disposition', 'cache-control', 'referrer-policy', 'content-security-policy']
const NOTHING = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox"
/** a browser gives up on a stream for good when it gets an error: one that starts anew, such as after an update, has so long to come back */
const STREAM_WAITS_MS = 20_000
/** these can't do anything on a page of SparkMan */
const PLAIN = /^(?:application\/json|text\/event-stream|text\/plain|application\/pdf|application\/octet-stream|image\/(?:png|jpeg|gif|webp))(?:;|$)/

/** The headers for an answer from another machine: a file from there never gets to be a page of SparkMan. */
export function passedHeaders(from: Record<string, string | string[] | undefined>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const name of ALONG) if (typeof from[name] === 'string') out[name] = from[name]
  const type = (out['content-type'] ??= 'application/octet-stream').toLowerCase()
  const policy = out['content-security-policy']
  if (!PLAIN.test(type) && !policy?.split(';').some((p) => /^\s*sandbox(?!.*allow-same-origin)(\s|$)/.test(p))) out['content-security-policy'] = NOTHING
  out['x-content-type-options'] = 'nosniff'
  return out
}

/** `/api/hosts`, and the session API of each of them under `/api/hosts/<id>`. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function mountOtherHosts(app: Hono<any>, hosts: OtherHosts): void {
  app.get('/api/hosts', (c) => c.json<OtherHost[]>(hosts.list()))
  app.post('/api/hosts/:host/update', async (c) => {
    const { force } = (await c.req.json().catch(() => ({}))) as { force?: unknown }
    const said = await hosts.update(c.req.param('host'), force === true)
    return 'error' in said ? c.json({ error: said.error }, said.status) : c.json<UpdateAnswer>(said)
  })
  app.all('/api/hosts/:host/*', (c: Context) => {
    const id = c.req.param('host') ?? ''
    const link = hosts.link(id)
    const url = new URL(c.req.url)
    const rest = url.pathname.slice(`/api/hosts/${id}`.length)
    if (!link || !OPEN.test(rest) || !['GET', 'POST'].includes(c.req.method)) return c.json({ error: 'Not found' }, 404)
    const name = hosts.list().find((h) => h.id === id)!.name
    const stream = c.req.method === 'GET' && rest.endsWith('/stream')
    const { signal, body } = c.req.raw
    const away = () => c.json({ error: `${name} can’t be reached right now.` }, 502)
    const until = Date.now() + (stream ? STREAM_WAITS_MS : 0)
    return new Promise<Response>((resolve) => {
      const ask = () => {
        const length = c.req.header('content-length')
        const back = c.req.header('last-event-id')
        const req = link.request(c.req.method, `/api${rest}${url.search}`, {
          ...(c.req.method === 'POST' ? { 'content-type': 'application/json', ...(length ? { 'content-length': length } : {}) } : {}),
          ...(back ? { 'last-event-id': back } : {}),
        })
        const gone = () => req.destroy()
        signal.addEventListener('abort', gone, { once: true })
        req.on('close', () => signal.removeEventListener('abort', gone))
        req.on('error', () => (signal.aborted || Date.now() >= until ? resolve(away()) : setTimeout(ask, 1000)))
        req.on('response', (res) => {
          // a stream that breaks off just ends, and the browser comes back for the rest; a file must not look complete
          const said = stream ? new PassThrough() : res
          if (stream) res.on('error', () => (said as PassThrough).end()).pipe(said as PassThrough)
          said.on('close', gone)
          resolve(new Response(Readable.toWeb(said) as unknown as ReadableStream<Uint8Array>, { status: res.statusCode ?? 502, headers: passedHeaders(res.headers) }))
        })
        if (c.req.method === 'POST' && body) Readable.fromWeb(body as unknown as NodeStream).on('error', gone).pipe(req)
        else req.end()
      }
      ask()
    })
  })
}
