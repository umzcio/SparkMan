import { describe, expect, it } from 'vitest'
import type { AgentEvent, SessionSummary } from './protocol'
import { initialView, reduceEvent, sentTexts } from './reduce-events'
import { asWritten, commandIn, inWords, shellIn, shellText, toSend } from './shell'

const RUN = { id: 'r', command: 'df -h', output: '', at: 1, state: 'running' as const }

describe('a command in a message', () => {
  it('is what stands behind a ! at the start', () => {
    expect(commandIn('! aws sso login --use-device-code ')).toBe('aws sso login --use-device-code')
    expect(commandIn('!echo one\necho two')).toBe('echo one\necho two')
    for (const text of ['!', '!  ', ' !x', '![a picture](x.png)', 'hello!', '/x']) expect(commandIn(text)).toBeNull()
  })

  it('leaves the message box as one only when it looked like one there', () => {
    expect(toSend('! df -h ', false)).toBe('! df -h')
    expect(toSend('  !important is wrong here', false)).toBe(' !important is wrong here')
    expect(toSend('! df', true)).toBe(' ! df')
    expect(toSend('! df', false, false)).toBe(' ! df')
    expect(toSend('  hello ', false)).toBe('hello')
  })

  it('is read again from what the agent was told, whatever was printed', () => {
    const out = 'a <b> & </bash-stdout>\n<bash-stderr>x'
    expect(shellIn(shellText('cat x', out, 'Exit code 2'))).toEqual({ command: 'cat x', output: `${out}\nExit code 2` })
    expect(shellIn('<bash-input>df</bash-input>')).toEqual({ command: 'df' })
    expect(shellIn('<bash-stdout></bash-stdout><bash-stderr></bash-stderr>')).toEqual({ output: '' })
    for (const text of ['hello', 'what does <bash-input> mean?', '<bash-input>x</bash-input> is what I saw']) expect(shellIn(text)).toBeNull()
    expect(asWritten(shellText('df', 'x'))).toBe('! df')
    expect(inWords(shellText('df', 'x'))).toBe('$ df\nx')
    expect(inWords('hello')).toBe('hello')
  })
})

describe('in a conversation', () => {
  const view = (...events: AgentEvent[]) => events.reduce((v, event, i) => reduceEvent(v, { seq: i + 1, ts: 5, event }), initialView({ options: {}, cwd: '/srv' } as unknown as SessionSummary))

  it('puts what was printed below the command a terminal wrote down before', () => {
    const v = view({ kind: 'shell', run: RUN }, { kind: 'user', text: '<bash-input>df -h</bash-input>' }, { kind: 'user', text: '<bash-stdout>48%</bash-stdout><bash-stderr></bash-stderr>' }, { kind: 'user', text: 'and now?' })
    expect(v.shell).toBeNull()
    expect(v.items.map((i) => i.type === 'user' && (shellIn(i.text) ?? i.text))).toEqual([{ command: 'df -h', output: '48%' }, 'and now?'])
    expect(sentTexts(v.items)).toEqual(['! df -h', 'and now?'])
  })

  it('keeps one that runs beside what is said meanwhile, and one that was stopped until then', () => {
    expect(view({ kind: 'shell', run: RUN }, { kind: 'user', text: 'hello' }).shell).toEqual(RUN)
    expect(view({ kind: 'shell', run: { ...RUN, state: 'stopped' } }, { kind: 'user', text: 'hello' }).shell).toBeNull()
  })
})
