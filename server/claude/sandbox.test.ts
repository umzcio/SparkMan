// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { checkSandbox, pickedBwrap } from './sandbox.ts'

const dir = mkdtempSync(path.join(tmpdir(), 'sandbox-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))
const file = (name: string, text: string) => {
  writeFileSync(path.join(dir, name), text)
  return path.join(dir, name)
}

describe('checkSandbox', () => {
  const fine = async () => null
  const all = (p: string) => p

  it('says what keeps the sandbox from working', async () => {
    const attempt = vi.fn(fine)
    const linux = { platform: 'linux', picked: null, attempt }
    expect((await checkSandbox(() => null, linux)).off).toBe('bwrap and socat aren’t installed on this host.')
    expect((await checkSandbox((p) => (p === 'bwrap' ? p : null), linux)).off).toBe('socat isn’t installed on this host.')
    expect((await checkSandbox((p) => (p === 'socat' ? p : null), { ...linux, picked: '/opt/bwrap' })).off).toContain('/opt/bwrap')
    expect(attempt).not.toHaveBeenCalled()
    expect(await checkSandbox(all, linux)).toEqual({})
    expect((await checkSandbox(all, { ...linux, attempt: async () => 'unshare: Operation not permitted' })).off).toContain('AppArmor')
    expect(await checkSandbox(() => null, { ...linux, platform: 'darwin' })).toEqual({})
  })

  it('tries the bwrap Claude Code starts, with the rights it gives it', async () => {
    const attempt = vi.fn<(command: string, args: string[]) => Promise<null>>(fine)
    await checkSandbox(all, { platform: 'linux', root: true, picked: '/opt/bwrap', attempt })
    await checkSandbox(all, { platform: 'linux', root: false, picked: null, attempt })
    const [[first, asRoot], [second, asUser]] = attempt.mock.calls
    expect(first).toBe('/opt/bwrap')
    expect(asRoot.join(' ')).toContain('--cap-drop ALL --cap-add CAP_SETFCAP')
    expect(second).toBe('bwrap')
    expect(asUser).not.toContain('--cap-add')
  })

  it('notices when a copy of bwrap is no longer the installed one', async () => {
    const copy = file('copy', 'one')
    const system = file('system', 'one')
    const find = (p: string) => (p === 'bwrap' ? system : p)
    expect(await checkSandbox(find, { platform: 'linux', picked: copy, attempt: fine })).toEqual({})
    file('system', 'two')
    expect(await checkSandbox(find, { platform: 'linux', picked: copy, attempt: fine })).toEqual({ note: expect.stringContaining('copy it again') })
    expect(await checkSandbox((p) => (p === 'bwrap' ? null : p), { platform: 'linux', picked: copy, attempt: fine })).toEqual({})
  })
})

it('reads the bwrap an administrator picked', () => {
  expect(pickedBwrap(file('managed.json', '{"sandbox":{"bwrapPath":"/opt/bwrap"}}'))).toBe('/opt/bwrap')
  expect(pickedBwrap(file('other.json', '{"sandbox":{}}'))).toBeNull()
  expect(pickedBwrap(file('broken.json', '{'))).toBeNull()
  expect(pickedBwrap(path.join(dir, 'none.json'))).toBeNull()
})
