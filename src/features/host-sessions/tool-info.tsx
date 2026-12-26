import { ON_SCREEN } from '@/host-sessions/protocol'
import { Bot, CheckCircle2, Circle, CircleDot, FilePen, FileText, Globe, ListTodo, MessageCircleQuestion, NotebookPen, Search, Send, Server, Terminal, Wrench, type LucideIcon } from 'lucide-react'
import type { TodoItem } from '@/host-sessions/reduce-events'
import { isOwn } from '@/host-sessions/steps'
import { cn } from '@/lib/utils'

/** What Claude Code asks with when a command in the sandbox wants a website it hasn't been allowed. */
export const SANDBOX_NETWORK = 'SandboxNetworkAccess'

const ICONS: Record<string, LucideIcon> = {
  Bash: Terminal,
  Shell: Terminal,
  ApplyPatch: FilePen,
  Read: FileText,
  Edit: FilePen,
  MultiEdit: FilePen,
  Write: FilePen,
  NotebookEdit: FilePen,
  Grep: Search,
  Glob: Search,
  WebFetch: Globe,
  WebSearch: Globe,
  [SANDBOX_NETWORK]: Globe,
  TodoWrite: ListTodo,
  Agent: Bot,
  Task: Bot,
  SendMessage: Send,
  Monitor: Terminal,
  AskUserQuestion: MessageCircleQuestion,
  ExitPlanMode: NotebookPen,
}

const str = (v: unknown) => (typeof v === 'string' ? v : undefined)

/** One-line description of a tool call for card headers and permission prompts. */
export function toolSummary(name: string, input: Record<string, unknown>): string {
  if (name === ON_SCREEN) return String(input.text ?? '')
  if (name === 'TodoWrite' && Array.isArray(input.todos)) return `${input.todos.length} todos`
  if (name === 'AskUserQuestion' && Array.isArray(input.questions)) return str((input.questions[0] as { question?: unknown })?.question) ?? 'question'
  if (name === SANDBOX_NETWORK) return str(input.host) ?? 'a website'
  if (name === 'ExitPlanMode') return 'plan ready for review'
  if (name === 'ApplyPatch' && Array.isArray(input.changes)) {
    const paths = (input.changes as { path?: unknown }[]).map((c) => str(c.path) ?? '?')
    return paths.length === 1 ? paths[0] : `${paths.length} files: ${paths.join(', ')}`
  }
  return (
    str(input.command) ??
    str(input.file_path) ??
    str(input.notebook_path) ??
    str(input.pattern) ??
    str(input.url) ??
    str(input.query) ??
    str(input.description) ??
    (Object.keys(input).join(', ') || name)
  )
}

export function toolIcon(name: string): LucideIcon {
  return ICONS[name] ?? (isOwn(name) ? Server : Wrench)
}

export function TodoList({ todos }: { todos: TodoItem[] }) {
  return (
    <ul className="space-y-1" data-testid="todo-list">
      {todos.map((t, i) => (
        <li key={i} className={cn('flex items-start gap-2 text-sm', t.status === 'completed' && 'text-muted-foreground line-through')}>
          {t.status === 'completed' ? <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-brand" /> : t.status === 'in_progress' ? <CircleDot className="mt-0.5 size-3.5 shrink-0 text-claude" /> : <Circle className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />}
          <span className={cn(t.status === 'in_progress' && 'font-medium')}>{t.status === 'in_progress' && t.activeForm ? t.activeForm : t.content}</span>
        </li>
      ))}
    </ul>
  )
}
