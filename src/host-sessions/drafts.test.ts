import { beforeEach, expect, it, vi } from 'vitest'
import type { Attachment } from './attachments'

const file = (name: string): Attachment => ({ id: name, name, size: 1, kind: 'file', file: { name, data: '' } })
/** As after a reload: only what is in the browser's storage is left. */
const reload = async () => {
  vi.resetModules()
  return import('./drafts')
}
beforeEach(() => localStorage.clear())

it('a draft is there after a reload, one for each conversation, without its files', async () => {
  const before = await reload()
  before.changeDraft('a', () => ({ text: 'half written', items: [file('notes.md')] }))
  before.changeDraft('b', () => ({ text: 'another' }))
  expect(before.draftOf('a').items).toHaveLength(1)
  const after = await reload()
  expect(after.draftOf('a')).toEqual({ text: 'half written', items: [] })
  expect(after.draftOf('b').text).toBe('another')
  expect(after.draftOf('c').text).toBe('')
  after.changeDraft('a', () => ({ text: '' }))
  expect((await reload()).draftOf('a').text).toBe('')
  expect(Object.keys(localStorage)).toEqual(['sparkman.draft.b'])
})

it('what couldn’t be sent comes back in front of what was written since', async () => {
  const { changeDraft, draftOf, putBack } = await reload()
  changeDraft('a', () => ({ text: 'later', items: [file('2')] }))
  putBack('a', { text: 'first', items: [file('1')] })
  expect(draftOf('a').text).toBe('first\nlater')
  expect(draftOf('a').items.map((i) => i.name)).toEqual(['1', '2'])
  putBack('b', { text: 'alone', items: [] })
  expect(draftOf('b').text).toBe('alone')
})

it('goes along with the box to another conversation, and an empty one takes nothing away', async () => {
  const { changeDraft, draftOf, moveDraft } = await reload()
  changeDraft('new', () => ({ text: 'was there' }))
  moveDraft('old', 'new')
  expect(draftOf('new').text).toBe('was there')
  changeDraft('old', () => ({ text: 'half written', items: [file('1')] }))
  moveDraft('old', 'new')
  expect(draftOf('new')).toMatchObject({ text: 'half written\nwas there', items: [{ name: '1' }] })
  expect(draftOf('old')).toEqual({ text: '', items: [] })
})

it('another tab has the same draft, and keeps its own files', async () => {
  const { changeDraft, draftOf, watchDrafts } = await reload()
  changeDraft('a', () => ({ text: 'one', items: [file('1')] }))
  const changed = vi.fn()
  const stop = watchDrafts(changed)
  window.dispatchEvent(new StorageEvent('storage', { key: 'sparkman.draft.a', newValue: JSON.stringify({ text: 'one two', at: 1 }) }))
  expect(draftOf('a')).toMatchObject({ text: 'one two', items: [{ name: '1' }] })
  window.dispatchEvent(new StorageEvent('storage', { key: 'sparkman.draft.a', newValue: null }))
  window.dispatchEvent(new StorageEvent('storage', { key: 'something.else', newValue: 'x' }))
  expect(draftOf('a').text).toBe('')
  expect(changed).toHaveBeenCalledTimes(2)
  stop()
})

it('works without storage, for as long as the page is open', async () => {
  const { changeDraft, draftOf } = await reload()
  const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new Error('QuotaExceededError')
  })
  changeDraft('a', () => ({ text: 'kept anyway' }))
  expect(draftOf('a').text).toBe('kept anyway')
  full.mockRestore()
  localStorage.setItem('sparkman.draft.b', 'not JSON')
  expect(draftOf('b').text).toBe('')
})

it('forgets those nobody came back to, and all of them when asked', async () => {
  const { changeDraft, forgetDrafts } = await reload()
  changeDraft('new', () => ({ text: 'x' }))
  localStorage.setItem('sparkman.draft.old', JSON.stringify({ text: 'y', at: Date.now() - 31 * 86_400_000 }))
  localStorage.setItem('sparkman.draft.broken', 'not JSON')
  localStorage.setItem('sparkman.other', 'stays')
  forgetDrafts()
  expect(Object.keys(localStorage).sort()).toEqual(['sparkman.draft.new', 'sparkman.other'])
  forgetDrafts(Infinity)
  expect(Object.keys(localStorage)).toEqual(['sparkman.other'])
})
