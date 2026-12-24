import { describe, expect, it } from 'vitest'
import type { Incident } from '@/api/types'
import { explainText } from './explain-text'

const at = (h: number, m: number) => new Date(2026, 0, 31, h, m).getTime()
const incident: Incident = {
  id: 'i1', title: 'spark-05 disk almost full', severity: 'warning', status: 'resolved', nodeId: 'spark-05', ruleId: 'disk', startedAt: at(8, 26), resolvedAt: at(13, 40),
  timeline: [{ ts: at(8, 26), text: 'Root disk 91% used' }, { ts: at(13, 40), text: 'Condition cleared' }],
}

describe('explainText', () => {
  it('says what it is about, when it was, and what was noted down', () => {
    expect(explainText(incident).replace(/ [A-Z]{2,5}(?:[+-]\d+)?$/m, ' ZONE')).toBe(
      ['Explain: spark-05 disk almost full', '', 'A warning on spark-05, from Jan 31, 2026, 8:26 AM to Jan 31, 2026, 1:40 PM ZONE', '', '- Jan 31, 2026, 8:26 AM: Root disk 91% used', '- Jan 31, 2026, 1:40 PM: Condition cleared', '', 'What happened, what caused it, and what should I do, if anything?'].join('\n'),
    )
  })

  it('knows one that is still open, and one that isn’t about a node', () => {
    const text = explainText({ ...incident, title: 'Fan 1 stalled', nodeId: null, status: 'ongoing', resolvedAt: null })
    expect(text).toMatch(/^Explain: Fan 1 stalled$/m)
    expect(text).toMatch(/^A warning, from Jan 31, 2026, 8:26 AM \S+ on; it is still open\.$/m)
  })

  it('keeps a long story short, one line each', () => {
    const text = explainText({ ...incident, timeline: Array.from({ length: 30 }, (_, i) => ({ ts: at(9, i), text: `Entry ${i}\n${'x'.repeat(900)}` })) })
    const entries = text.split('\n').filter((l) => l.startsWith('- '))
    expect(entries).toHaveLength(13)
    expect(entries.at(-1)).toBe('- and 18 more')
    expect(Math.max(...entries.map((e) => e.length))).toBeLessThan(440)
  })
})
