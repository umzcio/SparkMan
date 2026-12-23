import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { createContextWindows } from './context-window.ts'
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
const answering = (answer: () => Promise<{ maxTokens: number }>) => {
  asked.length = 0
  let closed = 0
  const queryFn = (({ options }) => {
    asked.push(options)
    return { getContextUsage: answer, close: () => void closed++ } as unknown as AgentQuery
  }) as QueryFn
  return { windows: createContextWindows({ queryFn, profiles, cwd: '/', executable: () => '/bin/claude' }), closed: () => closed }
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
