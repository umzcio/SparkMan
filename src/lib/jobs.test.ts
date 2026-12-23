import { describe, expect, it } from 'vitest'
import type { JobInfo } from '@/api/types'
import { finishText, jobProgress, leftText, listJobs, projectOf } from './jobs'

const MIN = 60_000
const HOUR = 60 * MIN
const NOW = new Date(2026, 0, 6, 14, 2).getTime() // a Tuesday

const job = (id: string, patch: Partial<JobInfo> = {}): JobInfo => ({
  id, name: `Atlas 2x: ${id}`, project: 'Atlas', command: ['bash', `${id}.sh`], pid: 1, startedAt: NOW - 5 * HOUR, endedAt: NOW - HOUR, state: 'done', exitCode: 0, outputBytes: 0, ...patch,
})

describe('projectOf', () => {
  it('is the start of the name', () => {
    expect(['Atlas 2x: canary', 'gate-0127', 'EVAL2', 'r1.1/r2.1 build', ' speed: x'].map(projectOf)).toEqual(['Atlas', 'gate', 'EVAL2', 'r1.1', 'speed'])
    expect(projectOf('-- odd')).toBe('-- odd')
  })
})

describe('jobProgress', () => {
  const running = { startedAt: NOW - 100 * HOUR, state: 'running' as const, total: 20 }
  const every = (n: number, gap: number, last = 0) => Array.from({ length: n }, (_, i) => NOW - last - (n - 1 - i) * gap)

  it('needs five results before it says how long', () => {
    expect(jobProgress(every(4, HOUR), running, NOW)).toEqual({ done: 4, total: 20, lastAt: NOW })
    expect(jobProgress([], running, NOW)).toEqual({ done: 0, total: 20 })
    expect(jobProgress(every(5, HOUR), running, NOW)).toMatchObject({ done: 5, perHour: 1, left: [15 * HOUR, 16 * HOUR] })
  })

  it('widens with an uneven pace', () => {
    const [a, b] = jobProgress(every(10, HOUR), running, NOW).left!
    const uneven = [9, 8.9, 8.8, 5, 4.9, 4.8, 4.7, 0.2, 0.1, 0].map((h) => NOW - h * HOUR)
    const [c, d] = jobProgress(uneven, running, NOW).left!
    expect(c).toBeLessThan(a)
    expect(d).toBeGreaterThan(b)
  })

  it('says when nothing has come in for over twice the longest wait', () => {
    expect(jobProgress(every(6, HOUR, 1.9 * HOUR), running, NOW).slow).toBeUndefined()
    expect(jobProgress(every(6, HOUR, 2.1 * HOUR), running, NOW).slow).toBe(true)
    // all in: it is finishing, not stuck
    expect(jobProgress(every(20, HOUR, 9 * HOUR), running, NOW)).not.toHaveProperty('slow')
    expect(jobProgress(every(20, HOUR, 9 * HOUR), running, NOW)).not.toHaveProperty('left')
  })

  it('works without a total', () => {
    const p = jobProgress(every(6, HOUR), { ...running, total: undefined }, NOW)
    expect(p).toEqual({ done: 6, lastAt: NOW, perHour: 1 })
  })
})

describe('time left as text', () => {
  it('uses the unit the end of the range needs', () => {
    expect(leftText([13.2 * HOUR, 18.7 * HOUR])).toBe('13–19 h')
    expect(leftText([25 * MIN, 41 * MIN])).toBe('25–41 min')
    expect(leftText([1.8 * HOUR, 2.2 * HOUR])).toBe('about 2 h')
    expect(leftText([0, 3 * HOUR])).toBe('up to 3 h')
    expect(leftText([30 * HOUR, 70 * HOUR])).toBe('1–3 days')
    expect(leftText([0, 1000])).toBe('up to 1 min')
  })

  it('names the day when it is not today', () => {
    expect(finishText([20 * MIN, 50 * MIN], NOW)).toBe('14:20–14:50')
    expect(finishText([16 * HOUR, 22 * HOUR], NOW)).toBe('Wed 06:00–12:00')
    expect(finishText([8 * HOUR, 14 * HOUR], NOW)).toBe('Tue 22:00 – Wed 04:00')
    expect(finishText([8 * 24 * HOUR, 9 * 24 * HOUR], NOW)).toBe('Jan 14 14:00 – Jan 15 14:00')
  })
})

describe('listJobs', () => {
  const all = [
    job('a', { state: 'running', endedAt: undefined }),
    job('b', { startedAt: NOW - 90 * HOUR, endedAt: NOW - MIN, project: 'atlas' }),
    job('c', { endedAt: NOW - 2 * HOUR, state: 'failed', exitCode: 1, project: 'Vega', name: 'Vega gate' }),
    job('d', { startedAt: NOW - 50 * HOUR, endedAt: NOW - 49 * HOUR, state: 'stopped' }),
    job('e', { startedAt: NOW - 3 * HOUR, endedAt: undefined, state: 'lost' }),
  ]
  const ids = (q: Parameters<typeof listJobs>[1]) => listJobs(all, q, NOW).finished.map((j) => j.id)

  it('puts running jobs apart and sorts the rest by when they ended', () => {
    const l = listJobs(all, {}, NOW)
    expect(l.running.map((j) => j.id)).toEqual(['a'])
    expect(l.finished.map((j) => j.id)).toEqual(['b', 'c', 'e', 'd'])
    expect(l).toMatchObject({ matching: 4, total: 4, day: { done: 1, failed: 1, stopped: 0, lost: 1 }, last: { id: 'b' } })
    // one project however its name was typed, named as in its latest job
    expect(l.projects).toEqual([{ id: 'atlas', name: 'atlas', jobs: 3 }, { id: 'vega', name: 'Vega', jobs: 1 }])
  })

  it('filters by words, project and result, and says how many match', () => {
    expect(ids({ text: 'GATE vega' })).toEqual(['c'])
    expect(ids({ text: 'd.sh' })).toEqual(['d'])
    expect(ids({ project: 'Atlas' })).toEqual(['b', 'e', 'd'])
    expect(ids({ project: 'atlas', state: 'stopped' })).toEqual(['d'])
    expect(listJobs(all, { limit: 1 }, NOW)).toMatchObject({ matching: 4, finished: [{ id: 'b' }] })
  })
})
