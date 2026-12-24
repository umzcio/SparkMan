import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { createModelFacts } from './models.ts'
import { createFakeProfiles, type ClaudeProfiles } from './profiles.ts'
import type { AgentQuery, QueryFn } from './types.ts'

let home: string
let profiles: ClaudeProfiles
beforeEach(() => {
  home = mkdtempSync(path.join(os.tmpdir(), 'window-'))
  profiles = createFakeProfiles(home)
})
afterEach(() => rmSync(home, { recursive: true, force: true }))

const asked: Parameters<QueryFn>[0]['options'][] = []
const answering = (answer: () => Promise<{ maxTokens: number }>, models: () => Promise<unknown> = async () => ({ models: [] })) => {
  asked.length = 0
  let closed = 0
  const queryFn = (({ options }) => {
    asked.push(options)
    return { getContextUsage: answer, initializationResult: models, close: () => void closed++ } as unknown as AgentQuery
  }) as QueryFn
  const facts = createModelFacts({ queryFn, profiles, cwd: '/', executable: () => '/bin/claude' })
  return { windows: facts.window, list: facts.list, commands: facts.commands, closed: () => closed }
}

it('asks Claude Code once per model and login, and starts nothing that stays', async () => {
  const { windows, closed } = answering(async () => ({ maxTokens: 1_000_000 }))
  expect(await Promise.all([windows('claude-opus-5-6', 'claude'), windows('claude-opus-5-6', 'claude')])).toEqual([1_000_000, 1_000_000])
  await windows('claude-opus-5-6', 'claude-work')
  expect(asked).toHaveLength(2)
  expect(asked[0]).toMatchObject({ model: 'claude-opus-5-6', settingSources: [], persistSession: false, pathToClaudeCodeExecutable: '/bin/claude' })
  expect(closed()).toBe(2)
})

it('doesn’t know when Claude Code can’t say, and asks again later', async () => {
  let works = false
  const { windows } = answering(async () => {
    if (!works) throw new Error('not signed in')
    return { maxTokens: 200_000 }
  })
  expect(await windows('claude-haiku', 'claude')).toBe(null)
  works = true
  expect(await windows('claude-haiku', 'claude')).toBe(200_000)
  expect(await windows('claude-haiku', 'nobody')).toBe(null)
})

it('lists the models of a login, and asks again when there was no answer', async () => {
  let works = false
  const { list, closed } = answering(
    async () => ({ maxTokens: 0 }),
    async () => {
      if (!works) throw new Error('not signed in')
      return { models: [{ value: 'opus', displayName: 'Opus 5.6', description: 'For complex work', resolvedModel: 'claude-opus-5-6', supportedEffortLevels: ['low', 'high'] }, { value: 'claude-haiku-4-5', displayName: 'Haiku 4.5', description: 'Fastest' }] }
    },
  )
  expect(await list('claude')).toEqual([])
  works = true
  expect(await list('claude')).toEqual([
    { value: 'opus', displayName: 'Opus 5.6', description: 'For complex work', resolved: 'claude-opus-5-6', supportedEffortLevels: ['low', 'high'] },
    { value: 'claude-haiku-4-5', displayName: 'Haiku 4.5', description: 'Fastest' },
  ])
  await list('claude')
  expect(asked).toHaveLength(2)
  expect(asked[1]).not.toHaveProperty('model')
  expect(closed()).toBe(2)
})

it('lists what can be typed after a slash in a folder, without running or connecting anything of it', async () => {
  const command = (name: string, more: object = {}) => ({ name, description: `About ${name}`, argumentHint: '', ...more })
  const { commands } = answering(
    async () => ({ maxTokens: 0 }),
    async () => ({ models: [], commands: [command('house-style'), command('compact', { builtin: true }), command('model', { builtin: true }), command('__internal', { builtin: true }), command('agents', { builtin: true, description: '(removed) Ask Claude instead' }), command('status', { builtin: true })] }),
  )
  const names = (await commands('claude', '/srv/docs')).map((c) => c.name)
  expect(names.slice(0, 3)).toEqual(['house-style', 'compact', 'status'])
  // what only a terminal has comes last, and nothing twice
  expect(names).toContain('plan')
  expect(names.filter((n) => n === 'status')).toHaveLength(1)
  expect(asked[0]).toMatchObject({ cwd: '/srv/docs', settingSources: ['user', 'project', 'local'], settings: { disableAllHooks: true }, strictMcpConfig: true, persistSession: false })
  await commands('claude', '/srv/docs')
  expect(asked).toHaveLength(1)
  await commands('claude', '/srv/evals')
  expect(asked).toHaveLength(2)
})
