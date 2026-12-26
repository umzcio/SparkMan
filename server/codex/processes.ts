import { readdirSync, readFileSync, readlinkSync, statSync } from 'node:fs'
import path from 'node:path'

/** A Codex somebody started in a terminal that works by itself instead of joining the service. */
export interface CodexProcess {
  pid: number
  threadId: string
}

const childrenOf = (pid: number): number[] => {
  try {
    return readFileSync(`/proc/${pid}/task/${pid}/children`, 'utf8').split(' ').filter(Boolean).map(Number)
  } catch {
    return []
  }
}

const linksOf = (pid: number): string[] => {
  try {
    return readdirSync(`/proc/${pid}/fd`).flatMap((fd) => {
      try {
        return [readlinkSync(`/proc/${pid}/fd/${fd}`)]
      } catch {
        return []
      }
    })
  } catch {
    return []
  }
}

/** The thread a process writes to: Codex keeps its lock open, and only one can have it. The last one is on its screen. */
function writes(pid: number, home: string): string | null {
  const ids = linksOf(pid).flatMap((l) => {
    const m = /^(.*)\/thread-writer-locks\/([\w-]+)\.lock$/.exec(l)
    return m?.[1] === home ? [m[2]] : []
  })
  // the names begin with the time they were made at
  return ids.sort().at(-1) ?? null
}

/** Those in terminals with a thread of their own. The ones that use the service have none open. */
export function codexProcesses(home: string): CodexProcess[] {
  const mine = process.getuid?.()
  return readdirSync('/proc').flatMap((name): CodexProcess[] => {
    const pid = Number(name)
    if (!Number.isInteger(pid)) return []
    try {
      if (readFileSync(`/proc/${pid}/comm`, 'utf8').trim() !== 'codex' || statSync(`/proc/${pid}`).uid !== mine) return []
      if (!/^\/dev\/(pts\/|tty)/.test(readlinkSync(`/proc/${pid}/fd/0`))) return []
      const threadId = writes(pid, home)
      return threadId ? [{ pid, threadId }] : []
    } catch {
      return []
    }
  })
}

/** Where a process, or one it started, listens on this host: a Codex window has a server of its own that its threads use. */
export function portsOf(pid: number): number[] {
  const left = [pid]
  const out: number[] = []
  for (let n = 0; left.length > 0 && n < 50; n++) {
    const p = left.shift()!
    left.push(...childrenOf(p))
    try {
      if (readFileSync(`/proc/${p}/comm`, 'utf8').trim() !== 'codex') continue
      const own = new Set(linksOf(p).flatMap((l) => /^socket:\[(\d+)\]$/.exec(l)?.[1] ?? []))
      for (const line of readFileSync(`/proc/${p}/net/tcp`, 'utf8').split('\n').slice(1)) {
        const cols = line.trim().split(/\s+/)
        if (cols[3] === '0A' && own.has(cols[9])) out.push(parseInt(cols[1].split(':')[1], 16))
      }
    } catch {
      // ended meanwhile, or somebody else's
    }
  }
  return out
}

export const codexHome = (env: NodeJS.ProcessEnv, userHome: string): string => env.CODEX_HOME || path.join(userHome, '.codex')
