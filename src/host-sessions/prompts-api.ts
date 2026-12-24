import type { Prompt, PromptBody } from './protocol'
import { request } from './session-api'

const call = (path = '', init?: RequestInit) => request<Prompt[]>('/api/prompts', path, init)

/** The saved prompts on the host; each call answers with the whole list as it is then. */
export const promptsApi = {
  list: () => call(),
  save: ({ id, ...body }: PromptBody & { id?: string }) => call(id === undefined ? '' : `/${id}`, { method: id === undefined ? 'POST' : 'PUT', body: JSON.stringify(body) }),
  remove: (id: string) => call(`/${id}`, { method: 'DELETE', headers: { 'content-type': 'application/json' } }),
}
