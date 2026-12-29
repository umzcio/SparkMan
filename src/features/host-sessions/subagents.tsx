import { useMutation, useQuery } from '@tanstack/react-query'
import { Bot, Check, ChevronLeft, Square } from 'lucide-react'
import { useCallback, useState } from 'react'
import { toast } from 'sonner'
import { modelLabel, type PermissionDecisionBody, type SubagentInfo } from '@/host-sessions/protocol'
import { isPendingPermission, type SessionView, type TranscriptItem } from '@/host-sessions/reduce-events'
import { useTranscript } from '@/host-sessions/use-host-session'
import { EmptyState } from '@/components/query-state'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Skeleton } from '@/components/ui/skeleton'
import { formatDuration } from '@/lib/format'
import { cn } from '@/lib/utils'
import { PermissionCard } from './permission-card'
import { useProvider } from './providers'
import { ChatFiles } from './chat-files'
import { ChatScroll } from './chat-scroll'
import { barButton } from './session-controls'
import { Transcript } from './transcript'

type Permission = Extract<TranscriptItem, { type: 'permission' }>

/** The subagents of a session, kept up to date while it is on screen. */
export function useSubagents(sessionId: string): SubagentInfo[] {
  const { api, scope, features } = useProvider()
  const q = useQuery({ queryKey: [scope, sessionId, 'subagents'], queryFn: () => api.subagents(sessionId), enabled: features.terminals, refetchInterval: 2500, retry: false })
  return q.data ?? []
}

/** What waits for an answer, by the subagent that asks. */
export const asking = (view: SessionView): Map<string, Permission> => new Map(view.items.flatMap((i) => (i.type === 'permission' && i.agentId && isPendingPermission(i, view) ? [[i.agentId, i] as const] : [])))

const took = (a: SubagentInfo) => {
  const ms = Math.max(0, (a.state === 'running' ? Date.now() : a.lastAt) - a.startedAt)
  return ms < 60_000 ? `${Math.round(ms / 1000)}s` : ms < 3600_000 ? `${Math.round(ms / 60_000)}m` : formatDuration(ms)
}

function State({ agent, asks }: { agent: SubagentInfo; asks: boolean }) {
  const { Mark } = useProvider()
  if (asks) return <span className="size-1.5 shrink-0 rounded-full bg-level-warn" />
  if (agent.state === 'running') return <Mark className="spin-slow size-3 shrink-0" label={null} />
  if (agent.state === 'done') return <Check className="size-3 shrink-0 text-brand" />
  return <span className="size-1.5 shrink-0 rounded-full bg-muted-foreground/50" />
}

/** The subagents of a session that are done, behind their number. */
function Finished({ agents, inBar, onOpen }: { agents: SubagentInfo[]; /** one of the small buttons below the message box: only the number on a phone */ inBar?: boolean; onOpen: (id: string) => void }) {
  const [open, setOpen] = useState(false)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" className={inBar ? cn(barButton, 'gap-1') : 'shrink-0 rounded-full border border-dashed px-2.5 py-1 text-muted-foreground transition-colors duration-150 hover:bg-muted/50'}>
          {inBar && <Bot className="size-4 shrink-0" />}
          {agents.length}
          <span className={cn(inBar && 'sr-only @roomy:not-sr-only')}> finished</span>
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="max-h-80 w-80 max-w-[calc(100vw-2rem)] overflow-y-auto p-1">
        {agents.map((a) => (
          <button
            key={a.id}
            type="button"
            onClick={() => {
              setOpen(false)
              onOpen(a.id)
            }}
            className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted/50"
          >
            <State agent={a} asks={false} />
            <span className="min-w-0 flex-1 truncate">{a.name}</span>
            <span className="shrink-0 text-xs text-muted-foreground">{a.state === 'stopped' ? 'stopped' : took(a)}</span>
          </button>
        ))}
      </PopoverContent>
    </Popover>
  )
}

const isRunning = (a: SubagentInfo) => a.state === 'running'

/** While no subagent is at work, the finished ones don't need a row of their own: this goes into the row below the message box. */
export function PastSubagents({ agents, onOpen }: { agents: SubagentInfo[]; onOpen: (id: string) => void }) {
  if (agents.length === 0 || agents.some(isRunning)) return null
  return (
    <span className="flex shrink-0 items-center text-xs" role="group" aria-label="Subagents" data-testid="subagents">
      <Finished agents={agents} inBar onOpen={onOpen} />
    </span>
  )
}

/** The subagents at work above the chat, by name, with the finished ones behind their number. */
export function SubagentStrip({ agents, asks, doing, onOpen }: { agents: SubagentInfo[]; asks: ReadonlyMap<string, unknown>; /** in a few words, what each does right now */ doing?: ReadonlyMap<string, string>; onOpen: (id: string) => void }) {
  // the oldest first, so that a new one doesn't push the others along
  const running = agents.filter(isRunning).reverse()
  const over = agents.filter((a) => !isRunning(a))
  if (running.length === 0) return null
  return (
    <div className="flex shrink-0 items-center gap-2 overflow-x-auto border-b px-4 py-2 text-xs max-md:py-1" role="group" aria-label="Subagents" data-testid="subagents">
      <Bot className="size-3.5 shrink-0 text-muted-foreground" />
      {running.map((a) => (
        <button
          key={a.id}
          type="button"
          onClick={() => onOpen(a.id)}
          className={cn('flex max-w-96 shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 transition-colors duration-150 hover:bg-muted/50 max-md:h-10 max-md:px-3.5', asks.has(a.id) && 'border-level-warn/50 text-level-warn')}
        >
          <State agent={a} asks={asks.has(a.id)} />
          <span className={cn('truncate', doing?.has(a.id) && 'shrink-0 max-w-56')}>{a.name}</span>
          {!asks.has(a.id) && doing?.has(a.id) && <span className="truncate text-muted-foreground" data-testid="doing">{doing.get(a.id)}</span>}
          {asks.has(a.id) && <span className="shrink-0">· needs your OK</span>}
        </button>
      ))}
      {over.length > 0 && <Finished agents={over} onOpen={onOpen} />}
    </div>
  )
}

/** What one subagent was asked and says, in place of the chat it belongs to. */
export function SubagentPanel({
  sessionId, agent, cwd, permission, deciding, canStop, onDecide, onBack,
}: {
  sessionId: string
  agent: SubagentInfo
  cwd: string
  /** what it asks for right now */
  permission?: Permission
  deciding: boolean
  /** only the process that started it can end it */
  canStop: boolean
  onDecide: (requestId: string, body: PermissionDecisionBody) => void
  onBack: () => void
}) {
  const { api, name, features } = useProvider()
  const { load } = useTranscript(api, sessionId, cwd, agent.id)
  const stop = useMutation({ mutationFn: () => api.stopTask(sessionId, agent.id), onError: (e) => toast.error(e.message) })
  const running = agent.state === 'running'
  const fileUrl = useCallback((file: string) => api.fileUrl(sessionId, file, agent.id), [api, sessionId, agent.id])
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="subagent-panel">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b px-3 py-2 text-xs text-muted-foreground">
        <Button size="sm" variant="ghost" className="h-7 px-2 max-md:h-11 max-md:text-sm" onClick={onBack}>
          <ChevronLeft />
          Back to the chat
        </Button>
        <span className="flex min-w-0 items-center gap-1.5 text-sm text-foreground">
          <Bot className="size-3.5 shrink-0" />
          <span className="truncate">{agent.name}</span>
        </span>
        <span>{[agent.type, agent.model && (features.picksModel ? agent.model : modelLabel(agent.model))].filter(Boolean).join(' · ')}</span>
        <span className={cn('flex items-center gap-1.5', permission && 'text-level-warn')}>
          <State agent={agent} asks={permission !== undefined} />
          {permission ? 'needs your OK' : running ? 'working' : agent.state === 'done' ? 'finished' : 'stopped'} · {took(agent)}
        </span>
      </div>
      <ChatScroll latest={load.status === 'ready' ? String(load.view.lastSeq) : ''}>
        {load.status === 'error' && <EmptyState title="Couldn’t open this subagent" description={load.message} />}
        {load.status === 'loading' && <Skeleton className="h-24 w-full" />}
        {load.status === 'ready' && (
          <>
            {load.view.items[0]?.type === 'user' && <p className="mb-1.5 text-right text-xs text-muted-foreground">The task {name} gave it</p>}
            <ChatFiles sessionId={sessionId} agent={agent.id}>
              <Transcript view={{ ...load.view, state: running && !permission ? 'running' : 'idle' }} readOnly task fileUrl={fileUrl} />
            </ChatFiles>
          </>
        )}
        {permission && (
          <div className="mt-3 md:ml-7">
            <PermissionCard toolName={permission.toolName} input={permission.input} reason={permission.reason} always={permission.always} subagent={agent.name} pending busy={deciding} onDecide={(body) => onDecide(permission.requestId, body)} />
          </div>
        )}
      </ChatScroll>
      <div className="flex min-h-16 flex-wrap items-center justify-between gap-3 border-t px-4 py-3 text-sm text-muted-foreground">
        <p>{running ? `You’re reading along. ${name} gets its answer when it’s done.` : agent.state === 'done' ? `Finished. ${name} has its answer.` : 'It was stopped before it had an answer.'}</p>
        {canStop && running && (
          <Button variant="outline" onClick={() => stop.mutate()} disabled={stop.isPending || stop.isSuccess}>
            <Square />
            Stop this subagent
          </Button>
        )}
      </div>
    </div>
  )
}
