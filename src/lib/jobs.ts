import type { EndedJobState, Job, JobInfo, JobList, JobProgress, JobQuery } from '../api/types.ts'

// What the server, its command line, the simulator and the pages share about jobs.

const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR

/** the signals that ask a program to stop, and the exit code a shell gives for each */
const STOPS: Record<string, number> = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 }

/** Whether a failed job was stopped by someone. SIGKILL isn't one of these: the kernel sends it when memory runs out. */
export const wasStopped = (j: { exitCode?: number; signal?: string }): boolean => (j.signal ? j.signal in STOPS : Object.values(STOPS).includes(j.exitCode ?? 0))

/** The project of a job that doesn't name one: the start of its name, "Atlas 2x: canary" → "Atlas". */
export const projectOf = (name: string): string => /^[^\s:/_-]+/.exec(name.trim())?.[0] ?? name.trim()

/** results needed before their pace says anything */
const ENOUGH = 5

/**
 * How far a job is, from when each of its results was finished.
 *
 * The time left is what remains at the average pace since the first result: a job may wait for hours before that one.
 * Around it, the range widens with how uneven the pace has been and how few results there are, and its end adds the
 * longest wait so far, because the last results are often the slow ones. Replayed over 44 finished benchmark runs of
 * 30 to 89 tasks, the real end was inside it 80% of the time.
 */
export function jobProgress(finished: readonly number[], job: Pick<Job, 'startedAt' | 'endedAt' | 'state'> & { total?: number }, now: number): JobProgress {
  // a file written after the job ended belongs to a later one
  const times = finished.filter((t) => t <= (job.endedAt ?? Infinity) + MIN).sort((a, b) => a - b)
  const out: JobProgress = { done: times.length }
  if (job.total !== undefined) out.total = job.total
  if (times.length) out.lastAt = times[times.length - 1]
  // results from before the start (a resumed run) are done, but say nothing about this job's pace
  const own = times.filter((t) => t >= job.startedAt)
  if (job.state !== 'running' || own.length < ENOUGH) return out

  const gaps = own.slice(1).map((t, i) => t - own[i])
  const longest = Math.max(...gaps)
  const wait = now - own[own.length - 1]
  const pace = (now - own[0]) / gaps.length
  out.perHour = HOUR / Math.max(1, pace)
  const left = job.total === undefined ? null : job.total - times.length
  if (left !== null && left <= 0) return out
  if (wait > Math.max(2 * longest, MIN)) out.slow = true
  if (left !== null) {
    const mean = gaps.reduce((a, b) => a + b, 0) / gaps.length
    const uneven = mean ? Math.sqrt(gaps.reduce((a, g) => a + (g - mean) ** 2, 0) / gaps.length) / mean : 1
    const spread = 1.28 * uneven * Math.sqrt(1 / gaps.length + 1 / left)
    out.left = [left * pace * Math.max(0, 1 - spread), left * pace * (1 + spread) + Math.max(longest, wait)]
  }
  return out
}

/** Time left: "13–19 h", "about 2 h", "up to 40 min" */
export function leftText([soonest, latest]: [number, number]): string {
  const [ms, unit] = latest < 90 * MIN ? [MIN, 'min'] : latest < 2 * DAY ? [HOUR, 'h'] : [DAY, 'days']
  const a = Math.round(soonest / ms)
  const b = Math.max(1, Math.round(latest / ms))
  return `${a === b ? `about ${b}` : a === 0 ? `up to ${b}` : `${a}–${b}`} ${unit}`
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const clock = (d: Date) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`

/** When that is: "21:30–23:00" today, "Wed 06:00–12:30", "Tue 22:00 – Wed 04:00", rounded to what the range can tell. */
export function finishText([soonest, latest]: [number, number], now: number): string {
  const step = latest - soonest > 3 * HOUR ? 30 * MIN : 5 * MIN
  const at = (ms: number) => new Date(Math.round((now + ms) / step) * step)
  const [a, b] = [at(soonest), at(latest)]
  const day = (d: Date) => (d.getTime() - now > 6 * DAY ? `${MONTHS[d.getMonth()]} ${d.getDate()}` : WEEKDAYS[d.getDay()])
  const same = (x: Date, y: Date) => x.toDateString() === y.toDateString()
  if (!same(a, b)) return `${day(a)} ${clock(a)} – ${day(b)} ${clock(b)}`
  return `${same(a, new Date(now)) ? '' : `${day(a)} `}${clock(a)}${a.getTime() === b.getTime() ? '' : `–${clock(b)}`}`
}

/** "38 of 89", "38 so far" */
export const doneText = (p: Pick<JobProgress, 'done' | 'total'>): string => (p.total === undefined ? `${p.done} so far` : `${p.done} of ${p.total}`)

/** finished jobs the page shows at first, and adds each time more are asked for */
export const JOB_PAGE = 50

/** The list the Jobs page shows, from every job: the newest first, finished ones by when they ended. */
export function listJobs(all: readonly JobInfo[], q: JobQuery, now: number): Omit<JobList, 'running' | 'finished' | 'last'> & { running: JobInfo[]; finished: JobInfo[]; last: JobInfo | null } {
  const at = (j: JobInfo) => j.endedAt ?? j.startedAt
  const running = all.filter((j) => j.state === 'running').sort((a, b) => b.startedAt - a.startedAt)
  const ended = all.filter((j) => j.state !== 'running').sort((a, b) => at(b) - at(a))
  const words = (q.text ?? '').toLowerCase().split(/\s+/).filter(Boolean)
  const project = q.project?.toLowerCase()
  const matches = ended.filter((j) => {
    if (q.state && j.state !== q.state) return false
    if (project && j.project.toLowerCase() !== project) return false
    if (!words.length) return true
    const text = `${j.name}\n${j.project}\n${j.id}\n${j.command.join(' ')}`.toLowerCase()
    return words.every((w) => text.includes(w))
  })
  const projects = new Map<string, { id: string; name: string; jobs: number }>()
  const day: Record<EndedJobState, number> = { done: 0, failed: 0, stopped: 0, lost: 0 }
  for (const j of ended) {
    const id = j.project.toLowerCase()
    const p = projects.get(id)
    if (p) p.jobs++
    else projects.set(id, { id, name: j.project, jobs: 1 })
    if (now - at(j) < DAY) day[j.state as EndedJobState]++
  }
  const last = ended.find((j) => j.endedAt !== undefined) ?? null
  return { running, finished: matches.slice(0, q.limit ?? JOB_PAGE), matching: matches.length, total: ended.length, projects: [...projects.values()], day, last }
}

/** A job as the list carries it: without its command line, which can be long. */
export function jobRow({ command: _c, cwd: _d, pid: _p, runnerPid: _r, outputBytes: _o, log: _l, ...job }: JobInfo): Job {
  return job
}
