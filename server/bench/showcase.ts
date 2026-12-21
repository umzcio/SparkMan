/** The showcase on a real fleet: src/lib/showcase.ts's manager, streaming with the benches' chat client. */
import { ShowcaseManager, type ShowcaseTarget } from '../../src/lib/showcase.ts'
import type { ShowcaseInput } from '../../src/api/types.ts'
import { streamChat } from './client.ts'

export { checkShowcaseInput, ShowcaseManager, type ShowcaseEvent, type ShowcaseTarget } from '../../src/lib/showcase.ts'

export function createShowcase(resolve: (deploymentId: string, route: ShowcaseInput['route']) => ShowcaseTarget, now: () => number = Date.now): ShowcaseManager {
  return new ShowcaseManager(resolve, (target, body, signal, n, onDelta) => streamChat(target, body, signal, n, onDelta), now)
}
