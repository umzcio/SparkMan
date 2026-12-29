import type { AgentVersions } from '../../src/host-sessions/protocol.ts'
import { AgentPrograms, type AgentName } from './agent-updates.ts'

const LATEST: Partial<Record<AgentName, string>> = { claude: '2.1.4', codex: '0.170.0', omp: '19.8.2', grok: '2.0.6', antigravity: '1.6.3', kimi: '2.11.1' }

/** The agents' programs in the simulator: updates that work, and one that doesn't. */
export function createFakePrograms(other: boolean, changed: () => void) {
  const there: Record<AgentName, string> = { claude: '2.1.0', codex: '0.167.0', omp: '19.8.0', antigravity: '1.6.0', kimi: '2.11.0', grok: '2.0.0' }
  if (other) there.grok = '1.0.0'
  const runs = new Map<number, string>()
  const versions = async (): Promise<AgentVersions> => ({ ...there })
  const names = Object.keys(there) as AgentName[]
  const programs = new AgentPrograms({
    versions,
    changed,
    settleMs: 0,
    bins: Object.fromEntries(names.map((a) => [a, () => a])),
    updaters: Object.fromEntries(names.map((a) => [a, { args: ['update'], latest: async () => LATEST[a] ?? there[a], ...(a === 'codex' ? { cuts: () => ['Rotate the gateway logs'] } : {}) }])) as unknown as ConstructorParameters<typeof AgentPrograms>[0]['updaters'],
    run: async (bin) => {
      await new Promise((r) => setTimeout(r, 900))
      if (bin === 'omp') throw new Error('No space left on this machine.')
      there[bin as AgentName] = LATEST[bin as AgentName] ?? there[bin as AgentName]
      return 'Updated.'
    },
  })
  return {
    versions,
    programs,
    now: (a: AgentName) => there[a],
    /** a program goes on with the version that was there when it started */
    running: async (pid: number, a: AgentName) => {
      if (!runs.has(pid)) runs.set(pid, there[a])
      return runs.get(pid)!
    },
  }
}
