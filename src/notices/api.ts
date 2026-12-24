import { request } from '@/host-sessions/session-api'
import type { NoticeSettings } from './protocol'

const call = <T>(path: string, init?: RequestInit) => request<T>('/api/notices', path, init)

export const noticesApi = {
  settings: () => call<NoticeSettings>('/settings'),
  change: (some: Partial<NoticeSettings>) => call<NoticeSettings>('/settings', { method: 'PUT', body: JSON.stringify(some) }),
  test: () => call<{ ok: true }>('/test', { method: 'POST', body: '{}' }),
}
