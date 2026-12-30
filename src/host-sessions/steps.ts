import type { TranscriptItem } from './reduce-events'

export type ToolItem = Extract<TranscriptItem, { type: 'tool' }>
export type Step = ToolItem | Extract<TranscriptItem, { type: 'thinking' }>

/** One thing in a chat: something said, or what the agent did in between. */
export type Block =
  | { type: 'item'; key: string; at: number; item: TranscriptItem }
  /** `open`: those that are still at work, or wait for an answer */
  | { type: 'steps'; key: string; at: number; steps: Step[]; open: ReadonlySet<string> }

/** Questions to the reader: shown by the card that asks, or else by themselves, never among the steps around them. */
const ASKS = new Set(['AskUserQuestion', 'ExitPlanMode'])

const isTodos = (i: TranscriptItem): boolean => i.type === 'tool' && i.name === 'TodoWrite' && Array.isArray(i.input.todos)

/** Puts the steps between two things said together. `at` is the place of the first one in `items`. */
export function toBlocks(items: TranscriptItem[], opts: { showThinking: boolean }): Block[] {
  const asked = new Set(items.flatMap((i) => (i.type === 'permission' ? [i.toolUseId] : [])))
  // one that waits for permission hasn't begun: its card says what it is
  const waits = new Set(items.flatMap((i) => (i.type === 'permission' && !i.resolution ? [i.toolUseId] : [])))
  // an agent only goes on once all of its tools are done: one without a result before that never will be
  const past = items.findLastIndex((i) => i.type === 'assistant' || i.type === 'thinking' || i.type === 'turn' || i.type === 'error')
  const out: Block[] = []
  items.forEach((item, at) => {
    if (item.type === 'thinking' && !opts.showThinking) return
    if (item.type === 'tool' && (waits.has(item.toolUseId) || (ASKS.has(item.name) && asked.has(item.toolUseId)))) return
    if ((item.type !== 'tool' && item.type !== 'thinking') || isTodos(item)) {
      out.push({ type: 'item', key: item.key, at, item })
      return
    }
    let block = out.at(-1)
    const apart = (i: TranscriptItem) => i.type === 'tool' && ASKS.has(i.name)
    if (block?.type !== 'steps' || apart(item) || apart(block.steps[0])) out.push((block = { type: 'steps', key: item.key, at, steps: [], open: new Set() }))
    block.steps.push(item)
    if (item.type === 'tool' && !item.result && at > past) (block.open as Set<string>).add(item.key)
  })
  return out
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v : undefined)
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
export const baseName = (p: string): string => p.replace(/\/+$/, '').replace(/^.*\//, '') || p

type Kind = 'edit' | 'command' | 'read' | 'find' | 'search' | 'page' | 'agent' | 'message' | 'fleet' | 'other'

/** SparkMan's own tools, as Claude names them: in a session here, and in a terminal. */
const OWN = /^mcp__sparkman(?:-fleet)?__/
export const isOwn = (name: string) => OWN.test(name)
const own = (tool: string) => `mcp__sparkman__${tool}`
/** one name for both */
const plainName = (name: string) => name.replace(OWN, own(''))

const KINDS: Record<string, Kind> = {
  Edit: 'edit', MultiEdit: 'edit', Write: 'edit', NotebookEdit: 'edit', ApplyPatch: 'edit',
  Bash: 'command', Shell: 'command', Monitor: 'command',
  Read: 'read',
  Grep: 'find', Glob: 'find',
  WebSearch: 'search', WebFetch: 'page',
  Agent: 'agent', Task: 'agent',
  SendMessage: 'message',
  [own('sparks')]: 'fleet', [own('models')]: 'fleet', [own('jobs')]: 'fleet', [own('temperatures')]: 'fleet', [own('logs')]: 'fleet',
}

/** The files a step is about. */
function filesOf({ input }: ToolItem): string[] {
  const one = str(input.file_path) ?? str(input.notebook_path)
  return one ? [one] : list(input.changes).flatMap((c) => str((c as { path?: unknown }).path) ?? [])
}

const DID: Record<Kind, (n: number) => string> = {
  edit: (n) => `edited ${count(n, 'file')}`,
  command: (n) => `ran ${count(n, 'command')}`,
  read: (n) => `read ${count(n, 'file')}`,
  find: (n) => (n === 1 ? 'searched the files' : `searched the files ${n} times`),
  search: (n) => (n === 1 ? 'searched the web' : `searched the web ${n} times`),
  page: (n) => `read ${count(n, 'web page')}`,
  agent: (n) => `started ${count(n, 'subagent')}`,
  message: (n) => `sent ${count(n, 'message')}`,
  fleet: (n) => (n === 1 ? 'looked in SparkMan' : `looked in SparkMan ${n} times`),
  other: (n) => `used ${count(n, 'other tool')}`,
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

/** "Edited 9 files, ran 4 commands": what several steps come to. */
export function sumUp(steps: Step[]): string {
  const tools = steps.filter((s) => s.type === 'tool')
  if (tools.length === 0) return 'Thought about it'
  const parts = (Object.keys(DID) as Kind[]).flatMap((kind) => {
    const its = tools.filter((t) => (KINDS[plainName(t.name)] ?? 'other') === kind)
    if (its.length === 0) return []
    if (kind === 'other' && its.length === tools.length) return [`used ${count(its.length, 'tool')}`]
    const files = kind === 'edit' || kind === 'read' ? new Set(its.flatMap(filesOf)).size : 0
    return [DID[kind](files || its.length)]
  })
  return capital(parts.join(', '))
}

/** How long the steps ran, in ms, with what ran at the same time counted once; undefined when that isn't known. */
export function timeOf(steps: Step[]): number | undefined {
  const spans = steps.flatMap((s) => (s.type === 'tool' && s.at && s.endedAt && s.endedAt >= s.at ? [[s.at, s.endedAt] as const] : [])).sort((a, b) => a[0] - b[0])
  if (spans.length === 0) return undefined
  let [sum, until] = [0, 0]
  for (const [from, to] of spans) {
    sum += Math.max(0, to - Math.max(from, until))
    until = Math.max(until, to)
  }
  return sum
}

/** "0.3s", "24s", "1m 14s", "2h 5m"; nothing for what took no time. */
export function shortTime(ms: number | undefined): string {
  if (ms === undefined || ms < 50) return ''
  if (ms < 950) return `${(ms / 1000).toFixed(1)}s`
  const s = Math.round(ms / 1000)
  if (s < 60) return `${s}s`
  return s < 3600 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`
}

/** What a step is called; `code`: a command or part of one, which comes first. */
export interface Label {
  code?: string
  text?: string
  /** the file whose name `text` ends with */
  file?: string
}

const PLAIN: Record<string, (input: Record<string, unknown>) => Label | undefined> = {
  AskUserQuestion: (i) => ({ text: `Asked: ${str((list(i.questions)[0] as { question?: unknown } | undefined)?.question) ?? 'a question'}` }),
  ExitPlanMode: () => ({ text: 'Asked whether to go ahead with the plan' }),
  TodoWrite: () => ({ text: 'Update the to-do list' }),
  Grep: (i) => (str(i.pattern) ? { text: `Search for “${str(i.pattern)}”${str(i.path) ? ` in ${baseName(str(i.path)!)}` : ''}` } : undefined),
  Glob: (i) => (str(i.pattern) ? { text: `Find ${str(i.pattern)}` } : undefined),
  WebSearch: (i) => (str(i.query) ? { text: `Search the web for “${str(i.query)}”` } : undefined),
  WebFetch: (i) => (str(i.url) ? { text: `Read ${str(i.url)!.replace(/^https?:\/\/(?:www\.)?/, '').replace(/\/$/, '')}` } : undefined),
  SendMessage: (i) => ({ text: `Message ${str(i.to) ?? 'another agent'}${str(i.summary) ? `: ${str(i.summary)}` : ''}` }),
  Skill: (i) => (str(i.skill) ? { text: `Use the skill ${str(i.skill)}` } : undefined),
  ToolSearch: () => ({ text: 'Look for a tool' }),
  TaskStop: () => ({ text: 'Stop a background task' }),
  [own('sparks')]: (i) => ({ text: `Look at ${str(i.spark) ?? 'the Sparks'}` }),
  [own('models')]: (i) => ({ text: `Look at the ${i.show === 'launchers' ? 'launchers' : i.show === 'library' ? 'models library' : 'models being served'}` }),
  [own('jobs')]: (i) => ({ text: str(i.id) ? `Read the job ${str(i.id)}` : 'Look at the jobs' }),
  [own('temperatures')]: () => ({ text: 'Look at the temperatures' }),
  [own('logs')]: (i) => ({ text: i.show === 'incidents' ? 'Look at the incidents' : str(i.query) ? `Search the logs for ${str(i.query)}` : 'Read the logs' }),
  ApplyPatch: (i) => {
    const files = list(i.changes).flatMap((c) => str((c as { path?: unknown }).path) ?? [])
    return files.length > 0 ? { text: `Edit ${nameSome(files)}`, ...(files.length === 1 ? { file: files[0] } : {}) } : undefined
  },
}

const VERB: Record<string, string> = { Read: 'Read', Edit: 'Edit', MultiEdit: 'Edit', NotebookEdit: 'Edit', Write: 'Write' }

function nameSome(files: string[], most = 2): string {
  const names = [...new Set(files.map(baseName))]
  return names.length > most ? `${names.slice(0, most).join(', ')} and ${names.length - most} more` : names.join(', ')
}

/** All of it, as plain text. */
export const labelText = ({ code, text }: Label): string => [code, text].filter(Boolean).join(' ')

/** What a step does, in a few words. */
export function labelOf({ name, input }: Pick<ToolItem, 'name' | 'input'>): Label {
  const plain = PLAIN[plainName(name)]?.(input)
  if (plain) return plain
  const file = str(input.file_path) ?? str(input.notebook_path)
  if (file && VERB[name]) return { text: `${VERB[name]} ${baseName(file)}`, file }
  // Claude says in words what most commands are for
  if (str(input.description)) return { text: str(input.description) }
  if (str(input.command)) return commandLabel(str(input.command)!)
  // mcp__server__do_this
  const [, server, tool] = /^mcp__(.+?)__(.+)$/.exec(name) ?? []
  return { text: server ? `${capital(tool.replaceAll('_', ' '))} (${server.replace(/^claude_ai_/, '').replaceAll('_', ' ')})` : name }
}

/** Words of the shell itself, and commands that say nothing about what one is for. */
const FILLER = new Set(['cd', 'export', 'set', 'unset', 'true', 'false', ':', 'echo', 'printf', 'sleep', 'exit', 'break', 'continue', 'wait', 'done', 'fi', 'esac', 'test', '[', '[[', 'source', '.', 'local', 'return', 'read', 'shift', 'mkdir', 'function', 'for', 'case', 'select', 'EOF', 'date', 'trap', 'umask'])
const LEADS = new Set(['do', 'then', 'else', 'elif', 'if', 'while', 'until', '!', 'time', 'sudo', 'exec', 'command', 'nohup', 'env', 'nice', 'timeout', 'stdbuf', 'xargs', '{'])
/** These only start what comes after them. */
const RUNNERS = new Set(['npx', 'pnpm', 'npm', 'yarn', 'uv', 'uvx', 'bunx'])
/** They only trim or pass on what another one says. */
const HELPERS = new Set(['head', 'tail', 'cut', 'wc', 'sort', 'uniq', 'tee', 'tr', 'seq', 'chmod', 'xxd', 'column', 'nl', 'fold', 'setsid', 'hostname'])
/** These say what they do with their next word. */
const WITH_VERB = new Set(['git', 'docker', 'gh', 'systemctl', 'cargo', 'go', 'tmux', 'apt', 'tailscale'])
const SHORT = 64

/** Where the text that began before `i` ends: at `end`, a quote or a parenthesis. What stands in `"$(…)"` has quotes of its own; `inner` gets it. */
function closing(line: string, i: number, end: string, inner?: string[]): number {
  for (; i < line.length && line[i] !== end; i++) {
    const c = line[i]
    if (end === "'") continue
    if (c === '\\') i++
    else if (c === '$' && line[i + 1] === '(') {
      const from = i + 2
      i = closing(line, from, ')')
      inner?.push(line.slice(from, i))
    } else if (end === ')' && /["'(]/.test(c)) i = closing(line, i + 1, c === '(' ? ')' : c)
  }
  return i
}

/** The simple commands of a shell line, as words, without what is inside quotes being taken for commands. */
function commandsIn(line: string): string[][] {
  const out: string[][] = [[]]
  const inner: string[] = []
  let word: string | null = null
  const end = () => {
    if (word !== null) out.at(-1)!.push(word)
    word = null
  }
  for (let i = 0; i < line.length; i++) {
    const c = line[i]
    if (c === '\\') {
      word = (word ?? '') + (line[++i] ?? '')
    } else if (c === "'" || c === '"') {
      const from = i + 1
      i = closing(line, from, c, inner)
      // a text with spaces is an argument, never a file worth naming
      word = (word ?? '') + line.slice(from, i)
    } else if (c === '#' && word === null) {
      while (i + 1 < line.length && line[i + 1] !== '\n') i++
    } else if (/\s/.test(c) && c !== '\n') {
      end()
    } else if (c === '>' || c === '<') {
      // where output goes isn't what a command is about
      if (word !== null && !/^\d$/.test(word)) end()
      word = c
      while (/[<>&]/.test(line[i + 1] ?? '')) i++
      while (line[i + 1] === ' ') i++
    } else if (/[;|&\n()]/.test(c)) {
      end()
      out.push([])
    } else {
      word = (word ?? '') + c
    }
  }
  end()
  return [...out.filter((words) => words.length > 0), ...inner.flatMap(commandsIn)]
}

/** A file with an ending, such as src/pane.ts; not an address, an option or a pattern. */
const FILE = /^(?!-)(?!.*:\/\/)[^\s*?$={}<>|,;:()[\]]*[^\s*?$={}<>|,;:()[\]/.][^\s*?$={}<>|,;:()[\]/]*\.[A-Za-z][A-Za-z0-9]{0,7}$/

/** A command nobody described: itself when it is short, else the programs it runs and the files it names. */
export function commandLabel(command: string): Label {
  const bare = command
    // what is written into a program stays out of it
    .replace(/<<-?\s*(['"]?)([\w-]+)\1([^\n]*)\n[\s\S]*?\n\s*\2(?=\n|$)/g, '$3')
    .trim()
  const short = bare.replace(/^(?:cd\s+(?:"[^"]*"|'[^']*'|\S+)\s*(?:&&|;|\n)\s*)+/, '').trim()
  if (short && short.length <= SHORT && !short.includes('\n') && !/^\w+=/.test(short)) return { code: short }
  const programs = new Set<string>()
  const files = new Set<string>()
  for (const all of commandsIn(bare)) {
    let words = all
    while (words.length > 0 && (/^\w+\+?=/.test(words[0]) || LEADS.has(words[0]))) {
      const [lead] = words
      words = words.slice(1)
      // nice -n 10, timeout 60
      if (lead === 'nice' || lead === 'timeout' || lead === 'stdbuf' || lead === 'env' || lead === 'xargs') while (/^-|^\d+[smh]?$/.test(words[0] ?? '')) words = words.slice(1)
    }
    if (words.length === 0) continue
    let [program] = words
    let rest = words.slice(1)
    if (RUNNERS.has(baseName(program))) {
      const at = rest.findIndex((w) => !w.startsWith('-') && w !== 'exec' && w !== 'run' && w !== 'dlx')
      if (at >= 0) [program, rest] = [rest[at], rest.slice(at + 1)]
    }
    const name = baseName(program)
    // for f in a.md b.md
    if (program === 'for') for (const w of rest) if (FILE.test(w)) files.add(baseName(w))
    if (FILLER.has(program) || !/^[A-Za-z][\w.-]*$/.test(name)) continue
    const next = rest.find((w, i) => !w.startsWith('-') && !/^-[a-zA-Z]$/.test(rest[i - 1] ?? ''))
    programs.add(next && ((name === 'ssh' && /^[\w.@-]+$/.test(next)) || (WITH_VERB.has(name) && /^[a-z-]+$/.test(next))) ? `${name} ${next}` : name)
    for (const w of rest) if (FILE.test(w)) files.add(baseName(w))
  }
  if (programs.size === 0) return { code: (short || command.trim()).split('\n')[0].slice(0, 200) }
  const telling = [...programs].filter((p) => !HELPERS.has(p))
  const names = telling.length > 0 ? telling : [...programs]
  return { code: `${names.slice(0, 3).join(', ')}${names.length > 3 ? ' …' : ''}`, ...(files.size > 0 ? { text: `in ${nameSome([...files])}` } : {}) }
}
