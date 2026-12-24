import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AgentEvent, EventEnvelope } from '../../src/host-sessions/protocol.ts'
import { TranscriptFeed, TranscriptReader } from './transcript.ts'

const read = (lines: object[], opts?: { agent?: boolean }): AgentEvent[] => {
  const reader = new TranscriptReader(opts)
  return lines.flatMap((l, i) => reader.read(JSON.stringify(l), i * 10_000)).map((e) => e.event)
}
const user = (content: unknown, more: object = {}) => ({ type: 'user', uuid: 'u1', message: { role: 'user', content }, ...more })
const assistant = (block: object, more: object = {}) => ({ type: 'assistant', uuid: 'a1', message: { id: 'm1', model: 'claude-opus-5-5', content: [block] }, ...more })

describe('TranscriptReader', () => {
  it('reads a turn: the message, the model, a tool with its result, the answer and the end', () => {
    expect(
      read([
        user('How full is the disk?'),
        assistant({ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'df' } }),
        user([{ type: 'tool_result', tool_use_id: 't1', content: '42%' }], { uuid: 'u2' }),
        assistant({ type: 'text', text: 'It is 42% full.' }, { uuid: 'a2' }),
        { type: 'system', subtype: 'turn_duration', durationMs: 1500 },
      ]),
    ).toEqual([
      { kind: 'user', text: 'How full is the disk?', uuid: 'u1' },
      { kind: 'model', model: 'claude-opus-5-5' },
      { kind: 'tool_use', toolUseId: 't1', name: 'Bash', input: { command: 'df' } },
      { kind: 'tool_result', toolUseId: 't1', content: '42%', isError: false },
      { kind: 'assistant_text', messageId: 'm1', text: 'It is 42% full.' },
      { kind: 'checkpoint', assistantUuid: 'a2' },
      { kind: 'turn_end', costUsd: 0, durationMs: 1500, isError: false, numTurns: 1 },
    ])
  })

  it('shows what a person typed, and leaves out what Claude Code told the model', () => {
    const text = (l: object) => read([l]).map((e) => ('text' in e ? `${e.kind}: ${e.text}` : e.kind))
    expect(text(user('<system-reminder>x</system-reminder>', { isMeta: true }))).toEqual([])
    expect(text(user('Summary of everything', { isCompactSummary: true }))).toEqual([])
    expect(text(user('<command-name>/compact</command-name>\n<command-args>the tests</command-args>'))).toEqual(['user: /compact the tests'])
    // what came of it says enough
    expect(text(user('<command-name>/model</command-name>\n<command-args>opus</command-args>'))).toEqual([])
    expect(text(user('<local-command-stdout>\u001b[1mSet model\u001b[22m</local-command-stdout>'))).toEqual(['command_output: Set model'])
    expect(text(user('see <pasted_content id="1">\nlog line\n</pasted_content>'))).toEqual(['user: see log line\n'.trimEnd()])
    expect(text(user('<task-notification><summary>Agent "x" completed</summary></task-notification>'))).toEqual(['notice: Agent "x" completed'])
    expect(text(user('[Request interrupted by user]'))).toEqual(['notice: Interrupted'])
    expect(text(user('hello from-name="docs"', { isMeta: true, origin: { kind: 'peer' } }))).toEqual(['notice: A message from docs arrived'])
    expect(text({ type: 'attachment', attachment: { type: 'queued_command', prompt: 'and the logs?', commandMode: 'prompt' } })).toEqual(['user: and the logs?'])
    expect(text({ type: 'file-history-snapshot', snapshot: {} })).toEqual([])
  })

  it('reads attached files back out of a message, and counts its pictures', () => {
    const message = 'Look at this\n\nAttached files, saved on this host:\n- /data/files/s1/my notes.csv (12 bytes)'
    expect(read([user([{ type: 'image', source: {} }, { type: 'text', text: message }])])).toEqual([{ kind: 'user', text: 'Look at this', uuid: 'u1', images: 1, files: [{ name: 'my notes.csv', size: 12 }] }])
  })

  it('leaves out how a terminal names the pictures that came along', () => {
    expect(read([user([{ type: 'text', text: '[Image #1] [Image #2] Which is newer?' }, { type: 'image', source: {} }, { type: 'image', source: {} }])])).toEqual([{ kind: 'user', text: 'Which is newer?', uuid: 'u1', images: 2 }])
    expect(read([user('What does [Image #1] mean?')])).toMatchObject([{ text: 'What does [Image #1] mean?' }])
  })

  it('shows messages that wait for Claude, but not what programs and other sessions queue', () => {
    const queue = (operation: string, content?: string) => ({ type: 'queue-operation', operation, content })
    expect(read([queue('enqueue', 'and the logs?'), queue('remove', 'and the logs?')])).toEqual([
      { kind: 'queued', on: true, text: 'and the logs?' },
      { kind: 'queued', on: false, text: 'and the logs?' },
    ])
    expect(read([queue('enqueue', '<task-notification>\n<summary>x</summary></task-notification>'), queue('enqueue', '<cross-session-message from="docs">hi</cross-session-message>'), queue('enqueue'), queue('dequeue')])).toEqual([])
    expect(read([queue('enqueue', 'one'), queue('popAll')]).at(-1)).toEqual({ kind: 'queued', on: false })
  })

  it('knows a message that waited until Claude was done: only its text says that it is no longer queued', () => {
    const queue = (operation: string, content?: string) => ({ type: 'queue-operation', operation, content })
    const files = 'Attached files, saved on this host:\n- @"/data/files/s1/a.csv" (3 bytes)'
    expect(read([queue('enqueue', 'yes'), queue('enqueue', files), queue('dequeue'), user('yes, or no?', { uuid: 'u0' }), user('yes'), queue('dequeue'), user(files, { uuid: 'u2' })])).toEqual([
      { kind: 'queued', on: true, text: 'yes' },
      { kind: 'queued', on: true, text: 'Attached files' },
      { kind: 'user', text: 'yes, or no?', uuid: 'u0' },
      { kind: 'queued', on: false, text: 'yes' },
      { kind: 'user', text: 'yes', uuid: 'u1' },
      { kind: 'queued', on: false, text: 'Attached files' },
      { kind: 'user', text: '', uuid: 'u2', files: [{ name: 'a.csv', size: 3 }] },
    ])
    // a shell command comes in a tag, and what Claude Code scheduled itself on a line that isn't shown
    expect(read([queue('enqueue', 'df -h'), user('<bash-input>df -h</bash-input>')]).filter((e) => e.kind === 'queued' && !e.on)).toHaveLength(1)
    expect(read([queue('enqueue', 'Look again'), user('Look again', { isMeta: true })]).at(-1)).toEqual({ kind: 'queued', on: false, text: 'Look again' })
    expect(read([queue('enqueue', '/compact logs'), user('<command-name>/compact</command-name>\n<command-args>logs</command-args>')]).filter((e) => e.kind === 'queued' && !e.on)).toHaveLength(1)
    // two that waited can come as one message
    expect(read([queue('enqueue', 'one'), queue('enqueue', 'two'), user('one\ntwo')]).filter((e) => e.kind === 'queued' && !e.on)).toHaveLength(2)
  })

  it('says where the conversation went back to an earlier message', () => {
    const events = read([user('one', { uuid: 'u1' }), assistant({ type: 'text', text: '1' }, { uuid: 'a1', parentUuid: 'u1' }), user('two', { uuid: 'u2', parentUuid: 'a1' }), user('two again', { uuid: 'u3', parentUuid: 'a1' })])
    expect(events.map((e) => e.kind)).toEqual(['user', 'model', 'assistant_text', 'user', 'notice', 'user'])
  })

  it('keeps a subagent’s lines for the subagent', () => {
    const line = assistant({ type: 'text', text: 'hi' }, { isSidechain: true })
    expect(read([line])).toEqual([])
    expect(read([line], { agent: true }).map((e) => e.kind)).toEqual(['model', 'assistant_text'])
  })
})

describe('what a session runs with', () => {
  const answered = (cache: number, effort: string, more: object = {}) => ({ ...assistant({ type: 'text', text: 'ok' }, more), effort, message: { id: 'm1', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 2, cache_creation_input_tokens: 98, cache_read_input_tokens: cache, output_tokens: 100 } } })
  const facts = (lines: object[]) => read(lines).filter((e) => e.kind === 'model' || e.kind === 'context')

  it('says how much of the context is taken, and the effort, whenever that changes', () => {
    expect(facts([answered(1000, 'high'), answered(1000, 'high'), answered(3000, 'high'), answered(3000, 'max')])).toEqual([
      { kind: 'model', model: 'claude-opus-5-5' },
      { kind: 'context', tokens: 1200, effort: 'high' },
      { kind: 'context', tokens: 3200, effort: 'high' },
      { kind: 'context', tokens: 3200, effort: 'max' },
    ])
  })

  it('knows that a compacted conversation takes less, but not how much until the next answer', () => {
    const compacted = { type: 'system', subtype: 'compact_boundary', compactMetadata: { preTokens: 1200, postTokens: 40 } }
    expect(facts([answered(1000, 'high'), compacted, answered(1000, 'high')]).slice(1)).toEqual([
      { kind: 'context', tokens: 1200, effort: 'high' },
      { kind: 'context', tokens: null },
      { kind: 'context', tokens: 1200, effort: 'high' },
    ])
  })

  it('goes by the mode a message was sent in: the lines about the mode itself come late', () => {
    const mode = (permissionMode: string) => ({ type: 'permission-mode', permissionMode })
    expect(read([mode('default'), user('one', { permissionMode: 'default' }), mode('default'), user('two', { permissionMode: 'plan' }), mode('default')]).filter((e) => e.kind === 'mode')).toEqual([
      { kind: 'mode', mode: 'default' },
      { kind: 'mode', mode: 'plan' },
    ])
    expect(read([mode('auto')])).toEqual([{ kind: 'mode', mode: 'auto' }])
  })

  describe('after somebody picked something else', () => {
    const out = (text: string) => user(`<local-command-stdout>${text}</local-command-stdout>`)
    const picks = (lines: object[]) => read(lines).filter((e) => e.kind === 'picked')
    const by = (id: string, model: string, effort: string) => ({ ...assistant({ type: 'text', text: 'ok' }), effort, message: { id, model, content: [{ type: 'text', text: 'ok' }] } })

    it('knows it from what /model and /effort say, until an answer shows it', () => {
      expect(picks([out('Set model to `Sonnet 5.6` for this session only with `medium` effort'), by('m2', 'claude-sonnet-5-6', 'medium')])).toEqual([{ kind: 'picked', model: 'Sonnet 5.6', effort: 'medium' }, { kind: 'picked' }])
      expect(picks([out('Set model to `Opus 5.6 (default)` and saved as your default for new sessions · `max` effort for this session only')])).toEqual([{ kind: 'picked', model: 'Opus 5.6', effort: 'max' }])
      expect(picks([out('Set model to `Opus 5.5` and saved as your default for new sessions')])).toEqual([{ kind: 'picked', model: 'Opus 5.5' }])
      expect(picks([out('Set effort level to high (this session only): Comprehensive implementation')])).toEqual([{ kind: 'picked', effort: 'high' }])
      expect(picks([out('Set model to `Haiku 5.5` for this session only'), out('Set effort level to low (saved as your default for new sessions)')]).at(-1)).toEqual({ kind: 'picked', model: 'Haiku 5.5', effort: 'low' })
      expect(picks([out('Kept model as `Haiku 5.5`'), user('Set model to `Opus 5.5` for this session only')])).toEqual([])
    })

    it('believes the next answer, whatever that ran with', () => {
      expect(picks([out('Set model to `Sonnet 5.6` for this session only'), by('m2', 'claude-opus-5-5', 'high')]).at(-1)).toEqual({ kind: 'picked' })
    })

    it('lets an answer pass that was on its way already when it was picked from here', () => {
      const reader = new TranscriptReader()
      const next = (line: object) => reader.read(JSON.stringify(line), 0).flatMap((e) => (e.event.kind === 'picked' ? [e.event] : []))
      reader.picked({ model: 'Sonnet 5.6', effort: 'low' })
      expect(next(by('m1', 'claude-opus-5-5', 'high'))).toEqual([])
      expect(next(by('m1', 'claude-opus-5-5', 'high'))).toEqual([])
      expect(reader.waiting).toEqual({ kind: 'picked', model: 'Sonnet 5.6', effort: 'low' })
      expect(next(by('m2', 'claude-sonnet-5-6', 'low'))).toEqual([{ kind: 'picked' }])
      expect(reader.waiting).toBe(null)
      // a second one that doesn't fit: it runs with something else after all
      reader.picked({ model: 'Opus 5.6' })
      expect(next(by('m3', 'claude-sonnet-5-6', 'low'))).toEqual([])
      expect(next(by('m4', 'claude-sonnet-5-6', 'low'))).toEqual([{ kind: 'picked' }])
    })

    it('keeps an effort that was picked while Claude works until the next message, which is the first to run with it', () => {
      const reader = new TranscriptReader()
      const next = (line: object) => reader.read(JSON.stringify(line), 0).flatMap((e) => (e.event.kind === 'picked' ? [e.event] : []))
      next(user('Go through the tests.'))
      reader.picked({ model: 'Sonnet 5.6', effort: 'high' })
      expect(next(by('m1', 'claude-opus-5-5', 'low'))).toEqual([])
      expect(next(by('m2', 'claude-sonnet-5-6', 'low'))).toEqual([])
      expect(next(by('m3', 'claude-sonnet-5-6', 'low'))).toEqual([])
      expect(reader.waiting).toEqual({ kind: 'picked', model: 'Sonnet 5.6', effort: 'high' })
      next(user('And the docs.'))
      expect(next(by('m4', 'claude-sonnet-5-6', 'high'))).toEqual([{ kind: 'picked' }])
      // or with something else after all
      reader.picked({ model: 'Sonnet 5.6', effort: 'max' })
      expect(next(by('m5', 'claude-sonnet-5-6', 'high'))).toEqual([])
      next(user('Thanks.'))
      expect(next(by('m6', 'claude-sonnet-5-6', 'high'))).toEqual([{ kind: 'picked' }])
    })
  })

  it('leaves out Claude Code’s own filler, which used nothing', () => {
    expect(facts([{ ...answered(0, 'high'), message: { id: 'm', model: '<synthetic>', content: [], usage: { input_tokens: 0, output_tokens: 0 } } }])).toEqual([])
  })
})

describe('TranscriptFeed', () => {
  let dir: string
  let file: string
  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'transcript-'))
    file = path.join(dir, 's.jsonl')
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))
  const say = (text: string) => `${JSON.stringify(assistant({ type: 'text', text }))}\n`
  const texts = (events: EventEnvelope[]) => events.flatMap((e) => (e.event.kind === 'assistant_text' ? [e.event.text] : []))

  it('follows the file, whole lines only, and numbers an event the same whoever reads it', async () => {
    writeFileSync(file, say('one'))
    const feed = new TranscriptFeed(file, { pollMs: 10 })
    expect(texts(await feed.all())).toEqual(['one'])
    const seen: EventEnvelope[] = []
    const stop = feed.subscribe((e) => seen.push(e))
    const two = say('two')
    appendFileSync(file, two.slice(0, 40))
    await new Promise((r) => setTimeout(r, 60))
    expect(seen).toEqual([])
    appendFileSync(file, two.slice(40))
    await expect.poll(() => texts(seen)).toEqual(['two'])
    stop()
    const again = await new TranscriptFeed(file).all()
    expect(again.map((e) => e.seq)).toEqual((await feed.all()).map((e) => e.seq))
    expect(feed.eventsAfter(seen[0].seq - 1)).toEqual(seen)
  })

  it('shows the end of a long conversation, and says that there is more', async () => {
    const filler = `${JSON.stringify({ type: 'progress', data: 'x'.repeat(50_000) })}\n`
    writeFileSync(file, `${say('first')}${filler.repeat(80)}${JSON.stringify({ type: 'user', uuid: 'u', message: { role: 'user', content: 'Go on.' } })}\n${Array.from({ length: 70 }, (_, i) => say(`m${i}`)).join('')}`)
    const events = await new TranscriptFeed(file).all()
    expect(events[0].event).toMatchObject({ kind: 'notice', source: 'earlier' })
    expect(texts(events)).toHaveLength(70)
    expect(events.every((e, i) => i === 0 || e.seq > events[i - 1].seq)).toBe(true)
  })

  it('goes back as far as the last message somebody sent, however much Claude did since', async () => {
    const filler = `${JSON.stringify({ type: 'progress', data: 'x'.repeat(1_000_000) })}\n`
    const sent = `${JSON.stringify({ type: 'user', uuid: 'u', message: { role: 'user', content: 'Build it.' } })}\n`
    writeFileSync(file, `${say('before')}${filler.repeat(12)}${sent}${filler.repeat(40)}${Array.from({ length: 70 }, (_, i) => say(`m${i}`)).join('')}`)
    const events = await new TranscriptFeed(file).all()
    expect(events.filter((e) => e.event.kind === 'user').map((e) => (e.event as { text: string }).text)).toEqual(['Build it.'])
    expect(texts(events)).toContain('m69')
  })

  it('goes further back when the end holds next to nothing', async () => {
    const filler = `${JSON.stringify({ type: 'progress', data: 'x'.repeat(50_000) })}\n`
    writeFileSync(file, `${say('first')}${filler.repeat(80)}${say('last')}`)
    expect(texts(await new TranscriptFeed(file).all())).toEqual(['first', 'last'])
  })
})
