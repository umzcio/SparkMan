import { describe, expect, it } from 'vitest'
import { MockJobs } from './jobs'

describe('MockJobs', () => {
  it('has jobs in every state, and the running benchmark grows then finishes', () => {
    const t0 = 1_800_000_000_000
    const m = new MockJobs(t0)
    const l = m.query({ limit: 500 }, t0)
    expect(l.running.map((j) => j.project)).toEqual(['decode', 'Nova', 'Atlas'])
    expect(new Set(l.finished.map((j) => j.state))).toEqual(new Set(['lost', 'done', 'failed', 'stopped']))
    expect(new Set([...l.running, ...l.finished].map((j) => j.id)).size).toBe(l.running.length + l.total)
    const id = l.running[0].id
    const early = m.detail(id, {}, t0)!
    const later = m.detail(id, {}, t0 + 10_000)!
    expect(later.offset).toBeGreaterThan(early.offset)
    expect(m.detail(id, {}, t0 + 3_600_000)!.job).toMatchObject({ state: 'done', exitCode: 0 })
    expect(m.detail('job-none-000000')).toBeNull()
  })

  it('has a suite with progress and its own log', () => {
    const m = new MockJobs()
    const suite = m.query().running[2]
    expect(suite.progress).toMatchObject({ done: 38, total: 89 })
    expect(suite.progress!.left![0]).toBeLessThan(suite.progress!.left![1])
    expect(m.detail(suite.id)).toMatchObject({ source: 'log', start: 0 })
    expect(m.detail(suite.id, { source: 'output' })!.output).toContain('server ready')
  })

  it('returns a tail with the offset it starts at', () => {
    const m = new MockJobs()
    const build = m.query({ text: 'engine build', state: 'done' }).finished[0]
    const d = m.detail(build.id, { tail: 100 })!
    expect(d.output).toHaveLength(100)
    expect(d.start + 100).toBe(d.offset)
  })

  it('streams a finished job: the rest of its output, then its record', async () => {
    const m = new MockJobs()
    const failed = m.query({ state: 'failed' }).finished[0]
    const got: string[] = []
    await new Promise<void>((resolve) => {
      m.stream(failed.id, m.detail(failed.id)!.offset - 10, 'output', {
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
