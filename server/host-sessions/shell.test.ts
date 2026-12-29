// @vitest-environment node
import { existsSync, readdirSync } from 'node:fs'
import os from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentEvent, ShellRun } from '../../src/host-sessions/protocol.ts'
import { shellIn } from '../../src/host-sessions/shell.ts'
import { printed, ShellRuns, type Started } from './shell.ts'

const none = { eventsAfter: () => [], subscribe: () => () => undefined }
function watched(runs = new ShellRuns()) {
  const seen: Array<ShellRun | null> = []
  runs.along('s', none, 7).subscribe((e) => e.event.kind === 'shell' && seen.push(e.event.run))
  return { runs, seen, last: () => seen.at(-1) }
}

describe('commands people run in a session', () => {
  const env = { ...process.env }
  afterEach(() => void (process.env = { ...env }))

  it('show what they print while they run, and then the agent is told', async () => {
    const { runs, seen, last } = watched()
    const told: string[] = []
    runs.run('s', 'echo https://example.com/device; echo oops >&2; sleep 0.6; echo done; exit 3', os.tmpdir(), async (t) => void told.push(t))
    await vi.waitFor(() => expect(last()?.output).toBe('https://example.com/device\noops\n'))
    expect(last()?.state).toBe('running')
    expect(told).toEqual([])
    expect(() => runs.run('s', 'true', '/', async () => undefined)).toThrow(/still running/)
    await vi.waitFor(() => expect(seen.at(-1)).toBeNull(), 3000)
    expect(shellIn(told[0])?.output).toBe('https://example.com/device\noops\ndone\nExit code 3')
  })

  it('run in the folder of the session, without SparkMan’s own settings, and leave nothing behind', async () => {
    Object.assign(process.env, { SPARKMAN_SECRET: 'x', NODE_ENV: 'production' })
    const before = readdirSync(os.tmpdir()).filter((f) => f.startsWith('sparkman-shell-')).length
    const { runs } = watched()
    const out = await new Promise<string>((r) => runs.run('s', 'pwd; echo "[$SPARKMAN_SECRET$NODE_ENV]"; sleep 30 & disown; read x || echo no input', '/', async (t) => r(shellIn(t)!.output!)))
    expect(out).toBe('/\n[]\nno input')
    await vi.waitFor(() => expect(readdirSync(os.tmpdir()).filter((f) => f.startsWith('sparkman-shell-')).length).toBeLessThanOrEqual(before))
  })

  it('end with all they started when somebody stops them, and nobody is told', async () => {
    const { runs, last } = watched()
    const tell = vi.fn()
    runs.run('s', 'echo $$; sleep 30; echo late', '/', tell)
    await vi.waitFor(() => expect(last()?.output).toMatch(/^\d+\n$/))
    const pid = Number(last()!.output)
    expect(await runs.stop('s')).toBe(true)
    await vi.waitFor(() => expect(last()?.state).toBe('stopped'))
    expect(existsSync(`/proc/${pid}`)).toBe(false)
    expect(tell).not.toHaveBeenCalled()
    expect(await runs.stop('s')).toBe(false)
    // it stays until something else is said
    runs.forget('s')
    expect(last()).toBeNull()
  })

  it('keep what they printed when the agent can’t be told', async () => {
    const { runs, last } = watched()
    runs.run('s', 'echo hi', '/', async () => Promise.reject(new Error('It is open in a terminal.')))
    await vi.waitFor(() => expect(last()).toMatchObject({ state: 'untold', output: 'hi\n', error: 'It is open in a terminal.' }))
  })

  it('tell the start and the end of a long output', async () => {
    const { runs } = watched()
    const out = await new Promise<string>((r) => runs.run('s', 'seq 1 20000', '/', async (t) => r(shellIn(t)!.output!)))
    expect(out.length).toBeLessThan(17_000)
    expect(out).toMatch(/^1\n2\n[^]*\n\[…\]\n[^]*\n19999\n20000$/)
  })

  it('are text only: no colors, no line that was written over', () => {
    expect(printed('\u001b[31mred\u001b[0m\r\n10%\r50%\r100%\nlink \u001b]8;;https://x\u0007here\u001b]8;;\u0007\u0007')).toBe('red\n100%\nlink here')
  })

  it('go along with a conversation, numbered so that the browser goes on where it was', () => {
    const start = (): Started => ({ file: '/nonexistent', done: new Promise(() => undefined), stop: () => undefined, clean: () => undefined })
    const runs = new ShellRuns(start)
    const event: AgentEvent = { kind: 'user', text: 'x' }
    const its = runs.along('s', { eventsAfter: () => [{ seq: 9, ts: 0, event }], subscribe: () => () => undefined }, 4)
    runs.run('s', 'top', '/', async () => undefined)
    expect(its.eventsAfter(4)).toMatchObject([{ seq: 9 }, { seq: 9, event: { kind: 'shell', run: { command: 'top', state: 'running' } } }])
  })

  it('in a window: shown once they run there, and until the conversation has them', async () => {
    const { runs, seen, last } = watched()
    let [there, running] = [false, true]
    const stop = vi.fn(async () => void (running = false))
    runs.follow('s', 'make', { find: () => (there ? { file: '/nonexistent', running: () => running } : null), on: () => true, stop })
    await new Promise((r) => setTimeout(r, 300))
    expect(seen).toEqual([])
    there = true
    await vi.waitFor(() => expect(last()).toMatchObject({ command: 'make', state: 'running' }))
    await runs.stop('s')
    await vi.waitFor(() => expect(last()?.state).toBe('stopped'))
    // the next one needn't wait until the conversation has the last one
    running = true
    runs.follow('s', 'ls', { find: () => ({ file: '/nonexistent', running: () => running }), on: () => true, stop })
    expect(runs.busy('s')).toBe(true)
    running = false
    await vi.waitFor(() => expect(runs.busy('s')).toBe(false))
    expect(last()).toMatchObject({ command: 'ls', state: 'running' })
    runs.run('s', 'pwd', '/', async () => undefined)
    expect(last()?.command).toBe('pwd')
  })
})
