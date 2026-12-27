import { readFileSync } from 'node:fs'

const childrenOf = (pid: number): number[] => {
  try {
    return readFileSync(`/proc/${pid}/task/${pid}/children`, 'utf8').split(' ').filter(Boolean).map(Number)
  } catch {
    return []
  }
}

/** A process and everything it started. */
export function familyOf(pid: number): Set<number> {
  const all = new Set([pid])
  for (const p of all) if (all.size < 200) for (const c of childrenOf(p)) all.add(c)
  return all
}
