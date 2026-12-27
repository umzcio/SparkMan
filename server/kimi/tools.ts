import path from 'node:path'
import type { AgentEvent } from '../../src/host-sessions/protocol.ts'
import type { WireDisplay, WireQuestion } from './types.ts'

export type Card = { name: string; input: Record<string, unknown> }

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v : undefined)
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const STATUS: Record<string, string> = { done: 'completed' }

/** The questions as the card has them: it tells the answers apart by the question. */
export function questionsOf(all: unknown): (WireQuestion & { multiSelect: boolean })[] {
  const seen = new Set<string>()
  return (Array.isArray(all) ? all : []).filter(isObject).map((q, i) => {
    let question = str(q.question) ?? `Question ${i + 1}`
    if (seen.has(question)) question = `${question} (${i + 1})`
    seen.add(question)
    const options = (Array.isArray(q.options) ? q.options : []).filter(isObject).map((o) => ({ label: str(o.label) ?? '', ...(str(o.description) ? { description: str(o.description) } : {}) }))
    return { question, ...(str(q.header) ? { header: str(q.header) } : {}), multiSelect: q.multiSelect === true || q.multi_select === true, options }
  })
}

/** What it asks about before it writes down the call: only what its window shows of it is known then. */
function argsOf(d: WireDisplay | undefined): Record<string, unknown> {
  switch (d?.kind) {
    case 'command':
      return { command: d.command, description: d.description }
    case 'file_io':
    case 'diff':
      return { path: d.path, content: d.content, old_string: d.before, new_string: d.after }
    case 'search':
      return { query: d.query, pattern: d.query }
    case 'url_fetch':
      return { url: d.url }
    case 'agent_call':
      return { description: d.agent_name, prompt: d.prompt, subagent_type: d.agent_name }
    case 'todo_list':
      return { todos: d.items }
    case 'generic':
      return isObject(d.detail) ? d.detail : { description: d.summary }
    default:
      return Object.fromEntries(Object.entries(d ?? {}).filter(([k]) => k !== 'kind'))
  }
}

/** A tool call of Kimi's by the names the cards know. */
export function toCard(tool: string, given: Record<string, unknown> | undefined, display: WireDisplay | undefined, cwd: string): Card {
  const args = given ?? argsOf(display)
  const at = str(args.path)
  const file_path = at && path.resolve(cwd, at)
  switch (tool) {
    case 'Bash':
      return { name: 'Bash', input: { command: str(args.command) ?? '', ...(str(args.description) ? { description: args.description } : {}), ...(args.run_in_background === true ? { run_in_background: true } : {}) } }
    case 'Read': {
      if (!file_path) break
      const from = typeof args.line_offset === 'number' ? args.line_offset : undefined
      return { name: 'Read', input: { file_path, ...(from !== undefined && from > 0 ? { lines: `${from}-${typeof args.n_lines === 'number' ? from + args.n_lines - 1 : ''}` } : {}) } }
    }
    case 'Write':
      if (file_path) return { name: 'Write', input: { file_path, content: args.content } }
      break
    case 'Edit':
      if (file_path) return { name: 'Edit', input: { file_path, old_string: args.old_string, new_string: args.new_string, ...(args.replace_all === true ? { replace_all: true } : {}) } }
      break
    case 'FetchURL':
      return { name: 'WebFetch', input: { url: args.url } }
    case 'WebSearch':
      return { name: 'WebSearch', input: { query: args.query } }
    case 'TodoList':
      // without a list it only looks at the one there is
      if (Array.isArray(args.todos)) return { name: 'TodoWrite', input: { todos: args.todos.filter(isObject).map((t) => ({ content: t.title, status: STATUS[String(t.status)] ?? t.status })) } }
      break
    case 'AskUserQuestion':
      return { name: 'AskUserQuestion', input: { questions: questionsOf(args.questions) } }
    case 'ExitPlanMode': {
      const options = (Array.isArray(display?.options) ? display.options : []).filter(isObject).flatMap((o) => (str(o.label) ? [{ label: o.label, ...(str(o.description) ? { description: o.description } : {}) }] : []))
      return { name: 'ExitPlanMode', input: { plan: str(display?.plan) ?? '', ...(options.length > 0 ? { options } : {}) } }
    }
  }
  return { name: tool, input: args }
}

const MOST = 100_000
const clip = (s: string) => (s.length > MOST ? `${s.slice(0, MOST)}\n… (${s.length - MOST} more characters)` : s)

const textOf = (output: unknown): string =>
  typeof output === 'string'
    ? output
    : Array.isArray(output)
      ? output.filter(isObject).flatMap((p) => (p.type === 'text' ? (str(p.text) ?? '') : [`[${String(p.type).replace('_url', '')}]`])).join('\n')
      : output === undefined || output === null
        ? ''
        : JSON.stringify(output, null, 2)

/** What a tool gave back. */
export const toResult = (toolUseId: string, result: { output?: unknown; isError?: boolean }, denied: boolean): Extract<AgentEvent, { kind: 'tool_result' }> => ({
  kind: 'tool_result',
  toolUseId,
  content: denied ? 'You didn’t allow this.' : clip(textOf(result.output)),
  isError: denied || result.isError === true,
})
