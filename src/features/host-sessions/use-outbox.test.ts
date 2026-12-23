import { expect, it } from 'vitest'
import type { TranscriptItem } from '@/host-sessions/reduce-events'
import { hasArrived } from './use-outbox'

const user = (key: string, text: string): TranscriptItem => ({ type: 'user', key, text })
const answer: TranscriptItem = { type: 'assistant', key: 'd30-m1', messageId: 'm1', text: 'yes', streaming: true }
const view = (items: TranscriptItem[], queued: string[] = []) => ({ items, queued })

it('knows a sent message again, however its lines were broken', () => {
  expect(hasArrived({ text: 'one\n\n two', after: 10 }, view([user('20', 'one\n two'), answer]))).toBe(true)
  expect(hasArrived({ text: 'one', after: 10 }, view([user('20', 'one more'), answer]))).toBe(false)
})

it('doesn’t take an earlier message with the same words for it', () => {
  expect(hasArrived({ text: 'yes', after: 10 }, view([user('10', 'yes')]))).toBe(false)
  expect(hasArrived({ text: 'yes', after: 10 }, view([user('10', 'yes'), user('11', 'yes')]))).toBe(true)
})

it('has arrived too when it waits its turn, also without words', () => {
  expect(hasArrived({ text: 'later', after: 10 }, view([], ['later']))).toBe(true)
  expect(hasArrived({ text: '', after: 10 }, view([], ['Attached files']))).toBe(true)
})
