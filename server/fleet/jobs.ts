import { randomBytes } from 'node:crypto'
import { closeSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { Job, JobDetail } from '../../src/api/types.ts'

/**
 * Background jobs started on this host with `pnpm job run` (server/job-cli.ts). Each job is a folder in the jobs
 * directory: `<id>/job.json` (the record, rewritten atomically) and `<id>/output.log` (stdout and stderr as the
 * command wrote them, appended). The CLI writes; the server only reads.
 */

/** where jobs live without `jobsDir` in the site config or SPARKMAN_JOBS_DIR (beside the installer's databases) */
export const DEFAULT_JOBS_DIR = '/var/lib/sparkman/jobs'
/** how much output GET /jobs/:id returns by default, and at most */
export const TAIL_BYTES = 64 * 1024
export const MAX_TAIL_BYTES = 2 * 1024 * 1024
/** the most one stream event carries */
export const CHUNK_BYTES = 64 * 1024

const JOB_ID_RE = /^job-[0-9a-z]{1,12}-[0-9a-f]{6}$/
export const isJobId = (id: string): boolean => JOB_ID_RE.test(id)

/** `job-<ms base36>-<6 hex>`: sorts by start time, like launcher (`ln-`) ids */
export const newJobId = (now = Date.now()): string => `job-${now.toString(36)}-${randomBytes(3).toString('hex')}`

/** what job.json holds: `lost` and the output size are worked out when it is read */
export type JobRecord = Omit<Job, 'state' | 'outputBytes'> & { state: 'running' | 'done' | 'failed' }

function folder(dir: string, id: string): string {
  if (!isJobId(id)) throw new Error(`not a job id: ${id}`)
  return path.join(dir, id)
}
export const jobFiles = (dir: string, id: string) => ({ record: path.join(folder(dir, id), 'job.json'), output: path.join(folder(dir, id), 'output.log') })

/** Write the record atomically (readers never see half a file). Creates the job's folder. */
export function writeJobRecord(dir: string, rec: JobRecord): void {
  const files = jobFiles(dir, rec.id)
  mkdirSync(path.dirname(files.record), { recursive: true })
  const tmp = `${files.record}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(rec, null, 2) + '\n')
  renameSync(tmp, files.record)
}

export function readJobRecord(dir: string, id: string): JobRecord | null {
  let v: unknown
  try {
    v = JSON.parse(readFileSync(jobFiles(dir, id).record, 'utf8'))
  } catch {
    return null
  }
  const r = v as Partial<JobRecord> | null
  if (!r || r.id !== id || typeof r.name !== 'string' || !Array.isArray(r.command) || typeof r.pid !== 'number' || typeof r.startedAt !== 'number') return null
  if (r.state !== 'running' && r.state !== 'done' && r.state !== 'failed') return null
  return r as JobRecord
}

/** Whether a process exists (one we may not signal still counts). */
export function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** Length of `buf` without a multi-byte UTF-8 character cut off at its end. */
export function completeUtf8Length(buf: Uint8Array): number {
  const n = buf.length
  // walk back over at most 3 continuation bytes to the lead byte of the last character
  for (let i = n - 1, back = 0; i >= 0 && back < 4; i--, back++) {
    const b = buf[i]
    if ((b & 0xc0) === 0x80) continue
    const need = b >= 0xf0 ? 4 : b >= 0xe0 ? 3 : b >= 0xc0 ? 2 : 1
    return n - i >= need ? n : i
  }
  return n
}

/** Bytes to skip at the start of `buf` so it begins on a character (a tail read can start mid-character). */
function leadingContinuation(buf: Uint8Array): number {
  let i = 0
  while (i < buf.length && i < 3 && (buf[i] & 0xc0) === 0x80) i++
  return i
}

const decoder = new TextDecoder('utf-8')

function readRange(file: string, from: number, to: number): Buffer {
  if (to <= from) return Buffer.alloc(0)
  const fd = openSync(file, 'r')
  try {
    const buf = Buffer.alloc(to - from)
    let got = 0
    while (got < buf.length) {
      const n = readSync(fd, buf, got, buf.length - got, from + got)
      if (n === 0) break
      got += n
    }
    return buf.subarray(0, got)
  } finally {
    closeSync(fd)
  }
}

function fileSize(file: string): number {
  try {
    return statSync(file).size
  } catch {
    return 0
  }
}

/** `state`: the record on connect; `end`: the record once the job has ended and all its output was sent (the last event) */
export type JobEvent = { type: 'output'; data: string; offset: number } | { type: 'state' | 'end'; job: Job } | { type: 'ping' }

export class JobStore {
  readonly dir: string
  private alive: (pid: number) => boolean

  constructor(dir: string, alive: (pid: number) => boolean = pidAlive) {
    this.dir = dir
    this.alive = alive
  }

  private view(rec: JobRecord): Job {
    const lost = rec.state === 'running' && !this.alive(rec.runnerPid ?? rec.pid)
    return { ...rec, state: lost ? 'lost' : rec.state, outputBytes: fileSize(jobFiles(this.dir, rec.id).output) }
  }

  /** Every job, newest first. */
  list(): Job[] {
    let names: string[]
    try {
      names = readdirSync(this.dir)
    } catch {
      return []
    }
    return names
      .filter(isJobId)
      .map((id) => readJobRecord(this.dir, id))
      .filter((r): r is JobRecord => r !== null)
      .map((r) => this.view(r))
      .sort((a, b) => b.startedAt - a.startedAt || (a.id < b.id ? 1 : -1))
  }

  get(id: string): Job | null {
    if (!isJobId(id)) return null
    const rec = readJobRecord(this.dir, id)
    return rec ? this.view(rec) : null
  }

  /** The record and the last `tail` bytes of output (capped at MAX_TAIL_BYTES), cut on character boundaries. */
  detail(id: string, tail = TAIL_BYTES): JobDetail | null {
    const job = this.get(id)
    if (!job) return null
    const file = jobFiles(this.dir, id).output
    const size = fileSize(file)
    const want = Math.min(Math.max(0, Math.floor(tail) || 0), MAX_TAIL_BYTES)
    const from = Math.max(0, size - want)
    const buf = readRange(file, from, size)
    const skip = from > 0 ? leadingContinuation(buf) : 0
    const end = job.state === 'running' ? completeUtf8Length(buf) : buf.length
    return { job: { ...job, outputBytes: size }, output: decoder.decode(buf.subarray(skip, Math.max(skip, end))), start: from + skip, offset: from + Math.max(skip, end) }
  }

  /**
   * Up to `max` bytes of output from byte `from`. Unless `final`, a character cut off at the end is left for the
   * next read. `next` is where the returned text ends.
   */
  read(id: string, from: number, max = CHUNK_BYTES, final = false): { data: string; next: number; size: number } {
    const file = jobFiles(this.dir, id).output
    let fd: number
    try {
      fd = openSync(file, 'r')
    } catch {
      return { data: '', next: 0, size: 0 }
    }
    try {
      const size = fstatSync(fd).size
      const start = Math.min(Math.max(0, Math.floor(from) || 0), size)
      const buf = Buffer.alloc(Math.min(Math.max(1, max), size - start))
      let got = 0
      while (got < buf.length) {
        const n = readSync(fd, buf, got, buf.length - got, start + got)
        if (n === 0) break
        got += n
      }
      const bytes = buf.subarray(0, got)
      // a chunk that stops before the end of the file may split a character too
      const end = final && start + got >= size ? got : completeUtf8Length(bytes)
      return { data: decoder.decode(bytes.subarray(0, end)), next: start + end, size }
    } finally {
      closeSync(fd)
    }
  }

  /**
   * Follow a job's output from byte `from`: its record first, then output as it is appended (polled every
   * `pollMs`), a ping after `heartbeatMs` of quiet, and the record again (`end`) once the job has ended and every byte
   * has been sent. Ends early when `aborted()` turns true or the job disappears.
   */
  async *follow(id: string, from: number, opts: { aborted: () => boolean; pollMs?: number; heartbeatMs?: number; now?: () => number }): AsyncGenerator<JobEvent> {
    const pollMs = opts.pollMs ?? 500
    const heartbeatMs = opts.heartbeatMs ?? 15_000
    const now = opts.now ?? Date.now
    let job = this.get(id)
    if (!job) return
    yield { type: 'state', job }
    let offset = Math.max(0, Math.floor(from) || 0)
    let lastSent = now()
    while (!opts.aborted()) {
      job = this.get(id)
      if (!job) return
      // read the state before the output: a job that ended has flushed everything it wrote
      const ended = job.state !== 'running'
      const r = this.read(id, offset, CHUNK_BYTES, ended)
      if (r.data || r.next !== offset) {
        offset = r.next
        yield { type: 'output', data: r.data, offset }
        lastSent = now()
        if (offset < r.size) continue
      }
      if (ended && offset >= r.size) {
        yield { type: 'end', job: { ...job, outputBytes: r.size } }
        return
      }
      if (now() - lastSent >= heartbeatMs) {
        yield { type: 'ping' }
        lastSent = now()
      }
      await new Promise((resolve) => setTimeout(resolve, pollMs))
    }
  }
}
