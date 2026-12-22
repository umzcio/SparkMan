import { describe, expect, it } from 'vitest'
import type { BenchRun, QualityBenchResult } from '@/api/types'
import { comparable, compareQuality, formatPValue } from './compare'
import { benchSummaryText, configSummary, headline } from './summary'

const base: Omit<BenchRun, 'kind' | 'config' | 'result'> = {
  id: 'bench-1', scope: 'replica', nodeIds: ['spark-03'], nodeId: 'spark-03', deploymentId: 'dep-gptoss120', model: 'gpt-oss-120b', engine: 'vLLM', quant: 'MXFP4', contextLength: 131072,
  status: 'completed', progress: 1, stage: null, startedAt: new Date(2026, 9, 8, 15, 0, 0).getTime(), finishedAt: new Date(2026, 9, 8, 15, 0, 6).getTime(), error: null,
}

const quality = (passed: Record<'qa' | 'gsm8k', boolean[]>): QualityBenchResult => {
  const categories = (['qa', 'gsm8k'] as const).map((category) => {
    const p = passed[category]
    const correct = p.filter(Boolean).length
    return { category, items: p.length, correct, percent: (correct / p.length) * 100, meanCompletionTokens: 10, hitMaxTokens: 0, passed: p }
  })
  return { kind: 'quality', categories, overall: (categories[0].percent + categories[1].percent) / 2 }
}

describe('bench summaries', () => {
  it('decode: headline is the peak level, summary lists every level', () => {
    const run: BenchRun = {
      ...base, kind: 'decode', config: { kind: 'decode', concurrency: [1, 4], maxTokens: 500, promptType: 'code' },
      result: { kind: 'decode', levels: [
        { concurrency: 1, aggregateTokS: 58.2, perStreamTokS: 58.2, ttftP50Ms: 90, completionTokens: 480, durationMs: 8000 },
        { concurrency: 4, aggregateTokS: 171.5, perStreamTokS: 42.9, ttftP50Ms: 130, completionTokens: 1950, durationMs: 11000 },
      ] },
    }
    expect(headline(run)).toBe('peak 172 tok/s @ 4×')
    // from before temperature and thinking could be set: they were 0 and off
    expect(configSummary(run)).toBe('1/4 streams · 500 tok · Code · T 0')
    expect(configSummary({ ...run, config: { kind: 'decode', concurrency: [1], maxTokens: 400, promptType: 'prose', temperature: 1, thinking: true } })).toBe('1 stream · 400 tok · Prose · T 1 · thinking')
    const text = benchSummaryText(run)
    expect(text).toContain('SparkMan Decode bench — gpt-oss-120b (vLLM, MXFP4) on spark-03')
    expect(text).toContain('completed in 6.0 s')
    expect(text).toMatch(/^4\s+171\.5\s+42\.9\s+130 ms$/m)
  })

  it('quality and running runs without results', () => {
    const run: BenchRun = { ...base, kind: 'quality', config: { kind: 'quality', categories: ['qa', 'gsm8k'] }, result: quality({ qa: [true, false], gsm8k: [true, true] }) }
    expect(headline(run)).toBe('overall 75.0%')
    expect(benchSummaryText(run)).toContain('Overall (mean of categories): 75.0%')
    expect(headline({ ...run, status: 'running', result: { kind: 'quality', categories: [], overall: null } })).toBeNull()
  })
})

describe('compareQuality', () => {
  it('pairs shared categories item by item', () => {
    const a = quality({ qa: [true, true, false, false], gsm8k: [true, true, true, true] })
    const b = quality({ qa: [true, false, true, false], gsm8k: [true, true, true, false] })
    const c = compareQuality(a, b)
    expect(c).toMatchObject({ paired: 8, onlyA: 2, onlyB: 1, bothRight: 4, bothWrong: 1, withinNoise: true })
    expect(c.rows.map((r) => [r.category, r.delta])).toEqual([['qa', 0], ['gsm8k', -25]])
    expect(c.scoreA).toBeCloseTo(75)
    expect(c.scoreB).toBeCloseTo(62.5)
  })

  it('ignores categories only one run has', () => {
    const a = quality({ qa: [true], gsm8k: [true] })
    const b: QualityBenchResult = { ...quality({ qa: [false], gsm8k: [false] }) }
    b.categories = b.categories.filter((x) => x.category === 'qa')
    expect(compareQuality(a, b)).toMatchObject({ paired: 1, onlyA: 1, rows: [{ category: 'qa' }] })
  })

  it('leaves out items one of the runs didn’t score, instead of counting them wrong', () => {
    const a = quality({ qa: [true, true, true, false], gsm8k: [true] })
    const b = quality({ qa: [true, false, true, false], gsm8k: [true] })
    b.categories[0].passed = [true, null, null, false]
    expect(compareQuality(a, b)).toMatchObject({ paired: 3, excluded: 2, onlyA: 0, onlyB: 0, bothRight: 2, bothWrong: 1 })
  })

  it('pairs runs only when the questions and the scoring rules match', () => {
    const run = (suiteVersion?: number, scoringVersion?: number): QualityBenchResult => ({ ...quality({ qa: [true], gsm8k: [true] }), suiteVersion, scoringVersion })
    expect(comparable(run(2, 5), run(2, 5))).toBe(true)
    expect(comparable(run(2, 5), run(2, 4))).toBe(false)
    // runs from before the scoring version was kept: suite 1 was scored by v2, suite 2 by v4
    expect(comparable(run(), run(1, 2))).toBe(true)
    expect(comparable(run(2), run(2, 4))).toBe(true)
    expect(comparable(run(), run(2))).toBe(false)
  })

  it('formats p-values', () => {
    expect(formatPValue(0.0312)).toBe('p = 0.031')
    expect(formatPValue(0.00001)).toBe('p < 0.001')
  })
})
