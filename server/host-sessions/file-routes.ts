import { Readable } from 'node:stream'
import path from 'node:path'
import type { Context, Env, Hono } from 'hono'
import type { EventEnvelope, FileView } from '../../src/host-sessions/protocol.ts'
import { pictureType } from './files.ts'
import { firstFile, kindOf, openReal, Talk, viewOf, type Found } from './open-files.ts'

const MOST_NAMES = 100
const LONGEST_NAME = 1000
const CLOSED = 'SparkMan doesn’t open this file: it is a place for keys or logins.'
const GONE = 'This file isn’t there any more.'

/**
 * A page of somebody's runs by itself: it can't reach SparkMan, and the only thing it gets from outside is fonts.
 * What it links to opens in a window of its own.
 */
const PAGE_POLICY = [
  'sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox',
  "default-src 'none'",
  "script-src 'unsafe-inline' 'unsafe-eval'",
  "style-src 'unsafe-inline' https://fonts.googleapis.com",
  'font-src data: https://fonts.gstatic.com',
  'img-src data: blob:',
  'media-src data: blob:',
  "base-uri 'none'",
  "form-action 'none'",
].join('; ')
const NOTHING = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox"

/** How a file is handed out to be looked at; nothing of what it says about itself counts. */
function shownAs(name: string): { type: string; policy?: string } {
  const kind = kindOf(name)
  if (kind === 'page') return { type: 'text/html; charset=utf-8', policy: PAGE_POLICY }
  // the browser's own reader doesn't start in a sandbox, and is one
  if (kind === 'pdf') return { type: 'application/pdf' }
  return { type: kind === 'picture' ? (pictureType(name) ?? 'image/svg+xml') : 'text/plain; charset=utf-8', policy: NOTHING }
}

interface Deps {
  /** what was said in a session or by one of its subagents, and the folder it works in; null when there is no such conversation */
  conversation: (id: string, agent?: string) => Promise<{ events: EventEnvelope[]; cwd: string } | null>
  /** the folder with what came with a session's messages */
  filesDir: (id: string) => string
  /** folders and files of SparkMan itself */
  own: readonly string[]
}

/** Files that came up in a conversation, to look at and to download. They are asked for by the name they were called there. */
export function mountFiles<E extends Env>(app: Hono<E>, base: string, { conversation, filesDir, own }: Deps): void {
  const talks = new Map<string, Talk>()
  const talkOf = async (id: string, agent?: string) => {
    const said = await conversation(id, agent)
    if (!said) return null
    const key = `${id}/${agent ?? ''}`
    let talk = talks.get(key)
    // rewritten from the start
    if (!talk || talk.upTo > (said.events.at(-1)?.seq ?? -1)) talk = new Talk()
    talks.delete(key)
    talks.set(key, talk.read(said.events))
    if (talks.size > 8) talks.delete(talks.keys().next().value!)
    return { talk, cwd: said.cwd }
  }
  const locate = async ({ talk, cwd }: { talk: Talk; cwd: string }, name: string): Promise<Found> =>
    name.length <= LONGEST_NAME && !name.includes('\0') && talk.mentions(name) ? firstFile(talk.meanings(name, cwd), own) : null

  /** The file a request is about, or the answer that it can't have it. */
  const asked = async (c: Context): Promise<Response | { path: string; real: string }> => {
    const { id = '' } = c.req.param()
    const { name, attached, agent } = c.req.query()
    if (!name === !attached) return c.json({ error: 'name or attached is required' }, 400)
    const said = await talkOf(id, agent)
    if (!said) return c.json({ error: 'No such conversation on this host' }, 404)
    if (attached) {
      const file = path.join(filesDir(id), attached)
      const found = attached === path.basename(attached) && !attached.startsWith('.') ? await firstFile([file], null) : null
      return found && 'path' in found ? found : c.json({ error: GONE }, 404)
    }
    const found = await locate(said, name)
    if (!found) return c.json({ error: GONE }, 404)
    return 'closed' in found ? c.json({ error: CLOSED }, 403) : found
  }
  const attempt = async (c: Context, fn: (found: { path: string; real: string }) => Promise<Response>) => {
    const found = await asked(c)
    if (found instanceof Response) return found
    try {
      return await fn(found)
    } catch (err) {
      const { code } = err as NodeJS.ErrnoException
      if (code === 'ENOENT') return c.json({ error: GONE }, 404)
      return c.json({ error: code === 'EACCES' || code === 'EPERM' ? 'SparkMan isn’t allowed to read this file.' : 'This file can’t be read right now.' }, 500)
    }
  }

  // which of these names are files, and where
  app.post(`${base}/sessions/:id/files/find`, async (c) => {
    const body = (await c.req.json().catch(() => null)) as { names?: unknown; agent?: unknown } | null
    const names = body?.names
    if (!Array.isArray(names) || names.length > MOST_NAMES || !names.every((n) => typeof n === 'string')) return c.json({ error: `names must be a list of ${MOST_NAMES} at most` }, 400)
    if (body?.agent !== undefined && typeof body.agent !== 'string') return c.json({ error: 'agent must be a name' }, 400)
    const said = await talkOf(c.req.param('id'), body?.agent)
    if (!said) return c.json({ error: 'No such conversation on this host' }, 404)
    const found = await Promise.all(names.map(async (name: string) => [name, await locate(said, name)] as const))
    return c.json<Record<string, string>>(Object.fromEntries(found.flatMap(([name, f]) => (f && 'path' in f ? [[name, f.path]] : []))))
  })

  app.get(`${base}/sessions/:id/file`, (c) => attempt(c, async (found) => c.json<FileView>(await viewOf(found))))

  app.get(`${base}/sessions/:id/file/raw`, (c) =>
    attempt(c, async (found) => {
      const { file, size } = await openReal(found.real)
      const name = path.basename(found.path)
      const { type, policy } = c.req.query('download') ? { type: 'application/octet-stream', policy: NOTHING } : shownAs(name)
      if (size === 0) await file.close()
      // what is written to it from now on isn't part of it
      const body = size === 0 ? new Uint8Array() : (Readable.toWeb(file.createReadStream({ start: 0, end: size - 1 })) as ReadableStream<Uint8Array>)
      return c.body(body, 200, {
        'content-type': type,
        'content-length': String(size),
        'content-disposition': `${c.req.query('download') ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(name.replace(/\p{Surrogate}/gu, '_'))}`,
        'x-content-type-options': 'nosniff',
        'referrer-policy': 'no-referrer',
        ...(policy ? { 'content-security-policy': policy } : {}),
        'cache-control': 'private, no-store',
      })
    }),
  )
}
