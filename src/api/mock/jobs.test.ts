import { describe, expect, it } from 'vitest'
import { MockJobs } from './jobs'

describe('MockJobs', () => {
  it('has one job of each state, newest first, and the running one grows then finishes', () => {
    const t0 = 1_800_000_000_000
    const m = new MockJobs(t0)
    const jobs = m.list(t0)
    expect(jobs.map((j) => j.state)).toEqual(['running', 'lost', 'done', 'failed'])
    expect([...jobs].sort((a, b) => b.startedAt - a.startedAt)).toEqual(jobs)
    const id = jobs[0].id
    const early = m.detail(id, undefined, t0)!
    const later = m.detail(id, undefined, t0 + 10_000)!
    expect(later.offset).toBeGreaterThan(early.offset)
    expect(m.detail(id, undefined, t0 + 3_600_000)!.job).toMatchObject({ state: 'done', exitCode: 0 })
    expect(m.detail('job-none-000000')).toBeNull()
  })

  it('returns a tail with the offset it starts at', () => {
    const m = new MockJobs()
    const build = m.list().find((j) => j.state === 'done')!
    const d = m.detail(build.id, 100)!
    expect(d.output).toHaveLength(100)
    expect(d.start + 100).toBe(d.offset)
  })

  it('streams a finished job: the rest of its output, then its record', async () => {
    const m = new MockJobs()
    const failed = m.list().find((j) => j.state === 'failed')!
    const got: string[] = []
    await new Promise<void>((resolve) => {
      m.stream(failed.id, failed.outputBytes - 10, {
        onOutput: (data) => got.push(data),
        onState: (job) => {
          expect(job.state).toBe('failed')
          resolve()
        },
      })
    })
    expect(got.join('')).toHaveLength(10)
  })
})
