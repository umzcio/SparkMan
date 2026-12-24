// @vitest-environment node
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk'
import { expect, it } from 'vitest'
import { normalize, type NormalizeContext } from './normalize.ts'

const system = (subtype: string, more: object) => ({ type: 'system', subtype, uuid: 'u', session_id: 's', ...more }) as unknown as SDKMessage
const reader = () => {
  const ctx: NormalizeContext = { messageId: '', lastAssistantUuid: '' }
  return (...messages: SDKMessage[]) => messages.flatMap((m) => normalize(m, ctx))
}
const command = (id: string, more: object = {}) => ({ task_id: id, tool_use_id: `toolu_${id}`, description: 'Build it', task_type: 'local_bash', is_backgrounded: false, ...more })
const done = (id: string) => system('task_notification', { task_id: id, status: 'completed', summary: 'Built' })

it('a command the turn waits for is no task, whoever runs it', () => {
  const read = reader()
  expect(read(system('task_started', command('a')), done('a'))).toEqual([])
  expect(read(system('task_started', command('b', { owned_by_subagent: true })), done('b'))).toEqual([])
})

it('one that goes on in the background is a task, from then on or from its start', () => {
  const read = reader()
  expect(read(system('task_started', command('a')), system('task_updated', { task_id: 'a', patch: { is_backgrounded: true } }), done('a'))).toMatchObject([
    { kind: 'task', taskId: 'a', status: 'running', description: 'Build it', toolUseId: 'toolu_a' },
    { kind: 'task', taskId: 'a', status: 'completed' },
  ])
  expect(read(system('task_started', command('b', { is_backgrounded: true, owned_by_subagent: true })), done('b')).map((e) => e.kind === 'task' && e.status)).toEqual(['running', 'completed'])
  // told about something it has not seen start
  expect(read(system('task_updated', { task_id: 'c', patch: { is_backgrounded: true } }))).toEqual([])
})

it('a subagent says what it does before its first summary', () => {
  const progress = (more: object) => reader()(system('task_progress', { task_id: 'a', description: 'Running ls', ...more }))
  expect(progress({ last_tool_name: 'Bash' })).toMatchObject([{ summary: 'Running ls' }])
  expect(progress({ last_tool_name: 'Bash', summary: 'Listing the logs' })).toMatchObject([{ summary: 'Listing the logs' }])
})

it('summarizing the conversation starts, ends, and says when it failed', () => {
  const read = reader()
  expect(read(system('status', { status: 'compacting' }))).toEqual([{ kind: 'compacting', on: true }])
  expect(read(system('status', { status: 'requesting' }))).toEqual([])
  expect(read(system('status', { status: null, compact_result: 'success' }))).toEqual([{ kind: 'compacting', on: false }])
  expect(read(system('status', { status: null, compact_result: 'failed', compact_error: 'too long' }))).toMatchObject([{ kind: 'compacting', on: false }, { kind: 'notice', text: 'The conversation couldn’t be summarized: too long' }])
})
