import path from 'node:path'
import type { AgentEvent } from '../../src/host-sessions/protocol.ts'
import type { Picked } from './window.ts'
import type { AcpCall, AcpField, AcpForm } from './types.ts'

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v : undefined)
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** `search_web` → "Search web" */
const words = (tool: string) => {
  const s = tool.replaceAll('_', ' ').trim()
  return s.charAt(0).toUpperCase() + s.slice(1)
}

/** A tool call of Antigravity by the names the cards know. */
export function toCard(call: AcpCall, cwd: string): { name: string; input: Record<string, unknown> } {
  const tool = call.name ?? call.kind ?? 'tool'
  const args = call.rawInput ?? {}
  const at = str(args.Path)
  const file_path = at && path.resolve(cwd, at)
  switch (tool) {
    case 'run_command':
      return { name: 'Bash', input: { command: str(args.CommandLine) ?? call.title ?? '', ...(str(args.toolSummary) ? { description: str(args.toolSummary) } : {}) } }
    case 'read_file': {
      if (!file_path) break
      const [from, to] = [args.StartLine, args.EndLine]
      return { name: 'Read', input: { file_path, ...(typeof from === 'number' ? { lines: `${from}-${typeof to === 'number' ? to : ''}` } : {}) } }
    }
    case 'write_file':
      if (file_path) return { name: 'Write', input: { file_path, content: args.Content } }
      break
    case 'edit_file': {
      if (!file_path) break
      const edits = (Array.isArray(args.Edits) && args.Edits.length > 0 ? args.Edits.filter(isObject) : [args]).map((e) => ({ old_string: e.Target, new_string: e.Replacement }))
      return edits.length === 1 ? { name: 'Edit', input: { file_path, ...edits[0] } } : { name: 'MultiEdit', input: { file_path, edits } }
    }
    case 'search_web':
      return { name: 'WebSearch', input: { query: args.query } }
    case 'call_mcp_tool':
      // as Claude Code names them
      if (str(args.ServerName) && str(args.ToolName)) return { name: `mcp__${str(args.ServerName)}__${str(args.ToolName)}`, input: isObject(args.Arguments) ? args.Arguments : {} }
      break
    case 'invoke_subagent':
      return { name: 'Agent', input: { description: str(args.Role) ?? 'a helper', prompt: args.Prompt } }
  }
  return { name: words(tool), input: args }
}

const MOST = 100_000
const clip = (s: string) => (s.length > MOST ? `${s.slice(0, MOST)}\n… (${s.length - MOST} more characters)` : s)

/** What a tool gave back. A command's output comes with a line about how it ended, which only matters when it failed. */
export function toResult(call: AcpCall, denied: boolean): Extract<AgentEvent, { kind: 'tool_result' }> {
  const said = (call.content ?? []).flatMap((c) => (c.type === 'content' && c.content.type === 'text' ? (c.content.text ?? '') : [])).join('\n').replaceAll('\r\n', '\n')
  const exit = isObject(call.rawOutput) && typeof call.rawOutput.exit_code === 'number' ? call.rawOutput.exit_code : 0
  const [, output] = /^(?:Duration: [^\n]*\n)?Command exited with code -?\d+\.\n\nCommand output:\n([\s\S]*)$/.exec(said) ?? []
  const content = denied ? 'You didn’t allow this.' : output === undefined ? said : exit === 0 ? output : `${output.trimEnd()}\nExit code ${exit}`.trim()
  return { kind: 'tool_result', toolUseId: call.toolCallId, content: clip(content), isError: denied || call.status === 'failed' || exit !== 0 }
}

export interface FormQuestion {
  field: string
  question: string
  multiSelect: boolean
  options: { label: string; description?: string }[]
}

const choicesOf = (f: AcpField) => (f.type === 'array' ? f.items?.anyOf : f.oneOf) ?? []

/** The questions in a form; none when there is anything in it the card has no place for. */
export function questionsIn(form: AcpForm): FormQuestion[] {
  const fields = Object.entries(form.requestedSchema?.properties ?? {})
  const other = (id: string) => id.endsWith('_other') && fields.some(([k]) => `${k}_other` === id)
  const asked = fields.filter(([id]) => !other(id))
  if (asked.some(([, f]) => choicesOf(f).length === 0 && f.type !== 'string')) return []
  const seen = new Set<string>()
  return asked.map(([field, f]) => {
    let question = f.title ?? f.description ?? form.message ?? field
    // the answers are told apart by the question
    if (seen.has(question)) question = `${question} (${field})`
    seen.add(question)
    return { field, question, multiSelect: f.type === 'array', options: choicesOf(f).map((o) => ({ label: o.title ?? o.const, ...(o.description ? { description: o.description } : {}) })) }
  })
}

/** What was picked on the card, as the form wants it: the choices by their key, and what somebody wrote beside them. */
export function fillIn(form: AcpForm, questions: FormQuestion[], answers: Record<string, unknown>): Record<string, unknown> {
  const fields = form.requestedSchema?.properties ?? {}
  const content: Record<string, unknown> = {}
  for (const q of questions) {
    let left = str(answers[q.question])?.trim()
    if (!left) continue
    const picked: string[] = []
    // "apple, plum, and something of one's own": the choices stand in front, joined with commas, and can have some in them
    const choices = choicesOf(fields[q.field])
    for (let more = true; more && left; ) {
      const rest: string = left
      const hit = choices.filter((o) => !picked.includes(o.const) && (rest === (o.title ?? o.const) || (q.multiSelect && rest.startsWith(`${o.title ?? o.const}, `)))).sort((a, b) => (b.title ?? b.const).length - (a.title ?? a.const).length)[0]
      more = hit !== undefined
      if (!hit) break
      picked.push(hit.const)
      left = rest.slice((hit.title ?? hit.const).length).replace(/^, /, '')
    }
    if (picked.length > 0) content[q.field] = q.multiSelect ? picked : picked[0]
    if (left) content[`${q.field}_other` in fields ? `${q.field}_other` : q.field] = left
  }
  return content
}

export interface ListedQuestion {
  question: string
  multiSelect: boolean
  options: { label: string }[]
}

/** The questions in a call of its own tool for them, as its record has them. */
export function listOf(call: AcpCall): ListedQuestion[] {
  const all = call.rawInput?.questions
  if (!Array.isArray(all)) return []
  const seen = new Set<string>()
  return all.filter(isObject).map((q, i) => {
    let question = str(q.question) ?? `Question ${i + 1}`
    // the answers are told apart by the question
    if (seen.has(question)) question = `${question} (${i + 1})`
    seen.add(question)
    return { question, multiSelect: q.is_multi_select === true, options: (Array.isArray(q.options) ? q.options : []).map((o) => ({ label: String(o) })) }
  })
}

/** What was picked on the card, by the place of each option, with what somebody wrote beside them. */
export const picks = (questions: ListedQuestion[], answers: Record<string, unknown>): Picked[] =>
  questions.map((q) => {
    let left = str(answers[q.question])?.trim() ?? ''
    const options: number[] = []
    // the choices stand in front, joined with commas, and can have some in them
    for (;;) {
      const rest = left
      const hit = q.options
        .map(({ label }, n) => ({ label, n }))
        .filter((o) => !options.includes(o.n) && (rest === o.label || (q.multiSelect && rest.startsWith(`${o.label}, `))))
        .sort((a, b) => b.label.length - a.label.length)[0]
      if (!rest || !hit) return { options, ...(rest ? { words: rest } : {}) }
      options.push(hit.n)
      left = rest.slice(hit.label.length).replace(/^, /, '')
    }
  })
