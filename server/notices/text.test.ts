// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { askText, nameOf, plain } from './text.ts'

describe('the words of a notice', () => {
  it('are those of the answer, without its signs', () => {
    expect(plain('## Done\n\n**All 12** links work, see [the guide](https://docs.example/guide) and `guide.md`.\n\n- one\n- *two*\n\n```sh\nls\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\nThat’s it.')).toBe(
      'Done All 12 links work, see the guide and guide.md. • one • two That’s it.',
    )
  })

  it('leave names with underscores and sums alone', () => {
    expect(plain('Set MAX_TOKENS_HERE to 2 * 3 * 4.')).toBe('Set MAX_TOKENS_HERE to 2 * 3 * 4.')
  })

  it('end at a word, and never inside an emoji', () => {
    expect(plain('word '.repeat(100))).toMatch(/^(?:word )+word…$/)
    expect(plain('word '.repeat(100)).length).toBeLessThanOrEqual(240)
    expect(nameOf(`${'x'.repeat(58)}😀 and more`)).toBe(`${'x'.repeat(58)}…`)
  })

  it('say what an agent asks', () => {
    expect(askText({ name: 'AskUserQuestion', input: { questions: [{ question: 'Which one?', options: [] }] } })).toBe('Which one?')
    expect(askText({ name: 'Bash', input: { command: 'make docs', description: 'Build the docs' } })).toBe('Wants your OK: Build the docs')
    expect(askText({ name: 'Bash', input: { command: 'make docs' } })).toBe('Wants your OK: make docs')
    expect(askText({ name: 'ExitPlanMode', input: {} })).toBe('It has a plan and waits for your OK.')
    expect(askText(null)).toBe('It waits for you.')
  })
})
