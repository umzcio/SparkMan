// @vitest-environment node
import { expect, it, vi } from 'vitest'
import { sandboxProblem } from './sandbox.ts'

const all = () => true

it('says what keeps the sandbox from working', async () => {
  const attempt = vi.fn(async () => null)
  expect(await sandboxProblem(() => false, { platform: 'linux', attempt })).toBe('bwrap and socat aren’t installed on this host.')
  expect(await sandboxProblem((p) => p === 'bwrap', { platform: 'linux', attempt })).toBe('socat isn’t installed on this host.')
  expect(attempt).not.toHaveBeenCalled()
  expect(await sandboxProblem(all, { platform: 'linux', attempt })).toBeNull()
  expect(await sandboxProblem(all, { platform: 'linux', attempt: async () => 'unshare: Operation not permitted' })).toContain('AppArmor')
  expect(await sandboxProblem(() => false, { platform: 'darwin', attempt })).toBeNull()
})
