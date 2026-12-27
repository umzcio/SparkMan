// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { readGrokScreen } from './screen.ts'

// Grok Build's own screens, with another folder, other words and fewer empty lines
const box = (words: string, marks: string, foot = 'Shift+Tab:mode  │  Ctrl+x:shortcuts') => `
  ~/notes                                       1.2k / 200k │ [Dashboard]

     ❯ check the disk                                             3:58 PM

  ╭────────────────────────────────────────────────────────────────────╮
${words.split('\n').map((l, i) => `  │ ${i ? ' ' : '❯'} ${l.padEnd(65)}│`).join('\n')}
  ╰───────────────────────────────── ${marks} ─╯

  ${foot}   [unified]
`

describe('Grok’s screen', () => {
  it('has a box, with what somebody has begun in it, the model and the mode', () => {
    expect(readGrokScreen(box('', 'Grok 5 (high)'))).toEqual({ kind: 'box', draft: '', working: false, queued: 0, settings: { model: 'Grok 5 (high)', mode: 'default', behind: 'default' } })
    expect(readGrokScreen(box('half a message\nsecond line', 'Grok 5 (high) · auto-review'))).toMatchObject({ draft: 'half a message\nsecond line', settings: { mode: 'auto-review' } })
    expect(readGrokScreen(box('', 'Grok 5 · plan · auto-review'))).toMatchObject({ settings: { model: 'Grok 5', mode: 'plan', behind: 'auto-review' } })
    expect(readGrokScreen(box('', 'Grok 5 · always-approve'))).toMatchObject({ settings: { mode: 'always-approve' } })
  })

  it('works, with messages that wait, or says what went wrong', () => {
    const busy = box('', 'Grok 5 (high)').replace('  ╭─', '   ⠹ Responding… 3.2s                                      3.3s [stop]\n\n   ▾ Queued 2\n     #1 one more\n     #2 and another\n\n  ╭─')
    expect(readGrokScreen(busy)).toMatchObject({ kind: 'box', working: true, queued: 2 })
    const failed = box('', 'Grok 5 (high)').replace('  ╭─', '  ┃  Retry failed: rate_limit: You have reached your usage limit\n\n  ╭─')
    expect(readGrokScreen(failed)).toMatchObject({ kind: 'box', working: false, failed: 'Retry failed: rate_limit: You have reached your usage limit' })
  })

  it('asks before a command, where each answer has a key', () => {
    const s = readGrokScreen(`
     ❯ keep a copy

   ◆ Copy the notes… 1.6s                                 1.8s ⇣1.24k [↓][stop]

  ┃
  ┃  ›  Copy the notes
  ┃  │ cp notes.md old.md &&·
  ┃  ┆ echo a long command
  ┃  ←/→ widen/narrow scope
  ┃
  ┃  2 (●) Yes, proceed
  ┃  3 (○) No, reject (type to add feedback)
  ┃  4 (○) Never allow: cp notes.md
  ┃    (○) Yes, and don't ask again for anything (always-approve mode)
  ┃

  2/4:select  │  Tab:next option  │  ←/→:scope  │  Ctrl+c:cancel  │  Esc:scrollback   [unified]
`)
    expect(s).toMatchObject({ kind: 'ask', text: 'Copy the notes\ncp notes.md old.md &&\necho a long command', away: false })
    expect(s.kind === 'ask' && s.options.map((o) => o.key)).toEqual(['2', '3', '4', ''])
  })

  it('has questions, one at a time', () => {
    const q = (foot: string, own: string) => `
  ┃
  ┃  What to look at?
  ┃
  ┃  1 [x] Space
  ┃  2 [ ] Speed
  ┃  z ${own}
  ┃
  ┃  [2/2] ↑/↓ navigate · ←/→ question · y copy        Enter:submit
  ┃

  ${foot}   [unified]
`
    expect(readGrokScreen(q('Tab:next answer  │  Esc:scrollback  │  Shift+x:dismiss', '[ ] Type your answer here'))).toMatchObject({
      kind: 'ask', text: 'What to look at?', question: { at: 2, of: 2, writing: false }, options: [{ key: '1', checked: true }, { key: '2', checked: false }, { key: 'z' }],
    })
    expect(readGrokScreen(q('Enter:submit  │  Esc:back', '[x] ❯ and heat'))).toMatchObject({ question: { writing: true } })
  })

  it('shows a plan above the box, and lists on top of it', () => {
    const plan = `
  ╭─ plan.md ──────────────────────────────────────────────────────────╮
  │1 The plan                                                          │
  │2                                                                   │
  │3 1. Look                                                           │
  │────────────────────────────────────────────────────────────────────│
  │  a approve  |  s request changes  |  y copy plan  |  q quit plan   │
  ╰────────────────────────────────────────────────────────────────────╯
${box('Build anything', 'Grok 5 (high) · plan approval · auto-review', 'a:approve  │  q:quit plan  │  Tab:prompt').split('\n').slice(5).join('\n')}`
    expect(readGrokScreen(plan)).toMatchObject({ kind: 'ask', plan: true, away: false, text: '1 The plan\n2\n3 1. Look', settings: { mode: 'plan', behind: 'auto-review' } })
    expect(readGrokScreen('  Saved views\n   Everything\n   Mine\n\n  Enter:open  │  Esc:close').kind).toBe('other')
  })
})
