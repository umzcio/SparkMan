import path from 'node:path'
import type { AgentEvent } from '../../src/host-sessions/protocol.ts'
import type { HostTool, OmpBlock, OmpQuestion } from './types.ts'

/** omp's own way to ask has the model write a form in HTML. This one takes plain questions, for the card the other agents use. */
export const ASK_TOOL: HostTool = {
  name: 'ask_user',
  label: 'Ask',
  description:
    'Ask the user one to four questions when you need a decision only they can make. Give each question two to four options; the user can also write an answer of their own. Do not ask for permission with it: that happens by itself.',
  parameters: {
    type: 'object',
    properties: {
      questions: {
        type: 'array',
        minItems: 1,
        maxItems: 4,
        items: {
          type: 'object',
          properties: {
            question: { type: 'string', description: 'The whole question, ending with a question mark.' },
            header: { type: 'string', description: 'One or two words that say what it is about.' },
            multiSelect: { type: 'boolean', description: 'Whether several options can be picked.' },
            options: {
              type: 'array',
              minItems: 2,
              maxItems: 4,
              items: {
                type: 'object',
                properties: { label: { type: 'string', description: 'The option in a few words.' }, description: { type: 'string', description: 'What picking it means.' } },
                required: ['label'],
              },
            },
          },
          required: ['question', 'options'],
        },
      },
    },
    required: ['questions'],
  },
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v : undefined)

/** The questions in a call of ASK_TOOL. Smaller models don't always keep to the form: what can be understood is taken. */
export function questionsIn(args: Record<string, unknown>): OmpQuestion[] {
  let raw: unknown = args.questions ?? (args.question ? [args] : undefined)
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw)
    } catch {
      raw = [{ question: raw }]
    }
  }
  const out: OmpQuestion[] = []
  for (const q of Array.isArray(raw) ? raw : [raw]) {
    const question = str(q) ?? (isObject(q) ? str(q.question) : undefined)
    // an answer is found by its question
    if (!question || out.some((o) => o.question === question)) continue
    const { header, multiSelect, options } = isObject(q) ? q : ({} as Record<string, unknown>)
    const labels = (Array.isArray(options) ? options : []).flatMap((o) => {
      const label = str(o) ?? (isObject(o) ? str(o.label) : undefined)
      const description = isObject(o) ? str(o.description) : undefined
      return label ? [{ label, ...(description ? { description } : {}) }] : []
    })
    out.push({ question, ...(str(header) ? { header: str(header) } : {}), multiSelect: multiSelect === true, options: labels.filter((o, i) => labels.findIndex((x) => x.label === o.label) === i) })
  }
  return out
}

const HEADER = /^@@:(open|find|repn?|before|after)(?:\s+(.*))?$/

/** The script omp's edit tool takes, as one diff per file; null when it is something else. */
export function readEditScript(script: string): { path: string; diff: string }[] | null {
  const files: { path: string; hunks: string[] }[] = []
  let find: string[] = []
  let into: string[] | null = null
  let action = ''
  let to: string[] = []
  const flush = () => {
    if (action) {
      const trim = (lines: string[]) => lines.slice(0, lines.findLastIndex((l) => l !== '') + 1)
      const old = trim(find)
      const now = trim(to)
      const sign = (s: string, lines: string[]) => lines.map((l) => s + l)
      const hunk = action === 'before' ? [...sign('+', now), ...sign(' ', old)] : action === 'after' ? [...sign(' ', old), ...sign('+', now)] : [...sign('-', old), ...sign('+', now)]
      files.at(-1)?.hunks.push(hunk.join('\n'))
    }
    action = ''
    to = []
  }
  for (const line of script.split('\n')) {
    const [, kind, rest] = HEADER.exec(line) ?? []
    if (!kind) {
      into?.push(line.replace(/^\\(?=\\*@@:)/, ''))
      continue
    }
    flush()
    into = null
    if (kind === 'open') {
      if (!rest?.trim()) return null
      files.push({ path: rest.trim(), hunks: [] })
    } else if (kind === 'find') into = find = []
    else {
      action = kind
      into = to = []
    }
  }
  flush()
  const changed = files.filter((f) => f.hunks.length > 0)
  return changed.length > 0 ? changed.map((f) => ({ path: f.path, diff: f.hunks.join('\n ⋯\n') })) : null
}

const NAMES: Record<string, string> = { bash: 'Bash', read: 'Read', write: 'Write', edit: 'Edit', grep: 'Grep', glob: 'Glob', task: 'Agent', todo: 'TodoWrite' }

/** SparkMan's own lookups, as omp calls them and as the cards of all agents do. */
export const LOOKUP = 'sparkman_'
const lookupOf = (tool: string) => (tool.startsWith(LOOKUP) ? `mcp__sparkman__${tool.slice(LOOKUP.length)}` : null)

/** A tool call of omp by the names the cards know. `i`: what the call is for, in the words of the model. */
export function toCard(tool: string, args: Record<string, unknown>, cwd: string): { name: string; input: Record<string, unknown> } {
  const { i, ...rest } = args
  const name = lookupOf(tool) ?? NAMES[tool] ?? tool.charAt(0).toUpperCase() + tool.slice(1)
  const why = str(i) ? { description: str(i) } : {}
  /** as the page can open it; addresses such as agent://1 stay as they are */
  const full = (p: string) => (/^(?:[a-z]+:\/\/|~)/i.test(p) ? p : path.resolve(cwd, p))
  const at = str(rest.path)
  switch (tool) {
    case 'bash':
      return { name, input: { ...rest, ...why } }
    case 'read': {
      if (!at) break
      if (/^https?:/i.test(at)) return { name: 'WebFetch', input: { url: at } }
      // `file.ts:10-40`: only those lines
      const [, file, lines] = /^(.*?[^:]):(\d[\d,+-]*)$/.exec(at) ?? [undefined, at, undefined]
      return { name, input: { file_path: full(file), ...(lines ? { lines } : {}) } }
    }
    case 'write':
      if (at) return { name, input: { file_path: full(at), content: rest.content } }
      break
    case 'edit': {
      const changes = typeof rest.input === 'string' ? readEditScript(rest.input) : null
      if (changes) return { name: 'ApplyPatch', input: { changes: changes.map((c) => ({ ...c, path: full(c.path) })) } }
      if (at && Array.isArray(rest.edits)) {
        const edits = rest.edits.filter(isObject).map((e) => ({ old_string: e.old_text ?? e.oldText, new_string: e.new_text ?? e.newText }))
        return { name: 'MultiEdit', input: { file_path: full(at), edits } }
      }
      break
    }
    case 'glob':
      if (at) return { name, input: { pattern: at } }
      break
    case 'eval':
      return { name, input: { ...(str(rest.title) ?? str(i) ? { description: str(rest.title) ?? str(i) } : {}), command: rest.code, language: rest.language } }
    case 'task': {
      const tasks = (Array.isArray(rest.tasks) ? rest.tasks : []).filter(isObject)
      return { name, input: { description: tasks.map((t) => str(t.name) ?? str(t.task)?.split('\n')[0] ?? 'a helper').join(', ') || 'a helper', prompt: tasks.map((t) => str(t.task)).filter(Boolean).join('\n\n') } }
    }
  }
  return { name, input: { ...rest, ...why } }
}

const TODO: Record<string, string> = { in_progress: 'in_progress', completed: 'completed', done: 'completed' }

/** The to-do list as it is after a call of omp's todo tool. */
export function todosIn(details: unknown): Record<string, unknown> | null {
  if (!isObject(details) || !Array.isArray(details.phases)) return null
  const tasks = details.phases.filter(isObject).flatMap((p) => (Array.isArray(p.tasks) ? p.tasks.filter(isObject) : []))
  const todos = tasks.filter((t) => t.status !== 'abandoned').map((t) => ({ content: String(t.content), status: TODO[String(t.status)] ?? 'pending' }))
  return todos.length > 0 ? { todos } : null
}

const MOST = 100_000
const clip = (s: string) => (s.length > MOST ? `${s.slice(0, MOST)}\n… (${s.length - MOST} more characters)` : s)

export const textOf = (content: OmpBlock[] | string | undefined): string =>
  typeof content === 'string' ? content : (content ?? []).flatMap((b) => (b.type === 'text' ? b.text : [])).join('\n')

export const toResult = (toolUseId: string, content: OmpBlock[] | string | undefined, isError: boolean, pictures: string[]): Extract<AgentEvent, { kind: 'tool_result' }> => ({
  kind: 'tool_result', toolUseId, content: clip(textOf(content)), isError, ...(pictures.length > 0 ? { pictures } : {}),
})
