// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { generatedTokens, TokenCounters } from './engine-metrics.ts'

describe('generatedTokens', () => {
  it('reads each engine’s counter and sums label sets', () => {
    expect(generatedTokens('# TYPE vllm:generation_tokens_total counter\nvllm:generation_tokens_total{engine="0",model_name="q"} 9256.0\nvllm:generation_tokens_created{engine="0"} 1.79e+09\n')).toBe(9256)
    expect(generatedTokens('tensorfold:generation_tokens_total 27042\ntensorfold_health:completion_tokens_total 27042\n')).toBe(27042)
    // TensorFold's tokens of requests still streaming count too
    expect(generatedTokens('tensorfold:generation_tokens_running 1178\ntensorfold:generation_tokens_total 67738\n')).toBe(68916)
    expect(generatedTokens('sglang:generation_tokens_total{model_name="a"} 10\nsglang:generation_tokens_total{model_name="b"} 5\n')).toBe(15)
    expect(generatedTokens('process_cpu_seconds_total 3\n')).toBeNull()
  })
})

describe('TokenCounters', () => {
  it('rates over the last minute and starts over when the server restarts', () => {
    const c = new TokenCounters()
    c.record('a', 0, 1000)
    expect(c.rate('a')).toBeNull()
    c.record('a', 15_000, 1600)
    expect(c.rate('a')).toBe(40)
    for (let t = 30_000; t <= 90_000; t += 15_000) c.record('a', t, 1600 + (t - 15_000) / 1000)
    // 15 s → 90 s holds 1600 → 1675; the minute from 30 s on is 1615 → 1675
    expect(c.rate('a')).toBe(1)
    c.record('a', 105_000, 10)
    expect(c.rate('a')).toBeNull()
    c.record('a', 120_000, 10)
    expect(c.rate('a')).toBe(0)
    c.record('a', 135_000, null)
    expect(c.rate('a')).toBeNull()
  })

  it('tells a rate that is still coming from a counter that is not there', () => {
    const c = new TokenCounters()
    expect(c.pending('a', 0)).toBe(true)
    c.record('a', 0, 1000)
    expect(c.pending('a', 0)).toBe(true)
    c.record('a', 15_000, 1600)
    // one missed reading, then it is back
    c.record('a', 30_000, undefined)
    expect([c.rate('a'), c.pending('a', 30_000)]).toEqual([null, true])
    // gone quiet for good
    expect(c.pending('a', 75_000)).toBe(false)
    c.record('b', 0, undefined)
    c.record('b', 45_000, undefined)
    expect([c.pending('b', 45_000), c.pending('b', 60_000)]).toEqual([true, false])
    // it answered, without a counter
    c.record('c', 0, null)
    expect(c.pending('c', 0)).toBe(false)
    c.keep(new Set(['a']))
    expect(c.pending('c', 0)).toBe(true)
  })
})
