import { execFile } from 'node:child_process'
import { realpathSync, statSync } from 'node:fs'
import { promisify } from 'node:util'
import type { AgentVersions } from '../../src/host-sessions/protocol.ts'

type Run = (bin: string) => Promise<string>
const ask: Run = async (bin) => (await promisify(execFile)(bin, ['--version'], { timeout: 20_000 })).stdout

/**
 * The versions of the agents' programs on this machine: null for one that doesn't say. Agents update themselves, so each
 * is asked again once its file is another one, or with `again`. `without`: what counts for an agent that has no program of its own here.
 */
export function createAgentVersions(bins: Partial<Record<keyof AgentVersions, () => string | null | undefined>>, without: Partial<Record<keyof AgentVersions, () => string | null>> = {}, run: Run = ask): (again?: keyof AgentVersions) => Promise<AgentVersions> {
  const known = new Map<string, { file: string; version: Promise<string | null> }>()
  return async (again) => {
    if (again) known.delete(again)
    const all = Object.entries(bins).map(async ([agent, where]) => {
      const bin = where()
      if (!bin) return agent in without ? ([agent, without[agent as keyof AgentVersions]!()] as const) : null
      let file: string
      try {
        file = realpathSync(bin)
        file += `@${statSync(file).mtimeMs}`
      } catch {
        return null
      }
      if (known.get(agent)?.file !== file) known.set(agent, { file, version: run(bin).then((said) => /\d+\.\d+[\w.+-]*/.exec(said)?.[0] ?? null, () => null) })
      return [agent, await known.get(agent)!.version] as const
    })
    return Object.fromEntries((await Promise.all(all)).filter((x) => x !== null)) as AgentVersions
  }
}
