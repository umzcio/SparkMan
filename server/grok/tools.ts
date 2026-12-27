import path from 'node:path'
import type { AgentEvent } from '../../src/host-sessions/protocol.ts'
import type { RecordCall } from './record.ts'
import type { AcpCall, GrokQuestion } from './types.ts'

export type Card = { name: string; input: Record<string, unknown> }

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v : undefined)
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** `search_tool` → "Search tool", `EditNotebook` → "Edit notebook" */
const words = (tool: string) => {
  const s = tool.replaceAll('_', ' ').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().trim()
  return s.charAt(0).toUpperCase() + s.slice(1)
}

/** What it asks and plans gets a card of its own. */
export const QUESTIONS = new Set(['ask_user_question', 'AskQuestion'])
export const PLANS = new Set(['CreatePlan', 'create_plan', 'exit_plan_mode'])
export const HELPERS = new Set(['spawn_subagent', 'Task'])

/** The questions as the card has them: it tells the answers apart by the question. */
export function questionsOf(all: unknown): { question: string; multiSelect: boolean; options: { label: string; description?: string }[] }[] {
  const seen = new Set<string>()
  return (Array.isArray(all) ? all : []).filter(isObject).map((q, i) => {
    let question = str(q.question) ?? str(q.prompt) ?? `Question ${i + 1}`
    if (seen.has(question)) question = `${question} (${i + 1})`
    seen.add(question)
    const options = (Array.isArray(q.options) ? q.options : []).filter(isObject).map((o) => ({ label: str(o.label) ?? '', ...(str(o.description) ? { description: str(o.description) } : {}) }))
    return { question, multiSelect: q.multiSelect === true || q.allow_multiple === true, options }
  })
}

/** What was answered, by the questions as Grok asked them. */
export function answersFor(asked: GrokQuestion[], picked: { options: number[]; words?: string }[]): Record<string, string | string[]> {
  const answers: Record<string, string | string[]> = {}
  asked.forEach((q, i) => {
    const { options, words: own } = picked[i]
    const all = [...options.map((n) => q.options?.[n]?.label ?? ''), ...(own ? [own] : [])]
    if (all.length > 0) answers[q.question ?? ''] = q.multiSelect ? all : all.join(', ')
  })
  return answers
}

/** The plan without the list its file begins with. */
export const planOf = (text: string): string => text.replace(/^---\n[^]*?\n---\n\s*/, '').trim()

/** A tool call of Grok's by the names the cards know: it has one name for a tool in its record, and another in what it says. */
export function toCard(tool: string, args: Record<string, unknown>, cwd: string): Card {
  const at = str(args.file_path) ?? str(args.path) ?? str(args.target_file)
  const file_path = at && path.resolve(cwd, at)
  switch (tool) {
    case 'run_terminal_command':
    case 'Shell':
      return { name: 'Bash', input: { command: str(args.command) ?? '', ...(str(args.description) ? { description: args.description } : {}), ...(args.is_background === true || args.block_until_ms === 0 ? { run_in_background: true } : {}) } }
    case 'read_file':
    case 'Read': {
      if (!file_path) break
      const { offset, limit } = args
      return { name: 'Read', input: { file_path, ...(typeof offset === 'number' && offset > 0 ? { lines: `${offset}-${typeof limit === 'number' ? offset + limit - 1 : ''}` } : {}) } }
    }
    case 'write':
    case 'Write':
      if (file_path) return { name: 'Write', input: { file_path, content: args.content ?? args.contents } }
      break
    case 'search_replace':
    case 'StrReplace':
      if (file_path && args.old_string !== undefined) return { name: 'Edit', input: { file_path, old_string: args.old_string, new_string: args.new_string, ...(args.replace_all === true ? { replace_all: true } : {}) } }
      if (file_path) return { name: 'Edit notebook', input: { file_path } }
      break
    case 'EditNotebook':
      return { name: 'Edit notebook', input: { file_path: str(args.target_notebook) } }
    case 'glob':
    case 'Glob':
      return { name: 'Glob', input: { pattern: args.glob_pattern ?? args.target_directory, ...(args.glob_pattern !== undefined && str(args.target_directory) ? { path: args.target_directory } : {}) } }
    case 'grep':
    case 'Grep':
      return { name: 'Grep', input: { pattern: args.pattern, ...(str(args.path) ? { path: args.path } : {}) } }
    case 'web_search':
    case 'WebSearch':
      return { name: 'WebSearch', input: { query: args.query ?? args.search_term } }
    case 'web_fetch':
    case 'WebFetch':
      return { name: 'WebFetch', input: { url: args.url } }
    case 'todo_write':
    case 'TodoWrite':
      if (Array.isArray(args.todos)) return { name: 'TodoWrite', input: { todos: args.todos.filter(isObject).map(({ content, status }) => ({ content, status })) } }
      break
    case 'use_tool':
      // as Claude Code names them
      if (str(args.tool_name)?.includes('__')) return { name: `mcp__${str(args.tool_name)}`, input: isObject(args.tool_input) ? args.tool_input : {} }
      break
    case 'CallMcpTool':
      if (str(args.server) && str(args.toolName)) return { name: `mcp__${str(args.server)}__${str(args.toolName)}`, input: isObject(args.arguments) ? args.arguments : {} }
      break
    case 'spawn_subagent':
    case 'Task':
      return { name: 'Agent', input: { description: str(args.description) ?? 'a helper', prompt: args.prompt, ...(str(args.subagent_type) ? { subagent_type: args.subagent_type } : {}), ...(args.run_in_background === true ? { run_in_background: true } : {}) } }
    case 'AskQuestion':
      return { name: 'AskUserQuestion', input: { questions: questionsOf(args.questions) } }
    case 'CreatePlan':
      return { name: 'ExitPlanMode', input: { plan: planOf(str(args.plan) ?? '') } }
    case 'get_command_or_subagent_output':
    case 'Await':
      return { name: 'Wait', input: {} }
  }
  return { name: words(tool), input: Object.fromEntries(Object.entries(args).filter(([k]) => k !== 'variant')) }
}

/** Its own name for the tool of a call; what it says first about one that has none is that name. */
export const nameOf = (call: AcpCall): string | undefined => call._meta?.['x.ai/tool']?.name ?? (call.title && /^\w+$/.test(call.title) ? call.title : undefined)

const MOST = 100_000
const clip = (s: string) => (s.length > MOST ? `${s.slice(0, MOST)}\n… (${s.length - MOST} more characters)` : s)
const GOES_ON = 'It goes on in the background.'
const DENIED = 'You didn’t allow this.'
type Result = Extract<AgentEvent, { kind: 'tool_result' }>

/** What a subagent said, without what is for Grok. */
const answerIn = (text: string) => /<response>\n?([^]*?)\n?<\/response>/.exec(text)?.[1] ?? text.replace(/\n*<subagent_meta>[^]*$/, '')
const saidIn = (call: AcpCall) => (call.content ?? []).flatMap((c) => (c.type === 'content' && c.content.type === 'text' ? (c.content.text ?? '') : [])).join('\n')

/** What a tool gave back, by the kind of thing it is. */
function outputOf(call: AcpCall): string {
  const out = call.rawOutput
  if (!isObject(out)) return saidIn(call)
  const inner = (key: string, field: string) => (isObject(out[key]) ? str(out[key][field]) : undefined)
  switch (out.type) {
    case 'Bash':
      return str(out.output_for_prompt) ?? ''
    case 'ReadFile':
      return inner('FileContent', 'raw_output') ?? inner('FileContent', 'content') ?? saidIn(call)
    case 'ListDir':
      return inner('Content', 'content') ?? saidIn(call)
    case 'GrepSearch': {
      const files = Array.isArray(out.file_matches) ? out.file_matches.filter(isObject) : []
      return files.flatMap((f) => (Array.isArray(f.matches) ? f.matches.filter(isObject).map((m) => `${String(f.path)}:${String(m.line_number)}: ${String(m.content)}`) : [])).join('\n') || saidIn(call)
    }
    case 'SearchReplace':
      return inner('EditsApplied', 'tool_output_for_prompt') ?? saidIn(call)
    case 'MCP':
      return isObject(out.output) ? Object.values(out.output).map((v) => (typeof v === 'string' ? v : JSON.stringify(v, null, 2))).join('\n') : saidIn(call)
    case 'Text':
      return str(out.text) ?? ''
    case 'SubagentCompleted':
      return str(out.output) ?? ''
    case 'Todo':
      return inner('TodosUpdated', 'summary_for_prompt') ?? ''
    default:
      return saidIn(call) || (str(out.content) ?? '')
  }
}

export function toResult(call: AcpCall, denied: boolean): Result {
  const exit = isObject(call.rawOutput) && call.rawOutput.type === 'Bash' && typeof call.rawOutput.exit_code === 'number' ? call.rawOutput.exit_code : 0
  const text = answerIn(outputOf(call))
  const content = denied ? DENIED : goesOn(text) ? GOES_ON : exit === 0 ? text : `${text.trimEnd()}\nExit code ${exit}`.trim()
  return { kind: 'tool_result', toolUseId: call.toolCallId, content: clip(content), isError: denied || call.status === 'failed' || exit !== 0 }
}

/** Whether what it gave back says that it goes on in the background. */
export const goesOn = (text: string): boolean => text === GOES_ON || /^(?:Subagent (?:started in|is running in the) background\b|User moved command [^]* to (?:the )?background\b|Command (?:is |was )?(?:running|moved|started) (?:in|to) (?:the )?background\b|Background task \S+ started\b)/.test(text)

/** The same, from its record. */
export function resultOf(call: RecordCall, { text, failed }: { text: string; failed: boolean }): Result {
  const denied = /^(?:Rejected|Error): .*\b(?:user (?:rejected|denied|declined)|denied by (?:the )?user)\b/i.test(text)
  const [, exit, output] = (call.name === 'Shell' && /^exit: (-?\d+)\n?([^]*)$/.exec(text)) || []
  const content = denied ? DENIED : goesOn(text) ? GOES_ON : exit === undefined ? (HELPERS.has(call.name) ? answerIn(text) : text) : exit === '0' ? output : `${output.trimEnd()}\nExit code ${exit}`.trim()
  return { kind: 'tool_result', toolUseId: call.id, content: clip(content), isError: denied || failed || /^Rejected: /.test(text) || (exit !== undefined && exit !== '0') }
}
