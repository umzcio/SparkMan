import { spawn } from 'node:child_process'
import { StringDecoder } from 'node:string_decoder'
import type { OmpFrame } from './types.ts'

/** One running omp, a JSON object per line in each direction. */
export interface OmpTransport {
  send(frame: OmpFrame): void
  onFrame(fn: (frame: OmpFrame) => void): void
  /** it ended, with what it said last on stderr */
  onEnd(fn: (reason: string) => void): void
  /** let it finish and save; it is ended by force when that takes too long */
  close(): void
}

export interface OmpStart {
  cwd: string
  /** `provider/id` */
  model: string
  effort?: string
  /** the session file to go on with */
  resume?: string
  /** the session file to begin with a copy of */
  fork?: string
  /** what a new session is called by omp */
  id?: string
}

const CLOSE_MS = 5000

/** What a line can't be longer than: omp splits what is, once it was asked to. */
export class Lines {
  private readonly decoder = new StringDecoder('utf8')
  private rest = ''
  private readonly emit: (line: string) => void

  constructor(emit: (line: string) => void) {
    this.emit = emit
  }

  push(chunk: Buffer): void {
    const lines = (this.rest + this.decoder.write(chunk)).split('\n')
    this.rest = lines.pop() ?? ''
    for (const l of lines) if (l.trim()) this.emit(l)
  }
}

export function spawnOmp(bin: string, start: OmpStart, env: Record<string, string>): OmpTransport {
  const args = ['--mode', 'rpc', '--no-title', '--model', start.model, ...(start.effort ? ['--thinking', start.effort] : []), ...(start.fork ? ['--fork', start.fork] : start.resume ? ['--resume', start.resume] : start.id ? ['--session-id', start.id] : [])]
  const child = spawn(bin, args, { cwd: start.cwd, env, stdio: ['pipe', 'pipe', 'pipe'] })
  const onFrame: ((f: OmpFrame) => void)[] = []
  const onEnd: ((r: string) => void)[] = []
  let err = ''
  let ended = false
  const end = (reason: string) => {
    if (ended) return
    ended = true
    onEnd.forEach((fn) => fn(reason))
  }
  const lines = new Lines((line) => {
    let frame: OmpFrame
    try {
      frame = JSON.parse(line) as OmpFrame
    } catch {
      return
    }
    onFrame.forEach((fn) => fn(frame))
  })
  child.stdout.on('data', (d: Buffer) => lines.push(d))
  child.stderr.on('data', (d: Buffer) => {
    err = (err + d.toString('utf8')).slice(-2000)
  })
  child.stdin.on('error', () => {})
  child.on('error', (e) => end(e.message))
  child.on('close', (code) => end(err.trim().split('\n')[0] || `exit ${code ?? 'by a signal'}`))
  return {
    send: (frame) => {
      if (!ended && child.stdin.writable) child.stdin.write(`${JSON.stringify(frame)}\n`)
    },
    onFrame: (fn) => void onFrame.push(fn),
    onEnd: (fn) => void onEnd.push(fn),
    close: () => {
      if (ended) return
      child.stdin.end()
      setTimeout(() => child.exitCode === null && child.kill('SIGKILL'), CLOSE_MS).unref()
    },
  }
}

export class OmpError extends Error {}

/** Commands with their answers, and everything else omp says. */
export class OmpClient {
  private readonly transport: OmpTransport
  private readonly waiting = new Map<string, { resolve: (data: unknown) => void; reject: (e: Error) => void }>()
  private readonly chunks = new Map<string, string[]>()
  private nextId = 1
  private ended: string | null = null
  private readyDone!: () => void
  private readyFailed!: (e: Error) => void
  /** settles once omp can be talked to */
  readonly ready: Promise<void>
  /** settles once it has ended */
  readonly over: Promise<void>

  constructor(transport: OmpTransport, on: { frame: (f: OmpFrame) => void; end: (reason: string) => void }) {
    this.transport = transport
    this.ready = new Promise((resolve, reject) => {
      this.readyDone = resolve
      this.readyFailed = reject
    })
    this.ready.catch(() => {})
    const frame = (f: OmpFrame): void => {
      if (f.type === 'ready') return this.readyDone()
      if (f.type === 'rpc_chunk') {
        const whole = this.join(f)
        if (whole) frame(whole)
        return
      }
      if (f.type === 'response') {
        const w = f.id === undefined ? undefined : this.waiting.get(f.id)
        if (!w) return
        this.waiting.delete(f.id!)
        if (f.success === true) w.resolve(f.data)
        else w.reject(new OmpError(typeof f.error === 'string' ? f.error : `${String(f.command)} failed`))
        return
      }
      on.frame(f)
    }
    transport.onFrame(frame)
    let isOver!: () => void
    this.over = new Promise((resolve) => (isOver = resolve))
    transport.onEnd((reason) => {
      this.ended = reason
      isOver()
      const e = new OmpError(`omp stopped: ${reason}`)
      this.readyFailed(e)
      for (const w of this.waiting.values()) w.reject(e)
      this.waiting.clear()
      on.end(reason)
    })
  }

  request<T = unknown>(type: string, params: Record<string, unknown> = {}, timeoutMs = 60_000): Promise<T> {
    if (this.ended !== null) return Promise.reject(new OmpError(`omp stopped: ${this.ended}`))
    const id = `sm-${this.nextId++}`
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id)
        reject(new OmpError(`omp didn’t answer (${type})`))
      }, timeoutMs)
      timer.unref()
      const done = <A extends unknown[]>(fn: (...a: A) => void) => (...a: A) => {
        clearTimeout(timer)
        fn(...a)
      }
      this.waiting.set(id, { resolve: done((d: unknown) => resolve(d as T)), reject: done(reject) })
      this.transport.send({ id, type, ...params })
    })
  }

  /** an answer to something omp asked */
  answer(frame: OmpFrame): void {
    this.transport.send(frame)
  }

  close(): void {
    this.transport.close()
  }

  private join(f: OmpFrame): OmpFrame | null {
    const id = String(f.chunkId)
    const parts = this.chunks.get(id) ?? []
    parts[Number(f.index)] = String(f.data)
    if (parts.filter((p) => p !== undefined).length < Number(f.count)) {
      this.chunks.set(id, parts)
      return null
    }
    this.chunks.delete(id)
    try {
      return JSON.parse(Buffer.concat(parts.map((p) => Buffer.from(p, 'base64'))).toString('utf8')) as OmpFrame
    } catch {
      return null
    }
  }
}
