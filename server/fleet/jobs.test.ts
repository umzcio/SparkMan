// @vitest-environment node
import { execFile } from 'node:child_process'
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { resolveJobsDir } from './config.ts'
import { localFiles } from './files.ts'
import { mountFleet } from './routes.ts'
import type { FleetService } from './service.ts'
import { completeUtf8Length, isJobId, jobFiles, JobStore, lastLineOf, logsNamedIn, newJobId, readJobTrack, writeJobRecord, writeJobTrack, type JobEvent, type JobRecord } from './jobs.ts'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'sparkman-jobs-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const RUNNER = 4242
const rec = (id: string, patch: Partial<JobRecord> = {}): JobRecord => ({ id, name: 'decode benchmark', command: ['bash', 'bench.sh'], pid: 100, runnerPid: RUNNER, startedAt: 1_000, state: 'running', ...patch })
const store = (alive: number[] = [RUNNER]) => new JobStore(dir, (pid) => alive.includes(pid), Date.now, localFiles)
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

  it('returns nothing for unknown or malformed ids', async () => {
    expect(store().get('job-zz-ffffff')).toBeNull()
    expect(store().get('../job-zz-ffffff')).toBeNull()
    expect(await store().detail('job-zz-ffffff')).toBeNull()
  })

  it('tells a stopped job from a failed one', () => {
    writeJobRecord(dir, rec('job-a-000001', { state: 'failed', signal: 'SIGTERM', exitCode: 143, endedAt: 2_000 }))
    writeJobRecord(dir, rec('job-a-000002', { state: 'failed', exitCode: 130, endedAt: 2_000 }))
    writeJobRecord(dir, rec('job-a-000003', { state: 'failed', signal: 'SIGKILL', exitCode: 137, endedAt: 2_000 }))
    writeJobRecord(dir, rec('job-a-000004', { state: 'failed', exitCode: 1, endedAt: 2_000 }))
    expect(['1', '2', '3', '4'].map((n) => store().get(`job-a-00000${n}`)!.state)).toEqual(['stopped', 'stopped', 'failed', 'failed'])
  })

  it('reads an ended job once, and again after `job set`', () => {
    const id = 'job-a-000001'
    writeJobRecord(dir, rec(id, { state: 'done', exitCode: 0, endedAt: 2_000 }))
    const s = store()
    const first = s.get(id)
    expect(first).toMatchObject({ project: 'decode' })
    expect(s.get(id)).toBe(first)
    writeJobTrack(dir, id, { project: 'Atlas' })
    utimesSync(path.join(dir, id), 5, 5)
    expect(s.get(id)).toMatchObject({ project: 'Atlas', state: 'done' })
  })

  it('returns the tail of the output, cut on character boundaries', async () => {
    const id = 'job-a-000001'
    writeJobRecord(dir, rec(id, { state: 'done', exitCode: 0 }))
    output(id, 'aé€😀end')
    const all = (await store().detail(id))!
    expect(all).toMatchObject({ output: 'aé€😀end', start: 0, offset: Buffer.byteLength('aé€😀end') })
    // 5 bytes back lands inside the emoji's 4 bytes: skip to the next character
    const tail = (await store().detail(id, 5))!
    expect(tail.output).toBe('end')
    expect(tail.start).toBe(tail.offset - 3)
    expect((await store().detail(id, 10 * 1024 * 1024))!.output).toBe('aé€😀end')
  })

  it('leaves a half-written character for the next read while running', async () => {
    const id = 'job-a-000001'
    writeJobRecord(dir, rec(id))
    const file = jobFiles(dir, id).output
    const euro = Buffer.from('€')
    output(id, Buffer.concat([Buffer.from('x'), euro.subarray(0, 2)]))
    expect(await store().readFrom(file, 0)).toMatchObject({ data: 'x', next: 1, size: 3 })
    output(id, euro.subarray(2))
    expect(await store().readFrom(file, 1)).toMatchObject({ data: '€', next: 4, size: 4 })
    expect(await store().readFrom(file, 99)).toMatchObject({ data: '', next: 99, size: 4 })
    expect(await store().readFrom(path.join(dir, 'missing.log'), 5)).toBeNull()
  })

  it('caps how much one read returns', async () => {
    const id = 'job-a-000001'
    writeJobRecord(dir, rec(id))
    output(id, 'abcdefghij')
    expect(await store().readFrom(jobFiles(dir, id).output, 2, 3)).toMatchObject({ data: 'cde', next: 5, size: 10 })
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

describe('what a job says about itself', () => {
  const HOUR = 3_600_000
  const T0 = Date.UTC(2026, 0, 5)
  const id = 'job-a-000001'
  /** result files finished at these hours after T0 */
  const results = (hours: number[], folderName = 'run') => {
    for (const [i, h] of hours.entries()) {
      const d = path.join(dir, folderName, `task-${folderName}-${i}-${h}`)
      mkdirSync(d, { recursive: true })
      writeFileSync(path.join(d, 'result.json'), '{}')
      utimesSync(path.join(d, 'result.json'), (T0 + h * HOUR) / 1000, (T0 + h * HOUR) / 1000)
    }
    return path.join(dir, folderName, '*', 'result.json')
  }
  const at = (hours: number, alive = [RUNNER]) => new JobStore(dir, (pid) => alive.includes(pid), () => T0 + hours * HOUR, localFiles)

  it('counts result files, tells the time left from their dates, and what a resumed run had before', async () => {
    const progress = results([-5, -4, 3, 4, 5, 6, 7, 8])
    mkdirSync(path.join(dir, 'run', 'task-x', 'result.json'), { recursive: true })
    writeJobRecord(dir, rec(id, { startedAt: T0 }))
    writeJobTrack(dir, id, { progress, total: 20, step: 'part 2' })
    const { running } = await at(8).query()
    expect(running).toMatchObject([{ id, step: 'part 2', progress: { done: 8, total: 20, lastAt: T0 + 8 * HOUR, perHour: 1 } }])
    // one an hour since the first result, 12 to go; the wait before the first doesn't count
    expect(running[0].progress!.left).toEqual([12 * HOUR, 13 * HOUR])
    expect(running[0]).not.toHaveProperty('command')
  })

  it('leaves out files written after the job ended, and any time left', async () => {
    writeJobRecord(dir, rec(id, { startedAt: T0, endedAt: T0 + 6 * HOUR, state: 'failed', signal: 'SIGTERM', exitCode: 143 }))
    writeJobTrack(dir, id, { progress: results([1, 2, 3, 4, 5, 6, 9]), total: 20 })
    const { finished } = await at(10).query()
    expect(finished).toMatchObject([{ state: 'stopped', progress: { done: 6, total: 20 } }])
    expect(finished[0].progress).not.toHaveProperty('left')
  })

  it('drops the time left once a job is lost', async () => {
    writeJobRecord(dir, rec(id, { startedAt: T0 }))
    writeJobTrack(dir, id, { progress: results([1, 2, 3, 4, 5, 6]), total: 20 })
    const alive = [RUNNER]
    const s = at(6, alive)
    expect((await s.query()).running[0].progress).toHaveProperty('left')
    alive.pop()
    expect((await s.query()).finished[0]).toMatchObject({ state: 'lost', progress: { done: 6 } })
    expect((await s.query()).finished[0].progress).not.toHaveProperty('left')
  })

  it('shows the log a job names, before it exists too', async () => {
    const log = path.join(dir, 'suite.log')
    writeJobRecord(dir, rec(id, { startedAt: 1_000 }))
    writeJobTrack(dir, id, { log })
    output(id, 'started\n')
    expect(await store().detail(id)).toMatchObject({ source: 'output', output: 'started\n', job: { log: { file: log, bytes: 0, writtenAt: null, main: false } } })
    writeFileSync(log, 'one\n\x1b[32m 45%\x1b[0m\r 46% done \n\n')
    const d = (await store().detail(id))!
    expect(d).toMatchObject({ source: 'log', job: { lastLine: '46% done', log: { main: true } } })
    expect(d.output).toContain('one')
    expect(await store().detail(id, 4, 'output')).toMatchObject({ source: 'output', output: 'ted\n' })
  })

  it('finds the log in the command, when it tells more than the output', async () => {
    const log = path.join(dir, 'chain.log')
    const old = path.join(dir, 'old.log')
    writeFileSync(log, 'a longer story\n')
    writeFileSync(old, 'from before\n')
    utimesSync(old, 1, 1)
    const command = (c: string) => writeJobRecord(dir, rec(id, { startedAt: 100_000, command: ['bash', '-c', c] }))
    command(`run.sh > ${log} 2>&1; cat ${old} >> ${old}`)
    expect(await store().detail(id)).toMatchObject({ source: 'log', output: 'a longer story\n', job: { log: { file: log } } })
    // through tee, the output has the same lines, and only this job's
    command(`run.sh 2>&1 | tee -a ${log}`)
    output(id, 'story\n')
    expect(await store().detail(id)).toMatchObject({ source: 'output', output: 'story\n', job: { log: { file: log, main: false } } })
    // one that nothing has written since before the start isn't its log
    command(`run.sh > ${old}`)
    expect((await store().detail(id))!.job.log).toBeUndefined()
  })

  it('follows the log it was asked for', async () => {
    const log = path.join(dir, 'suite.log')
    writeFileSync(log, 'one\ntwo\n')
    writeJobRecord(dir, rec(id, { state: 'done', exitCode: 0, endedAt: 2_000 }))
    writeJobTrack(dir, id, { log })
    output(id, 'ok\n')
    const text = async (source?: 'log' | 'output') => (await collect(store().follow(id, 0, { aborted: () => false, source, pollMs: 1 }))).map((e) => (e.type === 'output' ? e.data : e.type))
    expect(await text()).toEqual(['state', 'one\ntwo\n', 'end'])
    expect(await text('output')).toEqual(['state', 'ok\n', 'end'])
  })

  /** what `follow` sends of the log; `then` runs one step after each event */
  const followed = async (s: JobStore, from: number, then: (() => void)[]) => {
    const out: string[] = []
    let t = 0
    for await (const e of s.follow(id, from, { aborted: () => out.length > 60, source: 'log', pollMs: 1, heartbeatMs: 3, now: () => t++ })) {
      out.push(e.type === 'output' ? e.data : e.type === 'reset' ? `reset ${e.offset}` : e.type)
      then.shift()?.()
    }
    return out.filter((e, i) => e !== out[i - 1])
  }
  const done = () => writeJobRecord(dir, rec(id, { startedAt: 1_000, state: 'done', exitCode: 0, endedAt: 2_000 }))

  it('starts over with a log that was emptied or replaced, and waits for one that is missing', async () => {
    const log = path.join(dir, 'suite.log')
    writeFileSync(log, 'one\n')
    writeFileSync(path.join(dir, 'next.log'), 'another file\n')
    writeJobRecord(dir, rec(id))
    writeJobTrack(dir, id, { log })
    const steps = [
      () => {},
      () => writeFileSync(log, 'x\n'),
      () => {},
      () => renameSync(path.join(dir, 'next.log'), log),
      () => {},
      () => renameSync(log, `${log}.away`),
      () => {
        appendFileSync(`${log}.away`, 'more\n')
        renameSync(`${log}.away`, log)
      },
      done,
    ]
    expect(await followed(store(), 0, steps)).toEqual(['state', 'one\n', 'reset 0', 'x\n', 'reset 0', 'another file\n', 'ping', 'more\n', 'end'])
  })

  it('goes on with the next log its command writes', async () => {
    const [a, b] = ['a', 'b'].map((n) => path.join(dir, `${n}.log`))
    let now = Date.now()
    const written = (file: string, text: string) => {
      writeFileSync(file, text)
      utimesSync(file, now / 1000, now / 1000)
    }
    writeJobRecord(dir, rec(id, { command: ['bash', '-c', `one > ${a}; two > ${b}`] }))
    written(a, 'one\n')
    const s = new JobStore(dir, () => true, () => now, localFiles)
    const next = () => {
      now += 120_000
      written(b, `${'-'.repeat(65_535)}\ntwo\n`)
    }
    const got = await followed(s, 0, [() => {}, next, () => {}, done])
    expect(got.map((e) => e.replace(/-+/, '-'))).toEqual(['state', 'one\n', 'reset 4', '-\ntwo\n', 'end'])
    // two that are both being written don't take turns
    writeJobRecord(dir, rec(id, { command: ['bash', '-c', `one > ${a} & two > ${b} & wait`] }))
    now += 10_000
    written(a, 'one again\n')
    expect((await s.detail(id))!.job.log).toMatchObject({ file: b })
  })

  it('waits for the log rather than going on in the output, when it doesn’t answer', async () => {
    const far = mkdtempSync(path.join(os.tmpdir(), 'sparkman-far-'))
    try {
      const log = path.join(far, 'suite.log')
      writeFileSync(log, 'one\ntwo\n')
      writeJobRecord(dir, rec(id, { command: ['bash', '-c', `suite > ${log}`] }))
      output(id, 'what the command printed\n')
      let now = Date.now()
      const files = { ...localFiles, info: (): Promise<null> => Promise.reject(new Error('no answer')) }
      const s = new JobStore(dir, () => true, () => now, files)
      const back = () => {
        files.info = localFiles.info as typeof files.info
        now += 60_000
      }
      expect(await followed(s, 4, [() => {}, () => {}, back, done])).toEqual(['state', 'ping', 'two\n', 'end'])
    } finally {
      rmSync(far, { recursive: true, force: true })
    }
  })

  it('keeps answering while a job’s files don’t, and says so', async () => {
    writeJobRecord(dir, rec(id, { startedAt: T0 }))
    writeJobRecord(dir, rec('job-b-000002', { startedAt: T0 + 1 }))
    writeJobTrack(dir, id, { progress: results([1, 2]) })
    output('job-b-000002', 'fine\n')
    const files = { ...localFiles }
    let now = T0 + 3 * HOUR
    const s = new JobStore(dir, () => true, () => now, files)
    const jobs = async () => (await s.query()).running
    expect((await jobs())[1].progress).toMatchObject({ done: 2 })
    let fail: (e: Error) => void = () => {}
    files.times = () => new Promise((_, reject) => (fail = reject))
    now += HOUR
    const t = performance.now()
    const late = await jobs()
    expect(late[1].progress).toMatchObject({ done: 2 })
    expect(late[0].lastLine).toBe('fine')
    expect(performance.now() - t).toBeLessThan(1_900)
    // known to hang: no more waiting for it
    const again = performance.now()
    expect((await jobs())[1]).not.toHaveProperty('stale')
    expect(performance.now() - again).toBeLessThan(500)
    fail(new Error('no answer'))
    await new Promise((resolve) => setImmediate(resolve))
    expect((await jobs())[1]).toMatchObject({ stale: true, progress: { done: 2 } })
    // tried again after a minute
    files.times = localFiles.times
    now += 59_000
    expect((await jobs())[1]).toHaveProperty('stale')
    now += 1_000
    expect((await jobs())[1]).not.toHaveProperty('stale')
  })

  it('keeps the results a job ended with, whatever happens to the files', async () => {
    const ended = rec(id, { startedAt: T0, endedAt: T0 + 4 * HOUR, state: 'done', exitCode: 0 })
    const files = results([1, 2, 3])
    writeJobTrack(dir, id, { progress: files, total: 3 })
    const kept = await at(4).results(ended)
    expect(kept).toEqual({ files, done: 3, lastAt: T0 + 3 * HOUR })
    writeJobRecord(dir, { ...ended, results: kept })
    rmSync(path.join(dir, 'run'), { recursive: true })
    const progress = async () => (await at(9).query()).finished[0].progress
    expect(await progress()).toEqual({ done: 3, total: 3, lastAt: T0 + 3 * HOUR })
    // told to count other files since
    writeJobTrack(dir, id, { progress: results([2], 'other') })
    expect(await progress()).toEqual({ done: 1, lastAt: T0 + 2 * HOUR })
  })
})

describe('logsNamedIn and lastLineOf', () => {
  it('finds redirects and tee with a full path', () => {
    const f = (c: string) => logsNamedIn(['bash', '-c', c])
    expect(f('a >/x/a.log 2>&1; b 2>> "/x/b.log"')).toEqual([{ file: '/x/a.log', copy: false }, { file: '/x/b.log', copy: false }])
    expect(f('a 2>&1 | tee -a /x/a.log')).toEqual([{ file: '/x/a.log', copy: true }])
    expect(f('a > /dev/null; b > out.log; c > $LOG')).toEqual([])
    expect(logsNamedIn(['ssh', 'node', 'a > /x/a.log'])).toEqual([])
  })

  it('takes the last line with something on it', () => {
    expect(lastLineOf('one\n\x1b[1mtwo\x1b[0m  \n\n')).toBe('two')
    expect(lastLineOf('\x1b]0;title\x07 10%\r 20%')).toBe('20%')
    expect(lastLineOf(' \n\x1b[2K\n')).toBeUndefined()
  })
})

describe('pnpm job', () => {
  const job = (args: string[], env: Record<string, string> = {}) =>
    new Promise<{ code: number; out: string; err: string }>((resolve) =>
      execFile(path.resolve('node_modules/.bin/tsx'), ['server/job-cli.ts', ...args], { env: { ...process.env, SPARKMAN_FLEET_CONFIG: path.join(dir, 'none.json'), SPARKMAN_JOBS_DIR: dir, ...env } }, (e, out, err) => resolve({ code: Number(e?.code ?? 0), out, err })))

  it('records what a job says about itself, and lets it change that', async () => {
    const about = ['--progress', `${dir}/r/*.json`, '--total=4', '--project', 'Atlas', '--node', 'spark-01, spark-02,']
    const r = await job(['run', '--name', 'suite', ...about, '--step', 'one', '--', 'bash', '-c', 'echo $SPARKMAN_JOB_ID'])
    const id = r.out.trim()
    expect(r.code).toBe(0)
    expect(isJobId(id)).toBe(true)
    expect(readJobTrack(dir, id)).toEqual({ progress: `${dir}/r/*.json`, total: 4, step: 'one', project: 'Atlas', nodes: ['spark-01', 'spark-02'] })
    expect(JSON.parse(readFileSync(jobFiles(dir, id).record, 'utf8'))).toMatchObject({ name: 'suite', state: 'done', results: { files: `${dir}/r/*.json`, done: 0 } })
    // from inside the job, without its id
    const set = await job(['set', '--step=', '--node=', '--total', '5', '--log', `${dir}/x.log`], { SPARKMAN_JOB_ID: id })
    expect(set.err).toContain(`0 of 5 (no file matches ${dir}/r/*.json yet); log ${dir}/x.log (not there yet)`)
    expect(readJobTrack(dir, id)).toEqual({ progress: `${dir}/r/*.json`, total: 5, project: 'Atlas', log: `${dir}/x.log` })
    const [list, bad, unknown] = await Promise.all([job(['list']), job(['set', id, '--progress', 'r/*.json']), job(['set', 'job-zz-ffffff', '--step', 'x'])])
    expect(list.out).toMatch(new RegExp(`${id}\\s+done\\s.*exit 0\\s+0 of 5\\s+suite`))
    expect(bad).toMatchObject({ code: 2, err: expect.stringContaining('--progress takes a full path, not r/*.json') as string })
    expect(unknown.code).toBe(1)
  }, 30_000)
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
    expect(list).toMatchObject({ running: [], finished: [{ id: 'job-a-000001', state: 'done', project: 'decode' }], matching: 1, total: 1 })
    expect(await (await app().request('/api/fleet/jobs?state=failed')).json()).toMatchObject({ finished: [], matching: 0, total: 1 })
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
