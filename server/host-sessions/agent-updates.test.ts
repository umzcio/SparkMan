// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, test, vi } from 'vitest'
import type { AgentVersions } from '../../src/host-sessions/protocol.ts'
import { AgentPrograms, createUpdaters, later, type Updater } from './agent-updates.ts'

test.each([
  ['2.1.10', '2.1.9', true],
  ['2.1.9', '2.1.10', false],
  ['2.1.9', '2.1.9', false],
  ['2.2', '2.1.9', true],
  ['2.0.0', '2.0.0-beta.1', true],
  ['2.0.0-beta.2', '2.0.0', false],
])('%s is later than %s: %s', (a, b, is) => expect(later(a, b)).toBe(is))

test('finds the latest version where each agent’s own updater looks', async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'updates-'))
  const pages: Record<string, string> = {
    'https://downloads.claude.ai/claude-code-releases/latest': '2.1.5\n',
    'https://downloads.claude.ai/claude-code-releases/stable': '2.1.2\n',
    'https://api.github.com/repos/openai/codex/releases/latest': '{"tag_name":"rust-v0.180.0"}',
    'https://antigravity.google/api/releases.json': '{"latest":{"hub":{"version":"9.9.9"},"cli":{"version":"1.6.7"}}}',
    'https://code.kimi.com/kimi-code/latest': '2.11.1\n',
  }
  const said: Record<string, string> = {
    'omp update --check': 'Current version: 19.8.14\nNew version available: 19.8.16\n',
    'grok update --check --json': 'Checking…\n{"currentVersion":"2.0.25","latestVersion":"2.0.31","updateAvailable":true}\n',
  }
  const u = createUpdaters(async (bin, args) => said[`${bin} ${args.join(' ')}`], async (url) => pages[url], home)
  const all = async () => Object.fromEntries(await Promise.all(Object.entries(u).map(async ([agent, its]) => [agent, await its.latest(agent)])))
  expect(await all()).toEqual({ claude: '2.1.5', codex: '0.180.0', omp: '19.8.16', antigravity: '1.6.7', kimi: '2.11.1', grok: '2.0.31' })
  said['omp update --check'] = 'Current version: 19.8.16\nAlready up to date\n'
  mkdirSync(path.join(home, '.claude'))
  writeFileSync(path.join(home, '.claude', 'settings.json'), '{"autoUpdatesChannel":"stable"}')
  expect(await all()).toMatchObject({ claude: '2.1.2', omp: '19.8.16' })
  rmSync(home, { recursive: true, force: true })
})

function programs(over: Partial<Updater> = {}) {
  const versions: AgentVersions = { claude: '2.1.0', codex: '0.1.0' }
  const claude = { args: ['update'], ...over, latest: vi.fn(async (): Promise<string | null> => '2.2.0') }
  const codex = { args: ['update'], latest: async () => '0.1.0' }
  const run = vi.fn(async () => {
    versions.claude = '2.2.0'
    return 'done'
  })
  const p = new AgentPrograms({ versions: async () => ({ ...versions }), bins: { claude: () => '/bin/claude', codex: () => '/bin/codex' }, updaters: { claude, codex } as never, run, settleMs: 0 })
  return { p, run, claude, versions }
}

test('says what there is, looks it up once an hour, and gets it', async () => {
  const after = vi.fn(async () => undefined)
  const { p, run, claude } = programs({ after })
  expect(await p.list()).toEqual({ claude: { latest: '2.2.0' }, codex: {} })
  await p.list()
  expect(claude.latest).toHaveBeenCalledTimes(1)
  await p.list(true)
  expect(claude.latest).toHaveBeenCalledTimes(2)
  expect(await p.update('claude', false)).toEqual({ ok: true })
  // a second click doesn't start another
  await p.update('claude', false)
  await vi.waitFor(async () => expect(await p.list()).toEqual({ claude: { was: '2.1.0' }, codex: {} }))
  expect(run.mock.calls).toEqual([['/bin/claude', ['update'], expect.any(Number)]])
  expect(after).toHaveBeenCalledTimes(1)
  expect(await p.update('grok', false)).toEqual({ error: expect.any(String) })
})

test('asks before it cuts something off, and says why it didn’t work', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  const { p, run } = programs({ cuts: () => ['Fix the login'] })
  expect(await p.update('claude', false)).toEqual({ busy: ['Fix the login'] })
  expect(run).not.toHaveBeenCalled()
  run.mockResolvedValueOnce('Checking\n\u001b[31mUpdates are managed by your administrator\u001b[0m\n')
  await p.update('claude', true)
  await vi.waitFor(async () => expect((await p.list()).claude).toEqual({ latest: '2.2.0', failed: 'It is still 2.1.0. The last thing it said: Updates are managed by your administrator' }))
  run.mockRejectedValueOnce(new Error('disk full'))
  await p.update('claude', true)
  await vi.waitFor(async () => expect((await p.list()).claude).toEqual({ latest: '2.2.0', failed: 'disk full' }))
})

test('one that can’t be looked up doesn’t keep the others back, and is looked up again', async () => {
  const { p, claude } = programs()
  claude.latest.mockRejectedValueOnce(new Error('no way there'))
  expect(await p.list()).toEqual({ claude: { unknown: 'no way there' }, codex: {} })
  expect((await p.list()).claude).toEqual({ latest: '2.2.0' })
})
