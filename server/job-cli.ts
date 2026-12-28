/**
 * Background jobs the Jobs page shows live (engine builds, bench runs, quality suites):
 *   pnpm -s job run [--name "<name>"] [--cwd <dir>] [about the job] -- <command> [args...]
 *       runs the command (no shell, stdin closed), appends its stdout and stderr to the job's output.log and
 *       mirrors them here, so it can sit in a tmux window; Ctrl-C / SIGTERM / SIGHUP go on to the command.
 *       Exits with the command's exit code. Wrap remote work as `-- ssh <node> <cmd>` or `-- bash script.sh`.
 *   pnpm -s job set [<id>] <about the job>
 *       says or changes the same things while the job runs; the job's own command can leave out the id
 *       (it is in SPARKMAN_JOB_ID there)
 *   pnpm -s job list                 every job: running ones, then finished ones, newest first
 *   pnpm -s job tail <id> [--no-follow] [--output]   the end of a job's log, then what it writes until it ends
 * About the job, all optional ('' takes one away again):
 *   --progress '<files>'  a pattern for its result files, one per finished item, as a full path in quotes
 *                         ('/evals/run-7/<wildcard>/result.json'); their number and dates give progress and time left
 *   --total <n>           how many results there will be
 *   --log <file>          the log the command writes itself, when that is where its output goes
 *   --step "<text>"       what it is doing now
 *   --project <name>      what it belongs to; without it, the start of its name
 *   --node <id>[,<id>…]   the nodes whose GPUs it uses, so a full suite of the same project doesn't wait for its load
 * Jobs live in `jobsDir` from the site config (SPARKMAN_FLEET_CONFIG, default /etc/sparkman/fleet.json), else
 * SPARKMAN_JOBS_DIR, else /var/lib/sparkman/jobs: the same place the server reads.
 */
import { spawn } from 'node:child_process'
import { createWriteStream, mkdirSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { resolveJobsDir } from './fleet/config.ts'
import { JobStore, jobFiles, newJobId, readJobTrack, TAIL_BYTES, writeJobRecord, writeJobTrack, type JobRecord, type JobTrack } from './fleet/jobs.ts'
import { doneText, leftText, wasStopped } from '../src/lib/jobs.ts'
import type { Job } from '../src/api/types.ts'

const USAGE = `usage: pnpm -s job run [--name "<name>"] [--cwd <dir>] [about the job] -- <command> [args...]
       pnpm -s job set [<id>] <about the job>
       pnpm -s job list
       pnpm -s job tail <id> [--no-follow] [--output]
about the job:
       --progress '<files>'  count these files as results: a full path with wildcards, in quotes
       --total <n>           how many results there will be
       --log <file>          the log the command writes itself
       --step "<text>"       what it is doing now
       --project <name>      what it belongs to (default: the start of its name)
       --node <id>[,<id>…]   the nodes whose GPUs it uses`

function fail(message: string, code = 2): never {
  console.error(message)
  process.exit(code)
}

const dir = resolveJobsDir()
const store = new JobStore(dir)

function duration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s}s`
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`
}

function when(ms: number): string {
  const d = new Date(ms)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

const ended = (j: Job) => (j.endedAt ?? (j.state === 'running' ? Date.now() : j.startedAt)) - j.startedAt

/** `exit 1`, `SIGTERM`, `exit 0` */
const outcome = (j: Pick<Job, 'exitCode' | 'signal'>) => (j.signal ? j.signal : j.exitCode !== undefined ? `exit ${j.exitCode}` : '')

/** `38 of 89, 13–19 h left` */
const progress = (j: Job) =>
  [j.progress && doneText(j.progress), j.stale ? 'files don’t answer' : j.progress?.left && `${leftText(j.progress.left)} left`].filter(Boolean).join(', ')

async function list(): Promise<void> {
  const { running, finished } = await store.query({ limit: Infinity })
  const jobs = [...running, ...finished]
  if (!jobs.length) {
    console.log(`no jobs in ${dir}`)
    return
  }
  const rows = jobs.map((j) => [j.id, j.state, when(j.startedAt), j.state === 'lost' ? '' : duration(ended(j)), outcome(j), progress(j), j.name])
  const head = ['ID', 'STATE', 'STARTED', 'DURATION', 'RESULT', 'PROGRESS', 'NAME']
  const widths = head.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)))
  for (const r of [head, ...rows]) console.log(r.map((c, i) => (i === r.length - 1 ? c : c.padEnd(widths[i]))).join('  '))
}

async function tail(id: string | undefined, follow: boolean, output: boolean): Promise<void> {
  if (!id) fail(USAGE)
  const d = await store.detail(id, TAIL_BYTES, output ? 'output' : undefined)
  if (!d) fail(`no job ${id} in ${dir}`, 1)
  const file = d.source === 'log' ? d.job.log!.file : jobFiles(dir, id).output
  if (d.source === 'log') console.error(`[job] its log ${file}  (--output for what the command printed)`)
  if (d.start > 0) console.error(`[job] … ${d.start} earlier bytes in ${file}`)
  process.stdout.write(d.output)
  if (!follow || d.job.state !== 'running') {
    console.error(`[job] ${d.job.name}: ${d.job.state}${outcome(d.job) ? ` (${outcome(d.job)})` : ''}`)
    return
  }
  let stop = false
  process.on('SIGINT', () => (stop = true))
  for await (const e of store.follow(id, d.offset, { aborted: () => stop, source: d.source, heartbeatMs: Infinity })) {
    if (e.type === 'output') process.stdout.write(e.data)
    else if (e.type === 'reset') console.error('\n[job] a new log')
    else if (e.type === 'end') console.error(`\n[job] ${e.job.name}: ${e.job.state}${outcome(e.job) ? ` (${outcome(e.job)})` : ''}`)
  }
}

const ABOUT = ['progress', 'total', 'log', 'step', 'project', 'node'] as const
type About = Partial<Record<(typeof ABOUT)[number], string>>

/** One `--key value` or `--key=value` of what a job says about itself; how many arguments it took, 0 when it isn't one. */
function takeAbout(args: string[], i: number, into: About): number {
  const key = ABOUT.find((k) => args[i] === `--${k}` || args[i].startsWith(`--${k}=`))
  if (!key) return 0
  const joined = args[i].startsWith(`--${key}=`)
  into[key] = joined ? args[i].slice(key.length + 3) : (args[i + 1] ?? fail(USAGE))
  return joined ? 1 : 2
}

/** `track` with what was given on the command line, '' taking a thing away; stops on a value that can't work. */
function withAbout(track: JobTrack, given: About): JobTrack {
  const out = { ...track }
  for (const k of ABOUT) {
    const v = given[k]?.trim()
    if (v === undefined) continue
    if (k === 'node') {
      const nodes = v.split(',').map((n) => n.trim()).filter(Boolean)
      if (nodes.length) out.nodes = nodes
      else delete out.nodes
    } else if (!v) delete out[k]
    else if (k === 'total') out.total = /^[1-9]\d*$/.test(v) ? Number(v) : fail(`--total takes a whole number, not ${v}`)
    // pnpm runs this from the SparkMan folder, so a relative path would count the wrong files without a word
    else if ((k === 'progress' || k === 'log') && !path.isAbsolute(v)) fail(`--${k} takes a full path, not ${v}`)
    else out[k] = v
  }
  return out
}

async function set(args: string[]): Promise<void> {
  const given: About = {}
  let id = process.env.SPARKMAN_JOB_ID
  for (let i = 0; i < args.length; ) {
    const n = takeAbout(args, i, given)
    if (n) i += n
    else if (args[i].startsWith('-')) fail(`unknown option ${args[i]}\n${USAGE}`)
    else id = args[i++]
  }
  if (!id || !Object.keys(given).length) fail(USAGE)
  if (!store.get(id)) fail(`no job ${id} in ${dir}`, 1)
  const track = withAbout(readJobTrack(dir, id), given)
  writeJobTrack(dir, id, track)
  const d = (await store.detail(id, 0))!
  const { log } = d.job
  // said back, so a pattern or a path with a typo shows at once
  const said = [
    track.step ?? '',
    track.progress ? `${progress(d.job)}${d.job.progress?.done === 0 ? ` (no file matches ${track.progress} yet)` : ''}` : '',
    track.log ? `log ${track.log}${log?.writtenAt === null ? ' (not there yet)' : ''}` : '',
  ]
  console.error(`[job] ${id} ${d.job.name}: ${said.filter(Boolean).join('; ') || 'nothing set'}`)
}

function run(args: string[]): Promise<number> {
  let name = ''
  let cwd: string | undefined
  const given: About = {}
  let i = 0
  for (; i < args.length; i++) {
    const a = args[i]
    if (a === '--') {
      i++
      break
    }
    if (a === '--name' || a === '-n') name = args[++i] ?? fail(USAGE)
    else if (a.startsWith('--name=')) name = a.slice(7)
    else if (a === '--cwd') cwd = args[++i] ?? fail(USAGE)
    else if (a.startsWith('--cwd=')) cwd = a.slice(6)
    else if (a.startsWith('-')) {
      const n = takeAbout(args, i, given)
      if (!n) fail(`unknown option ${a}\n${USAGE}`)
      i += n - 1
    } else break
  }
  const command = args.slice(i)
  if (!command.length) fail(USAGE)
  name = name.trim() || command.map((c) => path.basename(c)).join(' ').slice(0, 80)
  const workDir = path.resolve(cwd ?? process.cwd())
  const track = withAbout({}, given)

  const id = newJobId()
  const files = jobFiles(dir, id)
  try {
    mkdirSync(path.dirname(files.output), { recursive: true })
  } catch (e) {
    fail(`can't create ${path.dirname(files.output)}: ${(e as Error).message}\nset jobsDir in the site config or SPARKMAN_JOBS_DIR to a folder you can write`, 1)
  }
  const log = createWriteStream(files.output, { flags: 'a' })
  // its own process group: Ctrl-C reaches this runner once, and it passes the signal on to the whole group
  if (Object.keys(track).length) writeJobTrack(dir, id, track)
  const child = spawn(command[0], command.slice(1), { cwd: workDir, stdio: ['ignore', 'pipe', 'pipe'], detached: true, env: { ...process.env, SPARKMAN_JOB_ID: id } })
  const rec: JobRecord = { id, name, command, cwd: workDir, pid: child.pid ?? 0, runnerPid: process.pid, startedAt: Date.now(), state: 'running' }
  writeJobRecord(dir, rec)
  console.error(`[job] ${id} started: ${name}  (pnpm -s job tail ${id})`)

  // a closed stdout (piped into head, tmux gone) must not stop the job or its log
  process.stdout.on('error', () => {})
  process.stderr.on('error', () => {})
  child.stdout.on('data', (b: Buffer) => {
    log.write(b)
    process.stdout.write(b)
  })
  child.stderr.on('data', (b: Buffer) => {
    log.write(b)
    process.stderr.write(b)
  })

  // pnpm and tsx relay a terminal's Ctrl-C on top of the one the terminal sends: pass each signal on once a second
  const lastSent = new Map<NodeJS.Signals, number>()
  const forward = (sig: NodeJS.Signals) => {
    if (!child.pid || Date.now() - (lastSent.get(sig) ?? 0) < 1000) return
    lastSent.set(sig, Date.now())
    try {
      process.kill(-child.pid, sig)
    } catch {
      try {
        child.kill(sig)
      } catch {
        // already gone
      }
    }
  }
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(sig, () => forward(sig))

  return new Promise((resolve) => {
    let done = false
    const finish = (code: number | null, signal: NodeJS.Signals | null, error?: string) => {
      if (done) return
      done = true
      if (error) {
        const line = `[job] ${error}\n`
        log.write(line)
        process.stderr.write(line)
      }
      // the record changes only after every byte is in the log, so a reader that sees the end has all the output
      log.end(() => {
        const exitCode = code ?? (signal ? 128 + (os.constants.signals[signal] ?? 0) : 1)
        const final: JobRecord = { ...rec, endedAt: Date.now(), state: exitCode === 0 ? 'done' : 'failed', exitCode, ...(signal ? { signal } : {}) }
        writeJobRecord(dir, final)
        console.error(`[job] ${id} ${wasStopped(final) ? 'stopped' : final.state} (${signal ?? `exit ${exitCode}`}) after ${duration(final.endedAt! - rec.startedAt)}`)
        // what waits for this job doesn't wait long for its result files
        const giveUp = setTimeout(() => store.close(), 5_000)
        store
          .results(final)
          .then((results) => results && writeJobRecord(dir, { ...final, results }))
          .catch(() => {})
          .finally(() => {
            clearTimeout(giveUp)
            store.close()
            resolve(exitCode)
          })
      })
    }
    child.on('error', (e) => {
      if (!child.pid) finish(127, null, `could not start ${command[0]}: ${e.message}`)
    })
    child.on('close', (code, signal) => finish(code, signal))
  })
}

const [cmd, ...rest] = process.argv.slice(2)
if (cmd === 'run') process.exitCode = await run(rest)
else if (cmd === 'set') await set(rest)
else if (cmd === 'list' || cmd === 'ls') await list()
else if (cmd === 'tail') await tail(rest.find((a) => !a.startsWith('-')), !rest.includes('--no-follow'), rest.includes('--output'))
else fail(USAGE)
