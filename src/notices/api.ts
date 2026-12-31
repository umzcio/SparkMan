import { request } from '@/host-sessions/session-api'
import type { NoticeSettings } from './protocol'

const call = <T>(path: string, init?: RequestInit) => request<T>('/api/notices', path, init)

export const noticesApi = {
  settings: () => call<NoticeSettings>('/settings'),
  change: (some: Partial<NoticeSettings>) => call<NoticeSettings>('/settings', { method: 'PUT', body: JSON.stringify(some) }),
  /** what a phone has to know to be called */
  phoneKey: () => call<{ key: string }>('/push'),
  addPhone: (to: PushSubscriptionJSON) => call<{ ok: true }>('/push', { method: 'POST', body: JSON.stringify(to) }),
  removePhone: (endpoint: string) => call<{ ok: true }>('/push', { method: 'DELETE', body: JSON.stringify({ endpoint }) }),
  test: () => call<{ ok: true }>('/test', { method: 'POST', body: '{}' }),
}
