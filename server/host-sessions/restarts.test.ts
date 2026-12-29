// @vitest-environment node
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs'
import { spawn } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { createRunningVersion, Installed, Restarts } from './restarts.ts'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const open: Restarts[] = []
const make = () => {
  const r = new Restarts(5)
  open.push(r)
  return r
}
afterEach(() => open.splice(0).forEach((r) => r.close()))

test('restarts at once when nothing is at work, and otherwise only when somebody wants to wait', async () => {
  const r = make()
  let done: boolean | null = false
  const run = vi.fn(async () => void (await sleep(200)))
  const its = { done: () => done, run }
  expect(r.ask('a', false, its)).toBe(false)
  expect(r.of('a')).toBeUndefined()
  expect(r.ask('a', true, its)).toBe(true)
  expect(r.of('a')).toBe('waiting')
  await sleep(30)
  expect(run).not.toHaveBeenCalled()
  done = true
  await vi.waitFor(() => expect(r.of('a')).toBe('now'))
  // nothing twice, and nothing to take back any more
  expect(r.ask('a', false, its)).toBe(true)
  r.cancel('a')
  await vi.waitFor(() => expect(r.of('a')).toBeUndefined())
  expect(run).toHaveBeenCalledTimes(1)
})

test('can be taken back, is over when somebody closed the session, and says why it didn’t work', async () => {
  const r = make()
  const run = vi.fn((): Promise<void> => Promise.reject(new Error('no such window')))
  let done: boolean | null = false
  r.ask('a', true, { done: () => done, run })
  r.cancel('a')
  expect(r.of('a')).toBeUndefined()
  r.ask('a', true, { done: () => done, run })
  done = null
  await vi.waitFor(() => expect(r.of('a')).toBeUndefined())
  expect(run).not.toHaveBeenCalled()
  r.ask('a', false, { done: () => true, run })
  await vi.waitFor(() => expect(r.failed('a')).toBe('no such window'))
  r.ask('a', true, { done: () => false, run })
  expect(r.failed('a')).toBeUndefined()
})

test('knows whether a later version is there than the one that runs', async () => {
  const versions = vi.fn(async () => ({ claude: '2.1.9', omp: null }))
  let now = 0
  const i = new Installed(versions, () => now)
  await sleep(1)
  expect(i.newer('claude', '2.1.8')).toEqual({ from: '2.1.8', to: '2.1.9' })
  expect(i.newer('claude', '2.1.9')).toBeUndefined()
  expect(i.newer('claude', null)).toBeUndefined()
  expect(i.newer('omp', '1.0.0')).toBeUndefined()
  expect(versions).toHaveBeenCalledTimes(1)
  now = 20_000
  i.newer('claude', '2.1.8')
  i.changed()
  expect(versions).toHaveBeenCalledTimes(3)
})

test('asks the very file a program runs from, also when it is gone by now', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'running-'))
  const file = path.join(dir, 'agent')
  copyFileSync(process.execPath, file)
  const child = spawn(file, ['-e', 'setTimeout(() => 0, 5000)'])
  const node = spawn(process.execPath, ['-e', 'setTimeout(() => 0, 5000)'])
  try {
    await sleep(50)
    rmSync(file)
    const run = vi.fn(async () => 'agent version 1.2.3-beta (abc)')
    const version = createRunningVersion(run)
    expect(await version(child.pid!)).toBe('1.2.3-beta')
    expect(await version(child.pid!)).toBe('1.2.3-beta')
    expect(run.mock.calls).toEqual([[`/proc/${child.pid}/exe`]])
    // what runs in there has a version of its own
    expect(await version(node.pid!)).toBeNull()
    expect(await version(2 ** 22 + 1)).toBeNull()
  } finally {
    child.kill()
    node.kill()
    rmSync(dir, { recursive: true, force: true })
  }
})
