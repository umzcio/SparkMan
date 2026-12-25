import { expect, it } from 'vitest'
import { asQuote, beginning, quotesIn, withMarks } from './quotes'

it('asQuote marks every line, and only them', () => {
  expect(asQuote('one line')).toBe('> one line')
  expect(asQuote('\n first \r\n\n\n\nsecond\u00a0part\n    indented  \n')).toBe('>  first\n>\n> second part\n>     indented')
})

it('withMarks puts back what stands before the entries of a list', () => {
  const entries = [{ mark: '1. ', line: 'one' }, { mark: '2. ', line: 'two' }, { mark: '  - ', line: 'deep' }, { mark: '3. ', line: 'three and more' }]
  expect(withMarks('Both:\n\none\ntwo\ndeep\nthree and more\n\nend', entries)).toBe('Both:\n\n1. one\n2. two\n  - deep\n3. three and more\n\nend')
  // from the middle of one to the middle of another
  expect(withMarks('ne\ntwo\ndeep\nthree a', entries)).toBe('ne\n2. two\n  - deep\n3. three a')
  expect(withMarks('nothing of it', entries)).toBe('nothing of it')
})

it('beginning keeps short messages, and the first lines of long ones', () => {
  expect(beginning('\nShort.\n\nAnd done.\n')).toBe('Short.\n\nAnd done.')
  expect(beginning(Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join('\n'))).toMatch(/^line 1\n[^]*\nline 12\n…$/)
  const words = beginning('word '.repeat(500))
  expect(words).toMatch(/word\n…$/)
  expect(words.length).toBeLessThan(1010)
})

it('quotesIn takes a message apart where somebody quotes', () => {
  expect(quotesIn(`${asQuote('a\n\nb')}\n\nWhy?\n\n> c\nAnd this?`)).toEqual([
    { quoted: true, text: 'a\n\nb' }, { quoted: false, text: 'Why?' }, { quoted: true, text: 'c' }, { quoted: false, text: 'And this?' },
  ])
  for (const text of ['no quote', 'a > b\n\n', '>not one', '  > nor this']) expect(quotesIn(text)).toEqual([{ quoted: false, text }])
})
