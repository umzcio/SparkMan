import { describe, expect, it } from 'vitest'
import { folds } from './copying'

describe('boxes in the chat', () => {
  it('folds what reads like text, and nothing else', () => {
    const prose = 'Build the app.\n\n1. Find the repo, or clone it.  Then ask.\n   - one\n   - two\n'
    expect(folds(undefined, prose)).toBe(true)
    expect(folds('text', prose)).toBe(true)
    expect(folds('bash', prose)).toBe(false)
    expect(folds(undefined, 'NAME      STATE\nspark-1   serving\nspark-2   idle\n')).toBe(false)
    expect(folds(undefined, '| a | b |\n|---|---|\n| 1 | 2 |\n')).toBe(false)
    expect(folds(undefined, 'src\n├── a.ts\n└── b.ts\n')).toBe(false)
  })
})
