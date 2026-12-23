import type { Job, JobProgress } from '@/api/types'
import { formatDuration } from '@/lib/format'
import { finishText, leftText } from '@/lib/jobs'

/** how much output to load when a job is opened, and when the reader asks for more */
export const FIRST_TAIL = 64 * 1024
export const FULL_TAIL = 2 * 1024 * 1024

/** how long it ran, or has been running; lost jobs have no end to measure to */
export function jobDuration(job: Job, now: number): string {
  if (job.state === 'lost') return '—'
  return formatDuration(Math.max(0, (job.endedAt ?? now) - job.startedAt))
}

/** argv as you would type it in a shell */
export function commandLine(argv: string[]): string {
  return argv.map((a) => (/^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`)).join(' ')
}

export const percentDone = (p: JobProgress) => (p.total ? Math.min(100, (p.done / p.total) * 100) : null)

/** Time left and when that is, or why there is none yet. */
export function timeLeft(p: JobProgress | undefined, now: number): { value: string; hint: string | null } {
  if (!p) return { value: '—', hint: null }
  if (p.left) return { value: leftText(p.left), hint: finishText(p.left, now) }
  if (p.total === undefined) return { value: '—', hint: null }
  return { value: '—', hint: p.done >= p.total ? 'all results are in' : 'after 5 results' }
}
