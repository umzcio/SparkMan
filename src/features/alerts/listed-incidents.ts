import type { Incident } from '@/api/types'

/** incidents listed before "Show all"; the rules are below them */
export const RECENT_INCIDENTS = 10

/** Ongoing incidents first, however old, then the latest resolved ones up to RECENT_INCIDENTS rows (or all of them). */
export function listedIncidents(incidents: Incident[], all: boolean): Incident[] {
  const ongoing = incidents.filter((i) => i.status === 'ongoing')
  const resolved = incidents.filter((i) => i.status !== 'ongoing')
  return [...ongoing, ...(all ? resolved : resolved.slice(0, Math.max(0, RECENT_INCIDENTS - ongoing.length)))]
}
