// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { FakePane, type FakeModel } from './fake-pane.ts'
import { Pane, pieces, readModelMenu, readScreen, typeable } from './pane.ts'
import type { Tmux } from '../host-sessions/tmux.ts'

const RULE = '─'.repeat(80)
const FAINT = '\u001b[2m'
const GRAY = '\u001b[38;5;248m'
const box = (...lines: string[]) => ['● Said before', `${GRAY}◐ medium · /effort`, `\u001b[38;5;2m${RULE}`, ...lines, RULE, '  ⏸ manual mode on', ''].join('\n')
const dialog = (...lines: string[]) => ['❯ Go on', '● Said before', '', RULE, ...lines, '', ''].join('\n')

describe('readScreen', () => {
  it('knows an empty message box, whatever it suggests, from one with something written in it', () => {
    expect(readScreen(box(`\u001b[39m❯\u00a0${FAINT}Try "fix the typecheck"\u001b[0m`))).toMatchObject({ ready: true, draft: '', stashed: false })
    // a color that ends in 2 isn't faint
    expect(readScreen(box('\u001b[39m❯\u00a0\u001b[38;5;2mhalf\u001b[39m written', '  over two lines'))).toMatchObject({ ready: true, draft: 'half written\nover two lines' })
  })

  it('finds the box of a named session, and sees a message that was set aside', () => {
    const s = ['', '   ◐ medium · draft stashed', `${'─'.repeat(60)} docs ─`, '❯ ', RULE, '  ⏵⏵ auto mode on', '', '  ● main', '  ◯ general-purpose  waiting'].join('\n')
    expect(readScreen(s)).toMatchObject({ ready: true, draft: '', stashed: true })
  })

  it('knows the message box while somebody goes back through earlier messages in it', () => {
    const s = readScreen(['● Said before', '', '─── History 15/27 ──────────', '❯ Where do we stand?', RULE, '  ⏵⏵ auto mode on (shift+tab to cycle)', '', '  ⏺ main', '  ◯ general-purpose  Reads the logs  3m 2s'].join('\n'))
    expect(s).toMatchObject({ ready: true, draft: 'Where do we stand?', back: 13, mode: 'auto' })
  })

  it('says which permission mode it is in', () => {
    const mode = (line: string) => readScreen(['● Said before', RULE, '❯ ', RULE, '  host │ Opus 5.6 │ auto mode on is only a word here', line, ''].join('\n')).mode
    expect(['  ⏸ manual mode on · ← for agents', '  ⏵⏵ accept edits on (shift+tab to cycle)', '  ⏸ plan mode on (shift+tab to cycle)', '  ⏵⏵ auto mode on · esc to interrupt', '  ⏵⏵ don\'t ask on', '  ⏵⏵ bypass permissions on', '  ? for shortcuts'].map(mode)).toEqual(['default', 'acceptEdits', 'plan', 'auto', 'dontAsk', 'bypassPermissions', undefined])
  })

  it('sees a command for the shell with its mark, and an empty box waiting for one', () => {
    const shell = (...lines: string[]) => ['● Said before', RULE, ...lines, RULE, '  ! for shell mode', ''].join('\n')
    expect(readScreen(shell('! echo one', '  echo two'))).toMatchObject({ ready: true, draft: '!echo one\necho two' })
    expect(readScreen(shell('! '))).toMatchObject({ ready: true, draft: '!' })
  })

  describe('/permissions', () => {
    const tabs = (here: string) => `  \u001b[1mPermissions \u001b[0m${['Recently blocked', 'Allow', 'Ask', 'Deny', 'Auto mode', 'Workspace'].map((t) => (t === here ? `\u001b[7m ${t} \u001b[0m` : ` ${t} `)).join(' ')}`
    const page = (here: string, ...lines: string[]) => ['● Said before', '▔'.repeat(100), tabs(here), '', ...lines].join('\n')
    const dashes = `  ${'╌'.repeat(94)}`

    it('lists what auto mode refused, with the whole command of the marked one and what Escape does', () => {
      const s = readScreen(page('Recently blocked', '  Commands auto mode recently blocked. Approving adds no rule.', '',
        '    8.  ✔ Run shell command              Auto mode: [Unauthorized Access]',
        '  ❯ 9.  ✔ Restart the docs (retry)       Auto mode: [No rule named] No rule or reason came with this',
        '                                         block',
        '  ↓ 10. ✘ Send a message to another agent  Auto mode: [Undermining Oversight]',
        '     … +10 blocked commands', '     esc to retry 1 blocked call', '', dashes,
        '   │ cd /srv/docs; for host in web-1 web-2 web-3; do ssh $host "systemctl restart docs"; done; echo',
        '   │ all restarted', dashes, '', '  r to retry · enter to approve · esc to retry 1 blocked'))
      expect(s).toMatchObject({ ready: false, title: 'Permissions', more: 10, detail: 'cd /srv/docs; for host in web-1 web-2 web-3; do ssh $host "systemctl restart docs"; done; echo\nall restarted' })
      expect(s.tabs?.map((t) => t.here ?? false)).toEqual([true, false, false, false, false, false])
      expect(s.options).toEqual([
        { key: 'at:8', label: 'Run shell command', checked: true, hint: '[Unauthorized Access]' },
        { key: 'at:9', label: 'Restart the docs', checked: true, retry: true, here: true, hint: '[No rule named] No rule or reason came with this block' },
        { key: 'at:10', label: 'Send a message to another agent', checked: false, hint: '[Undermining Oversight]' },
      ])
      expect(s.acts).toEqual([{ key: 'r', label: 'Don’t retry' }, { key: 'Enter', label: 'Approve' }, { key: 'Escape', label: 'Close and approve 1, retry 1' }])
    })

    it('knows its other pages, which carry out what was picked as well, and its dialogs', () => {
      const s = readScreen(page('Allow', '  Claude Code won’t ask to use these tools.', '', '  ⌕ type to search', '', '    Add a new rule…', '  ❯ Bash(make docs:*)', '', '  ←/→ to switch · enter to select · esc to approve 1 blocked'))
      expect(s).toMatchObject({ title: 'Permissions', acts: [{ key: 'Escape', label: 'Close and approve 1' }], options: [{ key: 'row:0', label: 'Add a new rule…' }, { key: 'row:1', here: true }] })
      const rule = readScreen(['', '▔'.repeat(100), '  Add allow permission rule', '', '  Permission rules are a tool name.', '', '  Rule', '  > Bash(ls *)', '  e.g., WebFetch or Bash(ls *)', '', '  enter to continue · esc to cancel'].join('\n'))
      expect(rule).toMatchObject({ title: 'Permissions', field: 'Rule', typed: 'Bash(ls *)' })
    })
  })

  it('isn’t ready while a subagent is on screen: that would get the message', () => {
    expect(readScreen(`${box('❯ ')}\n  ◯ main\n  ● general-purpose  working`)).toMatchObject({ ready: false, options: [] })
    // nor is what it has numbered an answer
    expect(readScreen(`1. Read it\n2. Fix it\n${box('❯ ')}\n  ◯ main`).options).toEqual([])
  })

  it('shows what /btw answers beside the chat, or in a box below it, and sends nothing in there', () => {
    const wide = ['● Said before                    │                                    ✕', '  ✉ 新しい手紙                     │ ❯ what is 2+2', '                                 │', '                                 │ ● 4', '                                 │───────────────────────────', '                                 │ ❯ Ask a side question ⏎', '                                 │───────────────────────────', '                                 │   esc to go back · ctrl+x c/f/s to copy/fork/send', RULE, '❯ ', RULE, '  ⏸ manual mode on'].join('\n')
    const narrow = ['● Said before', `╭${'─'.repeat(60)}✕─╮`, `│ ❯ what is 2+2${' '.repeat(48)}│`, `│${' '.repeat(62)}│`, `│ ● 4${' '.repeat(58)}│`, `│ ${'─'.repeat(60)} │`, `│ ❯ Ask a side question ⏎${' '.repeat(38)}│`, '│   esc to go back · ctrl+x c/f/s to copy/fork/send · ctrl+x x to close │', `╰${'─'.repeat(62)}╯`, RULE, '❯ ', RULE, '  ⏸ manual mode on'].join('\n')
    for (const s of [wide, narrow]) expect(readScreen(s)).toMatchObject({ ready: false, options: [], lines: ['❯ what is 2+2', '', '● 4'] })
    // somebody who only writes about it
    expect(readScreen(box('❯ ')).ready).toBe(true)
    expect(readScreen(['● It says │  esc to go back · there', '', '', '', '', RULE, '❯ ', RULE].join('\n')).ready).toBe(true)
  })

  it('reads a permission request, with an option that is broken over two lines', () => {
    const s = readScreen(dialog(' Bash command', '', ' touch a.txt', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. Yes, and always allow access to /srv/a/rather/long/folder/name/work from', '      this project', '   3. No', '', ' esc to cancel'))
    expect(s).toMatchObject({ ready: false, options: [{ key: '1', label: 'Yes' }, { key: '2', label: 'Yes, and always allow access to /srv/a/rather/long/folder/name/work from this project' }, { key: '3', label: 'No' }] })
    expect(s.lines[0]).toBe('Bash command')
    expect(s.lines.at(-1)).toBe('esc to cancel')
    expect(s.lines.slice(0, s.asked).filter(Boolean)).toEqual(['Bash command', 'touch a.txt', 'Do you want to proceed?'])
  })

  it('reads a list where several can be picked, with its descriptions', () => {
    expect(readScreen(dialog('  Which sizes?', '  ❯ 1. [✔] Small', '           fits anywhere', '    2. [ ] Large', '    3. [ ] Type something else', '       Submit')).options).toEqual([
      { key: '1', label: 'Small', checked: true, hint: 'fits anywhere' },
      { key: '2', label: 'Large', checked: false },
      { key: '3', label: 'Type something else', checked: false, words: true },
      { key: 'next', label: 'Submit' },
    ])
  })

  it('doesn’t take the steps of a plan for answers', () => {
    const s = readScreen(['▔'.repeat(80), '  Here is the plan:', '  1. Read it', '  2. Write it', '  3. Test it', '  4. Ship it', '', '  Would you like to proceed?', '  ❯ 1. Yes', '    2. Tell Claude what to change'].join('\n'))
    expect(s.options).toEqual([{ key: '1', label: 'Yes' }, { key: '2', label: 'Tell Claude what to change', words: true }])
  })

  it('shows all of it when an option has a preview beside it', () => {
    const s = readScreen(dialog('  Which layout?', '  ❯ 1. Rows      ┌──────┐', '    2. Columns   │ a  b │', '                 └──────┘'))
    expect(s.options).toHaveLength(2)
    expect(s.asked).toBeUndefined()
  })

  it('leaves out the empty part of a tall window', () => {
    expect(readScreen(dialog('  The plan', '', '', '', '  Proceed?', '  ❯ 1. Yes')).lines).toEqual(['The plan', '', 'Proceed?', '❯ 1. Yes'])
  })

  it('changes its id with what it shows', () => {
    const [a, b] = ['one', 'two'].map((l) => readScreen(dialog(`  ${l}`, '  ❯ 1. Yes')).id)
    expect(a).not.toBe(b)
    expect(readScreen(dialog('  one', '  ❯ 1. Yes')).id).toBe(a)
  })
})

// as Claude Code 2.1.357 draws it in a window of 80 columns, with the older models unfolded
describe('readModelMenu', () => {
  const menu = (...lines: string[]) => readModelMenu(readScreen(['❯ hello', '● Hi.', '▔'.repeat(80), '  Select model', '  Your pick is the default for new sessions. For other models, use --model.', '', ...lines].join('\n')).lines)

  it('reads the models, the marked one, and how hard that one thinks', () => {
    expect(menu('    ↑ 1 more', '    2.  Opus 5.6               For complex work and everyday tasks', '    5.  Haiku 5.5 ✔            Fastest for quick answers', '    ▾   More models', '  ❯ 12. Fable 5                For your toughest challenges', '    ↓ 3 more', '', '  ◉ xHigh effort ←/→ to adjust', '', '  Use /fast to turn on fast mode (Opus 5.5).', '  ↑/↓ to navigate · s to use this session only · enter to save · esc to cancel')).toEqual({
      rows: [
        { label: 'Opus 5.6', here: false, folded: false },
        { label: 'Haiku 5.5', here: false, folded: false },
        { label: 'More models', here: false, folded: false },
        { label: 'Fable 5', here: true, folded: false },
      ],
      effort: 'xhigh',
      once: true,
    })
  })

  it('reads the line the older ones are folded behind, and descriptions over two lines', () => {
    expect(menu('    1. Default (recommended)  Use the default model (currently Opus 5.6) · $4/$20 per Mtok', '    2. Haiku ✔                Haiku 5.5 · Fastest for quick answers · $0.10/$0.50 per Mtok', '                              over 100k)', '  ❯ ▸   More models', '', '  ↑/↓ to navigate · enter to expand · esc to cancel')).toEqual({
      rows: [
        { label: 'Default (recommended)', here: false, folded: false },
        { label: 'Haiku', here: false, folded: false },
        { label: 'More models', here: true, folded: true },
      ],
      effort: null,
      once: false,
    })
  })

  it('is nothing else that has numbers', () => {
    expect(readModelMenu(readScreen(dialog('  Which sizes?', '  ❯ 1. Small', '    2. Large')).lines)).toBe(null)
  })
})

describe('what is typed', () => {
  it('cuts a message into small pieces and loses nothing', () => {
    const text = `${'a line\n'.repeat(9)}${'word '.repeat(300)}👍`
    const cut = pieces(text)
    expect(cut.join('')).toBe(text)
    for (const p of cut) {
      expect(p.length).toBeLessThanOrEqual(401)
      expect(p.split('\n').length).toBeLessThanOrEqual(3)
    }
  })

  it('is only ever text: no keys, and no first character that means something else', () => {
    expect(typeable('a\u001b[201~b\u0003c\r\nd\te')).toBe('a[201~bc\nd\te')
    expect(typeable('!rm x')).toBe(' !rm x')
    expect(typeable('/compact')).toBe('/compact')
  })
})

describe('Pane', () => {
  const make = (scrolled = false) => {
    const sent: string[] = []
    const calls: string[][] = []
    const window: FakePane = new FakePane({ send: (t) => sent.push(t), shell: (c) => sent.push(`$ ${c}`), stop: () => (sent.at(-1)?.startsWith('$ ') ? sent.at(-1)!.slice(2) : sent.push('(stop)')) })
    let buffer = ''
    const tmux: Tmux = async (args, input = '') => {
      calls.push(args)
      if (args[0] === 'load-buffer') buffer = input
      if (args[0] === 'paste-buffer') window.paste(buffer)
      if (args[0] === 'send-keys' && !args.includes('-X')) window.key(args.at(-1)!)
      if (args[0] === 'if-shell') window.unless(args)
      return args[0] === 'capture-pane' ? window.screen() : ''
    }
    return { sent, calls, window, pane: new Pane(tmux, '%1', 'tmux docs', { tickMs: 1, scrolled }) }
  }

  it('sends a long message as it was written, not as something pasted', async () => {
    const { sent, pane } = make()
    const text = Array.from({ length: 30 }, (_, i) => `line ${i} — ünïcödé 漢字`).join('\n')
    await pane.send(text, [])
    expect(sent).toEqual([text])
  })

  it('sends one that is taller than the window', async () => {
    const { sent, window, pane } = make()
    window.height = 12
    const text = Array.from({ length: 30 }, (_, i) => `line ${i}`).join('\n')
    await pane.send(text, [])
    expect(sent).toEqual([text])
  })

  it('gives back what somebody left half-written', async () => {
    const { sent, window, pane } = make()
    window.box = 'mine'
    await pane.send('from the page', [])
    expect(sent).toEqual(['from the page'])
    expect(window.box).toBe('mine')
    // there is room for only one that was set aside
    window.stash = 'older'
    await expect(pane.send('again', [])).rejects.toThrow('Two half-written messages')
    expect(window).toMatchObject({ box: 'mine', stash: 'older' })
    expect(sent).toHaveLength(1)
  })

  it('runs a command in shell mode, beside what somebody left half-written', async () => {
    const { sent, window, pane } = make()
    window.box = 'mine'
    await pane.shell('echo one\necho two')
    expect(sent).toEqual(['$ echo one\necho two'])
    expect(window).toMatchObject({ box: 'mine', shell: false })
  })

  it('leaves the box empty when it stops one, and a message only ever text', async () => {
    const { sent, window, pane } = make()
    await pane.shell('sleep 60')
    await pane.stop('sleep 60')
    expect(window).toMatchObject({ box: '', shell: false })
    await pane.send('!important', [])
    expect(sent).toEqual(['$ sleep 60', '!important'])
  })

  it('answers a question that has a half-written message below it, and leaves the message there', async () => {
    const { window, pane } = make()
    for (const [key, said] of [['1', 'Yes'], ['2', 'No']]) {
      const answers: unknown[] = []
      window.box = 'half a thought'
      window.ask({ lines: ['Auto mode needs your confirmation.', 'It blocks this in 1:52, otherwise', 'Do you want to proceed?'], options: ['Yes', 'No'], done: (a) => answers.push(a) })
      const s = await pane.screen()
      expect(s).toMatchObject({ ready: false, covered: true, options: [{ key: '1', label: 'Yes' }, { key: '2', label: 'No' }] })
      expect(s.lines.join('\n')).not.toMatch(/stash|half a thought/)
      expect((await pane.answer(s.id, key)).ready).toBe(true)
      expect(answers).toEqual([[said]])
      expect(window.box).toBe('half a thought')
    }
  })

  it('takes a question for the same while its time runs down', () => {
    const at = (time: string) => readScreen(['▔'.repeat(60), `  ⚠ Claude Code will automatically block this request in ${time}`, '  Do you want to proceed?', '  ❯ 1. Yes', '    2. No', '', '  esc to cancel'].join('\n'))
    expect(at('1:51').id).toBe(at('1:07').id)
  })

  describe('allowing a retry', () => {
    const row = (command: string) => ({ label: 'Run shell command', reason: 'Unauthorized Access', command })
    const withList = () => {
      const allowed: Array<[string[], boolean]> = []
      const m = make()
      m.window.blocked = Array.from({ length: 14 }, (_, i) => row(`rm old-${i}`))
      ;(m.window as unknown as { on: { allow: (c: string[], now: boolean) => void } }).on.allow = (c, now) => allowed.push([c, now])
      return { ...m, allowed }
    }

    it('finds the command in the list, further down, too, and picks nothing else', async () => {
      const { window, pane, allowed } = withList()
      window.box = 'mine'
      expect(await pane.retry('rm old-12')).toBe(true)
      expect(allowed).toEqual([[['rm old-12'], true]])
      expect(window.box).toBe('mine')
    })

    it('changes nothing when it isn’t listed', async () => {
      const { window, pane, allowed } = withList()
      window.box = 'mine'
      expect(await pane.retry('rm old-1 other')).toBe(false)
      expect(allowed).toEqual([])
      expect((await pane.screen()).ready).toBe(true)
      expect(window.box).toBe('mine')
      const empty = make()
      expect(await empty.pane.retry('x')).toBe(false)
      expect((await empty.pane.screen()).ready).toBe(true)
    })

    it('moves the mark and turns the pages from the page', async () => {
      const { window, pane } = withList()
      window.paste('/permissions')
      window.key('Enter')
      const answer = async (key: string) => pane.answer((await pane.screen()).id, key)
      expect((await answer('at:11')).detail).toBe('rm old-10')
      expect((await answer('tab:3')).tabs?.[3].here).toBe(true)
      expect((await answer('tab:0')).detail).toBe('rm old-0')
      await expect(answer('tab:9')).rejects.toThrow()
    })
  })

  it('puts pictures before the text', async () => {
    const { sent, pane } = make()
    await pane.send('What is this?', ['/data/files/a/picture.png', '/data/files/a/picture-2.png'])
    expect(sent).toEqual(['[Image #1] [Image #2] What is this?'])
  })

  it('leaves the scrolled-back view before the first key', async () => {
    const { calls, sent, pane } = make(true)
    await pane.send('hello', [])
    expect(calls.filter((c) => c[0] === 'send-keys').map((c) => c.at(-1))).toEqual(['cancel', 'Enter'])
    expect(sent).toEqual(['hello'])
  })

  describe('changing the permission mode', () => {
    it('goes on until it is there, and leaves what somebody left half-written', async () => {
      const { pane, window, sent } = make()
      window.box = 'not done yet'
      expect(await pane.setMode('auto')).toMatchObject({ ready: true, mode: 'auto' })
      expect(await pane.setMode('acceptEdits')).toMatchObject({ mode: 'acceptEdits' })
      expect(window.mode).toBe('accept edits')
      expect(window.box).toBe('not done yet')
      expect(sent).toEqual([])
    })

    it('presses nothing when it is on already', async () => {
      const { pane, calls } = make()
      await pane.setMode('default')
      expect(calls.every((c) => c[0] === 'capture-pane')).toBe(true)
    })

    it('goes back to the one it had when it isn’t offered', async () => {
      const { pane, window } = make()
      window.mode = 'accept edits'
      await expect(pane.setMode('plan')).rejects.toThrow('Nothing was changed: tmux docs doesn’t offer plan mode. Start your message with /plan instead.')
      expect(window.mode).toBe('accept edits')
    })

    it('finds its way back, too, when a note covers the one it had', async () => {
      const { pane, window } = make()
      window.mode = 'auto mode'
      const drawn = window.screen.bind(window)
      let noted = true
      window.screen = () => (noted ? drawn().replace('⏸ auto mode on', '• Plugins changed.') : drawn())
      const key = window.key.bind(window)
      window.key = (k) => {
        noted = false
        key(k)
      }
      await expect(pane.setMode('plan')).rejects.toThrow('doesn’t offer')
      expect(window.mode).toBe('auto mode')
    })

    it('never approves an edit that is asked about in that moment', async () => {
      const { pane, window } = make()
      const answers: unknown[] = []
      const ask = () => window.ask({ lines: ['Do you want to create notes.md?'], options: ['Yes', 'Yes, and switch to accept edits for this session', 'No'], done: (a) => answers.push(a) })
      ask()
      await expect(pane.setMode('auto')).rejects.toThrow('has to be answered or closed first')
      window.question = null
      // it comes up right after the look at the window
      const drawn = window.screen.bind(window)
      window.screen = () => {
        const before = drawn()
        window.screen = drawn
        ask()
        return before
      }
      await expect(pane.setMode('auto')).rejects.toThrow('asks something now. Its permission mode wasn’t changed.')
      expect(answers).toEqual([])
      expect(window.mode).toBe('manual mode')
    })
  })

  it('picks from a list without numbers with the arrow keys, and only presses Enter on what was picked', async () => {
    const { window, pane, calls } = make()
    const answers: unknown[] = []
    const ask = () => window.ask({ bare: true, lines: ['Trust this folder?', '', '/srv/docs'], options: ['No, exit', 'Yes, I trust this folder'], done: (a) => answers.push(a) })
    ask()
    const s = await pane.screen()
    expect(s).toMatchObject({ ready: false, asked: 4, options: [{ key: 'row:0', label: 'No, exit', here: true }, { key: 'row:1', label: 'Yes, I trust this folder' }] })
    await pane.answer(s.id, 'row:1')
    expect(answers).toEqual([['Yes, I trust this folder']])
    // one that was only just drawn starts over at the first Enter
    ask()
    const key = window.key.bind(window)
    window.key = (k) => {
      if (k !== 'Enter') return key(k)
      window.key = key
      key('Up')
    }
    await pane.answer((await pane.screen()).id, 'row:1')
    expect(answers).toEqual([['Yes, I trust this folder'], ['Yes, I trust this folder']])
    ask()
    // it doesn't take the key: Enter would pick the other one
    window.key = () => undefined
    calls.length = 0
    await expect(pane.answer((await pane.screen()).id, 'row:1')).rejects.toThrow('didn’t react')
    expect(calls.flat()).not.toContain('Enter')
  })

  describe('picking a model', () => {
    const MODELS: FakeModel[] = [
      { label: 'Opus 5.6', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
      { label: 'Sonnet 5.6', efforts: ['low', 'medium', 'high'] },
      { label: 'Haiku 4.5', efforts: [] },
      { label: 'Opus 5.5', efforts: ['low', 'medium', 'high', 'max'], older: true },
    ]
    const window = (over: Partial<FakePane> = {}) => {
      const picked: string[] = []
      const made = make()
      const fake = new FakePane({ send: (t) => made.sent.push(t), stop: () => made.sent.push('(stop)'), pick: (m, effort, once) => picked.push(`${m.label} ${effort} ${once ? 'once' : 'ALWAYS'}`) })
      Object.assign(made.window, { screen: () => fake.screen(), key: (k: string) => fake.key(k), paste: (t: string) => fake.paste(t) })
      Object.assign(fake, { models: MODELS, ...over })
      return { ...made, fake, picked }
    }

    it('goes to it and its effort, and changes this session only', async () => {
      const { pane, picked, sent, fake } = window()
      expect(await pane.pick({ model: 'Sonnet 5.6', effort: 'medium' })).toEqual({ model: 'Sonnet 5.6', effort: 'medium' })
      // the other way round, and only the effort
      expect(await pane.pick({ model: 'Opus 5.6' })).toEqual({ model: 'Opus 5.6', effort: 'medium' })
      expect(await pane.pick({ effort: 'max' })).toEqual({ model: 'Opus 5.6', effort: 'max' })
      expect(picked).toEqual(['Sonnet 5.6 medium once', 'Opus 5.6 medium once', 'Opus 5.6 max once'])
      expect(sent).toEqual([])
      expect(fake.box).toBe('')
    })

    it('unfolds the older ones, and takes one that can’t be told how hard to think', async () => {
      const { pane, picked } = window()
      await pane.pick({ model: 'Opus 5.5', effort: 'low' })
      expect(await pane.pick({ model: 'Haiku 4.5' })).toEqual({ model: 'Haiku 4.5' })
      expect(picked).toEqual(['Opus 5.5 low once', 'Haiku 4.5 low once'])
    })

    it('never sends what somebody left half-written, whether the switch is asked about or not', async () => {
      const { pane, sent, fake } = window({ box: 'not done yet' })
      await pane.pick({ model: 'Sonnet 5.6' })
      expect(fake.box).toBe('not done yet')
      await pane.pick({ effort: 'low' })
      expect(fake.box).toBe('not done yet')
      expect(sent).toEqual([])
    })

    it('leaves the window as it was when it isn’t there', async () => {
      const { pane, picked, sent, fake } = window({ box: 'not done yet' })
      await expect(pane.pick({ model: 'Fable 9' })).rejects.toThrow('Fable 9 isn’t in the list')
      await expect(pane.pick({ model: 'Opus 5.5', effort: 'xhigh' })).rejects.toThrow('can’t run with xhigh effort')
      await expect(pane.pick({ model: 'Haiku 4.5', effort: 'low' })).rejects.toThrow('can’t run with low effort')
      expect(fake.box).toBe('not done yet')
      expect(readScreen(fake.screen()).ready).toBe(true)
      expect([picked, sent]).toEqual([[], []])
    })

    it('doesn’t touch the default when the list has no key for one session', async () => {
      const { pane, picked, fake } = window()
      const drawn = fake.screen.bind(fake)
      fake.screen = () => drawn().replace('s to use this session only · ', '')
      await expect(pane.pick({ model: 'Sonnet 5.6' })).rejects.toThrow('only change the default')
      expect(picked).toEqual([])
      expect(readScreen(fake.screen()).ready).toBe(true)
    })
  })

  it('types nothing while something is asked, and answers only that', async () => {
    const { sent, window, pane } = make()
    const answers: unknown[] = []
    window.ask({ lines: ['Which color?'], options: ['Red', 'Blue', 'Type something else'], done: (a) => answers.push(a) })
    await expect(pane.send('no', [])).rejects.toThrow('has to be answered or closed first')
    await expect(pane.stop()).rejects.toThrow('has to be answered or closed first')
    const { id } = await pane.screen()
    await expect(pane.answer('another', '1')).rejects.toThrow('shows something else by now')
    await expect(pane.answer(id, '7')).rejects.toThrow('isn’t one of the answers')
    expect((await pane.answer(id, '2')).ready).toBe(true)
    expect(answers).toEqual([['Blue']])
    expect(sent).toEqual([])
  })

  describe('a line to paste into, as /login has', () => {
    const LINK = `https://sign-in.example.com/authorize?state=${'k7'.repeat(24)}`
    const login = (done: (a: string[] | null) => void) => ({ lines: ['Login', '', "Browser didn't open? Use the URL below to sign in (c to copy)"], options: [], field: { label: 'Paste code here if prompted', link: LINK }, done })

    it('is found with its page, whose address the window broke in two', async () => {
      const { window, pane } = make()
      window.ask(login(() => undefined))
      const s = await pane.screen()
      expect(s).toMatchObject({ ready: false, options: [], field: 'Paste code here if prompted', typed: '', link: LINK })
      expect(s.lines.slice(0, s.asked).join('\n')).not.toContain('Paste code here')
    })

    it('gets the whole code in place of what was in it, and only then Enter', async () => {
      const { window, pane, sent } = make()
      const answers: unknown[] = []
      window.ask(login((a) => answers.push(a)))
      window.paste('half of an old one that goes on in the next line of the window '.repeat(2))
      const code = `${'abc-DEF_1'.repeat(9)}#state`
      expect((await pane.answer((await pane.screen()).id, 'write', ` ${code}\n`)).ready).toBe(true)
      expect(answers).toEqual([[code]])
      expect(sent).toEqual([])
    })

    it('isn’t sent when it didn’t arrive as a whole, or when there is no such line', async () => {
      const { window, pane } = make()
      const answers: unknown[] = []
      window.ask(login((a) => answers.push(a)))
      const paste = window.paste.bind(window)
      window.paste = (text) => paste(text.slice(3))
      await expect(pane.answer((await pane.screen()).id, 'write', 'abcdefghijkl')).rejects.toThrow('didn’t get into')
      window.ask({ lines: ['Proceed?'], options: ['Yes', 'No'], done: (a) => answers.push(a) })
      await expect(pane.answer((await pane.screen()).id, 'write', 'abcdefghijkl')).rejects.toThrow('nothing to write into')
      expect(answers).toEqual([])
    })

    it('isn’t seen in a text that quotes something', () => {
      expect(readScreen(dialog('  From the mail:', '  > see you there', '', '  Best wishes', '', '  esc to cancel')).field).toBeUndefined()
      expect(readScreen(dialog('  From the mail:', '  > see you there')).field).toBeUndefined()
    })
  })

  it('says so when the window ignores a key', async () => {
    const { window, pane } = make()
    window.ask({ lines: ['Proceed?'], options: ['Yes', 'No'], done: () => undefined })
    window.key = () => undefined
    const { id } = await pane.screen()
    await expect(pane.answer(id, 'Escape')).rejects.toThrow('didn’t react')
    await expect(pane.answer(id, '1')).rejects.toThrow('didn’t react')
    expect((await pane.answer(id, 'Down')).id).toBe(id)
  })

  it('writes an answer in one’s own words', async () => {
    const { window, pane } = make()
    const answers: unknown[] = []
    window.ask({ lines: ['Which color?'], options: ['Red', 'Type something else'], done: (a) => answers.push(a) })
    await pane.answer((await pane.screen()).id, '2', 'dark  green\n')
    expect(answers).toEqual([['dark green']])
  })

  it('never presses Enter on an option when the words didn’t arrive', async () => {
    const { window, pane } = make()
    const answers: unknown[] = []
    window.ask({ lines: ['Which color?'], options: ['Red', 'Type something else'], done: (a) => answers.push(a) })
    window.paste = () => undefined
    await expect(pane.answer((await pane.screen()).id, '2', 'green')).rejects.toThrow('didn’t get into tmux docs')
    expect(answers).toEqual([])
  })

  it('picks several and goes on with one answer', async () => {
    const { window, pane } = make()
    const answers: unknown[] = []
    window.ask({ lines: ['Which sizes?'], options: ['Small', 'Medium', 'Large'], multi: true, done: (a) => answers.push(a) })
    let s = await pane.answer((await pane.screen()).id, '1')
    s = await pane.answer(s.id, '3')
    expect(s.options.map((o) => o.checked)).toEqual([true, false, true, undefined])
    expect((await pane.answer(s.id, 'next')).ready).toBe(true)
    expect(answers).toEqual([['Small', 'Large']])
  })
})
