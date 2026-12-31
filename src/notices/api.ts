import { request } from '@/host-sessions/session-api'
import type { NoticeSettings, Phone } from './protocol'

const call = <T>(path: string, init?: RequestInit) => request<T>('/api/notices', path, init)

export const noticesApi = {
  settings: () => call<NoticeSettings>('/settings'),
  change: (some: Partial<NoticeSettings>) => call<NoticeSettings>('/settings', { method: 'PUT', body: JSON.stringify(some) }),
  /** what a phone has to know to be called */
  phones: () => call<{ key: string; phones: Phone[] }>('/push'),
  /** not `ok`: it was removed in Settings */
  addPhone: (to: PushSubscriptionJSON & { name: string; again: boolean }) => call<{ ok: boolean }>('/push', { method: 'POST', body: JSON.stringify(to) }),
  /** somebody looks at what this is about: no phone has to ring for it */
  seen: (about: string) => call<{ ok: true }>('/seen', { method: 'POST', body: JSON.stringify({ about }) }),
  /** takes any phone off the list, which then stays off */
  forgetPhone: (id: string) => call<{ ok: true }>('/push', { method: 'DELETE', body: JSON.stringify({ id }) }),
  removePhone: (endpoint: string) => call<{ ok: true }>('/push', { method: 'DELETE', body: JSON.stringify({ endpoint }) }),
  test: () => call<{ ok: true }>('/test', { method: 'POST', body: '{}' }),
}
