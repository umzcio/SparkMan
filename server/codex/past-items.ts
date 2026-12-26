import type { AgentEvent } from '../../src/host-sessions/protocol.ts'
import type { CodexHost } from './host.ts'
import { normalizeCodex, type CodexNormalizeContext } from './normalize.ts'
import type { ListedItem, ThreadItem, Turn } from './types.ts'

const PAGES = 20

/** What an item is called in what is kept here: a message by the name its sender gave it. */
export const nameOf = (item: ThreadItem): string => (item.type === 'userMessage' && 'clientId' in item && item.clientId ? item.clientId : item.id)

/** What can be gone back to: the end of a turn, in the thread it was said in. */
export const checkpointOf = (threadId: string, turnId: string): string => `${threadId}/${turnId}`

export const newContext = (): CodexNormalizeContext => ({ items: new Map(), started: new Set(), planToolUseId: null, turnTokens: 0 })

/** The items of a thread from the newest one back to the first that isn't `wanted`, in the order they came. */
export async function listItems(host: CodexHost, threadId: string, wanted: (i: ListedItem) => boolean): Promise<ListedItem[]> {
  const out: ListedItem[] = []
  for (let cursor: string | null = null, pages = 0; pages < PAGES; pages++) {
    const page: { data: ListedItem[]; nextCursor: string | null } = await host.request('thread/items/list', { threadId, limit: 100, sortDirection: 'desc', ...(cursor ? { cursor } : {}) })
    const some = page.data.filter(wanted)
    out.push(...some)
    cursor = page.nextCursor
    if (!cursor || some.length < page.data.length) break
  }
  return out.reverse()
}

export const listTurns = async (host: CodexHost, threadId: string, limit = 50): Promise<Turn[]> => (await host.request<{ data: Turn[] }>('thread/turns/list', { threadId, limit, sortDirection: 'desc' })).data

/** Somebody's message, as the page shows it; null for one with nothing to show. */
export function messageIn(item: ThreadItem): Extract<AgentEvent, { kind: 'user' }> | null {
  const content = ('content' in item && Array.isArray(item.content) ? item.content : []) as { type: string; text?: string }[]
  const text = content.flatMap((c) => (c.type === 'text' && c.text ? [c.text] : [])).join('\n').trim()
  const images = content.filter((c) => /image/i.test(c.type)).length
  return text || images ? { kind: 'user', text, uuid: nameOf(item), ...(images ? { images } : {}) } : null
}

/** The end of a turn, with the place to go back to. */
export function endOf(threadId: string, turn: Turn, ctx: CodexNormalizeContext): AgentEvent[] {
  return [...(turn.status === 'completed' ? [{ kind: 'checkpoint' as const, assistantUuid: checkpointOf(threadId, turn.id) }] : []), ...normalizeCodex('turn/completed', { turn }, ctx)]
}

/** One entry of the list as events. */
export function eventsOf({ item, completedAtMs }: ListedItem, ctx: CodexNormalizeContext): AgentEvent[] {
  if (item.type !== 'userMessage') return normalizeCodex(completedAtMs ? 'item/completed' : 'item/started', { item }, ctx)
  const said = messageIn(item)
  return said ? [said] : []
}
