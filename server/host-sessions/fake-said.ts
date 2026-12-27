import { expect, vi } from 'vitest'
import type { AgentEvent, PermissionDecisionBody, SessionSummary } from '../../src/host-sessions/protocol.ts'

/** For the tests: what a session of any agent said and asks. */
interface Talking {
  summary: SessionSummary
  allEvents: () => { event: AgentEvent }[]
  decide: (id: string, body: PermissionDecisionBody) => boolean
}

export const wait = <T>(fn: () => T | Promise<T>) => vi.waitFor(fn, { timeout: 4000, interval: 5 })
export const said = (s: Talking) => s.allEvents().map((e) => e.event)
export const kinds = (s: Talking) => said(s).map((e) => e.kind)
export const users = (s: Talking) => said(s).flatMap((e) => (e.kind === 'user' ? [e.text] : []))
export const answers = (s: Talking) => said(s).flatMap((e) => (e.kind === 'assistant_text' ? [e.text] : []))
export const notices = (s: Talking) => said(s).flatMap((e) => (e.kind === 'notice' ? [e.text] : []))
export const idle = (s: Talking) => wait(() => expect(s.summary.state).toBe('idle'))
export const turns = (s: Talking, n: number) =>
  wait(() => {
    expect(said(s).filter((e) => e.kind === 'turn_end')).toHaveLength(n)
    expect(s.summary.state).toBe('idle')
  })

type Asked = Extract<AgentEvent, { kind: 'permission_request' }>
export const ask = (s: Talking): Promise<Asked> =>
  wait(() => {
    const over = new Set(said(s).flatMap((e) => (e.kind === 'permission_resolved' ? [e.requestId] : [])))
    const one = said(s).find((e): e is Asked => e.kind === 'permission_request' && !over.has(e.requestId))
    if (!one) throw new Error('nothing is asked')
    return one
  })
export const answer = async (s: Talking, body: PermissionDecisionBody) => s.decide((await ask(s)).requestId, body)
