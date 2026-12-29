import { appendFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createProfiles } from './profiles.ts'
import type { TerminalScreen } from '../../src/host-sessions/protocol.ts'
import { Terminals, type TakenOver } from './terminals.ts'

const ID = '11111111-2222-4333-8444-555555555555'
const OTHER = '11111111-2222-4333-8444-666666666666'

describe('Terminals', () => {
  let home: string
  let alive: Set<number>
  let ended: number[]
  let tmuxCalls: string[][]
  let front: boolean
  let tmuxAnswers: Record<string, string>
  let taken: TakenOver[]
  let t: Terminals
  let argv: string[]
  let tmux: ((args: string[], input?: string) => string) | null = null

  const session = (pid: number, more: object = {}, dir = '.claude') => {
    mkdirSync(path.join(home, dir, 'sessions'), { recursive: true })
    writeFileSync(path.join(home, dir, 'sessions', `${pid}.json`), JSON.stringify({ pid, sessionId: ID, cwd: '/srv/docs', procStart: '7', startedAt: 1000, entrypoint: 'cli', tmux: 'my docs:@1.%4', name: 'docs', status: 'idle', statusUpdatedAt: 2000, ...more }))
    alive.add(pid)
  }
  const base = () => path.join(home, '.claude/projects/-srv-docs', ID)
  const agent = (id: string, meta: object, lines: object[], at?: number) => {
    mkdirSync(path.join(base(), 'subagents'), { recursive: true })
    const file = path.join(base(), 'subagents', `agent-${id}`)
    writeFileSync(`${file}.meta.json`, JSON.stringify({ agentType: 'Explore', description: `Agent ${id}`, ...meta }))
    writeFileSync(`${file}.jsonl`, lines.map((l) => `${JSON.stringify(l)}\n`).join(''))
    if (at !== undefined) utimesSync(`${file}.jsonl`, at / 1000, at / 1000)
  }
  const WORKING = { type: 'assistant', message: { stop_reason: 'tool_use', content: [] } }
  const ANSWER = { type: 'assistant', message: { stop_reason: 'end_turn', content: [] } }

  beforeEach(() => {
    home = mkdtempSync(path.join(os.tmpdir(), 'terminals-'))
    alive = new Set()
    ended = []
    argv = ['claude']
    tmuxCalls = []
    tmuxAnswers = {}
    front = true
    taken = []
    for (const [dir, state] of [['.claude', '.claude.json'], ['.claude-work', '.claude-work/.claude.json']]) {
      mkdirSync(path.join(home, dir), { recursive: true })
      writeFileSync(path.join(home, state), JSON.stringify({ oauthAccount: { emailAddress: 'ops@example.com' } }))
    }
    mkdirSync(path.dirname(base()), { recursive: true })
    writeFileSync(`${base()}.jsonl`, `${JSON.stringify({ type: 'user', uuid: 'u', message: { content: 'hello' } })}\n`)
    t = new Terminals({
      profiles: createProfiles({ home, env: {} }),
      pollMs: 10,
      launchMs: 300,
      onTaking: () => undefined,
      onStarted: () => undefined,
      onTaken: (s) => taken.push(s),
      host: {
        inFront: (_, tty) => front && tty === '/dev/pts/4',
        started: () => '1',
        shell: () => null,
        alive: (pid) => alive.has(pid),
        args: () => argv,
        configDir: () => undefined,
        end: (pid) => {
          ended.push(pid)
          setTimeout(() => alive.delete(pid), 20)
        },
        tmux: async (args, input) => {
          tmuxCalls.push(args)
          if (tmux) return tmux(args, input)
          if (args.at(-1) === 'Enter' && !typed()?.includes('--session-id')) session(99)
          return tmuxAnswers[args[0]] ?? ''
        },
      },
    })
  })
  afterEach(() => {
    t.close()
    rmSync(home, { recursive: true, force: true })
  })

  it('finds the sessions in terminals, under the login they run as', () => {
    session(1)
    session(2, { sessionId: OTHER, name: 'api', status: 'busy', tmux: undefined }, '.claude-work')
    expect(t.list()).toMatchObject([
      { id: OTHER, title: 'api', profile: 'claude-work', state: 'working' },
      { id: ID, title: 'docs', profile: 'claude', cwd: '/srv/docs', tmux: { session: 'my docs', pane: '%4' }, state: 'idle', since: 2000, taking: false },
    ])
    expect(t.list()[0].tmux).toBeUndefined()
  })

  it('leaves out what a program started, what has ended, and files it can’t read', () => {
    session(1, { entrypoint: 'sdk-ts' })
    session(2, { sessionId: OTHER })
    alive.delete(2)
    session(3, { sessionId: '../../etc' })
    writeFileSync(path.join(home, '.claude/sessions/4.json'), '{"pid": 4, "sess')
    expect(t.list()).toEqual([])
  })

  it('tells subagents at work from those that are done, stopped, or from an earlier run', () => {
    agent('marked', { finished: true }, [WORKING], 5000)
    agent('answered', {}, [WORKING, ANSWER], 5000)
    agent('working', { model: 'inherit' }, [ANSWER, { type: 'user', message: { content: 'go on' } }], 5000)
    agent('earlier', {}, [WORKING], 500)
    agent('interrupted', {}, [WORKING, { type: 'user', message: { content: [{ type: 'text', text: '[Request interrupted by user]' }] } }], 5000)
    const states = (since: number | null) => Object.fromEntries(t.subagents(ID, since).map((a) => [a.id, a.state]))
    expect(states(1000)).toEqual({ marked: 'done', answered: 'done', working: 'running', earlier: 'stopped', interrupted: 'stopped' })
    // without a process nothing is at work
    expect(states(null).working).toBe('stopped')
    expect(t.subagents(ID, 1000).find((a) => a.id === 'working')?.model).toBeUndefined()
  })

  it('follows a conversation from before its first message', async () => {
    rmSync(`${base()}.jsonl`)
    expect(t.feed(ID)).toBeNull()
    session(1)
    const feed = t.feed(ID)!
    expect(await feed.all()).toEqual([])
    const heard: unknown[] = []
    const stop = feed.subscribe((e) => heard.push(e.event))
    writeFileSync(`${base()}.jsonl`, `${JSON.stringify({ type: 'user', uuid: 'u', message: { content: 'first' } })}\n`)
    await expect.poll(() => heard).toMatchObject([{ kind: 'user', text: 'first' }])
    stop()
  })

  it('writes only into a window where Claude Code gets the keys', async () => {
    session(1)
    session(2, { sessionId: OTHER, tmux: undefined })
    const keys = () => tmuxCalls.filter((c) => /^(send-keys|paste-buffer)$/.test(c[0]))
    tmuxAnswers['display-message'] = '/dev/pts/4\n0'
    front = false
    await expect(t.send(ID, 'rm -r build', [])).rejects.toThrow('isn’t in front in tmux my docs')
    await expect(t.stop(ID)).rejects.toThrow('isn’t in front')
    front = true
    // the pane belongs to another terminal by now
    tmuxAnswers['display-message'] = '/dev/pts/9\n0'
    await expect(t.send(ID, 'hello', [])).rejects.toThrow('isn’t in front')
    await expect(t.send(OTHER, 'hello', [])).rejects.toThrow('doesn’t run in tmux')
    alive.delete(1)
    await expect(t.send(ID, 'hello', [])).rejects.toThrow('isn’t running in a terminal any more')
    expect(keys()).toEqual([])
  })

  it('takes an idle session over once its process is gone', async () => {
    session(1)
    await t.take(ID, false)
    expect(ended).toEqual([1])
    expect(alive.has(1)).toBe(false)
    expect(taken).toMatchObject([{ id: ID, title: 'docs', profile: 'claude', cwd: '/srv/docs', tmux: { pane: '%4' } }])
    expect(taken[0].events[0].event).toMatchObject({ kind: 'user', text: 'hello' })
  })

  it('waits for Claude and its subagents, and can be told not to', async () => {
    session(1, { status: 'busy' })
    agent('a', {}, [WORKING], 5000)
    await t.take(ID, true)
    expect(t.list()[0].taking).toBe(true)
    session(1)
    await new Promise((r) => setTimeout(r, 50))
    expect(ended).toEqual([])
    t.cancel(ID)
    agent('a', { finished: true }, [ANSWER])
    await new Promise((r) => setTimeout(r, 50))
    expect(ended).toEqual([])
    session(1, { status: 'busy' })
    await t.take(ID, true)
    session(1)
    await expect.poll(() => taken.length).toBe(1)
  })

  it('doesn’t end a session that has no conversation to go on with', async () => {
    session(1, { sessionId: OTHER })
    await expect(t.take(OTHER, false)).rejects.toThrow('no conversation yet')
    expect(ended).toEqual([])
  })

  const back = { id: ID, title: 'My docs!', profile: 'claude-work', cwd: '/srv/docs', mode: 'plan' as const, tmux: { session: 'docs', pane: '%4' } }
  const go = (s: Parameters<Terminals['start']>[0]) => t.start(s, async () => undefined, () => undefined)
  const typed = () => tmuxCalls.find((c) => c.includes('-l'))?.at(-1)

  it('goes back to the window it came from when that waits at a prompt in the same folder', async () => {
    tmuxAnswers['display-message'] = 'docs\nbash\n/srv/docs'
    expect(await go(back)).toEqual({ session: 'docs', pane: '%4' })
    expect(typed()).toBe(`CLAUDE_CONFIG_DIR='${path.join(home, '.claude-work')}' claude --resume ${ID} --permission-mode plan`)
    expect(tmuxCalls.some((c) => c[0] === 'new-session')).toBe(false)
  })

  it('opens a new window when the old one is in use, and never starts tmux itself', async () => {
    tmuxAnswers['display-message'] = 'docs\nvim\n/srv/docs'
    await expect(go(back)).rejects.toThrow('tmux isn’t running')
    tmuxAnswers['list-sessions'] = 'docs\nother'
    tmuxAnswers['new-session'] = '%9'
    expect(await go({ ...back, profile: 'claude', mode: 'default' })).toEqual({ session: 'docs-2', pane: '%9' })
    expect(typed()).toBe(`claude --resume ${ID} --permission-mode manual`)
    expect(tmuxCalls.find((c) => c[0] === 'new-session')).toEqual(expect.arrayContaining(['-c', '/srv/docs']))
  })

  describe('a new session in tmux', () => {
    const TRUST = ['─'.repeat(40), ' Trust this folder?', '', ' /srv/docs', '', ' ❯ No, exit', '   Yes, I trust this folder', '', ' enter to confirm · esc to cancel'].join('\n')
    const begin = (more: object = {}) => t.begin({ cwd: '/srv/docs', mode: 'default', profile: 'claude', ...more })
    beforeEach(() => {
      tmuxAnswers = { 'list-sessions': 'docs', 'new-session': '%9', 'display-message': 'bash' }
    })

    it('says how it should run, whatever its name and folders are called', async () => {
      const s = await begin({ mode: 'plan', profile: 'claude-work', name: "it's $(new)", model: 'opus[1m]', options: { effort: 'high', fallbackModel: 'sonnet', additionalDirectories: ['/srv/a b', '/srv/c'] } })
      expect(typed()).toBe(`CLAUDE_CONFIG_DIR='${path.join(home, '.claude-work')}' claude --session-id ${s.id} --name 'it'\\''s $(new)' --permission-mode plan --model 'opus[1m]' --effort high --fallback-model sonnet --add-dir '/srv/a b' '/srv/c'`)
      expect(tmuxCalls.find((c) => c[0] === 'new-session')).toEqual(expect.arrayContaining(['-s', 'it-s-new', '-c', '/srv/docs']))
      expect(s).toMatchObject({ title: "it's $(new)", profile: 'claude-work', cwd: '/srv/docs', tmux: { session: 'it-s-new', pane: '%9' }, state: 'working', starting: true })
    })

    it('is in the list from the start, and shows what Claude Code asks before it is up', async () => {
      const { id, title } = await begin()
      expect(title).toBe('docs')
      expect(await t.screen(id)).toMatchObject({ ready: false, options: [], blocked: 'Claude Code is starting in tmux docs-2.' })
      expect(t.feed(id)).not.toBeNull()
      Object.assign(tmuxAnswers, { 'display-message': 'claude', 'capture-pane': TRUST })
      await expect.poll(() => t.list().find((s) => s.id === id)?.state).toBe('waiting')
      expect(await t.screen(id)).toMatchObject({ ready: false, options: [{ key: 'row:0', label: 'No, exit', here: true }, { key: 'row:1', label: 'Yes, I trust this folder' }] })
      session(5, { sessionId: id, tmux: 'docs-2:@1.%9' })
      expect(t.list().filter((s) => s.id === id)).toMatchObject([{ state: 'idle', title: 'docs' }])
      expect(t.list().find((s) => s.id === id)?.starting).toBeUndefined()
    })

    it('is gone from the list when it was told not to go on, but not while the shell takes its time', async () => {
      const { id } = await begin()
      await new Promise((r) => setTimeout(r, 60))
      expect(t.list().some((s) => s.id === id)).toBe(true)
      Object.assign(tmuxAnswers, { 'display-message': 'claude', 'capture-pane': TRUST })
      await expect.poll(() => t.list().find((s) => s.id === id)?.state).toBe('waiting')
      tmuxAnswers['display-message'] = 'bash'
      await expect.poll(() => t.list().some((s) => s.id === id)).toBe(false)
    })

    it('gives a message the time until Claude Code is up, or asks something', async () => {
      const { id } = await begin()
      let now: TerminalScreen | undefined
      const up = t.up(id).then((s) => (now = s))
      await new Promise((r) => setTimeout(r, 40))
      expect(now).toBeUndefined()
      Object.assign(tmuxAnswers, { 'display-message': 'claude', 'capture-pane': TRUST })
      expect(await up).toMatchObject({ ready: false, options: [{ label: 'No, exit' }, { label: 'Yes, I trust this folder' }] })
      // told not to go on
      tmuxAnswers['display-message'] = 'bash'
      expect(await t.up(id)).toMatchObject({ ready: false, options: [] })
    })

    it('needs tmux to be there', async () => {
      delete tmuxAnswers['list-sessions']
      await expect(begin()).rejects.toThrow('tmux isn’t running')
      expect(t.list()).toEqual([])
    })
  })

  describe('closing Claude Code and opening the same conversation again', () => {
    const RULE = '─'.repeat(60)
    const box = (draft: string[], foot = '  ⏸ plan mode on') => ['● Done.', '', RULE, `❯ ${draft[0] ?? ''}`, ...draft.slice(1).map((l) => `  ${l}`), RULE, foot].join('\n')
    const put: string[] = []
    /** a shell as soon as the process has ended, and Claude Code again after the command */
    const window = (draft: string[], up = true) => {
      put.length = 0
      const shell = () => !alive.has(1) && !alive.has(2)
      tmux = (args, input) => {
        if (args[0] === 'display-message' && args.at(-1)?.includes('pane_tty')) return '/dev/pts/4\n0'
        if (args[0] === 'display-message' && args.at(-1)?.includes('session_name')) return `my docs\nbash\n/srv/docs`
        if (args[0] === 'display-message') return shell() ? 'bash' : 'claude'
        if (args[0] === 'load-buffer') put.push(input ?? '')
        if (args[0] === 'capture-pane') return shell() ? '$ ' : box(alive.has(2) ? [] : draft)
        if (args.at(-1) === 'Enter' && up) session(2, { startedAt: 9000, version: '2.1.9' })
        return ''
      }
    }
    afterEach(() => (tmux = null))

    it('keeps the window, the login, the mode, the options and what stood in the box', async () => {
      session(1, { version: '2.1.8' }, '.claude-work')
      argv = ['claude', '--continue', '--model', 'opus[1m]', '--add-dir', '/srv/a b', '/srv/c', '--mcp-config', 'x.json', '--name', 'old', '-r', 'hello', '--dangerously-skip-permissions']
      window(['Half a thought that goes on until the line of the box is', 'full, and then in the next', '', 'one'])
      expect(t.list()).toMatchObject([{ version: '2.1.8', state: 'idle' }])
      expect(t.done(ID)).toBe(true)
      await t.reopen(ID)
      expect(ended).toEqual([1])
      expect(typed()).toBe(`CLAUDE_CONFIG_DIR='${path.join(home, '.claude-work')}' claude --resume ${ID} --permission-mode plan --model 'opus[1m]' --add-dir '/srv/a b' /srv/c --mcp-config x.json --dangerously-skip-permissions`)
      expect(tmuxCalls.some((c) => c[0] === 'new-session')).toBe(false)
      expect(t.list()).toMatchObject([{ version: '2.1.9' }])
      expect(put.join('')).toBe('Half a thought that goes on until the line of the box is full, and then in the next\n\none')
    })

    it('goes on with the model somebody picked, also when none of its answers is there yet', async () => {
      const at = new Date(5000).toISOString()
      appendFileSync(`${base()}.jsonl`, [{ type: 'user', uuid: 'c', timestamp: at, message: { content: '<command-name>/model</command-name>' } }, { type: 'user', uuid: 'o', timestamp: at, message: { content: '<local-command-stdout>Set model to Haiku 4.5 for this session only</local-command-stdout>' } }].map((l) => `${JSON.stringify(l)}\n`).join(''))
      session(1)
      argv = ['claude', '--model', 'opus']
      window([])
      await t.reopen(ID)
      expect(typed()).toContain('--permission-mode plan --model claude-haiku-4-5')
    })

    it.each([
      ['at work', { status: 'busy' }, [], 'at work'],
      ['outside tmux', { tmux: undefined }, [], 'isn’t open in tmux'],
      ['with a pasted text in the box', {}, ['see [Pasted text #1 +40 lines]'], 'half-written message'],
    ])('leaves one %s alone', async (_, more, draft, why) => {
      session(1, more)
      window(draft)
      await expect(t.reopen(ID)).rejects.toThrow(why)
      expect(ended).toEqual([])
    })

    it('says what stood in the box when Claude Code doesn’t come up again', async () => {
      session(1)
      window(['half a thought'], false)
      await expect(t.reopen(ID)).rejects.toThrow('didn’t start again in tmux my docs. The conversation is among the earlier ones. This stood in its message box: half a thought')
      expect(t.list()).toEqual([])
    })
  })

  it('opens only transcripts of sessions and subagents, by their ids', () => {
    agent('a1', {}, [ANSWER])
    expect(t.feed(ID)).not.toBeNull()
    expect(t.feed(ID, 'a1')).not.toBeNull()
    expect(existsSync(`${base()}.jsonl`)).toBe(true)
    for (const [id, a] of [['../x'], [OTHER], [ID, '../../../x'], [ID, 'nobody']] as [string, string?][]) expect(t.feed(id, a)).toBeNull()
    appendFileSync(`${base()}.jsonl`, '')
  })
})
