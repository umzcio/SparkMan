import { spawn, type ChildProcess } from 'node:child_process'
import { rmSync } from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import type { OtherHostConfig } from './config.ts'

const RETRY_MS = [1000, 2000, 5000, 10_000, 30_000]
/** one that held this long was a good one: the next try comes at once again */
const GOOD_MS = 60_000

/** The way to a helper: a socket on this machine that ends at the one over there, for as long as the connection holds. */
export class Link {
  /** where to connect */
  readonly socket: string
  /** what ssh said last, when there is no connection */
  get problem(): string | null {
    return this.child ? null : this.said
  }
  private said: string | null = null
  private child: ChildProcess | null = null
  private retry: NodeJS.Timeout | null = null
  private tries = 0
  private over = false
  private readonly cfg: OtherHostConfig
  private readonly run: typeof spawn

  constructor(cfg: OtherHostConfig, dir: string, run: typeof spawn = spawn) {
    this.cfg = cfg
    this.run = run
    this.socket = cfg.ssh ? path.join(dir, `${cfg.id}.sock`) : cfg.socket
  }

  start(): void {
    if (this.cfg.ssh && !this.child && !this.over) this.connect(this.cfg.ssh)
  }

  stop(): void {
    this.over = true
    if (this.retry) clearTimeout(this.retry)
    this.child?.kill('SIGTERM')
    if (this.cfg.ssh) rmSync(this.socket, { force: true })
  }

  private connect(ssh: string): void {
    const began = Date.now()
    // left over from one that was killed
    rmSync(this.socket, { force: true })
    const child = this.run(
      'ssh',
      [
        '-N', '-T',
        '-o', 'BatchMode=yes',
        '-o', 'ConnectTimeout=8',
        '-o', 'ExitOnForwardFailure=yes',
        '-o', 'ServerAliveInterval=5',
        '-o', 'ServerAliveCountMax=3',
        // a connection of its own: one that is shared would go on without this one
        '-o', 'ControlMaster=no', '-o', 'ControlPath=none',
        '-o', 'StreamLocalBindMask=0177',
        '-L', `${this.socket}:${this.cfg.socket}`,
        '--', ssh,
      ],
      { stdio: ['ignore', 'ignore', 'pipe'] },
    )
    this.child = child
    let said = ''
    child.stderr?.on('data', (d: Buffer) => void (said = (said + d.toString('utf8')).slice(-2000)))
    const ended = (why: string) => {
      if (this.child !== child) return
      this.child = null
      if (this.over) return
      this.said = said.trim().split('\n').at(-1) || why
      if (Date.now() - began > GOOD_MS) this.tries = 0
      const wait = RETRY_MS[Math.min(this.tries++, RETRY_MS.length - 1)]
      this.retry = setTimeout(() => this.connect(ssh), wait)
    }
    child.on('error', (err) => ended(err.message))
    child.on('exit', (code) => ended(`ssh ended with ${code ?? 'a signal'}`))
  }

  /** A request to the helper. It listens to nobody but this machine, so the name it is asked under is always the same. */
  request(method: string, at: string, headers: http.OutgoingHttpHeaders = {}): http.ClientRequest {
    return http.request({ socketPath: this.socket, method, path: at, headers: { ...headers, host: 'localhost' }, agent: false })
  }

  /** A small JSON answer. */
  json<T>(at: string, timeoutMs = 5000): Promise<T> {
    return new Promise((resolve, reject) => {
      const req = this.request('GET', at)
      req.setTimeout(timeoutMs, () => req.destroy(new Error('it doesn’t answer')))
      req.on('error', reject)
      req.on('response', (res) => {
        const parts: Buffer[] = []
        res.on('data', (d: Buffer) => parts.push(d))
        res.on('error', reject)
        res.on('end', () => {
          try {
            if (res.statusCode !== 200) throw new Error(`it answered ${res.statusCode}`)
            resolve(JSON.parse(Buffer.concat(parts).toString('utf8')) as T)
          } catch (err) {
            reject(err instanceof Error ? err : new Error(String(err)))
          }
        })
      })
      req.end()
    })
  }
}
