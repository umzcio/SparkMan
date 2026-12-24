import type { Incident } from '@/api/types'

/** at most this much of what is known already goes along; Claude finds the rest */
const MAX_ENTRIES = 12
const MAX_ENTRY = 400

const line = (text: string) => text.replace(/\s+/g, ' ').trim().slice(0, MAX_ENTRY)

/** With the time zone: the tools go by the host's, which can be another one than the browser's. */
function at(ts: number, zone = false): string {
  return new Date(ts).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', ...(zone ? { timeZoneName: 'short' } : {}) })
}

/** What Claude is asked about an incident, with all that SparkMan noted down about it. */
export function explainText(i: Incident): string {
  const left = i.timeline.length - MAX_ENTRIES
  return [
    `Explain: ${line(i.title)}`,
    '',
    `A ${i.severity === 'info' ? 'note' : i.severity === 'critical' ? 'critical incident' : 'warning'}${i.nodeId ? ` on ${i.nodeId}` : ''}, from ${at(i.startedAt, i.resolvedAt === null)} ${i.resolvedAt === null ? 'on; it is still open.' : `to ${at(i.resolvedAt, true)}`}`,
    '',
    ...i.timeline.slice(0, MAX_ENTRIES).map((e) => `- ${at(e.ts)}: ${line(e.text)}`),
    ...(left > 0 ? [`- and ${left} more`] : []),
    '',
    'What happened, what caused it, and what should I do, if anything?',
  ].join('\n')
}
