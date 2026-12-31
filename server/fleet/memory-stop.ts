import type { LogStore } from './logs.ts'

/**
 * Why a model that is gone was ended: when a Spark is short of memory, a guard on it (earlyoom) or Linux itself
 * ends the biggest program, which is the engine. Its launcher only sees that nothing answers any more; the Spark's
 * log has the reason.
 */
export interface MemoryStop {
  host: string
  ts: number
  /** what was left when the guard stepped in; absent when Linux itself ran out */
  left?: { freeGB: number; totalGB: number }
}

const MIB = 1024 ** 2 / 1e9
/** engines by the name their process has (15 characters at most) */
const ENGINE = /tensorfold|vllm|pt_main_thread|python|sglang|llama|ray::/i
const GUARD = /^sending SIG(?:TERM|KILL) to process \d+ .*?"([^"]+)"/
const KERNEL = /^Out of memory: Killed process \d+ \(([^)]+)\)/
const LEFT = /^mem avail:\s*(\d+) of\s*(\d+) MiB/

/** The first time an engine was ended for lack of memory on one of these hosts since then; null = none. */
export function memoryStop(logs: LogStore, hosts: string[], since: number): MemoryStop | null {
  if (!hosts.length) return null
  logs.flush()
  const rows = logs.db
    .prepare(`SELECT ts, source, host, service, message FROM logs WHERE host IN (${hosts.map(() => '?').join(', ')}) AND ts >= ?
      AND (service = 'earlyoom' OR (source = 'kernel' AND message LIKE 'Out of memory: Killed process%')) ORDER BY ts, id`)
    .all(...hosts, since) as { ts: number; source: string; host: string; service: string; message: string }[]
  // the guard says what is left in the line before
  const left = new Map<string, MemoryStop['left']>()
  for (const r of rows) {
    if (r.source === 'kernel') {
      const name = KERNEL.exec(r.message)?.[1]
      if (name && ENGINE.test(name)) return { host: r.host, ts: r.ts }
      continue
    }
    const m = LEFT.exec(r.message)
    if (m) left.set(r.host, { freeGB: Number(m[1]) * MIB, totalGB: Number(m[2]) * MIB })
    const name = GUARD.exec(r.message)?.[1]
    if (name && ENGINE.test(name)) return { host: r.host, ts: r.ts, left: left.get(r.host) }
  }
  return null
}

/** The same for people. */
export const memoryStopText = ({ host, left }: MemoryStop): string =>
  left
    ? `${host} was almost out of memory (${left.freeGB.toFixed(1)} of ${Math.round(left.totalGB)} GB left), so the model was stopped to keep the Spark from freezing`
    : `${host} ran out of memory, so Linux stopped the model`
