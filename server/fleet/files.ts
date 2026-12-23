import { fork, type ChildProcess } from 'node:child_process'
import { glob, open, stat } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

export interface FileInfo {
  file: string
  bytes: number
  writtenAt: number
  /** another number under the same name is another file */
  inode: number
}

/** A regular file's size and age, or null (missing, a folder, a device). */
export async function fileInfo(file: string): Promise<FileInfo | null> {
  const s = await stat(file).catch(() => null)
  return s?.isFile() ? { file, bytes: s.size, writtenAt: s.mtimeMs, inode: s.ino } : null
}

/** Up to `length` bytes of a file from byte `from`. */
export async function readBytes(file: string, from: number, length: number): Promise<Uint8Array> {
  const fd = await open(file, 'r')
  try {
    const buf = Buffer.alloc(length)
    let got = 0
    while (got < length) {
      const { bytesRead } = await fd.read(buf, got, length - got, from + got)
      if (bytesRead === 0) break
      got += bytesRead
    }
    return buf.subarray(0, got)
  } finally {
    await fd.close()
  }
}

/** the most files `fileTimes` counts */
export const MAX_FILES = 100_000

/** When each file matching `pattern` was last written. */
export async function fileTimes(pattern: string): Promise<number[]> {
  const times: number[] = []
  let batch: string[] = []
  const look = async () => {
    for (const f of await Promise.all(batch.map(fileInfo))) if (f) times.push(f.writtenAt)
    batch = []
  }
  for await (const file of glob(pattern)) {
    if (batch.push(file) === 100) await look()
    if (times.length >= MAX_FILES) break
  }
  await look()
  return times.slice(0, MAX_FILES)
}

/** A file that took too long to answer. */
export class NoAnswerError extends Error {}

/** How files are read: here, or by the helper. */
export interface Files {
  info(file: string): Promise<FileInfo | null>
  read(file: string, from: number, length: number): Promise<Uint8Array>
  times(pattern: string): Promise<number[]>
}

export const localFiles: Files = { info: fileInfo, read: readBytes, times: fileTimes }

/** how long each may take, a count of many files the longest */
const LIMIT_MS: Record<keyof Files, number> = { info: 5_000, read: 5_000, times: 30_000 }
/** a helper nobody asks anything ends */
const IDLE_MS = 60_000
/** helpers that may be stuck where not even SIGKILL reaches them, before no more are started */
const MAX_STUCK = 3

interface Call {
  what: keyof Files
  args: unknown[]
  resolve: (v: never) => void
  reject: (e: Error) => void
  timer: ReturnType<typeof setTimeout>
}

/**
 * Reads files in a process of its own, for paths that may be on a network mount. A call on a mount whose server went
 * away doesn't return until it is back: in this process it would hold one of Node's four file threads that long, and a
 * few of those stop everything else that reads files, and even the exit. Here the call that takes too long fails, the
 * helper ends with it, and a new one takes over what else was waiting. Started when it is first needed.
 */
export class FileHelper implements Files {
  private child: ChildProcess | null = null
  private readonly stuck = new Set<ChildProcess>()
  private readonly calls = new Map<number, Call>()
  private lastId = 0
  private idle: ReturnType<typeof setTimeout> | undefined
  private readonly limits: Record<keyof Files, number>

  constructor(limits: Partial<Record<keyof Files, number>> = {}) {
    this.limits = { ...LIMIT_MS, ...limits }
  }

  info(file: string): Promise<FileInfo | null> {
    return this.ask('info', file)
  }

  read(file: string, from: number, length: number): Promise<Uint8Array> {
    return this.ask('read', file, from, length)
  }

  times(pattern: string): Promise<number[]> {
    return this.ask('times', pattern)
  }

  /** Ends the helper; what was asked of it fails. */
  close(): void {
    clearTimeout(this.idle)
    this.end()
    this.failAll('the file helper was closed')
  }

  private ask<T>(what: keyof Files, ...args: unknown[]): Promise<T> {
    clearTimeout(this.idle)
    return new Promise<T>((resolve, reject) => {
      const id = ++this.lastId
      const timer = setTimeout(() => {
        this.settle(id, new NoAnswerError(`${String(args[0])} doesn’t answer. It may be on a network mount that went away.`))
        this.end()
        for (const other of this.calls.keys()) this.send(other)
      }, this.limits[what])
      this.calls.set(id, { what, args, resolve, reject, timer })
      this.send(id)
    })
  }

  private send(id: number): void {
    const { what, args } = this.calls.get(id)!
    if (!this.child && this.stuck.size >= MAX_STUCK) return this.settle(id, new NoAnswerError('Files on a network mount that went away are still being waited for.'))
    this.child ??= this.start()
    this.child.send({ id, what, args }, (e) => e && this.settle(id, e))
  }

  private start(): ChildProcess {
    const child = fork(fileURLToPath(new URL('./file-helper.ts', import.meta.url)), {
      serialization: 'advanced',
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
      execArgv: [...process.execArgv, '--disable-warning=ExperimentalWarning'],
      // calls that hang there leave threads for the others
      env: { ...process.env, UV_THREADPOOL_SIZE: '16' },
    })
    child.on('message', (m: { id: number; value?: unknown; error?: string }) => this.settle(m.id, m.error === undefined ? m.value : new Error(m.error)))
    const gone = (why: string) => {
      this.stuck.delete(child)
      if (this.child !== child) return
      this.child = null
      this.failAll(why)
    }
    child.on('error', (e) => gone(`the file helper failed: ${e.message}`))
    child.on('exit', (code, signal) => gone(`the file helper ended (${signal ?? `exit ${code}`})`))
    // it doesn't keep this process from exiting, and ends when this one does
    child.unref()
    child.channel?.unref()
    return child
  }

  private end(): void {
    const child = this.child
    if (!child) return
    this.child = null
    this.stuck.add(child)
    child.kill('SIGKILL')
  }

  private failAll(why: string): void {
    for (const id of this.calls.keys()) this.settle(id, new Error(why))
  }

  private settle(id: number, v: unknown): void {
    const call = this.calls.get(id)
    if (!call) return
    this.calls.delete(id)
    clearTimeout(call.timer)
    if (v instanceof Error) call.reject(v)
    else call.resolve(v as never)
    if (this.calls.size) return
    clearTimeout(this.idle)
    this.idle = setTimeout(() => this.end(), IDLE_MS)
    this.idle.unref()
  }
}
