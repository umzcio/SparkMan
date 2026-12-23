import type { Job, JobDetail, JobInfo, JobList, JobQuery, JobSource, JobStreamHandlers } from '../types'
import { jobProgress, jobRow, listJobs, projectOf } from '../../lib/jobs'
import type { WorkOn } from '../../lib/deployment-work'

/**
 * Example background jobs for the simulator: a decode benchmark that runs while you watch (progress bars on `\r`,
 * colors), a benchmark suite part of the way through with its own log, a job that only waits, and finished ones: an
 * engine build, a failed quality suite, a lost sweep and two weeks of others. Output is a function of time since the
 * client was made, so there are no timers except while a stream is open. Offsets count string characters.
 */

const STEP_MS = 900
const MIN = 60_000
const HOUR = 60 * MIN

const green = (s: string) => `\x1b[32m${s}\x1b[0m`
const bold = (s: string) => `\x1b[1m${s}\x1b[0m`
const dim = (s: string) => `\x1b[2m${s}\x1b[0m`

/** the benchmark's output as steps, each a chunk the command writes at once */
function benchSteps(): string[] {
  const steps = [`${bold('decode benchmark')}  model=example-70b-awq  replica=4 nodes  prompt=512  gen=256\n`, dim('warming up (3 requests)… ok\n')]
  for (const prompt of [512, 2048, 8192]) {
    steps.push(`\n${bold(`prompt ${prompt}`)}\n`)
    for (const c of [1, 2, 4, 8, 16, 32]) {
      const perStream = Math.round((62 / (1 + Math.log2(c) * 0.32)) * (prompt === 8192 ? 0.82 : prompt === 2048 ? 0.93 : 1) * 10) / 10
      for (let p = 1; p <= 10; p++) {
        const bar = '#'.repeat(p * 2).padEnd(20, '.')
        steps.push(`\r  c=${String(c).padEnd(2)} [${bar}] ${String(p * 10).padStart(3)}%  ${(perStream * c * (0.9 + p / 100)).toFixed(1)} tok/s`)
      }
      steps.push(`\r\x1b[2K  ${green('✓')} c=${String(c).padEnd(2)} ${perStream.toFixed(1)} tok/s per stream, ${(perStream * c).toFixed(1)} total, ttft ${Math.round(180 + c * 21 + prompt / 40)} ms\n`)
    }
  }
  steps.push(`\n${green('done')}: results in bench-results/decode.json\n`)
  return steps
}

function buildLog(): string {
  const lines: string[] = ['+ git -C engine fetch --depth 1 origin && git -C engine checkout FETCH_HEAD', 'HEAD is now at 3f2a9c1 Fix MoE kernel selection for sm_121', '+ docker build -t engine:dev .']
  const units = ['attention', 'moe_align', 'quant_fp4', 'quant_fp8', 'layernorm', 'rotary', 'sampler', 'cache_ops', 'all_reduce', 'gemm_w4a16']
  let step = 1
  for (const u of units) {
    for (let k = 0; k < 6; k++) lines.push(`[${String(step++).padStart(3)}/412] Building CUDA object csrc/${u}/${u}_kernel_${k}.cu.o`)
  }
  for (let i = 0; i < 40; i++) lines.push(`[${String(step++).padStart(3)}/412] Linking CXX shared module _C_${i % 4}.so`)
  lines.push('#14 exporting to image', '#14 writing image sha256:7d1c… done', '#14 naming to docker.io/library/engine:dev done', green('build finished in 41m 12s'))
  return lines.join('\n') + '\n'
}

function suiteLog(): string {
  const lines = [bold('quality suite') + '  tasks=gsm8k,mmlu  limit=500  model=example-70b-awq', 'gsm8k: 500 items, 16 concurrent']
  for (let i = 1; i <= 10; i++) lines.push(`gsm8k  ${i * 50}/500  acc=${(0.86 + (i % 3) * 0.004).toFixed(3)}`)
  lines.push(
    'mmlu: 500 items, 16 concurrent',
    'mmlu   50/500  acc=0.712',
    'Traceback (most recent call last):',
    '  File "suite/run.py", line 214, in <module>',
    '    main()',
    '  File "suite/run.py", line 198, in main',
    '    results = asyncio.run(run_task(task, client))',
    '  File "suite/client.py", line 77, in complete',
    '    raise RuntimeError(f"server returned {resp.status}: {body[:200]}")',
    'RuntimeError: server returned 503: model is reloading',
  )
  return lines.join('\n') + '\n'
}

/** how long before now each result of the agent suite came in, in minutes: uneven, as real tasks are */
const RESULTS_MIN = [
  808, 801, 780, 774, 769, 741, 733, 702, 688, 655, 651, 620, 604, 571, 566, 531, 498, 477, 470, 431, 402, 398, 377, 340, 318, 290, 262, 255, 219, 204, 171, 166, 128, 97, 90, 61, 34, 12,
]

function agentLog(): string {
  const lines = [`${bold('agent suite')}  89 tasks, 6 at a time, model=atlas-400b-fp4`]
  RESULTS_MIN.forEach((_, i) => lines.push(`task ${String(i + 1).padStart(2)}/89  ${(i * 7) % 5 === 1 ? 'failed ' : green('passed ')} ${(8 + ((i * 37) % 71)).toFixed(0)} min  ${(140 + ((i * 53) % 400)).toFixed(0)}k tokens`))
  return lines.join('\n') + '\n'
}

/** two weeks of finished jobs: [name, minutes it took, how it ended] */
const PAST: [string, number, 'ok' | 'stop' | number][] = [
  ['Atlas 2x: canary after the restart', 9, 'ok'],
  ['Atlas 2x: agent suite, 89 tasks, 6 at a time', 1270, 'stop'],
  ['Nova: copy the checkpoint to spark-05 and spark-06', 34, 'ok'],
  ['Nova: speed suite at temperature 0.7, 1, 2 and 4 streams', 52, 'ok'],
  ['engine build with the fused attention patch', 38, 1],
  ['engine build with the fused attention patch, retry', 41, 'ok'],
  ['Atlas FP8 4x: long-context recall, 32K and 128K', 214, 'ok'],
  ['library: download Orion-120B', 96, 'ok'],
  ['Orion 1x: quality suite', 163, 'ok'],
  ['Orion 1x: prefill profile at 4K, 32K and 128K', 27, 'stop'],
]

interface MockJob {
  job: JobInfo
  /** fixed output, or the running job's steps */
  text?: string
  steps?: string[]
  /** the log it writes itself */
  log?: string
  /** when each result came in, and how many there will be */
  results?: { times: number[]; total: number }
  /** the deployment it runs against */
  uses?: string
}

export class MockJobs {
  private t0: number
  private jobs: MockJob[]

  constructor(now = Date.now()) {
    this.t0 = now
    const id = (start: number) => `job-${start.toString(36)}-${Math.floor(start % 0xffffff).toString(16).padStart(6, '0')}`
    const make = (j: Omit<MockJob, 'job'> & { job: Partial<JobInfo> & Pick<JobInfo, 'name' | 'command' | 'startedAt' | 'state'> }): MockJob => ({
      ...j,
      job: { id: id(j.job.startedAt), project: projectOf(j.job.name), pid: 48_211, runnerPid: 48_190, cwd: '/srv/bench', outputBytes: j.text?.length ?? 0, ...j.job },
    })
    this.jobs = [
      make({ job: { name: 'decode benchmark (4 nodes)', command: ['bash', 'bench/decode.sh', '--replica', '4', '--prompts', '512,2048,8192'], startedAt: now - 25_000, state: 'running' }, steps: benchSteps(), uses: 'dep-deepseek' }),
      make({
        job: { name: 'Nova 2x: speed suite, then the agent suite (waits for the copy to spark-07)', command: ['bash', 'chains/nova-after-copy.sh'], startedAt: now - 7 * HOUR, state: 'running', lastOutputAt: now - 7 * HOUR + 4000 },
        text: 'waiting for /srv/stage/nova.done\n',
      }),
      make({
        job: {
          name: 'Atlas 2x: agent suite again with a 3-hour limit per task, 89 tasks, 6 at a time', command: ['bash', 'chains/atlas-agent.sh', '--tasks', '89', '--parallel', '6'], startedAt: now - 14 * HOUR, state: 'running',
          step: 'agent suite, part 2 of 2', log: { file: '/srv/evals/atlas-2x/run.log', bytes: agentLog().length, writtenAt: now - 12 * MIN, main: true },
        },
        text: 'server ready after 6m 40s\nagent suite: results in /srv/evals/atlas-2x\n', log: agentLog(), results: { times: RESULTS_MIN.map((m) => now - m * MIN), total: 89 }, uses: 'dep-qwen235',
      }),
      make({
        job: { name: 'prefill sweep', command: ['bash', 'bench/prefill.sh', '--sizes', '1k,8k,32k,128k'], startedAt: now - 50 * MIN, state: 'lost' },
        text: `${bold('prefill sweep')}  sizes=1k,8k,32k,128k\n  1k   ${green('✓')} 2,410 tok/s\n  8k   ${green('✓')} 3,882 tok/s\n  32k  [##########..........]  50%`,
      }),
      make({ job: { name: 'engine build', command: ['bash', 'build/engine.sh', '--target', 'sm_121'], cwd: '/srv/engines', startedAt: now - 3 * HOUR, endedAt: now - 3 * HOUR + 41 * MIN, state: 'done', exitCode: 0 }, text: buildLog() }),
      make({ job: { name: 'quality suite (gsm8k, mmlu)', command: ['python3', 'suite/run.py', '--tasks', 'gsm8k,mmlu', '--limit', '500'], cwd: '/srv/evals', startedAt: now - 26 * HOUR, endedAt: now - 26 * HOUR + 17 * MIN, state: 'failed', exitCode: 1 }, text: suiteLog() }),
      ...Array.from({ length: 64 }, (_, i) => {
        const [name, minutes, end] = PAST[i % PAST.length]
        const startedAt = now - 30 * HOUR - i * 5 * HOUR - (i % 7) * 11 * MIN
        const endedAt = startedAt + Math.min(minutes, 280) * MIN
        return make({
          job: { name, command: ['bash', `jobs/${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.sh`], startedAt, endedAt, ...(end === 'ok' ? { state: 'done', exitCode: 0 } : end === 'stop' ? { state: 'stopped', signal: 'SIGTERM', exitCode: 143 } : { state: 'failed', exitCode: end }) },
          text: end === 'ok' ? `${green('done')}\n` : end === 'stop' ? 'Terminated\n' : 'error: patch does not apply\n',
          ...(minutes > 1000 ? { results: { times: Array.from({ length: 54 }, (_, k) => startedAt + k * 5 * MIN), total: 89 } } : {}),
        })
      }),
    ]
  }

  private snapshot(m: MockJob, now: number): { job: JobInfo; output: string } {
    if (!m.steps) {
      const job = { ...m.job }
      if (m.results) job.progress = jobProgress(m.results.times, { ...job, total: m.results.total }, now)
      if (job.log) job.lastOutputAt = job.log.writtenAt!
      if (job.state === 'running') job.lastLine = (m.log ?? m.text!).trimEnd().split('\n').at(-1)!.replace(/\x1b\[\d+m/g, '') // eslint-disable-line no-control-regex
      return { job, output: m.text! }
    }
    const shown = Math.min(m.steps.length, Math.floor((now - this.t0) / STEP_MS) + 12)
    const output = m.steps.slice(0, shown).join('')
    const finished = shown >= m.steps.length
    const endedAt = this.t0 + (m.steps.length - 12) * STEP_MS
    const lastLine = output.split(/[\r\n]+/).filter((l) => l.trim()).at(-1)!.replace(/\x1b\[\d*[mK]/g, '').trim() // eslint-disable-line no-control-regex
    const job: JobInfo = { ...m.job, outputBytes: output.length, ...(finished ? { state: 'done', exitCode: 0, endedAt } : { lastOutputAt: now - ((now - this.t0) % STEP_MS), lastLine }) }
    return { job, output }
  }

  private find(id: string): MockJob | undefined {
    return this.jobs.find((j) => j.job.id === id)
  }

  query(q: JobQuery = {}, now = Date.now()): JobList {
    const l = listJobs(this.jobs.map((m) => this.snapshot(m, now).job), q, now)
    const rows = (jobs: JobInfo[]): Job[] => jobs.map(jobRow)
    return { ...l, running: rows(l.running), finished: rows(l.finished), last: l.last && jobRow(l.last) }
  }

  /** the running ones that use a model, by its deployment */
  work(now = Date.now()): WorkOn[] {
    return this.jobs.flatMap((m) => {
      const { job } = this.snapshot(m, now)
      return m.uses && job.state === 'running' ? [{ deploymentId: m.uses, work: { kind: 'job', id: job.id, name: job.name, startedAt: job.startedAt, progress: job.progress ?? null, jobId: job.id } }] : []
    })
  }

  detail(id: string, opts: { tail?: number; source?: JobSource } = {}, now = Date.now()): JobDetail | null {
    const m = this.find(id)
    if (!m) return null
    const { job, output } = this.snapshot(m, now)
    const source = m.log !== undefined && opts.source !== 'output' ? 'log' : 'output'
    const text = source === 'log' ? m.log! : output
    const start = Math.max(0, text.length - Math.min(opts.tail ?? 64 * 1024, 2 * 1024 * 1024))
    return { job, source, output: text.slice(start), start, offset: text.length }
  }

  stream(id: string, from: number, source: JobSource, h: JobStreamHandlers): () => void {
    const m = this.find(id)
    if (!m) {
      queueMicrotask(() => h.onDisconnect?.())
      return () => {}
    }
    let offset = from
    let timer: ReturnType<typeof setInterval> | null = null
    let stopped = false
    const stop = () => {
      stopped = true
      if (timer) clearInterval(timer)
      timer = null
    }
    const poll = () => {
      const { job, output } = this.snapshot(m, Date.now())
      const text = source === 'log' ? (m.log ?? '') : output
      if (text.length > offset) {
        h.onOutput(text.slice(offset), text.length)
        offset = text.length
      }
      if (job.state !== 'running') {
        h.onState(job)
        stop()
      }
    }
    queueMicrotask(() => {
      if (stopped) return
      const { job } = this.snapshot(m, Date.now())
      // a finished job gets its record once, after the rest of its output (as the server sends it)
      if (job.state === 'running') {
        h.onState(job)
        timer = setInterval(poll, 500)
      }
      poll()
    })
    return stop
  }
}
