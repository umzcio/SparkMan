import type { SavedView, ViewBody } from './protocol'
import { request } from './session-api'

const call = (path = '', init?: RequestInit) => request<SavedView[]>('/api/views', path, init)

/** The saved views on the host; each call answers with the whole list as it is then. */
export const viewsApi = {
  list: () => call(),
  save: ({ id, ...body }: ViewBody & { id?: string }) => call(id === undefined ? '' : `/${id}`, { method: id === undefined ? 'POST' : 'PUT', body: JSON.stringify(body) }),
  remove: (id: string) => call(`/${id}`, { method: 'DELETE', headers: { 'content-type': 'application/json' } }),
}
