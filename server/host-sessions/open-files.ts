import { constants } from 'node:fs'
import { open, realpath, stat, type FileHandle } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { pathsIn } from '../../src/host-sessions/file-names.ts'
import type { AgentEvent, EventEnvelope, FileView } from '../../src/host-sessions/protocol.ts'
import { pictureType } from './files.ts'

/** Files of this host that came up in a conversation: which one a name means, whether it may be shown, and what is shown of it. */

/** Where keys and logins are kept. */
const CLOSED_PLACES = [
  /^\/(?:proc|sys|dev)\//,
  /\/\.(?:ssh|gnupg|aws|azure|kube|docker|password-store|pki|secrets?)\//i,
  /\/\.config\/(?:gh|gcloud|rclone|op)\//i,
  /\/(?:secrets|keyrings|sparkman\/keys)\//i,
  /^\/etc\/(?:g?shadow|ssh\/ssh_host_|ssl\/private\/|wireguard\/|NetworkManager\/system-connections\/)/,
  /^\/var\/lib\/(?:tailscale|NetworkManager)\//,
]
/** And what they are called wherever they are. */
const CLOSED_NAMES = [
  /^\.env(?!\.(?:example|sample|template)$)(?:rc|[._-].*)?$|\.env$/i,
  /^[._](?:netrc|npmrc|pypirc|pgpass|htpasswd|my\.cnf|git-credentials|credentials(?:\.json)?|claude\.json|vault-token|s3cfg|boto|smbcredentials)$/i,
  /^id_(?:rsa|dsa|ecdsa|ed25519)(?:_sk)?$/i,
  /\.(?:pem|key|p12|pfx|jks|keystore|kdbx|ppk)$/i,
  /^(?:auth|credentials?|secrets?|(?:stored_)?tokens?|passwords?)(?:\.(?:json|ya?ml|toml|ini|txt|conf))?$/i,
  /(?:^|[-_.])api[-_]?keys?$/i,
  /^\..*_history$/,
]
/** what a copy of a file is called */
const COPY = /(?:\.(?:bak|old|orig|save)[\w.-]*|~|-)$/i

/** Whether a file is never shown. `own`: folders and files of SparkMan itself, where only Markdown is for reading. */
export function isClosed(file: string, own: readonly string[] = []): boolean {
  // what macOS calls /etc
  const at = file.replace(/^\/private(?=\/)/, '')
  const name = path.basename(at)
  if (CLOSED_PLACES.some((p) => p.test(at))) return true
  if ([name, name.replace(COPY, '')].some((n) => CLOSED_NAMES.some((c) => c.test(n)))) return true
  return !/\.md$/i.test(name) && own.some((o) => file === o || file.startsWith(`${o}/`))
}

/** What is asked of a disk at the same time, and for how long: one that hangs may hold up these, but never all of the server's file work. */
const AT_ONCE = 2
const PATIENCE_MS = 3000
let free = AT_ONCE
const line: Array<() => void> = []

/** The answer of the disk, or null when there is none in time. */
async function ask<T>(question: () => Promise<T>): Promise<T | null> {
  let late = (): void => undefined
  const tooLate = new Promise<null>((resolve) => {
    const timer = setTimeout(() => resolve(null), PATIENCE_MS)
    late = () => clearTimeout(timer)
  })
  const turn = async (): Promise<T | null> => {
    if (free === 0) {
      let go = (): void => undefined
      const mine = new Promise<true>((resolve) => line.push((go = () => resolve(true))))
      if ((await Promise.race([mine, tooLate])) === null) {
        const at = line.indexOf(go)
        if (at >= 0) line.splice(at, 1)
        // it came just now: pass it on
        else end()
        return null
      }
    } else free--
    return Promise.race([question().catch(() => null).finally(end), tooLate])
  }
  return turn().finally(late)
}

/** The next one in line, or room for one more. */
function end(): void {
  const next = line.shift()
  if (next) next()
  else free++
}

/** What an agent writes into files isn't something it says. */
const CONTENTS = new Set(['content', 'old_string', 'new_string', 'new_source', 'edits', 'diff'])

function* stringsIn(value: unknown): Generator<string> {
  if (typeof value === 'string') yield value
  else if (Array.isArray(value)) for (const v of value) yield* stringsIn(v)
  else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) if (!CONTENTS.has(k)) yield* stringsIn(v)
}

function* saidIn(event: AgentEvent): Generator<string> {
  if (event.kind === 'user' || event.kind === 'assistant_text') yield event.text
  if (event.kind === 'tool_use') yield* stringsIn(event.input)
}

const CD = /(?:^|[\s;&|(])cd\s+["']?(\/[^\s;&|)"']+)/g

const part = /[\w/-]/
/** Whether a text has this name in it, and not only as part of a longer one. */
export function names(text: string, name: string): boolean {
  for (let at = text.indexOf(name); at >= 0; at = text.indexOf(name, at + 1)) {
    const [before, after, next] = [text[at - 1], text[at + name.length], text[at + name.length + 1]]
    if (before !== undefined && (/[\w.~-]/.test(before) || (before === '/' && name[0] !== '/'))) continue
    if (after !== undefined && (part.test(after) || (after === '.' && next !== undefined && /\w/.test(next)))) continue
    return true
  }
  return false
}

/** What a conversation says about files. It is read once, and then only what is new in it. */
export class Talk {
  private seq = -1
  private readonly texts: string[] = []
  /** whole paths, the latest last */
  private readonly paths = new Set<string>()
  /** folders the agent went to, the latest last */
  private readonly folders = new Set<string>()

  read(events: EventEnvelope[]): this {
    const latest = (set: Set<string>, value: string) => {
      set.delete(value)
      set.add(value)
    }
    for (const { seq, event } of events) {
      if (seq <= this.seq) continue
      this.seq = seq
      for (const text of saidIn(event)) {
        this.texts.push(text)
        for (const p of pathsIn(text)) latest(this.paths, p)
        for (const [, folder] of text.matchAll(CD)) latest(this.folders, folder.replace(/\/+$/, '') || '/')
      }
    }
    return this
  }

  get upTo(): number {
    return this.seq
  }

  mentions(name: string): boolean {
    const written = encodeURI(name.replace(/\p{Surrogate}/gu, '_'))
    return this.texts.some((_, i, all) => {
      const text = all[all.length - 1 - i]
      return names(text, name) || (written !== name && names(text, written))
    })
  }

  /** The files a name can mean, the likeliest first: agents say a short name for one they used, or for one in the folder they work in. */
  meanings(name: string, cwd: string): string[] {
    if (name.startsWith('~/')) return [path.join(os.homedir(), name.slice(2))]
    if (path.isAbsolute(name)) return [path.normalize(name)]
    const short = path.normalize(name)
    const used = short.startsWith('..') ? [] : [...this.paths].reverse().filter((p) => p.endsWith(`/${short}`)).slice(0, 10)
    const inside = [...[...this.folders].reverse().slice(0, 10), cwd].map((folder) => path.join(folder, short))
    return [...new Set([...used, ...inside])]
  }
}

export type Found = { path: string; real: string } | { closed: true } | null

/** The first of these that is a file. `own: null` for what somebody attached here: that is theirs, whatever it is called. */
export async function firstFile(candidates: string[], own: readonly string[] | null): Promise<Found> {
  let closed = false
  const mayNot = (file: string) => own !== null && isClosed(file, own)
  for (const file of candidates) {
    if (mayNot(file)) {
      closed = true
      continue
    }
    const real = await ask(async () => ((await stat(file)).isFile() ? await realpath(file) : null))
    if (!real) continue
    // a link can lead anywhere
    if (!mayNot(real)) return { path: file, real }
    closed = true
  }
  return closed ? { closed: true } : null
}

/** What is shown of a long text; the rest is a download away. */
const MOST_SHOWN = 1_000_000
const LOOKED_AT = 8192

/** Only a file: never something that waits for a writer, and never what somebody put in its place meanwhile. */
export async function openReal(real: string): Promise<{ file: FileHandle; size: number; modified: number }> {
  const file = await open(real, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  const { size, mtimeMs, ...s } = await file.stat()
  if ((s.mode & constants.S_IFMT) === constants.S_IFREG) return { file, size, modified: Math.round(mtimeMs) }
  await file.close()
  throw new Error('Not a file')
}

export function kindOf(name: string): Exclude<FileView['kind'], 'other'> {
  if (pictureType(name) || /\.svg$/i.test(name)) return 'picture'
  if (/\.(?:md|markdown|mdx)$/i.test(name)) return 'markdown'
  if (/\.html?$/i.test(name)) return 'page'
  return /\.pdf$/i.test(name) ? 'pdf' : 'text'
}

/** What the page shows of a file. */
export async function viewOf(found: { path: string; real: string }): Promise<FileView> {
  const { file, size, modified } = await openReal(found.real)
  try {
    const name = path.basename(found.path)
    const view: FileView = { path: found.path, name, size, modified, kind: kindOf(name) }
    if (view.kind === 'picture' || view.kind === 'pdf') return view
    const { buffer, bytesRead } = await file.read(Buffer.alloc(Math.min(size, MOST_SHOWN)), 0, Math.min(size, MOST_SHOWN), 0)
    let read = buffer.subarray(0, bytesRead)
    // text has none of these
    if (read.subarray(0, LOOKED_AT).includes(0)) return { ...view, kind: 'other' }
    const cut = size > MOST_SHOWN
    if (cut) read = read.subarray(0, read.lastIndexOf(10) + 1 || read.length)
    return { ...view, text: new TextDecoder().decode(read), ...(cut ? { cut } : {}) }
  } finally {
    await file.close()
  }
}
