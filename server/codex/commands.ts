import type { AgentEvent, SlashCommandInfo } from '../../src/host-sessions/protocol.ts'
import type { SkillMetadata, ThreadGoal } from './types.ts'

/** What Codex has as commands in a terminal, and its app-server as requests of their own. */
export const COMMANDS: SlashCommandInfo[] = [
  { name: 'compact', description: 'Summarize the conversation to make room.', argumentHint: '', builtin: true },
  { name: 'review', description: 'Review the changes that aren’t committed yet, or what you describe.', argumentHint: '[what to review]', builtin: true },
  { name: 'goal', description: 'Work on until a goal is reached. Alone it shows the goal; pause, resume and clear change it.', argumentHint: '<goal> | pause | resume | clear', builtin: true },
]

/** After `/goal`: about the one there is. */
export const GOAL_WORDS = new Set(['', 'pause', 'resume', 'clear'])

export type Builtin = 'compact' | 'review' | 'goal'

/** `/name what follows` */
export function commandIn(text: string): { name: string; args: string } | null {
  const m = /^\/([\w:.-]+)(?:\s+([\s\S]*))?$/.exec(text)
  return m ? { name: m[1], args: (m[2] ?? '').trim() } : null
}

export const isBuiltin = (name: string): name is Builtin => COMMANDS.some((c) => c.name === name)

export const toCommands = (skills: SkillMetadata[]): SlashCommandInfo[] => [
  ...COMMANDS,
  // the same one can be there for the user and for the project
  ...skills.filter((s, i) => !isBuiltin(s.name) && skills.findIndex((o) => o.name === s.name) === i).map((s) => ({ name: s.name, description: s.interface?.shortDescription ?? s.shortDescription ?? s.description, argumentHint: '' })),
]

const quoted = (goal: ThreadGoal) => `“${goal.objective.length > 200 ? `${goal.objective.slice(0, 197)}…` : goal.objective}”`

const STATUS: Record<ThreadGoal['status'], string> = {
  active: 'at work on it',
  paused: 'paused',
  blocked: 'stuck',
  usageLimited: 'waiting, the plan’s limit is reached',
  budgetLimited: 'waiting, its token budget is used up',
  complete: 'reached',
}

export const NO_GOAL = 'No goal is set. Write one after /goal, and Codex works until it is reached.'

export function goalSummary(goal: ThreadGoal): string {
  const minutes = Math.round(goal.timeUsedSeconds / 60)
  const used = [minutes > 0 ? `${minutes} min` : '', goal.tokensUsed > 0 ? `${goal.tokensUsed.toLocaleString('en-US')} tokens` : ''].filter(Boolean).join(', ')
  return `Goal: ${quoted(goal)}, ${STATUS[goal.status]}${used ? ` (${used} so far)` : ''}.`
}

const notice = (text: string, level: 'info' | 'warning' = 'info'): AgentEvent => ({ kind: 'notice', level, source: 'goal', text })

/** What to say about a goal that is told about again and again while Codex works; null when nothing is new. */
export function goalNews(goal: ThreadGoal, before: ThreadGoal | null): AgentEvent | null {
  const same = before?.objective === goal.objective
  if (same && before.status === goal.status) return null
  switch (goal.status) {
    case 'active':
      // SparkMan was restarted while Codex is at it
      if (!before && goal.tokensUsed > 0) return null
      return notice(same ? 'Codex goes on with the goal.' : `Codex works until this is reached: ${quoted(goal)} (/goal pause holds it, /goal clear drops it)`)
    case 'paused':
      return notice('The goal is paused. /goal resume goes on with it.')
    case 'blocked':
      return notice('Codex can’t get any further with the goal. Write what it needs, then /goal resume.', 'warning')
    case 'usageLimited':
      return notice('The goal waits: the plan’s limit is reached. /goal resume goes on with it later.', 'warning')
    case 'budgetLimited':
      return notice('The goal waits: its token budget is used up.', 'warning')
    case 'complete':
      return notice('The goal is reached.')
  }
}
