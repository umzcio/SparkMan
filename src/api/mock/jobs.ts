import type { Job, JobDetail, JobStreamHandlers } from '../types'

/**
 * Example background jobs for the simulator: a decode benchmark that runs while you watch (progress bars on `\r`,
 * colours), a finished engine build, a failed quality suite and a lost sweep. Output is a function of time since
 * the client was made, so there are no timers except while a stream is open. Offsets count string characters.
 */

const STEP_MS = 900
const MIN = 60_000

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

interface MockJob {
  job: Omit<Job, 'outputBytes'>
  /** fixed output, or the running job's steps */
  text?: string
  steps?: string[]
}

export class MockJobs {
  private t0: number
  private jobs: MockJob[]

  constructor(now = Date.now()) {
    this.t0 = now
    const run = (start: number) => `job-${start.toString(36)}-${Math.floor(start % 0xffffff).toString(16).padStart(6, '0')}`
    const benchStart = now - 25_000
    const sweepStart = now - 50 * MIN
    const buildStart = now - 3 * 60 * MIN
    const suiteStart = now - 26 * 60 * MIN
    this.jobs = [
      { job: { id: run(benchStart), name: 'decode benchmark (4 nodes)', command: ['bash', 'bench/decode.sh', '--replica', '4', '--prompts', '512,2048,8192'], cwd: '/srv/bench', pid: 48211, runnerPid: 48190, startedAt: benchStart, state: 'running' }, steps: benchSteps() },
      {
        job: { id: run(sweepStart), name: 'prefill sweep', command: ['bash', 'bench/prefill.sh', '--sizes', '1k,8k,32k,128k'], cwd: '/srv/bench', pid: 47012, runnerPid: 47001, startedAt: sweepStart, state: 'lost' },
        text: `${bold('prefill sweep')}  sizes=1k,8k,32k,128k\n  1k   ${green('✓')} 2,410 tok/s\n  8k   ${green('✓')} 3,882 tok/s\n  32k  [##########..........]  50%`,
      },
      { job: { id: run(buildStart), name: 'engine build', command: ['bash', 'build/engine.sh', '--target', 'sm_121'], cwd: '/srv/engines', pid: 39102, runnerPid: 39088, startedAt: buildStart, endedAt: buildStart + 41 * MIN, state: 'done', exitCode: 0 }, text: buildLog() },
      { job: { id: run(suiteStart), name: 'quality suite (gsm8k, mmlu)', command: ['python3', 'suite/run.py', '--tasks', 'gsm8k,mmlu', '--limit', '500'], cwd: '/srv/evals', pid: 21877, runnerPid: 21860, startedAt: suiteStart, endedAt: suiteStart + 17 * MIN, state: 'failed', exitCode: 1 }, text: suiteLog() },
    ]
  }

  private snapshot(m: MockJob, now: number): { job: Job; output: string } {
    if (!m.steps) return { job: { ...m.job, outputBytes: m.text!.length }, output: m.text! }
    const shown = Math.min(m.steps.length, Math.floor((now - this.t0) / STEP_MS) + 12)
    const output = m.steps.slice(0, shown).join('')
    const finished = shown >= m.steps.length
    const endedAt = this.t0 + (m.steps.length - 12) * STEP_MS
    const job: Job = finished ? { ...m.job, state: 'done', exitCode: 0, endedAt, outputBytes: output.length } : { ...m.job, outputBytes: output.length }
    return { job, output }
  }

  private find(id: string): MockJob | undefined {
    return this.jobs.find((j) => j.job.id === id)
  }

  list(now = Date.now()): Job[] {
    return this.jobs.map((m) => this.snapshot(m, now).job)
  }

  detail(id: string, tailBytes = 64 * 1024, now = Date.now()): JobDetail | null {
    const m = this.find(id)
    if (!m) return null
    const { job, output } = this.snapshot(m, now)
    const start = Math.max(0, output.length - Math.min(tailBytes, 2 * 1024 * 1024))
    return { job, output: output.slice(start), start, offset: output.length }
  }

  stream(id: string, from: number, h: JobStreamHandlers): () => void {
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
      if (output.length > offset) {
        h.onOutput(output.slice(offset), output.length)
        offset = output.length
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
