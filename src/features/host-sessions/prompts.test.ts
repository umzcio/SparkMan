import { expect, it } from 'vitest'
import { firstLine, promptKey } from './prompts'

const press = (code: string, key: string, more: Partial<KeyboardEvent> = {}) => promptKey({ altKey: true, ctrlKey: false, metaKey: false, shiftKey: false, code, key, ...more })

it('knows its keys, also on a Mac, where Option makes another character of them', () => {
  expect(press('Digit1', '1')).toBe(1)
  expect(press('Digit1', '¡')).toBe(1)
  expect(press('KeyP', 'π')).toBe('P')
  expect(press('KeyP', 'p')).toBe('P')
})

it('leaves everything else to the box', () => {
  // a bracket on a German keyboard, and AltGr on Windows
  expect(press('Digit5', '[')).toBeNull()
  expect(press('Digit8', '[', { ctrlKey: true })).toBeNull()
  expect(press('Digit1', '1', { altKey: false })).toBeNull()
  expect(press('Digit1', '1', { shiftKey: true })).toBeNull()
  expect(press('Digit0', '0')).toBeNull()
  expect(press('KeyQ', 'q')).toBeNull()
})

it('names a prompt after its first line', () => {
  expect(firstLine('\n  Check the logs.\nThen more')).toBe('Check the logs.')
  expect(firstLine('one two three', 8)).toBe('one two…')
})
