import { redirect } from '@tanstack/react-router'
import type { AgentId } from './arrange'
import { keepListView } from './list-view'
import type { Open } from './split'

export const SPARKCODE = '/sparkcode'

/** Each agent has an address of its own: most had a page there, and links to it go on working. */
const OLD = /^\/(?:claude|codex|omp|antigravity|kimi|grok)$/

/** Where a path leads by now. */
export const pageOf = (pathname: string): string => (OLD.test(pathname) ? SPARKCODE : pathname)

/** To the same conversation, or to the list with that agent's sessions. */
export function toSparkCode(agent: AgentId, search: Open): never {
  if (!search.session) keepListView({ agents: [agent] })
  throw redirect({ to: SPARKCODE, search, replace: true })
}
