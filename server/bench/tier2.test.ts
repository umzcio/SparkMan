// @vitest-environment node
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { Tier2Runner, itemStats, readItems, signTest } from './tier2.ts'

/**
 * A stand-in evals folder: run.py writes per-item results and a manifest the way the real one does (ifeval comes
 * back with 2 errored samples, ruler fails outright), retry.py clears errored samples, merge.py is the real one.
 */
function fakeEvals(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'evals-'))
  mkdirSync(path.join(dir, 'results'))
  writeFileSync(path.join(dir, 'run.py'), `
import argparse, json, os, sys
p = argparse.ArgumentParser()
for f in ['--label','--model','--base-url','--tier','--only','--conc','--timeout','--note']: p.add_argument(f)
p.add_argument('--quick', action='store_true')
a = p.parse_args()
if not os.environ.get('EVAL_USER'): sys.exit('set EVAL_USER')
if a.only == 'ruler': sys.exit('inspect crashed')
label = ('quick-' if a.quick else '') + a.label
out = os.path.join(os.path.dirname(__file__), 'results', label); os.makedirs(out, exist_ok=True)
n = 5 if a.quick else 20
with open(os.path.join(out, a.only + '.jsonl'), 'w') as f:
    for i in range(n):
        err = a.only == 'ifeval' and i < 2
        f.write(json.dumps({'id': f'{a.only}-{i}', 'score': None if err else float(i % 3 != 0), 'error': err}) + '\\n')
json.dump({'label': label, 'model': a.model, 'suite': '2026.11-2', 'tier': '2', 'seed': 2026, 'note': a.note,
           'sampling': {'temperature': 0.6}, 'concurrency': int(a.conc),
           'tests': {a.only: {'status': 'success', 'started': '2026-12-01T01:00:00+00:00', 'completed': '2026-12-01T03:00:00+00:00', 'url': a.base_url}}},
          open(os.path.join(out, 'manifest.json'), 'w'))
print(a.only, 'done')
`)
  writeFileSync(path.join(dir, 'retry.py'), `
import argparse, json, os
p = argparse.ArgumentParser()
for f in ['--label','--test','--base-url','--conc','--timeout']: p.add_argument(f)
a = p.parse_args()
fn = os.path.join(os.path.dirname(__file__), 'results', a.label, a.test + '.jsonl')
rows = [json.loads(l) for l in open(fn)]
for r in rows:
    if r['error']: r.update(error=False, score=1.0)
open(fn, 'w').write(''.join(json.dumps(r) + '\\n' for r in rows))
`)
  // merge.py as the evals repo has it, cut to what the driver relies on: parts joined into one label, refuse to overwrite
  writeFileSync(path.join(dir, 'merge.py'), `
import json, os, shutil, sys
R = os.path.join(os.path.dirname(__file__), 'results')
into, parts = sys.argv[2], sys.argv[3:]
out = os.path.join(R, into)
if os.path.exists(out): sys.exit(into + ' exists already')
os.makedirs(out); tests = {}
for p in parts:
    m = json.load(open(os.path.join(R, p, 'manifest.json')))
    for name, t in m['tests'].items():
        tests[name] = dict(t, part=p)
        shutil.copy(os.path.join(R, p, name + '.jsonl'), out)
json.dump({'label': into, 'suite': '2026.11-2', 'parts': parts, 'tests': tests}, open(os.path.join(out, 'manifest.json'), 'w'))
`)
  return dir
}

describe('Tier 2 driver', () => {
  it('spreads tests over replicas longest first, retries errored samples once, merges, and reports a failed part', async () => {
    const dir = fakeEvals()
    const runner = new Tier2Runner({ evalsDir: dir, evalUser: 'evaluser' })
    const events: string[] = []
    const r = await runner.runAll({
      label: 'model-a-sm1', model: 'model-a', note: 'Build model-a.', tests: ['bfcl_live', 'ifeval', 'mmlu_pro', 'ruler', 'gpqa'],
      replicas: [{ name: 'node-1', baseUrl: 'http://node-1:8000/v1', conc: 4 }, { name: 'node-2', baseUrl: 'http://node-2:8000/v1', conc: 4 }],
      onProgress: (e) => events.push(`${e.replica} ${e.test} ${e.state}`),
    })
    // every test exactly once; the two longest go first, one per replica
    expect(events.filter((e) => e.endsWith('running')).map((e) => e.split(' ')[1]).sort()).toEqual(['bfcl_live', 'gpqa', 'ifeval', 'mmlu_pro', 'ruler'].sort())
    expect(events.slice(0, 2).map((e) => e.split(' ')[1]).sort()).toEqual(['gpqa', 'mmlu_pro'])
    expect(events).toContain(events.find((e) => e.includes('ifeval retrying')))
    expect(r.failed.map((f) => f.test)).toEqual(['ruler'])
    expect(r.failed[0].reason).toMatch(/inspect crashed/)
    expect(r.merged).toBe('model-a-sm1')
    expect(r.done.sort()).toEqual(['bfcl_live', 'gpqa', 'ifeval', 'mmlu_pro'])
    const man = JSON.parse(readFileSync(path.join(dir, 'results', 'model-a-sm1', 'manifest.json'), 'utf8'))
    expect(Object.keys(man.tests).sort()).toEqual(['bfcl_live', 'gpqa', 'ifeval', 'mmlu_pro'])
    const ifeval = runner.readTest('model-a-sm1', 'ifeval')!
    expect(ifeval.score.errored).toBe(0)
    expect(ifeval.score.n).toBe(20)
    expect(ifeval.score.date).toBe('2026-12-01')
    expect(runner.readTest('model-a-sm1', 'ruler')).toBeNull()
  }, 30_000)

  it('quick mode writes quick- labels and skips retries', async () => {
    const dir = fakeEvals()
    const r = await new Tier2Runner({ evalsDir: dir, evalUser: 'evaluser' }).runAll({
      label: 'model-b', model: 'm', note: '', tests: ['gpqa', 'ifeval'], replicas: [{ name: 'n', baseUrl: 'http://n/v1', conc: 2 }], quick: true,
    })
    expect(r.merged).toBe('quick-model-b')
    expect(readItems(path.join(dir, 'results', 'quick-model-b', 'ifeval.jsonl'))!.errored).toBe(2)
  }, 30_000)

  it('refuses to merge into a label that exists (merge conflict)', async () => {
    const dir = fakeEvals()
    mkdirSync(path.join(dir, 'results', 'taken'))
    await expect(new Tier2Runner({ evalsDir: dir, evalUser: 'u' }).runAll({ label: 'taken', model: 'm', note: '', tests: ['gpqa'], replicas: [{ name: 'n', baseUrl: 'u', conc: 1 }] })).rejects.toThrow(/merge.py: taken exists already/)
  }, 30_000)

  it('without the eval account the parts fail with run.py\'s own reason', async () => {
    const dir = fakeEvals()
    const r = await new Tier2Runner({ evalsDir: dir, evalUser: '' }).runAll({ label: 'x', model: 'm', note: '', tests: ['gpqa'], replicas: [{ name: 'n', baseUrl: 'u', conc: 1 }] })
    expect(r.failed[0].reason).toMatch(/set EVAL_USER/)
    expect(r.merged).toBeNull()
  }, 30_000)
})

describe('Tier 2 statistics', () => {
  it('the exact sign test matches the seed script (6 wins, 8 losses: p 0.790527)', () => {
    const a: Record<string, number> = {}
    const b: Record<string, number> = {}
    for (let i = 0; i < 30; i++) {
      a[`q${i}`] = i < 6 ? 1 : i < 14 ? 0 : 1
      b[`q${i}`] = i < 6 ? 0 : i < 14 ? 1 : 1
    }
    b.only_b = 1
    expect(signTest(a, b)).toEqual({ p: 0.790527, a_wins: 6, b_wins: 8, matched: 30 })
    expect(signTest({ x: 1 }, { x: 1 }).p).toBe(1)
  })

  it('AIME-style repeats average per item before the interval', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'items-'))
    const f = path.join(dir, 't.jsonl')
    writeFileSync(f, ['a', 'a', 'a', 'a', 'b', 'b'].map((id, i) => JSON.stringify({ id, score: i % 2 }) + '\n').join('') + JSON.stringify({ id: 'c', score: null, error: true }) + '\n')
    const it = readItems(f)!
    expect(it.items).toEqual({ a: 0.5, b: 0.5 })
    expect(it.errored).toBe(1)
    expect(itemStats(it.items)).toEqual({ mean: 0.5, se: 0, n: 2 })
  })
})
