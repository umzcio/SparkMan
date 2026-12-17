import { spawn as nodeSpawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import path from 'node:path'

/**
 * The load step: NVIDIA's AIPerf at rising concurrency until a level misses the rule, so a build is credited with
 * the highest concurrency it holds. AIPerf runs on the SparkMan host against the head's API; its own GPU telemetry
 * is off (it needs DCGM on the node), and power comes from SparkMan's per-node samples over each level's window.
 */

export interface LoadRule {
  /** p50 output tokens/s each user sees */
  minUserTokS: number
  /** p95 time to first token, ms */
  maxTtftP95Ms: number
  /** synthetic prompt and reply lengths */
  isl: number
  osl: number
}
/** The rule written before any data (plan ruling R11). */
export const LOAD_RULE: LoadRule = { minUserTokS: 10, maxTtftP95Ms: 10_000, isl: 1000, osl: 256 }
export const LOAD_LEVELS = [1, 2, 4, 8, 16, 32, 64]
export const ruleText = (r: LoadRule) => `0 errors, p50 per-user output >= ${r.minUserTokS} tok/s, p95 TTFT <= ${r.maxTtftP95Ms / 1000} s at ${r.isl} prompt / ${r.osl} output tokens`

export interface LoadLevel {
  concurrency: number
  requests: number
  errors: number
  userTokSP50: number | null
  ttftP95Ms: number | null
  tokS: number | null
  held: boolean
  why: string | null
  startedAt: number
  finishedAt: number
  powerW: number | null
}

export interface LoadResult {
  status: 'done' | 'skipped' | 'failed'
  detail: string
  held: number | null
  rule: string
  tokS: number | null
  powerW: number | null
  tokPerJ: number | null
  levels: LoadLevel[]
}

export interface LoadOptions {
  /** the aiperf executable; missing = the step is skipped with "AIPerf not installed" */
  bin: string | null
  model: string
  /** the server's base URL, without /v1 */
  url: string
  /** tokenizer folder or Hugging Face id (the library model's folder) */
  tokenizer: string
  outDir: string
  levels?: number[]
  rule?: LoadRule
  /** run it as this account (runuser), like the other third-party tools */
  user?: string
  spawn?: (cmd: string, args: string[]) => ChildProcess
  now?: () => number
  /** GPU power summed over the build's nodes for a window, from SparkMan's samples */
  power?: (from: number, to: number) => number | null
  signal?: AbortSignal
  onProgress?: (level: number, of: number) => void
}

interface Stat {
  avg?: number
  p50?: number
  p95?: number
}

/** The figures the rule needs, from profile_export_aiperf.json. */
export function readExport(file: string): { requests: number; errors: number; userTokSP50: number | null; ttftP95Ms: number | null; tokS: number | null } {
  const j = JSON.parse(readFileSync(file, 'utf8')) as Record<string, Stat | undefined>
  const ms = (s: Stat | undefined, unit?: string) => (s?.p95 === undefined ? null : unit === 's' ? s.p95 * 1000 : s.p95)
  const ttft = j.time_to_first_token as (Stat & { unit?: string }) | undefined
  return {
    requests: j.request_count?.avg ?? 0,
    errors: j.error_request_count?.avg ?? 0,
    userTokSP50: j.output_token_throughput_per_user?.p50 ?? null,
    ttftP95Ms: ms(ttft, ttft?.unit),
    tokS: j.output_token_throughput?.avg ?? null,
  }
}

export function judge(l: Omit<LoadLevel, 'held' | 'why'>, r: LoadRule): { held: boolean; why: string | null } {
  if (l.requests === 0) return { held: false, why: 'no request finished' }
  if (l.errors > 0) return { held: false, why: `${l.errors} errored requests` }
  if (l.userTokSP50 === null || l.userTokSP50 < r.minUserTokS) return { held: false, why: `p50 per-user ${l.userTokSP50?.toFixed(1) ?? '?'} tok/s, under ${r.minUserTokS}` }
  if (l.ttftP95Ms === null || l.ttftP95Ms > r.maxTtftP95Ms) return { held: false, why: `p95 TTFT ${l.ttftP95Ms === null ? '?' : (l.ttftP95Ms / 1000).toFixed(1)} s, over ${r.maxTtftP95Ms / 1000}` }
  return { held: true, why: null }
}

export async function runLoadSweep(o: LoadOptions): Promise<LoadResult> {
  const rule = o.rule ?? LOAD_RULE
  const levels = o.levels ?? LOAD_LEVELS
  const now = o.now ?? Date.now
  const base = { held: null, rule: ruleText(rule), tokS: null, powerW: null, tokPerJ: null, levels: [] as LoadLevel[] }
  if (!o.bin || !existsSync(o.bin)) return { ...base, status: 'skipped', detail: 'AIPerf not installed' }
  const run = (args: string[]) =>
    new Promise<{ code: number; out: string }>((resolve) => {
      const [cmd, argv] = o.user ? ['runuser', ['-u', o.user, '--', o.bin!, ...args]] : [o.bin!, args]
      const child = (o.spawn ?? ((c, a) => nodeSpawn(c, a, { stdio: ['ignore', 'pipe', 'pipe'] })))(cmd, argv)
      let out = ''
      child.stdout?.on('data', (d) => (out = (out + String(d)).slice(-8000)))
      child.stderr?.on('data', (d) => (out = (out + String(d)).slice(-8000)))
      const kill = () => child.kill('SIGTERM')
      o.signal?.addEventListener('abort', kill, { once: true })
      child.on('error', (e) => resolve({ code: 127, out: e.message }))
      child.on('close', (code) => {
        o.signal?.removeEventListener('abort', kill)
        resolve({ code: code ?? 1, out })
      })
    })
  const done: LoadLevel[] = []
  for (const [i, c] of levels.entries()) {
    if (o.signal?.aborted) break
    o.onProgress?.(i, levels.length)
    const dir = path.join(o.outDir, `c${c}`)
    mkdirSync(dir, { recursive: true })
    const startedAt = now()
    const r = await run([
      'profile', '--model', o.model, '--url', o.url, '--endpoint-type', 'chat', '--streaming', '--tokenizer', o.tokenizer,
      '--concurrency', String(c), '--request-count', String(Math.max(16, 4 * c)), '--warmup-request-count', String(c),
      '--isl', String(rule.isl), '--isl-stddev', '0', '--osl', String(rule.osl), '--osl-stddev', '0',
      '--artifact-dir', dir, '--no-gpu-telemetry', '--ui-type', 'none',
    ])
    const finishedAt = now()
    const file = path.join(dir, 'profile_export_aiperf.json')
    if (!existsSync(file)) {
      return { ...base, ...summary(done), levels: done, status: 'failed', detail: `aiperf exited ${r.code} at ${c} streams without results: ${r.out.trim().split('\n').slice(-2).join(' / ')}` }
    }
    const x = readExport(file)
    const lvl = { concurrency: c, ...x, startedAt, finishedAt, powerW: o.power?.(startedAt, finishedAt) ?? null }
    const verdict = judge(lvl, rule)
    done.push({ ...lvl, ...verdict })
    if (!verdict.held) break
  }
  const s = summary(done)
  const last = done.at(-1)
  return {
    ...base, ...s, levels: done, status: 'done',
    detail: s.held === null ? `no level held (${done[0]?.why ?? 'nothing ran'})` : `held ${s.held} streams${last && !last.held ? `; ${last.concurrency} missed: ${last.why}` : '; every level held'}`,
  }
}

function summary(levels: LoadLevel[]): Pick<LoadResult, 'held' | 'tokS' | 'powerW' | 'tokPerJ'> {
  const best = [...levels].filter((l) => l.held).pop()
  if (!best) return { held: null, tokS: null, powerW: null, tokPerJ: null }
  return { held: best.concurrency, tokS: best.tokS, powerW: best.powerW, tokPerJ: best.tokS !== null && best.powerW ? best.tokS / best.powerW : null }
}
