import { describe, expect, it } from 'vitest'
import type { SuiteRun, SuiteStage } from '@/api/types'
import { stageLeft, suiteEta } from './suite-eta'

const st = (id: SuiteStage['id'], status: SuiteStage['status'], estimateMs: number, startedAt: number | null = null): SuiteStage => ({ id, label: id, status, detail: null, progress: 0, hosts: [], startedAt, finishedAt: null, estimateMs, resultIds: [] })
const MIN = 60_000

describe('suite ETA', () => {
  it('a running stage has its estimate less the time it ran, at least a minute', () => {
    expect(stageLeft(st('speed', 'running', 10 * MIN, 0), 4 * MIN)).toBe(6 * MIN)
    expect(stageLeft(st('speed', 'running', 10 * MIN, 0), 30 * MIN)).toBe(MIN)
    expect(stageLeft(st('speed', 'done', 10 * MIN, 0), 1)).toBe(0)
  })

  it('Tier 2 runs beside the first replica\'s own stages, so the later path decides', () => {
    const run = {
      status: 'running',
      stages: [st('prepare', 'done', 2 * MIN), st('speed', 'running', 10 * MIN, 0), st('gates', 'pending', 15 * MIN), st('quality', 'pending', 25 * MIN), st('tool-eval', 'pending', 20 * MIN), st('load', 'pending', 40 * MIN), st('tier2', 'pending', 600 * MIN), st('cleanup', 'pending', 2 * MIN)],
    } as SuiteRun
    expect(suiteEta(run, 5 * MIN)).toBe(5 * MIN + 5 * MIN + 15 * MIN + 600 * MIN + 2 * MIN)
    expect(suiteEta({ ...run, status: 'done' }, 0)).toBeNull()
  })
})
