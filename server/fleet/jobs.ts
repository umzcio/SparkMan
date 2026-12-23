import { randomBytes } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { glob, open, stat } from 'node:fs/promises'
import path from 'node:path'
import type { Job, JobDetail, JobInfo, JobList, JobQuery, JobSource } from '../../src/api/types.ts'
import { jobProgress, jobRow, listJobs, projectOf, wasStopped } from '../../src/lib/jobs.ts'

/**
 * Background jobs started on this host with `pnpm job run` (server/job-cli.ts). Each job is a folder in the jobs
 * directory: `<id>/job.json` (the record, rewritten atomically), `<id>/output.log` (stdout and stderr as the command
 * wrote them, appended) and, when the job said more about itself, `<id>/track.json`. The CLI writes; the server only
 * reads. The runner holds job.json in memory and writes all of it when the job ends, so what can change while a job
 * runs is in track.json.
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

/** what job.json holds: the rest of JobInfo is worked out when it is read */
export type JobRecord = Pick<JobInfo, 'id' | 'name' | 'command' | 'cwd' | 'pid' | 'runnerPid' | 'startedAt' | 'endedAt' | 'exitCode' | 'signal'> & { state: 'running' | 'done' | 'failed' }

/** what a job says about itself: `job run` options, which `job set` can change while it runs */
export interface JobTrack {
  /** files to count as results, as a full path with wildcards */
  progress?: string
  /** how many results there will be */
  total?: number
  /** the log the command writes itself */
  log?: string
  /** what it is doing now */
  step?: string
  project?: string
}

function folder(dir: string, id: string): string {
  if (!isJobId(id)) throw new Error(`not a job id: ${id}`)
  return path.join(dir, id)
}
export const jobFiles = (dir: string, id: string) => ({ record: path.join(folder(dir, id), 'job.json'), track: path.join(folder(dir, id), 'track.json'), output: path.join(folder(dir, id), 'output.log') })

/** Write a file atomically (readers never see half of it). Creates the job's folder. */
function writeJson(file: string, v: unknown): void {
  mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(v, null, 2) + '\n')
  renameSync(tmp, file)
}

export const writeJobRecord = (dir: string, rec: JobRecord): void => writeJson(jobFiles(dir, rec.id).record, rec)
export const writeJobTrack = (dir: string, id: string, track: JobTrack): void => writeJson(jobFiles(dir, id).track, track)

export function readJobTrack(dir: string, id: string): JobTrack {
  let v: Record<string, unknown>
  try {
    v = (JSON.parse(readFileSync(jobFiles(dir, id).track, 'utf8')) ?? {}) as Record<string, unknown>
  } catch {
    return {}
  }
  const out: JobTrack = {}
  for (const k of ['progress', 'log', 'step', 'project'] as const) if (typeof v[k] === 'string' && v[k]) out[k] = v[k]
  if (Number.isInteger(v.total) && (v.total as number) > 0) out.total = v.total as number
  return out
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

async function readBytes(file: string, from: number, length: number): Promise<Buffer> {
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

function fileSize(file: string): number {
  try {
    return statSync(file).size
  } catch {
    return 0
  }
}

/** a regular file's size and age, or null (missing, a folder, a device) */
async function regularFile(file: string): Promise<{ file: string; bytes: number; writtenAt: number } | null> {
  const s = await stat(file).catch(() => null)
  return s?.isFile() ? { file, bytes: s.size, writtenAt: s.mtimeMs } : null
}

/** the most results counted for one job */
const MAX_RESULTS = 20_000

/** When each file matching `pattern` was last written: a job's results. */
export async function resultTimes(pattern: string): Promise<number[]> {
  const times: number[] = []
  for await (const file of glob(pattern)) {
    const f = await regularFile(file)
    if (f) times.push(f.writtenAt)
    if (times.length >= MAX_RESULTS) break
  }
  return times
}

/** `> file`, `2>> file` and `tee -a file` with a full path */
const WRITES_TO = /(>>?|\btee(?:\s+(?:-a|--append))?)\s*["']?(\/[^\s"'|;&<>()$`*?]+)/g

/** The files a command line sends output to on this host. `copy`: through tee, so output.log has the same lines. */
export function logsNamedIn(command: readonly string[]): { file: string; copy: boolean }[] {
  const out = new Map<string, boolean>()
  if (path.basename(command[0] ?? '') === 'ssh') return []
  for (const [, how, file] of command.join(' ').matchAll(WRITES_TO)) if (!file.startsWith('/dev/')) out.set(file, how.startsWith('tee'))
  return [...out].map(([file, copy]) => ({ file, copy }))
}

/** colors, cursor moves and window titles */
// eslint-disable-next-line no-control-regex
const ESCAPES = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\-_])/g

/** The last line with something on it, as plain text; a progress line redrawn with `\r` counts as one. */
export const lastLineOf = (text: string): string | undefined =>
  text.replace(ESCAPES, '').split(/[\r\n]+/).map((l) => l.trim()).filter(Boolean).at(-1)?.slice(0, 300)

/** `state`: the record on connect; `end`: the record once the job has ended and all its output was sent (the last event) */
export type JobEvent = { type: 'output'; data: string; offset: number } | { type: 'state' | 'end'; job: JobInfo } | { type: 'ping' }

/** what a job's own files say about it, read now and then */
type Reading = Pick<JobInfo, 'progress' | 'log' | 'lastOutputAt' | 'lastLine'>

/** how long a running job's reading is used */
const READING_MS = 5_000
/** how long to wait for one: a file on a network mount that went away never answers */
const PATIENCE_MS = 1_000
/** readings that may hang at once; each holds one of Node's few file threads */
const MAX_HANGING = 2

export class JobStore {
  readonly dir: string
  private alive: (pid: number) => boolean
  private now: () => number
  /** ended jobs: their files don't change, short of a `job set`, which changes the folder's time */
  private ended = new Map<string, { stamp: number; job: JobInfo; track: JobTrack }>()
  private readings = new Map<string, { at: number; took: number; key: string; reading: Reading }>()
  private reading = new Map<string, { since: number; work: Promise<void> }>()

  constructor(dir: string, alive: (pid: number) => boolean = pidAlive, now: () => number = Date.now) {
    this.dir = dir
    this.alive = alive
    this.now = now
  }

  private load(id: string): { stamp: number; job: JobInfo; track: JobTrack } | null {
    if (!isJobId(id)) return null
    let stamp: number
    try {
      stamp = statSync(folder(this.dir, id)).mtimeMs
    } catch {
      return null
    }
    const known = this.ended.get(id)
    if (known?.stamp === stamp) return known
    const rec = readJobRecord(this.dir, id)
    if (!rec) return null
    const track = readJobTrack(this.dir, id)
    const state = rec.state === 'running' ? (this.alive(rec.runnerPid ?? rec.pid) ? 'running' : 'lost') : rec.state === 'failed' && wasStopped(rec) ? 'stopped' : rec.state
    const job: JobInfo = { ...rec, state, project: track.project ?? projectOf(rec.name), ...(track.step ? { step: track.step } : {}), outputBytes: fileSize(jobFiles(this.dir, id).output) }
    const entry = { stamp, job, track }
    if (rec.state !== 'running') this.ended.set(id, entry)
    return entry
  }

  /** Every job, newest first, without what has to be read from its own files. */
  list(): JobInfo[] {
    let names: string[]
    try {
      names = readdirSync(this.dir)
    } catch {
      return []
    }
    return names
      .map((id) => this.get(id))
      .filter((j) => j !== null)
      .sort((a, b) => b.startedAt - a.startedAt || (a.id < b.id ? 1 : -1))
  }

  get(id: string): JobInfo | null {
    return this.load(id)?.job ?? null
  }

  /** the log a job writes itself, when there is one to show */
  private async logOf(job: JobInfo, track: JobTrack): Promise<JobInfo['log']> {
    if (track.log) {
      const f = await regularFile(track.log)
      return f ? { ...f, main: true } : { file: track.log, bytes: 0, writtenAt: null, main: false }
    }
    const found = await Promise.all(logsNamedIn(job.command).map(async ({ file, copy }) => ({ f: await regularFile(file), copy })))
    // the one written last; one untouched since before the job started isn't its log
    const [best] = found.flatMap(({ f, copy }) => (f && f.bytes > 0 && f.writtenAt >= job.startedAt - 1000 ? [{ f, copy }] : [])).sort((a, b) => b.f.writtenAt - a.f.writtenAt)
    return best && { ...best.f, main: job.outputBytes === 0 || (!best.copy && best.f.bytes > job.outputBytes) }
  }

  private async read(job: JobInfo, track: JobTrack): Promise<Reading> {
    const out: Reading = {}
    if (track.progress) out.progress = jobProgress(await resultTimes(track.progress), { ...job, total: track.total }, this.now())
    const log = await this.logOf(job, track)
    if (log) out.log = log
    if (job.state === 'running') {
      const f = await regularFile(log?.main ? log.file : jobFiles(this.dir, job.id).output)
      if (f?.bytes) {
        out.lastOutputAt = f.writtenAt
        const line = lastLineOf(decoder.decode(await readBytes(f.file, Math.max(0, f.bytes - 4096), Math.min(4096, f.bytes))))
        if (line) out.lastLine = line
      }
    }
    return out
  }

  /** A job with what its own files say, read again once the last reading is `maxAge` old. One that hangs keeps its last reading. */
  private async full(id: string, maxAge = READING_MS): Promise<JobInfo | null> {
    const entry = this.load(id)
    if (!entry) return null
    const { job, track } = entry
    const key = `${entry.stamp} ${job.state}`
    const last = this.readings.get(id)
    const with_ = (r?: Reading): JobInfo => ({ ...job, ...r })
    // a slow count (thousands of files) is repeated less often
    if (last && last.key === key && this.now() - last.at < Math.max(maxAge, last.took * 20)) return with_(last.reading)
    let r = this.reading.get(id)
    if (r ? performance.now() - r.since > PATIENCE_MS : [...this.reading.values()].filter((x) => performance.now() - x.since > PATIENCE_MS).length >= MAX_HANGING) return with_(last?.reading)
    if (!r) {
      const since = performance.now()
      const at = this.now()
      const work = this.read(job, track)
        .then((reading) => void this.readings.set(id, { at, took: performance.now() - since, key, reading }))
        .catch(() => {})
        .finally(() => this.reading.delete(id))
      r = { since, work }
      this.reading.set(id, r)
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([r.work, new Promise((resolve) => (timer = setTimeout(resolve, PATIENCE_MS)))])
    clearTimeout(timer)
    return with_(this.readings.get(id)?.reading)
  }

  /** What the Jobs page shows: every running job, and the finished ones that match. */
  async query(q: JobQuery = {}): Promise<JobList> {
    const l = listJobs(this.list(), q, this.now())
    // one at a time, so a dead mount never holds more than one file thread here
    const running: Job[] = []
    for (const j of l.running) running.push(jobRow((await this.full(j.id)) ?? j))
    // the results of a finished job are counted once
    const finished: Job[] = []
    for (const j of l.finished) finished.push(jobRow((this.load(j.id)?.track.progress ? await this.full(j.id, Infinity) : null) ?? j))
    return { ...l, running, finished, last: l.last && jobRow(l.last) }
  }

  /** the file `source` stands for; without one, the log when it tells more */
  private file(job: JobInfo, source?: JobSource): { source: JobSource; file: string } {
    const useLog = job.log && (source ?? (job.log.main ? 'log' : 'output')) === 'log'
    return useLog ? { source: 'log', file: job.log!.file } : { source: 'output', file: jobFiles(this.dir, job.id).output }
  }

  /** The record and the last `tail` bytes of its log or output (capped at MAX_TAIL_BYTES), cut on character boundaries. */
  async detail(id: string, tail = TAIL_BYTES, source?: JobSource): Promise<JobDetail | null> {
    const job = await this.full(id, 1000)
    if (!job) return null
    const from = this.file(job, source)
    const size = (await regularFile(from.file))?.bytes ?? 0
    const want = Math.min(Math.max(0, Math.floor(tail) || 0), MAX_TAIL_BYTES)
    const at = Math.max(0, size - want)
    const buf = size > at ? await readBytes(from.file, at, size - at) : Buffer.alloc(0)
    const skip = at > 0 ? leadingContinuation(buf) : 0
    const end = job.state === 'running' ? completeUtf8Length(buf) : buf.length
    return { job, source: from.source, output: decoder.decode(buf.subarray(skip, Math.max(skip, end))), start: at + skip, offset: at + Math.max(skip, end) }
  }

  /**
   * Up to `max` bytes of a file from byte `from`. Unless `final`, a character cut off at the end is left for the next
   * read. `next` is where the returned text ends.
   */
  async readFrom(file: string, from: number, max = CHUNK_BYTES, final = false): Promise<{ data: string; next: number; size: number }> {
    const size = (await regularFile(file))?.bytes ?? 0
    const start = Math.min(Math.max(0, Math.floor(from) || 0), size)
    if (start === size) return { data: '', next: start, size }
    const bytes = await readBytes(file, start, Math.min(Math.max(1, max), size - start))
    // a chunk that stops before the end of the file may split a character too
    const end = final && start + bytes.length >= size ? bytes.length : completeUtf8Length(bytes)
    return { data: decoder.decode(bytes.subarray(0, end)), next: start + end, size }
  }

  /**
   * Follow a job's log or output from byte `from`: its record first, then output as it is appended (polled every
   * `pollMs`), a ping after `heartbeatMs` of quiet, and the record again (`end`) once the job has ended and every byte
   * has been sent. Ends early when `aborted()` turns true or the job disappears.
   */
  async *follow(id: string, from: number, opts: { aborted: () => boolean; source?: JobSource; pollMs?: number; heartbeatMs?: number; now?: () => number }): AsyncGenerator<JobEvent> {
    const pollMs = opts.pollMs ?? 500
    const heartbeatMs = opts.heartbeatMs ?? 15_000
    const now = opts.now ?? Date.now
    const first = await this.full(id)
    if (!first) return
    const { file } = this.file(first, opts.source)
    let job: JobInfo | null = first
    yield { type: 'state', job }
    let offset = Math.max(0, Math.floor(from) || 0)
    let lastSent = now()
    while (!opts.aborted()) {
      job = this.get(id)
      if (!job) return
      // read the state before the output: a job that ended has flushed everything it wrote
      const ended = job.state !== 'running'
      const r = await this.readFrom(file, offset, CHUNK_BYTES, ended)
      if (r.data || r.next !== offset) {
        offset = r.next
        yield { type: 'output', data: r.data, offset }
        lastSent = now()
        if (offset < r.size) continue
      }
      if (ended && offset >= r.size) {
        yield { type: 'end', job: (await this.full(id)) ?? job }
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
