import { spawn } from 'node:child_process'
import type { KapFrame } from './types.ts'

/** A server of Kimi's, for as long as it runs. */
export interface KimiTransport {
  /** the answer's `data`; throws a KimiError when it says no */
  request: <T>(method: string, path: string, body?: unknown) => Promise<T>
  send: (frame: Record<string, unknown>) => void
  close: () => void
}

export interface TransportEvents {
  frame: (f: Record<string, unknown>) => void
  end: (reason: string) => void
}

export type StartKimi = (on: TransportEvents) => Promise<KimiTransport>

export class KimiError extends Error {
  readonly code: number
  constructor(code: number, message: string) {
    super(message)
    this.name = 'KimiError'
    this.code = code
  }
}

const UP_MS = 20_000
const ASK_MS = 60_000
/** it asks for a sign of life every 10 seconds; without one for this long the connection is dead */
const QUIET_MS = 25_000

interface Ready {
  origin: string
  ws_url: string
  token: string
}

/** Kimi's server prints where it is and a key that only this process knows: nobody else on the host can use it. */
export const spawnKimi =
  (bin: string, cwd: string, env: NodeJS.ProcessEnv): StartKimi =>
  async (on) => {
    const child = spawn(bin, ['web', '--port', '0', '--json'], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
    let said = ''
    child.stderr.on('data', (d: Buffer) => (said = `${said}${d.toString()}`.slice(-2000)))
    const stop = () => void child.kill('SIGTERM')
    const at = await new Promise<Ready>((resolve, reject) => {
      const late = setTimeout(() => fail(new Error('Kimi didn’t start in time.')), UP_MS)
      const fail = (err: Error) => {
        clearTimeout(late)
        stop()
        reject(err)
      }
      let out = ''
      child.stdout.on('data', (d: Buffer) => {
        out += d.toString()
        const end = out.indexOf('\n')
        if (end < 0) return
        clearTimeout(late)
        try {
          resolve(JSON.parse(out.slice(0, end)) as Ready)
        } catch {
          fail(new Error('Kimi started with something SparkMan doesn’t understand.'))
        }
      })
      child.once('error', fail)
      child.once('exit', (code) => fail(new Error(said.trim().split('\n').at(-1) || `Kimi ended with code ${code}.`)))
    })

    const headers = { authorization: `Bearer ${at.token}` }
    // Node's own WebSocket takes headers, which the browser's type doesn't know
    const socket = new (WebSocket as unknown as new (url: string, opts: { headers: Record<string, string> }) => WebSocket)(at.ws_url, { headers })
    let over = false
    let quiet: NodeJS.Timeout | undefined
    const end = (reason: string) => {
      if (over) return
      over = true
      clearTimeout(quiet)
      socket.close()
      stop()
      on.end(reason)
    }
    const alive = () => {
      clearTimeout(quiet)
      quiet = setTimeout(() => end('it stopped answering'), QUIET_MS)
      quiet.unref()
    }
    child.once('exit', (code, signal) => end(signal ? `it was ended (${signal})` : `it ended with code ${code}`))
    await new Promise<void>((resolve, reject) => {
      socket.onopen = () => resolve()
      socket.onerror = () => {
        reject(new Error('Kimi’s server didn’t take the connection.'))
        end('the connection failed')
      }
    })
    alive()
    socket.onclose = () => end('the connection was closed')
    socket.onmessage = (e) => {
      alive()
      const f = JSON.parse(String(e.data)) as Record<string, unknown>
      if (f.type === 'ping') socket.send('{"type":"pong"}')
      else on.frame(f)
    }
    return {
      request: async <T>(method: string, path: string, body?: unknown): Promise<T> => {
        const res = await fetch(`${at.origin}/api/v1${path}`, { method, headers: { ...headers, ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(ASK_MS) })
        const a = (await res.json().catch(() => ({ code: res.status, msg: `HTTP ${res.status}` }))) as { code: number; msg: string; data: T }
        if (a.code !== 0) throw new KimiError(a.code, a.msg)
        return a.data
      },
      send: (f) => over || socket.send(JSON.stringify(f)),
      close: () => {
        over = true
        clearTimeout(quiet)
        socket.close()
        stop()
      },
    }
  }

export interface Follower {
  frame: (f: KapFrame) => void
  /** the server is gone, and what it was at with it */
  end: (reason: string) => void
}

/** it takes about 460 MB, and is there again in a second or two */
const IDLE_MS = 2 * 60_000

/** The one server that all Kimi sessions here share: started when somebody needs it, and ended when nobody has for a while. */
export class KimiServer {
  private readonly start: StartKimi
  private readonly idleMs: number
  private idle: NodeJS.Timeout | null = null
  private busy = 0
  private up: Promise<KimiTransport> | null = null
  private readonly followers = new Map<string, Follower>()
  private readonly answers = new Map<string, (f: { code: number; msg?: string }) => void>()
  private asked = 0

  constructor(start: StartKimi, idleMs = IDLE_MS) {
    this.start = start
    this.idleMs = idleMs
  }

  /** Nobody needs it right now: it ends if that stays so. */
  private rest(): void {
    if (this.idle) clearTimeout(this.idle)
    this.idle = null
    if (!this.up || this.busy > 0 || this.followers.size > 0) return
    this.idle = setTimeout(() => this.close(), this.idleMs)
    this.idle.unref()
  }

  private async use<T>(what: () => Promise<T>): Promise<T> {
    this.busy++
    this.rest()
    try {
      return await what()
    } finally {
      this.busy--
      this.rest()
    }
  }

  private transport(): Promise<KimiTransport> {
    if (this.up) return this.up
    const up = this.start({ frame: (f) => this.onFrame(f), end: (reason) => this.up === up && this.gone(reason) })
    this.up = up
    up.catch(() => this.up === up && (this.up = null))
    return up
  }

  async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    return this.use(async () => (await this.transport()).request<T>(method, path, body))
  }

  /** From now on `on` hears what goes on in a session: first how it is, then every change. */
  async follow(session: string, on: Follower): Promise<void> {
    this.followers.set(session, on)
    const { code, msg } = await this.command({ type: 'subscribe', session_id: session })
    if (code === 0) return
    this.followers.delete(session)
    throw new KimiError(code, msg ?? 'Kimi didn’t open the session.')
  }

  leave(session: string): void {
    if (!this.followers.delete(session) || !this.up) return
    this.command({ type: 'unsubscribe', session_id: session }).catch(() => undefined)
  }

  /** Something that only goes over the open connection, such as stopping a task. */
  async command(f: Record<string, unknown>): Promise<{ code: number; msg?: string }> {
    return this.use(async () => {
      const t = await this.transport()
      const id = `sm${++this.asked}`
      return new Promise((resolve) => {
        this.answers.set(id, resolve)
        t.send({ ...f, request_id: id })
      })
    })
  }

  private onFrame(f: Record<string, unknown>): void {
    if (f.type === 'response') {
      const id = String(f.request_id)
      this.answers.get(id)?.(f as unknown as { code: number; msg?: string })
      this.answers.delete(id)
    } else if (typeof f.session_id === 'string') this.followers.get(f.session_id)?.frame(f as unknown as KapFrame)
  }

  private gone(reason: string): void {
    this.up = null
    const [followers, answers] = [[...this.followers.values()], [...this.answers.values()]]
    this.followers.clear()
    this.answers.clear()
    for (const a of answers) a({ code: -1, msg: `Kimi stopped: ${reason}` })
    for (const f of followers) f.end(reason)
  }

  close(): void {
    if (this.idle) clearTimeout(this.idle)
    const { up } = this
    this.up = null
    up?.then((t) => t.close()).catch(() => undefined)
  }
}
