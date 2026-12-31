// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { GatewayDb } from './store.ts'

const DAY = 86_400_000

describe('request logs', () => {
  it('are kept for 30 days, or for as long as somebody says', () => {
    const db = new GatewayDb(':memory:')
    const now = Date.now()
    const ages = [1, 10, 20, 40, 80, 100]
    const left = () => db.requestsBetween(0, now + 1).map((r) => Math.round((now - r.ts) / DAY)).sort((a, b) => a - b)
    for (const d of ages) db.addRequest({ ts: now - d * DAY, keyId: null, model: 'm', deploymentId: null, nodeId: null, path: '/v1/chat/completions', status: 200, latencyMs: 1, ttftMs: null, promptTokens: 1, cachedTokens: 0, completionTokens: 1, error: null })
    expect(db.keepDays()).toBe(30)
    db.setKeepDays(90)
    db.trim(now)
    expect(left()).toEqual([1, 10, 20, 40, 80])
    db.setKeepDays(14)
    db.trim(now)
    expect(left()).toEqual([1, 10])
    // what can't be meant doesn't delete everything
    db.db.prepare('UPDATE state SET value = ? WHERE key = ?').run('0', 'keepDays')
    expect(db.keepDays()).toBe(30)
  })
})
