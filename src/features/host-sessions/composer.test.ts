import { expect, it } from 'vitest'
import { matchCommands, sendsAsTyped, type MenuCommand } from './composer'

const commands: MenuCommand[] = [
  { name: 'compact', description: 'Clear conversation history but keep a summary', argumentHint: '', skill: false },
  { name: 'clear', description: 'Start with empty context', argumentHint: '', aliases: ['reset'], skill: false },
  { name: 'usage', description: 'What it cost so far', argumentHint: '', aliases: ['cost'], skill: false },
  { name: 'code-review', description: 'Review the current diff', argumentHint: '', skill: true },
]
const asTyped = (q: string) => sendsAsTyped(matchCommands(commands, q), q)

it('lists what begins with it first, then what is about it', () => {
  expect(matchCommands(commands, 'clear').map((c) => c.name)).toEqual(['clear', 'compact'])
  expect(matchCommands(commands, 'co').map((c) => c.name)).toEqual(['compact', 'code-review', 'usage', 'clear'])
  expect(matchCommands(commands, '').length).toBe(4)
})

it('sends a whole command as it was typed, and one the list doesn’t know', () => {
  expect(['clear', 'reset', 'Clear', 'history'].map(asTyped)).toEqual([true, true, true, true])
  expect(['cl', 'co', 'res', ''].map(asTyped)).toEqual([false, false, false, false])
})
