/**
 * Background jobs the Jobs page shows live (engine builds, bench runs, quality suites):
 *   pnpm -s job run [--name "<name>"] [--cwd <dir>] -- <command> [args...]
 *       runs the command (no shell, stdin closed), appends its stdout and stderr to the job's output.log and
 *       mirrors them here, so it can sit in a tmux window; Ctrl-C / SIGTERM / SIGHUP go on to the command.
 *       Exits with the command's exit code. Wrap remote work as `-- ssh <node> <cmd>` or `-- bash script.sh`.
 *   pnpm -s job list                 every job, newest first
 *   pnpm -s job tail <id> [--no-follow]   the end of a job's output, then what it writes until it ends
 * Jobs live in `jobsDir` from the site config (SPARKMAN_FLEET_CONFIG, default /etc/sparkman/fleet.json), else
 * SPARKMAN_JOBS_DIR, else /var/lib/sparkman/jobs: the same place the server reads.
 */
import { spawn } from 'node:child_process'
import { createWriteStream, mkdirSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { resolveJobsDir } from './fleet/config.ts'
import { JobStore, jobFiles, newJobId, writeJobRecord, type JobRecord } from './fleet/jobs.ts'
import type { Job } from '../src/api/types.ts'

const USAGE = `usage: pnpm -s job run [--name "<name>"] [--cwd <dir>] -- <command> [args...]
       pnpm -s job list
       pnpm -s job tail <id> [--no-follow]`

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

function list(): void {
  const jobs = store.list()
  if (!jobs.length) {
    console.log(`no jobs in ${dir}`)
    return
  }
  const rows = jobs.map((j) => [j.id, j.state, when(j.startedAt), j.state === 'lost' ? '' : duration(ended(j)), outcome(j), j.name])
  const head = ['ID', 'STATE', 'STARTED', 'DURATION', 'RESULT', 'NAME']
  const widths = head.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)))
  for (const r of [head, ...rows]) console.log(r.map((c, i) => (i === r.length - 1 ? c : c.padEnd(widths[i]))).join('  '))
}

async function tail(id: string | undefined, follow: boolean): Promise<void> {
  if (!id) fail(USAGE)
  const d = store.detail(id)
  if (!d) fail(`no job ${id} in ${dir}`, 1)
  if (d.start > 0) console.error(`[job] … ${d.start} earlier bytes in ${jobFiles(dir, id).output}`)
  process.stdout.write(d.output)
  if (!follow || d.job.state !== 'running') {
    console.error(`[job] ${d.job.name}: ${d.job.state}${outcome(d.job) ? ` (${outcome(d.job)})` : ''}`)
    return
  }
  let stop = false
  process.on('SIGINT', () => (stop = true))
  for await (const e of store.follow(id, d.offset, { aborted: () => stop, heartbeatMs: Infinity })) {
    if (e.type === 'output') process.stdout.write(e.data)
    else if (e.type === 'end') console.error(`\n[job] ${e.job.name}: ${e.job.state}${outcome(e.job) ? ` (${outcome(e.job)})` : ''}`)
  }
}

function run(args: string[]): Promise<number> {
  let name = ''
  let cwd: string | undefined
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
    else if (a.startsWith('-')) fail(`unknown option ${a}\n${USAGE}`)
    else break
  }
  const command = args.slice(i)
  if (!command.length) fail(USAGE)
  name = name.trim() || command.map((c) => path.basename(c)).join(' ').slice(0, 80)
  const workDir = path.resolve(cwd ?? process.cwd())

  const id = newJobId()
  const files = jobFiles(dir, id)
  try {
    mkdirSync(path.dirname(files.output), { recursive: true })
  } catch (e) {
    fail(`can't create ${path.dirname(files.output)}: ${(e as Error).message}\nset jobsDir in the site config or SPARKMAN_JOBS_DIR to a folder you can write`, 1)
  }
  const log = createWriteStream(files.output, { flags: 'a' })
  // its own process group: Ctrl-C reaches this runner once, and it passes the signal on to the whole group
  const child = spawn(command[0], command.slice(1), { cwd: workDir, stdio: ['ignore', 'pipe', 'pipe'], detached: true })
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
        console.error(`[job] ${id} ${final.state} (${signal ?? `exit ${exitCode}`}) after ${duration(final.endedAt! - rec.startedAt)}`)
        resolve(exitCode)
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
else if (cmd === 'list' || cmd === 'ls') list()
else if (cmd === 'tail') await tail(rest.find((a) => !a.startsWith('-')), !rest.includes('--no-follow'))
else fail(USAGE)
