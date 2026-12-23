import type { DriveHealth, StorageDrive, StoragePool, StorageScan } from '@/api/types'
import { formatDateTime, formatDuration, formatNumber, formatPercent, formatRelative } from '@/lib/format'

const POOL_WORD: Record<string, string> = { ONLINE: 'Healthy', DEGRADED: 'Degraded', FAULTED: 'Faulted', SUSPENDED: 'Suspended', MISSING: 'Missing', UNAVAIL: 'Unavailable' }

export const poolOk = (p: Pick<StoragePool, 'state' | 'dataErrors'>): boolean => p.state === 'ONLINE' && p.dataErrors === 0

export const poolWord = (p: Pick<StoragePool, 'state' | 'dataErrors'>): string => (p.state === 'ONLINE' && p.dataErrors > 0 ? 'Data lost' : (POOL_WORD[p.state] ?? p.state))

/** a drive that does its part, a spare waiting included */
export const driveOk = (d: Pick<StorageDrive, 'state'>): boolean => ['ONLINE', 'AVAIL', 'INUSE'].includes(d.state)

export const driveWord = (state: string): string => ({ ONLINE: 'Online', AVAIL: 'Spare', INUSE: 'Spare in use', REMOVED: 'Removed', FAULTED: 'Faulted', UNAVAIL: 'Unavailable', OFFLINE: 'Taken offline', DEGRADED: 'Degraded' })[state] ?? state

/** "2 read, 12 checksum" */
export function errorsText(e: StorageDrive['errors']): string {
  return ([[e.read, 'read'], [e.write, 'write'], [e.checksum, 'checksum']] as const).filter(([n]) => n > 0).map(([n, what]) => `${formatNumber(n)} ${what}`).join(', ')
}

/** how long a drive has been powered on: "8 months", "3.2 years" */
export function poweredText(hours: number): string {
  const days = hours / 24
  if (days < 60) return `${Math.round(days)} days`
  return days < 730 ? `${Math.round(days / 30.44)} months` : `${(days / 365.25).toFixed(1)} years`
}

/** What SMART adds to its verdict: what is bad first, then what only says something about the cable or the wear. */
export function healthNotes(h: DriveHealth): { text: string; bad: boolean; title?: string }[] {
  const sectors = (n: number) => `${formatNumber(n)} ${n === 1 ? 'sector' : 'sectors'}`
  return [
    ...(h.unreadable ? [{ text: `${sectors(h.unreadable)} unreadable`, bad: true }] : []),
    ...(h.reallocated ? [{ text: `${sectors(h.reallocated)} replaced`, bad: false }] : []),
    ...(h.linkErrors ? [{ text: `${formatNumber(h.linkErrors)} CRC ${h.linkErrors === 1 ? 'error' : 'errors'}`, bad: false, title: 'Transfers that arrived damaged since the drive was made. They point at its cable or backplane, not at the drive.' }] : []),
    ...(h.wornPct !== null ? [{ text: `${h.wornPct}% worn`, bad: h.wornPct >= 90 }] : []),
  ]
}

/** The scrub (or rebuild) tile: what is going on, or when it last was. */
export function scanText(s: StorageScan | null, now: number): { label: string; value: string; hint: string; tone: 'default' | 'warn' | 'error' | 'brand' } {
  if (!s) return { label: 'Last scrub', value: 'Never', hint: 'No scrub has checked this pool yet', tone: 'default' }
  const name = s.kind === 'scrub' ? 'Scrub' : 'Rebuild'
  const errors = s.errors ? `${formatNumber(s.errors)} ${s.errors === 1 ? 'error' : 'errors'} it couldn’t repair` : 'no errors'
  if (s.state === 'running' || s.state === 'paused') {
    const left = s.state === 'paused' ? 'paused' : s.leftMs === undefined ? 'no estimate yet' : `about ${formatDuration(s.leftMs)} left`
    return { label: `${name} ${s.state}`, value: s.percent === undefined ? 'Starting' : formatPercent(s.percent, s.percent < 10 ? 1 : 0), hint: `${left}, ${errors} so far`, tone: s.errors ? 'error' : 'brand' }
  }
  const took = s.endedAt && s.endedAt > s.startedAt ? `, took ${formatDuration(s.endedAt - s.startedAt)}` : ''
  return {
    label: `Last ${name.toLowerCase()}`, value: s.endedAt ? formatRelative(s.endedAt, now) : 'Finished',
    hint: s.state === 'canceled' ? `Canceled ${s.endedAt ? formatDateTime(s.endedAt).slice(0, -3) : ''}`.trim() : `${s.endedAt ? `${formatDateTime(s.endedAt).slice(0, -3)}, ` : ''}${errors}${took}`,
    tone: s.errors ? 'error' : s.state === 'canceled' ? 'warn' : 'default',
  }
}
