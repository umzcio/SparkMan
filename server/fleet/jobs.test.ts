// @vitest-environment node
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { resolveJobsDir } from './config.ts'
import { mountFleet } from './routes.ts'
import type { FleetService } from './service.ts'
import { completeUtf8Length, isJobId, jobFiles, JobStore, newJobId, writeJobRecord, type JobEvent, type JobRecord } from './jobs.ts'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'sparkman-jobs-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const RUNNER = 4242
const rec = (id: string, patch: Partial<JobRecord> = {}): JobRecord => ({ id, name: 'decode benchmark', command: ['bash', 'bench.sh'], pid: 100, runnerPid: RUNNER, startedAt: 1_000, state: 'running', ...patch })
const store = (alive: number[] = [RUNNER]) => new JobStore(dir, (pid) => alive.includes(pid))
const output = (id: string, text: string | Buffer) => appendFileSync(jobFiles(dir, id).output, text)

async function collect(gen: AsyncGenerator<JobEvent>, limit = 50): Promise<JobEvent[]> {
  const out: JobEvent[] = []
  for await (const e of gen) {
    out.push(e)
    if (out.length >= limit) break
  }
  return out
}

describe('job ids', () => {
  it('are sortable by start time and validated strictly', () => {
    const a = newJobId(1_700_000_000_000)
    const b = newJobId(1_700_000_000_999)
    expect(isJobId(a)).toBe(true)
    expect(a < b).toBe(true)
    for (const bad of ['', '..', '../etc', 'job-abc-12345', 'job-abc-1234567', 'job-ABC-123456', 'job-abc-123456/..', 'job-abc-123456\n', 'ln-abc-123456']) expect(isJobId(bad)).toBe(false)
    expect(() => jobFiles(dir, '../../etc')).toThrow('not a job id')
  })
})

describe('JobStore', () => {
  it('lists newest first and reports a running job whose runner is gone as lost', () => {
    writeJobRecord(dir, rec('job-a-000001', { startedAt: 1_000 }))
    writeJobRecord(dir, rec('job-b-000002', { startedAt: 3_000, runnerPid: 999 }))
    writeJobRecord(dir, rec('job-c-000003', { startedAt: 2_000, state: 'done', exitCode: 0, endedAt: 2_500 }))
    output('job-a-000001', 'hello\n')
    // not jobs: a stray file, a bad record, a folder with a bad name
    writeFileSync(path.join(dir, 'notes.txt'), 'x')
    mkdirSync(path.join(dir, 'job-d-000004'))
    writeFileSync(path.join(dir, 'job-d-000004', 'job.json'), '{ broken')
    mkdirSync(path.join(dir, 'tmp'))
    const jobs = store().list()
    expect(jobs.map((j) => [j.id, j.state])).toEqual([['job-b-000002', 'lost'], ['job-c-000003', 'done'], ['job-a-000001', 'running']])
    expect(jobs[2].outputBytes).toBe(6)
  })

  it('is empty when the folder does not exist', () => {
    expect(new JobStore(path.join(dir, 'nope')).list()).toEqual([])
  })

  it('returns nothing for unknown or malformed ids', () => {
    expect(store().get('job-zz-ffffff')).toBeNull()
    expect(store().get('../job-zz-ffffff')).toBeNull()
    expect(store().detail('job-zz-ffffff')).toBeNull()
  })

  it('returns the tail of the output, cut on character boundaries', () => {
    const id = 'job-a-000001'
    writeJobRecord(dir, rec(id, { state: 'done', exitCode: 0 }))
    output(id, 'aé€😀end')
    const all = store().detail(id)!
    expect(all).toMatchObject({ output: 'aé€😀end', start: 0, offset: Buffer.byteLength('aé€😀end') })
    // 5 bytes back lands inside the emoji's 4 bytes: skip to the next character
    const tail = store().detail(id, 5)!
    expect(tail.output).toBe('end')
    expect(tail.start).toBe(tail.offset - 3)
    expect(store().detail(id, 10 * 1024 * 1024)!.output).toBe('aé€😀end')
  })

  it('leaves a half-written character for the next read while running', () => {
    const id = 'job-a-000001'
    writeJobRecord(dir, rec(id))
    const euro = Buffer.from('€')
    output(id, Buffer.concat([Buffer.from('x'), euro.subarray(0, 2)]))
    const first = store().read(id, 0)
    expect(first).toEqual({ data: 'x', next: 1, size: 3 })
    output(id, euro.subarray(2))
    expect(store().read(id, first.next)).toEqual({ data: '€', next: 4, size: 4 })
    expect(store().read(id, 99)).toEqual({ data: '', next: 4, size: 4 })
  })

  it('caps how much one read returns', () => {
    const id = 'job-a-000001'
    writeJobRecord(dir, rec(id))
    output(id, 'abcdefghij')
    expect(store().read(id, 2, 3)).toEqual({ data: 'cde', next: 5, size: 10 })
  })

  it('follows a running job until it ends, then sends the final record', async () => {
    const id = 'job-a-000001'
    writeJobRecord(dir, rec(id))
    output(id, 'line 1\n')
    const s = store()
    let polls = 0
    const gen = s.follow(id, 0, { aborted: () => false, pollMs: 1, heartbeatMs: Infinity })
    const events: JobEvent[] = []
    for await (const e of gen) {
      events.push(e)
      if (e.type === 'output' && polls++ === 0) {
        output(id, 'line 2\n')
        writeJobRecord(dir, rec(id, { state: 'failed', exitCode: 3, endedAt: 9_000 }))
      }
    }
    expect(events.map((e) => e.type)).toEqual(['state', 'output', 'output', 'end'])
    expect(events[1]).toEqual({ type: 'output', data: 'line 1\n', offset: 7 })
    expect(events[2]).toEqual({ type: 'output', data: 'line 2\n', offset: 14 })
    expect(events[3]).toMatchObject({ type: 'end', job: { state: 'failed', exitCode: 3, outputBytes: 14 } })
  })

  it('resumes from an offset and pings while quiet', async () => {
    const id = 'job-a-000001'
    writeJobRecord(dir, rec(id))
    output(id, 'old\nnew\n')
    let t = 0
    const events = await collect(store().follow(id, 4, { aborted: () => false, pollMs: 1, heartbeatMs: 10, now: () => (t += 4) }), 4)
    expect(events[1]).toEqual({ type: 'output', data: 'new\n', offset: 8 })
    expect(events.slice(2).every((e) => e.type === 'ping')).toBe(true)
  })

  it('ends at once for a finished or lost job with everything sent', async () => {
    const id = 'job-a-000001'
    writeJobRecord(dir, rec(id, { runnerPid: 1 }))
    output(id, 'partial')
    const events = await collect(store([]).follow(id, 0, { aborted: () => false, pollMs: 1 }))
    expect(events.map((e) => e.type)).toEqual(['state', 'output', 'end'])
    expect(events[0]).toMatchObject({ job: { state: 'lost' } })
    expect(events[2]).toMatchObject({ job: { state: 'lost', outputBytes: 7 } })
  })

  it('stops when aborted and yields nothing for an unknown job', async () => {
    const id = 'job-a-000001'
    writeJobRecord(dir, rec(id))
    expect(await collect(store().follow(id, 0, { aborted: () => true }))).toHaveLength(1)
    expect(await collect(store().follow('job-x-000000', 0, { aborted: () => false }))).toEqual([])
  })
})

describe('completeUtf8Length', () => {
  it('drops only an unfinished trailing character', () => {
    const b = Buffer.from('a😀')
    expect(completeUtf8Length(b)).toBe(5)
    expect(completeUtf8Length(b.subarray(0, 4))).toBe(1)
    expect(completeUtf8Length(b.subarray(0, 2))).toBe(1)
    expect(completeUtf8Length(Buffer.from([0x80, 0x80, 0x80, 0x80, 0x80]))).toBe(5)
    expect(completeUtf8Length(Buffer.alloc(0))).toBe(0)
  })
})

describe('resolveJobsDir', () => {
  it('prefers the site config, then SPARKMAN_JOBS_DIR, then the default', () => {
    const cfg = path.join(dir, 'fleet.json')
    writeFileSync(cfg, JSON.stringify({ jobsDir: '/srv/jobs', nodes: [] }))
    expect(resolveJobsDir(cfg, { SPARKMAN_JOBS_DIR: '/elsewhere' })).toBe('/srv/jobs')
    expect(resolveJobsDir(path.join(dir, 'missing.json'), { SPARKMAN_JOBS_DIR: '/elsewhere' })).toBe('/elsewhere')
    expect(resolveJobsDir(path.join(dir, 'missing.json'), {})).toBe('/var/lib/sparkman/jobs')
  })
})

describe('routes', () => {
  const app = (alive: number[] = [RUNNER]) => {
    const a = new Hono()
    mountFleet(a, { jobs: store(alive), deployments: null, benches: null, cooling: null, network: null } as unknown as FleetService)
    return a
  }

  it('lists jobs and returns one with its output tail', async () => {
    writeJobRecord(dir, rec('job-a-000001', { state: 'done', exitCode: 0 }))
    output('job-a-000001', 'abcdef')
    const list = await (await app().request('/api/fleet/jobs')).json()
    expect(list).toMatchObject([{ id: 'job-a-000001', state: 'done', outputBytes: 6 }])
    const one = await (await app().request('/api/fleet/jobs/job-a-000001?tail=3')).json()
    expect(one).toMatchObject({ output: 'def', start: 3, offset: 6 })
  })

  it('rejects bad ids and 404s unknown ones', async () => {
    expect((await app().request('/api/fleet/jobs/..%2F..%2Fetc')).status).toBe(400)
    expect((await app().request('/api/fleet/jobs/job-a-000001%2F..')).status).toBe(400)
    expect((await app().request('/api/fleet/jobs/nope/stream')).status).toBe(400)
    expect((await app().request('/api/fleet/jobs/job-z-ffffff')).status).toBe(404)
    expect((await app().request('/api/fleet/jobs/job-z-ffffff/stream')).status).toBe(404)
  })

  it('streams a finished job from an offset as SSE and closes', async () => {
    writeJobRecord(dir, rec('job-a-000001', { state: 'failed', exitCode: 2 }))
    output('job-a-000001', 'one\ntwo\n')
    const res = await app().request('/api/fleet/jobs/job-a-000001/stream?from=4')
    expect(res.headers.get('content-type')).toContain('text/event-stream')
    const text = await res.text()
    const events = [...text.matchAll(/event: (\w+)\ndata: (.*)\n/g)].map((m) => [m[1], JSON.parse(m[2])])
    expect(events.map((e) => e[0])).toEqual(['state', 'output', 'end'])
    expect(events[1][1]).toEqual({ data: 'two\n', offset: 8 })
    expect(events[2][1]).toMatchObject({ state: 'failed', exitCode: 2 })
  })
})
