import { randomBytes } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { JobDetail, JobInfo, JobList, JobQuery, JobSource } from '../../src/api/types.ts'
import { jobProgress, jobRow, listJobs, projectOf, wasStopped } from '../../src/lib/jobs.ts'
import { FileHelper, localFiles, type FileInfo, type Files } from './files.ts'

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
export type JobRecord = Pick<JobInfo, 'id' | 'name' | 'command' | 'cwd' | 'pid' | 'runnerPid' | 'startedAt' | 'endedAt' | 'exitCode' | 'signal'> & {
  state: 'running' | 'done' | 'failed'
  /** its results as counted when it ended: a later run may write over the same files */
  results?: { files: string; done: number; lastAt?: number }
}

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
  /** the nodes whose GPUs it uses */
  nodes?: string[]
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
  if (Array.isArray(v.nodes)) out.nodes = v.nodes.filter((n) => typeof n === 'string')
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

function fileSize(file: string): number {
  try {
    return statSync(file).size
  } catch {
    return 0
  }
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

/**
 * `state`: the record on connect; `reset`: the log was started over or the command went on to its next one, and output
 * goes on from byte `offset` of that; `end`: the record once the job has ended and all its output was sent (the last event)
 */
export type JobEvent = { type: 'output'; data: string; offset: number } | { type: 'state' | 'end'; job: JobInfo } | { type: 'reset'; offset: number } | { type: 'ping' }

/** what a job's own files say about it, read now and then */
type Reading = Pick<JobInfo, 'progress' | 'log' | 'lastOutputAt' | 'lastLine'>

/** how long a running job's reading is used */
const READING_MS = 5_000
/** the same for one that failed: its files don't answer */
const RETRY_MS = 60_000
/** how long a request waits for a reading before it makes do with the last one */
const PATIENCE_MS = 1_000

export class JobStore {
  readonly dir: string
  private alive: (pid: number) => boolean
  private now: () => number
  /** reads what a job points to, which may be on a network mount; its output.log is read here */
  private files: Files & { close?(): void }
  /** ended jobs: their files don't change, short of a `job set`, which changes the folder's time */
  private ended = new Map<string, { stamp: number; job: JobInfo; track: JobTrack }>()
  private readings = new Map<string, { at: number; took: number; key: string; reading: Reading; failed: boolean }>()
  private reading = new Map<string, { since: number; work: Promise<void> }>()

  constructor(dir: string, alive: (pid: number) => boolean = pidAlive, now: () => number = Date.now, files: Files & { close?(): void } = new FileHelper()) {
    this.dir = dir
    this.alive = alive
    this.now = now
    this.files = files
  }

  close(): void {
    this.files.close?.()
  }

  private reader(file: string): Files {
    return file.startsWith(this.dir + path.sep) && path.basename(file) === 'output.log' ? localFiles : this.files
  }

  private info(file: string): Promise<FileInfo | null> {
    return this.reader(file).info(file)
  }

  private bytes(file: string, from: number, length: number): Promise<Uint8Array> {
    return this.reader(file).read(file, from, length)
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
    const { results, ...about } = rec
    const track = readJobTrack(this.dir, id)
    const state = rec.state === 'running' ? (this.alive(rec.runnerPid ?? rec.pid) ? 'running' : 'lost') : rec.state === 'failed' && wasStopped(rec) ? 'stopped' : rec.state
    const job: JobInfo = { ...about, state, project: track.project ?? projectOf(rec.name), ...(track.nodes?.length ? { nodes: track.nodes } : {}), ...(track.step ? { step: track.step } : {}), outputBytes: fileSize(jobFiles(this.dir, id).output) }
    if (results && results.files === track.progress) job.progress = { done: results.done, ...(track.total && { total: track.total }), ...(results.lastAt && { lastAt: results.lastAt }) }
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

  /** What the record of a job that ends keeps of its results, or undefined when it counts none. */
  async results(rec: JobRecord): Promise<JobRecord['results']> {
    const { progress: files } = readJobTrack(this.dir, rec.id)
    if (!files) return undefined
    const { done, lastAt } = jobProgress(await this.files.times(files), rec, this.now())
    return { files, done, ...(lastAt && { lastAt }) }
  }

  /** the log a job writes itself, when there is one to show */
  private async logOf(job: JobInfo, track: JobTrack): Promise<JobInfo['log']> {
    if (track.log) {
      const f = await this.info(track.log)
      return { file: track.log, bytes: f?.bytes ?? 0, writtenAt: f?.writtenAt ?? null, main: f !== null }
    }
    const found = await Promise.all(logsNamedIn(job.command).map(async ({ file, copy }) => ({ f: await this.info(file), copy })))
    // The one written last. Of those written in the last minute it is the one the command names last, so two that are
    // both being written don't take turns. One untouched since before the job started isn't its log.
    const at = (f: FileInfo) => Math.min(f.writtenAt, this.now() - 60_000)
    const [best] = found.flatMap(({ f, copy }) => (f && f.bytes > 0 && f.writtenAt >= job.startedAt - 1000 ? [{ f, copy }] : [])).reverse().sort((a, b) => at(b.f) - at(a.f))
    return best && { file: best.f.file, bytes: best.f.bytes, writtenAt: best.f.writtenAt, main: job.outputBytes === 0 || (!best.copy && best.f.bytes > job.outputBytes) }
  }

  private async read(job: JobInfo, track: JobTrack): Promise<Reading> {
    const out: Reading = {}
    if (track.progress && !job.progress) out.progress = jobProgress(await this.files.times(track.progress), { ...job, total: track.total }, this.now())
    const log = await this.logOf(job, track)
    if (log) out.log = log
    if (job.state === 'running') {
      const f = await this.info(log?.main ? log.file : jobFiles(this.dir, job.id).output)
      if (f?.bytes) {
        out.lastOutputAt = f.writtenAt
        const line = lastLineOf(decoder.decode(await this.bytes(f.file, Math.max(0, f.bytes - 4096), Math.min(4096, f.bytes))))
        if (line) out.lastLine = line
      }
    }
    return out
  }

  /** A job with what its own files say, read again once the last reading is `maxAge` old. While they don't answer it keeps that one, as `stale`. */
  private async full(id: string, maxAge = READING_MS): Promise<JobInfo | null> {
    const entry = this.load(id)
    if (!entry) return null
    const { job, track } = entry
    const key = `${entry.stamp} ${job.state}`
    const last = this.readings.get(id)
    const with_ = (r = last): JobInfo => ({ ...job, ...r?.reading, ...(r?.failed && { stale: true }) })
    // a slow count (thousands of files) is repeated less often
    if (last && last.key === key && this.now() - last.at < (last.failed ? RETRY_MS : Math.max(maxAge, last.took * 20))) return with_()
    let r = this.reading.get(id)
    if (r && performance.now() - r.since > PATIENCE_MS) return with_()
    if (!r) {
      const since = performance.now()
      const at = this.now()
      const keep = (reading: Reading, failed: boolean) => void this.readings.set(id, { at, took: performance.now() - since, key, reading, failed })
      const work = this.read(job, track)
        .then((reading) => keep(reading, false), () => keep(last?.reading ?? {}, true))
        .finally(() => this.reading.delete(id))
      r = { since, work }
      this.reading.set(id, r)
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([r.work, new Promise((resolve) => (timer = setTimeout(resolve, PATIENCE_MS)))])
    clearTimeout(timer)
    return with_(this.readings.get(id))
  }

  /** What the Jobs page shows: every running job, and the finished ones that match. */
  async query(q: JobQuery = {}): Promise<JobList> {
    const l = listJobs(this.list(), q, this.now())
    const running = await Promise.all(l.running.map(async (j) => jobRow((await this.full(j.id)) ?? j)))
    // a finished job whose record doesn't have its results: counted once
    const counted = async (j: JobInfo) => (!j.progress && this.load(j.id)?.track.progress ? await this.full(j.id, Infinity) : null) ?? j
    const finished = await Promise.all(l.finished.map(async (j) => jobRow(await counted(j))))
    return { ...l, running, finished, last: l.last && jobRow(l.last) }
  }

  /** The file `source` stands for; without one, the log when it tells more. Null when it is the log, and which file that is isn't known. */
  private file(job: JobInfo, source: JobSource = job.log?.main ? 'log' : 'output'): string | null {
    return source === 'log' ? (job.log?.file ?? readJobTrack(this.dir, job.id).log ?? null) : jobFiles(this.dir, job.id).output
  }

  /** The record and the last `tail` bytes of its log or output (capped at MAX_TAIL_BYTES), cut on character boundaries. */
  async detail(id: string, tail = TAIL_BYTES, source?: JobSource): Promise<JobDetail | null> {
    const job = await this.full(id, 1000)
    if (!job) return null
    const log = source === 'output' || (!source && !job.log?.main) ? null : this.file(job, 'log')
    const file = log ?? this.file(job, 'output')!
    const want = Math.min(Math.max(0, Math.floor(tail) || 0), MAX_TAIL_BYTES)
    const size = want ? ((await this.info(file))?.bytes ?? 0) : log ? (job.log?.bytes ?? 0) : job.outputBytes
    const at = Math.max(0, size - want)
    const buf = size > at ? await this.bytes(file, at, size - at) : new Uint8Array()
    const skip = at > 0 ? leadingContinuation(buf) : 0
    const end = job.state === 'running' ? completeUtf8Length(buf) : buf.length
    return { job, source: log ? 'log' : 'output', output: decoder.decode(buf.subarray(skip, Math.max(skip, end))), start: at + skip, offset: at + Math.max(skip, end) }
  }

  /**
   * Up to `max` bytes of a file from byte `from`. Unless `final`, a character cut off at the end is left for the next
   * read. `next` is where the returned text ends. Null when there is no such file.
   */
  async readFrom(file: string, from: number, max = CHUNK_BYTES, final = false): Promise<{ data: string; next: number; size: number; inode: number } | null> {
    const f = await this.info(file)
    if (!f) return null
    const { bytes: size, inode } = f
    const start = Math.max(0, Math.floor(from) || 0)
    if (start >= size) return { data: '', next: start, size, inode }
    const bytes = await this.bytes(file, start, Math.min(Math.max(1, max), size - start))
    // a chunk that stops before the end of the file may split a character too
    const end = final && start + bytes.length >= size ? bytes.length : completeUtf8Length(bytes)
    return { data: decoder.decode(bytes.subarray(0, end)), next: start + end, size, inode }
  }

  /**
   * Follow a job's log or output from byte `from`: its record first, then output as it is appended (polled every
   * `pollMs`), a ping after `heartbeatMs` of quiet, and the record again (`end`) once the job has ended and every byte
   * has been sent. A log that was emptied or replaced is sent from its new start and the command's next log from near
   * its end, both after a `reset`; one that is missing or doesn't answer is waited for. Ends early when `aborted()`
   * turns true or the job disappears.
   */
  async *follow(id: string, from: number, opts: { aborted: () => boolean; source?: JobSource; pollMs?: number; heartbeatMs?: number; now?: () => number }): AsyncGenerator<JobEvent> {
    const pollMs = opts.pollMs ?? 500
    const heartbeatMs = opts.heartbeatMs ?? 15_000
    const now = opts.now ?? Date.now
    const first = await this.full(id)
    if (!first) return
    yield { type: 'state', job: first }
    const source = opts.source ?? (first.log?.main ? 'log' : 'output')
    let file: string | null = null
    let offset = Math.max(0, Math.floor(from) || 0)
    let inode: number | undefined
    let lastSent = now()
    while (!opts.aborted()) {
      const job = source === 'log' ? await this.full(id) : this.get(id)
      if (!job) return
      // read the state before the output: a job that ended has flushed everything it wrote
      const ended = job.state !== 'running'
      // null while it isn't known which file the log is: never go on in the output instead, `from` is a place in the log
      const named = this.file(job, source)
      if (file && named && named !== file && !ended) {
        file = named
        inode = undefined
        offset = Math.max(0, ((await this.info(file).catch(() => null))?.bytes ?? 0) - TAIL_BYTES)
        yield { type: 'reset', offset }
      }
      file ??= named
      const r = file === null ? undefined : await this.readFrom(file, offset, CHUNK_BYTES, ended).catch(() => undefined)
      if (r && !ended && (r.size < offset || (inode !== undefined && r.inode !== inode))) {
        offset = 0
        inode = r.inode
        yield { type: 'reset', offset }
        continue
      }
      inode = r?.inode ?? inode
      if (r && r.next !== offset) {
        offset = r.next
        yield { type: 'output', data: r.data, offset }
        lastSent = now()
        if (offset < r.size) continue
      }
      if (ended) {
        yield { type: 'end', job: (await this.full(id)) ?? job }
        return
      }
      if (now() - lastSent >= heartbeatMs) {
        yield { type: 'ping' }
        lastSent = now()
      }
      // what didn't answer is asked less often
      await new Promise((resolve) => setTimeout(resolve, r === undefined ? pollMs * 4 : pollMs))
    }
  }
}
