import { spawn } from 'node:child_process'
import { Lines } from '../omp/rpc.ts'

/** One JSON-RPC message, a line in either direction. */
export interface AcpFrame {
  id?: number | string
  method?: string
  params?: unknown
  result?: unknown
  error?: { code: number; message: string; data?: unknown }
}

/** One running agent that speaks the Agent Client Protocol on its pipes. */
export interface AcpTransport {
  send(frame: AcpFrame): void
  onFrame(fn: (frame: AcpFrame) => void): void
  /** it ended, with what it said last on stderr */
  onEnd(fn: (reason: string) => void): void
  /** let it finish and save; it is ended by force when that takes too long */
  close(): void
}

const CLOSE_MS = 5000

export function spawnAcp(bin: string, args: string[], cwd: string, env: Record<string, string>): AcpTransport {
  const child = spawn(bin, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] })
  const onFrame: ((f: AcpFrame) => void)[] = []
  const onEnd: ((r: string) => void)[] = []
  let err = ''
  let ended = false
  const end = (reason: string) => {
    if (ended) return
    ended = true
    onEnd.forEach((fn) => fn(reason))
  }
  const lines = new Lines((line) => {
    let frame: AcpFrame
    try {
      frame = JSON.parse(line) as AcpFrame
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
  child.on('close', (code) => end(err.trim().split('\n').at(-1) || `exit ${code ?? 'by a signal'}`))
  return {
    send: (frame) => {
      if (!ended && child.stdin.writable) child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...frame })}\n`)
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

export class AcpError extends Error {
  readonly code: number
  readonly data: unknown
  constructor(message: string, code = 0, data?: unknown) {
    super(message)
    this.code = code
    this.data = data
  }
}

export interface AcpEvents {
  /** something about a session: its own, or one of its subagents */
  update: (update: unknown, sessionId: string | undefined) => void
  ask: (method: string, params: unknown, answer: (result: unknown) => void) => boolean
  /** what only this agent says */
  tell?: (method: string, params: unknown) => void
  end: (reason: string) => void
}

/** Requests with their answers, what the agent asks, and everything else it says. */
export class AcpClient {
  private readonly program: string
  private readonly transport: AcpTransport
  private readonly waiting = new Map<number | string, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()
  private nextId = 1
  private ended: string | null = null
  /** it has ended, and saved what it had to */
  readonly over: Promise<void>

  constructor(program: string, transport: AcpTransport, on: AcpEvents) {
    this.program = program
    this.transport = transport
    transport.onFrame((f) => {
      const { id } = f
      if (f.method !== undefined && id !== undefined) {
        const known = on.ask(f.method, f.params, (result) => this.transport.send({ id, result }))
        if (!known) this.transport.send({ id, error: { code: -32601, message: `SparkMan has no ${f.method}` } })
      } else if (f.method === 'session/update') {
        const p = f.params as { update?: unknown; sessionId?: string } | undefined
        on.update(p?.update, p?.sessionId)
      } else if (f.method !== undefined) on.tell?.(f.method, f.params)
      else if (id !== undefined) {
        const w = this.waiting.get(id)
        this.waiting.delete(id)
        if (f.error) w?.reject(new AcpError(f.error.message, f.error.code, f.error.data))
        else w?.resolve(f.result)
      }
    })
    let gone = () => {}
    this.over = new Promise((resolve) => (gone = resolve))
    transport.onEnd((reason) => {
      gone()
      this.ended = reason
      for (const w of this.waiting.values()) w.reject(new AcpError(`${program} stopped: ${reason}`))
      this.waiting.clear()
      on.end(reason)
    })
  }

  /** `timeoutMs`: none for a prompt, which takes as long as it takes */
  request<T = unknown>(method: string, params: Record<string, unknown>, timeoutMs: number | null = 30_000): Promise<T> {
    if (this.ended !== null) return Promise.reject(new AcpError(`${this.program} stopped: ${this.ended}`))
    const id = this.nextId++
    return new Promise<T>((resolve, reject) => {
      const timer = timeoutMs === null ? undefined : setTimeout(() => {
        this.waiting.delete(id)
        reject(new AcpError(`${this.program} didn’t answer (${method})`))
      }, timeoutMs)
      timer?.unref()
      this.waiting.set(id, {
        resolve: (v) => {
          clearTimeout(timer)
          resolve(v as T)
        },
        reject: (e) => {
          clearTimeout(timer)
          reject(e)
        },
      })
      this.transport.send({ id, method, params })
    })
  }

  notify(method: string, params: Record<string, unknown>): void {
    this.transport.send({ method, params })
  }

  close(): void {
    this.transport.close()
  }
}
