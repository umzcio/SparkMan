import { createCipheriv, createECDH, createHash, createPrivateKey, createPublicKey, generateKeyPairSync, hkdfSync, randomBytes, sign, type ECDH, type JsonWebKey, type KeyObject } from 'node:crypto'
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { Notice, PushTo } from '../../src/notices/protocol.ts'
import type { NoticeEvent, Notices } from './notices.ts'

/** somebody who is looking at it, or answers at once, doesn't need their phone to ring */
const WAIT_MS = 5000
/** when the service can't be reached: how long until it is tried again */
const AGAIN_MS = [15_000, 120_000]
/** how long the service keeps it for a phone that is off */
const KEEP_S = 24 * 3600
const TOKEN_S = 12 * 3600
const MOST = 20
/** the services that call phones and browsers: whoever may use the page can't have the host call anything else */
const SERVICES = ['push.apple.com', 'fcm.googleapis.com', 'push.services.mozilla.com']

type Send = (url: string, headers: Record<string, string>, body: Buffer) => Promise<{ status: number; reason: string }>

interface Saved {
  key: JsonWebKey
  phones: PushTo[]
}

const from64 = (s: string) => Buffer.from(s, 'base64url')
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

const post: Send = async (url, headers, body) => {
  const res = await fetch(url, { method: 'POST', headers, body: new Uint8Array(body), redirect: 'error', signal: AbortSignal.timeout(15_000) })
  return { status: res.status, reason: res.ok ? '' : (await res.text().catch(() => '')).slice(0, 200) }
}

/** What is wrong with the address of a phone; null when nothing is. */
export function pushError(body: unknown): string | null {
  if (!isObject(body) || typeof body.endpoint !== 'string' || body.endpoint.length > 1000 || !isObject(body.keys)) return 'That is not a push subscription'
  const url = URL.parse(body.endpoint)
  if (url?.protocol !== 'https:' || url.port || url.username || !SERVICES.some((s) => url.hostname === s || url.hostname.endsWith(`.${s}`))) return 'SparkMan doesn’t know this push service'
  const { p256dh, auth } = body.keys
  if (typeof p256dh !== 'string' || typeof auth !== 'string' || from64(auth).length !== 16) return 'The keys of the subscription can’t be used'
  try {
    // fails unless it is a point on the curve
    const own = createECDH('prime256v1')
    own.generateKeys()
    own.computeSecret(from64(p256dh))
    return null
  } catch {
    return 'The keys of the subscription can’t be used'
  }
}

/** Encrypts a message so that only that phone can read it, not the service it goes through (RFC 8291). */
export function encrypt(text: string, keys: PushTo['keys'], fixed: { as?: ECDH; salt?: Buffer } = {}): Buffer {
  const as = fixed.as ?? createECDH('prime256v1')
  if (!fixed.as) as.generateKeys()
  const salt = fixed.salt ?? randomBytes(16)
  const [ours, theirs] = [as.getPublicKey(), from64(keys.p256dh)]
  const secret = Buffer.from(hkdfSync('sha256', as.computeSecret(theirs), from64(keys.auth), Buffer.concat([Buffer.from('WebPush: info\0'), theirs, ours]), 32))
  const derive = (what: string, length: number) => Buffer.from(hkdfSync('sha256', secret, salt, Buffer.from(`Content-Encoding: ${what}\0`), length))
  const cipher = createCipheriv('aes-128-gcm', derive('aes128gcm', 16), derive('nonce', 12))
  // 2 ends the last record, and this is the only one
  const sealed = Buffer.concat([cipher.update(text), cipher.update(Buffer.from([2])), cipher.final(), cipher.getAuthTag()])
  const size = Buffer.alloc(4)
  size.writeUInt32BE(4096)
  return Buffer.concat([salt, size, Buffer.from([ours.length]), ours, sealed])
}

/** Calls the phones: they stop a page in the background, so they get what is told through the push service of whoever made them. */
export class Push {
  private readonly file: string
  private readonly send: Send
  private readonly waitMs: number
  private readonly saved: Saved
  private readonly secret: KeyObject
  private readonly waiting = new Map<string, ReturnType<typeof setTimeout>>()
  /** What a phone has to know to accept calls from here, and from nobody else. */
  readonly key: string

  constructor(file: string, notices: Notices, opts: { send?: Send; waitMs?: number } = {}) {
    this.file = file
    this.send = opts.send ?? post
    this.waitMs = opts.waitMs ?? WAIT_MS
    const kept = this.read()
    this.saved = kept ?? { key: generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ format: 'jwk' }), phones: [] }
    this.secret = createPrivateKey({ key: this.saved.key, format: 'jwk' })
    const { x, y } = createPublicKey(this.secret).export({ format: 'jwk' })
    this.key = Buffer.concat([Buffer.from([4]), from64(x!), from64(y!)]).toString('base64url')
    if (!kept) this.write()
    notices.subscribe((e) => this.hear(e))
  }

  add({ endpoint, keys: { p256dh, auth } }: PushTo): void {
    this.saved.phones = [...this.saved.phones.filter((p) => p.endpoint !== endpoint), { endpoint, keys: { p256dh, auth } }].slice(-MOST)
    this.write()
  }

  remove(endpoint: string): void {
    const left = this.saved.phones.filter((p) => p.endpoint !== endpoint)
    if (left.length === this.saved.phones.length) return
    this.saved.phones = left
    this.write()
  }

  /** Somebody has read it, on whatever screen. */
  seen(about: string): void {
    clearTimeout(this.waiting.get(about))
    this.waiting.delete(about)
  }

  private hear(e: NoticeEvent): void {
    if (e.type === 'gone') return this.seen(e.about)
    const { about } = e.notice
    this.seen(about)
    if (this.saved.phones.length === 0) return
    const timer = setTimeout(
      () => {
        this.waiting.delete(about)
        for (const phone of this.saved.phones) void this.call(phone, e.notice)
      },
      about === 'test' ? 0 : this.waitMs,
    )
    timer.unref()
    // a test is told and taken back at once
    if (about !== 'test') this.waiting.set(about, timer)
  }

  private async call(phone: PushTo, { title, body, path: to, about, quiet }: Notice): Promise<void> {
    const { origin, hostname } = new URL(phone.endpoint)
    const text = JSON.stringify({ title, body, path: to, about, ...(quiet ? { quiet } : {}) })
    for (const again of [...AGAIN_MS, null]) {
      let wrong: string
      try {
        const { status, reason } = await this.send(phone.endpoint, {
          authorization: `vapid t=${this.token(origin)}, k=${this.key}`,
          'content-encoding': 'aes128gcm',
          'content-type': 'application/octet-stream',
          ttl: String(KEEP_S),
          urgency: quiet ? 'normal' : 'high',
          // of two about the same thing, a phone that was off only gets the later one
          topic: createHash('sha256').update(about).digest('base64url').slice(0, 32),
        }, encrypt(text, phone.keys))
        if (status < 300) return
        // notifications were switched off there, or SparkMan was removed
        if (status === 404 || status === 410) return this.remove(phone.endpoint)
        wrong = `${status} ${reason}`.trim()
        if (status < 500 && status !== 429) return console.warn(`[push] ${hostname} said no: ${wrong}`)
      } catch (err) {
        wrong = err instanceof Error ? err.message : String(err)
      }
      if (again === null) return console.warn(`[push] ${hostname} can’t be reached: ${wrong}`)
      await new Promise((resolve) => setTimeout(resolve, again).unref())
    }
  }

  /** Says to the service who is calling (RFC 8292). */
  private token(aud: string): string {
    const part = (v: object) => Buffer.from(JSON.stringify(v)).toString('base64url')
    // Apple wants somebody to write to; it isn't told whose SparkMan this is
    const said = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({ aud, exp: Math.floor(Date.now() / 1000) + TOKEN_S, sub: 'mailto:sparkman@example.com' })}`
    return `${said}.${sign('sha256', Buffer.from(said), { key: this.secret, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`
  }

  private read(): Saved | null {
    try {
      const { key, phones } = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<Saved>
      createPrivateKey({ key: key!, format: 'jwk' })
      return { key: key!, phones: Array.isArray(phones) ? phones.filter((p) => pushError(p) === null) : [] }
    } catch {
      // none yet, or one that can't be read: the phones sign up again the next time SparkMan is opened there
      return null
    }
  }

  private write(): void {
    mkdirSync(path.dirname(this.file), { recursive: true })
    const next = `${this.file}.next`
    writeFileSync(next, `${JSON.stringify(this.saved, null, 2)}\n`, { mode: 0o600 })
    chmodSync(next, 0o600)
    renameSync(next, this.file)
  }
}
