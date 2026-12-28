// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { notQuiet, sameProject, type Sample } from './quiet.ts'

const MIN = 60_000
const now = 100 * MIN
/** a sample every 5 s over the last 15 minutes; `at` says the load that many minutes ago */
const load = (at: (ago: number) => number): Sample[] =>
  Array.from({ length: 180 }, (_, i) => now - 15 * MIN + (i + 1) * 5000).map((t) => ({ t, gpuUtil: at((now - t) / MIN) }))
const span = (from: number, to: number | null) => ({ from: now - from * MIN, to: to === null ? null : now - to * MIN })
const none = { launchers: [], jobs: () => [] }

describe('notQuiet', () => {
  it('counts load as before when none of it is known to be the project’s own', () => {
    expect(notQuiet('n1', load((ago) => (ago > 9 ? 90 : 0)), none, now)).toBe("n1's GPU was 36% busy over the last 15 minutes")
    expect(notQuiet('n1', load((ago) => (ago > 13 ? 90 : 0)), none, now)).toBeNull()
    expect(notQuiet('n1', [], none, now)).toBeNull()
  })

  it('leaves out the time its own launchers ran, up to a moment ago', () => {
    expect(notQuiet('n1', load((ago) => (ago > 1 ? 90 : 0)), { ...none, launchers: [span(20, 1)] }, now)).toBeNull()
    // the reading that trails the stop
    expect(notQuiet('n1', load(() => 90), { ...none, launchers: [span(20, 0.4)] }, now)).toBeNull()
  })

  it('still refuses for what others did, before or after them', () => {
    const own = { ...none, launchers: [span(5, 2)] }
    expect(notQuiet('n1', load((ago) => (ago > 2 ? 90 : 0)), own, now)).toBe("n1's GPU was 60% busy over the last 15 minutes, not counting the project's own runs")
    expect(notQuiet('n1', load(() => 50), { ...none, launchers: [span(20, 8)] }, now)).toMatch(/2[4-6]% busy/)
  })

  it('leaves out its own jobs once the GPU is quiet', () => {
    const jobs = () => [{ name: 'atlas: probe', startedAt: now - 40 * MIN }]
    expect(notQuiet('n1', load((ago) => (ago > 1.5 ? 90 : 0)), { launchers: [], jobs }, now)).toBeNull()
    expect(notQuiet('n1', load(() => 90), { launchers: [], jobs }, now)).toBe('n1\'s GPU is still busy (90% in the last minute) with the project\'s own job "atlas: probe"')
  })

  it('doesn’t look for jobs when it needn’t', () => {
    const jobs = vi.fn(() => [])
    notQuiet('n1', load(() => 5), { launchers: [], jobs }, now)
    notQuiet('n1', load(() => 90), { launchers: [span(20, 0)], jobs }, now)
    expect(jobs).not.toHaveBeenCalled()
  })
})

it('takes no project for none, not for the same one', () => {
  expect(sameProject('', '')).toBe(false)
  expect(sameProject(undefined, null)).toBe(false)
  expect(sameProject('Atlas ', 'atlas')).toBe(true)
  expect(sameProject('atlas', 'nova')).toBe(false)
})
