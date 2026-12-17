// @vitest-environment node
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { LOAD_RULE, judge, runLoadSweep } from './load.ts'

/** A stand-in aiperf: per-user speed 60/c tok/s, TTFT 400*c ms, throughput 60 tok/s per level; errors from 32 up. */
function fakeAiperf(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'aiperf-'))
  const bin = path.join(dir, 'aiperf')
  writeFileSync(bin, `#!/usr/bin/env python3
import json, os, sys
a = sys.argv[1:]
assert a[0] == 'profile'
c = int(a[a.index('--concurrency') + 1]); out = a[a.index('--artifact-dir') + 1]
assert '--streaming' in a and '--no-gpu-telemetry' in a and a[a.index('--endpoint-type') + 1] == 'chat'
j = {'request_count': {'unit': 'requests', 'avg': 4 * c},
     'output_token_throughput': {'unit': 'tokens/sec', 'avg': 60.0 * c / (1 + c / 8)},
     'output_token_throughput_per_user': {'unit': 'tokens/sec/user', 'avg': 60.0 / c, 'p50': 60.0 / c},
     'time_to_first_token': {'unit': 'ms', 'avg': 300 * c, 'p50': 300 * c, 'p95': 400 * c}}
if c >= 32: j['error_request_count'] = {'unit': 'requests', 'avg': 3}
os.makedirs(out, exist_ok=True)
json.dump(j, open(os.path.join(out, 'profile_export_aiperf.json'), 'w'))
`)
  chmodSync(bin, 0o755)
  return bin
}

const base = { model: 'm', url: 'http://head:8000', tokenizer: '/models/m' }

describe('load sweep', () => {
  it('without AIPerf the step ends "AIPerf not installed" and reports no level', async () => {
    const r = await runLoadSweep({ ...base, bin: '/nonexistent/aiperf', outDir: mkdtempSync(path.join(os.tmpdir(), 'l-')) })
    expect(r).toMatchObject({ status: 'skipped', detail: 'AIPerf not installed', held: null })
    expect((await runLoadSweep({ ...base, bin: null, outDir: '/tmp' })).detail).toBe('AIPerf not installed')
  })

  it('climbs until a level misses the rule and credits the last level held, with power from the samples', async () => {
    let t = 0
    const r = await runLoadSweep({ ...base, bin: fakeAiperf(), outDir: mkdtempSync(path.join(os.tmpdir(), 'l-')), now: () => (t += 1000), power: () => 200 })
    // per-user 60, 30, 15, 7.5: 8 streams falls under 10 tok/s
    expect(r.levels.map((l) => [l.concurrency, l.held])).toEqual([[1, true], [2, true], [4, true], [8, false]])
    expect(r.held).toBe(4)
    expect(r.tokS).toBeCloseTo(240 / 1.5, 6)
    expect(r.tokPerJ).toBeCloseTo(240 / 1.5 / 200, 6)
    expect(r.detail).toMatch(/held 4 streams; 8 missed: p50 per-user 7.5 tok\/s/)
  }, 30_000)

  it('NEGATIVE CONTROL: a rule no level meets reports none held, never a level', async () => {
    const r = await runLoadSweep({ ...base, bin: fakeAiperf(), outDir: mkdtempSync(path.join(os.tmpdir(), 'l-')), rule: { ...LOAD_RULE, minUserTokS: 1000 } })
    expect(r.held).toBeNull()
    expect(r.levels).toHaveLength(1)
    expect(r.detail).toMatch(/^no level held/)
  }, 30_000)

  it('errors or a slow first token fail a level', () => {
    const l = { concurrency: 8, requests: 32, errors: 0, userTokSP50: 20, ttftP95Ms: 2000, tokS: 100, startedAt: 0, finishedAt: 1, powerW: null }
    expect(judge(l, LOAD_RULE).held).toBe(true)
    expect(judge({ ...l, errors: 1 }, LOAD_RULE).why).toMatch(/errored/)
    expect(judge({ ...l, ttftP95Ms: 12_000 }, LOAD_RULE).why).toMatch(/TTFT 12.0 s/)
  })
})
