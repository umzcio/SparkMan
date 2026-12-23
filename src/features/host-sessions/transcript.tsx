import { Brain, ChevronRight, CircleAlert, Clock, FileText, GitBranch, ImageIcon, Info, SquareTerminal, TriangleAlert, Undo2 } from 'lucide-react'
import { memo, useEffect, useState } from 'react'
import type { PermissionDecisionBody, SubagentInfo } from '@/host-sessions/protocol'
import { isPendingPermission, type SessionView, type TranscriptItem } from '@/host-sessions/reduce-events'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { formatBytes, formatCompact, formatDuration, formatUsd } from '@/lib/format'
import { cn } from '@/lib/utils'
import { useWindow } from './chat-scroll'
import { Markdown } from './markdown'
import { PermissionCard } from './permission-card'
import { useProvider } from './providers'
import { ToolCard } from './tool-card'
import type { Outgoing } from './use-outbox'

function Thinking({ text }: { text: string }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="ml-7 text-sm" data-testid="thinking">
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="flex items-center gap-1.5 text-muted-foreground hover:text-foreground">
        <ChevronRight className={cn('size-3.5 transition-transform duration-200 ease-(--ease-out-strong)', open && 'rotate-90')} />
        <Brain className="size-3.5" />
        Thinking
      </button>
      <div className="collapsible" data-open={open} inert={!open}>
        <div>
          <div className="mt-1 border-l-2 border-claude/30 pl-3 text-muted-foreground italic">
            <Markdown text={text} />
          </div>
        </div>
      </div>
    </div>
  )
}

const NOTICE_ICON = { info: Info, warning: TriangleAlert, error: CircleAlert }
const NOTICE_CLS = { info: 'text-muted-foreground', warning: 'text-level-warn', error: 'text-level-error' }

function IconAction({ label, onClick, children, testId }: { label: string; onClick: () => void; children: React.ReactNode; testId?: string }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button size="icon" variant="ghost" className="size-6 text-muted-foreground" onClick={onClick} aria-label={label} data-testid={testId}>
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

interface ItemProps {
  item: TranscriptItem
  /** came while the chat was on screen: only that moves in */
  fresh: boolean
  /** rewind and fork are possible right now */
  idle: boolean
  /** waits for an answer */
  pending: boolean
  busy: boolean
  /** the subagent a tool call started */
  agentId?: string
  /** the subagent that asks for permission */
  asker?: string
  fileUrl?: (name: string) => string
  onDecide?: (requestId: string, body: PermissionDecisionBody) => void
  onRewind?: (userUuid: string) => void
  onFork?: (assistantUuid: string) => void
  onOpenAgent?: (id: string) => void
}

/** One thing in the chat. A long chat has hundreds, and only the ones that change are drawn again. */
const Item = memo(function Item({ item, fresh, idle, pending, busy, agentId, asker, fileUrl, onDecide, onRewind, onFork, onOpenAgent }: ItemProps) {
  const { Mark, features } = useProvider()
  switch (item.type) {
    case 'user':
      return (
        <div className="group ml-auto flex max-w-[80%] items-start gap-1">
          {item.uuid && idle && features.rewind && (
            <span className="mt-1 opacity-0 transition-opacity duration-150 group-focus-within:opacity-100 group-hover:opacity-100">
              <IconAction label="Rewind files to before this message" onClick={() => onRewind?.(item.uuid!)} testId="rewind-button">
                <Undo2 />
              </IconAction>
            </span>
          )}
          <div className={cn('whitespace-pre-wrap rounded-2xl rounded-br-sm bg-secondary px-3.5 py-2 text-sm', item.rewound && 'opacity-70')} data-testid="user-message">
            {item.pictures && fileUrl ? (
              <span className="mb-1.5 flex flex-wrap gap-1.5">
                {item.pictures.map((p) => (
                  <a key={p} href={fileUrl(p)} target="_blank" rel="noreferrer">
                    <img src={fileUrl(p)} alt="Attached picture" loading="lazy" className="h-40 max-w-full rounded-lg object-scale-down" />
                  </a>
                ))}
              </span>
            ) : item.images ? (
              <span className="mb-1 flex items-center gap-1 text-xs text-muted-foreground">
                <ImageIcon className="size-3" />
                {item.images} image{item.images === 1 ? '' : 's'}
              </span>
            ) : null}
            {item.files?.map((f) => (
              <span key={f.name} className="mb-1 flex items-center gap-1.5 text-xs text-muted-foreground">
                <FileText className="size-3.5 shrink-0" />
                {fileUrl ? (
                  <a href={fileUrl(f.name)} download={f.name} className="truncate underline-offset-2 hover:underline">
                    {f.name}
                  </a>
                ) : (
                  <span className="truncate">{f.name}</span>
                )}
                <span className="shrink-0">{formatBytes(f.size)}</span>
              </span>
            ))}
            {item.text}
          </div>
        </div>
      )
    case 'assistant':
      return (
        <div className={cn('flex max-w-[92%] gap-3', fresh && 'enter-fade')} data-testid="assistant-message">
          <Mark className="mt-0.5 size-4" label={null} />
          <div className="min-w-0 flex-1">
            <Markdown text={item.text} />
            {item.streaming && <span className="ml-0.5 inline-block h-4 w-[3px] translate-y-0.5 rounded-full bg-claude motion-safe:animate-pulse" aria-hidden />}
          </div>
        </div>
      )
    case 'thinking':
      return (
        <div className={cn(fresh && 'enter-fade')}>
          <Thinking text={item.text} />
        </div>
      )
    case 'tool':
      return (
        <div className={cn('ml-7', fresh && 'enter-fade-up')}>
          <ToolCard onOpen={agentId !== undefined && onOpenAgent ? () => onOpenAgent(agentId) : undefined} name={item.name} input={item.input} result={item.result} elapsedSeconds={item.elapsedSeconds} />
        </div>
      )
    case 'permission':
      return (
        <div className={cn('ml-7', fresh && 'enter-pop')}>
          <PermissionCard
            toolName={item.toolName}
            input={item.input}
            reason={item.reason}
            subagent={asker}
            resolution={item.resolution}
            pending={pending}
            busy={busy}
            onDecide={(body) => onDecide?.(item.requestId, body)}
          />
        </div>
      )
    case 'turn':
      return (
        <div className="group flex items-center gap-3 text-xs text-muted-foreground" data-testid="turn-end">
          <span className={cn('h-px flex-1 origin-right bg-border', fresh && 'draw-x')} />
          <span className={cn('font-mono tabular-nums', fresh && 'enter-fade')}>
            {item.isError ? 'stopped' : 'done'} · {formatDuration(item.durationMs)}
            {/* a terminal's transcript doesn't say what a turn cost */}
            {item.tokens !== undefined && !features.cost ? ` · ${formatCompact(item.tokens)} tokens` : item.costUsd > 0 ? ` · ${formatUsd(item.costUsd)} total` : ''}
          </span>
          {item.checkpoint && idle && features.fork && (
            <span className="opacity-0 transition-opacity duration-150 group-focus-within:opacity-100 group-hover:opacity-100">
              <IconAction label="Fork a new session from here" onClick={() => onFork?.(item.checkpoint!)} testId="fork-button">
                <GitBranch />
              </IconAction>
            </span>
          )}
          <span className={cn('h-px flex-1 origin-left bg-border', fresh && 'draw-x')} />
        </div>
      )
    case 'error':
      return (
        <div className={cn('ml-7 flex items-start gap-2 rounded-lg border border-level-error/40 bg-level-error/10 px-3 py-2 text-sm text-level-error', fresh && 'enter-fade-up')}>
          <CircleAlert className="mt-0.5 size-4 shrink-0" />
          {item.message}
        </div>
      )
    case 'notice': {
      const Icon = NOTICE_ICON[item.level]
      return (
        <div className={cn('ml-7 flex items-start gap-2 text-xs', NOTICE_CLS[item.level], fresh && 'enter-fade')} data-testid="notice">
          <Icon className="mt-px size-3.5 shrink-0" />
          {item.text}
        </div>
      )
    }
    case 'command':
      return (
        <div className={cn('ml-7 rounded-lg border bg-card', fresh && 'enter-fade-up')} data-testid="command-output">
          <div className="flex items-center gap-1.5 border-b px-3 py-1.5 text-xs text-muted-foreground">
            <SquareTerminal className="size-3.5" />
            Command output
          </div>
          <pre className="max-h-80 overflow-auto px-3 py-2 font-mono text-xs whitespace-pre-wrap">{item.text}</pre>
        </div>
      )
  }
})

/** "2m 13s", counting. */
function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const s = Math.max(0, Math.floor((now - since) / 1000))
  return <span className="font-mono text-xs tabular-nums text-muted-foreground">{s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`}</span>
}

const NONE: Outgoing[] = []

export function Transcript({
  view, sending = NONE, since, readOnly = false, deciding = false, agents, fileUrl, onDecide, onRewind, onFork, onOpenAgent,
}: {
  view: SessionView
  /** messages that aren't in the conversation yet */
  sending?: Outgoing[]
  /** when it began to work */
  since?: number
  /** somebody else's conversation: nothing to answer, rewind or fork */
  readOnly?: boolean
  deciding?: boolean
  /** the session's subagents, which the tool cards that started them lead to */
  agents?: SubagentInfo[]
  /** where the pictures and files of a message are */
  fileUrl?: (name: string) => string
} & Pick<ItemProps, 'onDecide' | 'onRewind' | 'onFork' | 'onOpenAgent'>) {
  const { Mark, name, features } = useProvider()
  const { items } = view
  const { from, top } = useWindow(items.length)
  // what was there when it opened doesn't move in
  const [opened] = useState(items.at(-1)?.key)
  const old = opened === undefined ? -1 : items.findIndex((i) => i.key === opened)
  const last = items.at(-1)
  const waitingOnOperator = items.some((i) => isPendingPermission(i, view))
  const streaming = last?.type === 'assistant' && last.streaming
  const working = view.state === 'running' && !waitingOnOperator && !streaming
  const idle = view.state === 'idle' && !readOnly

  if (items.length === 0 && sending.length === 0) {
    return (
      <div className="grid flex-1 place-items-center text-center text-sm text-muted-foreground">
        <div className="enter-fade">
          <Mark className="mx-auto mb-3 size-8" label={null} />
          Ask {name} to do something on this host.
          <div className="mt-1 font-mono text-xs">{view.cwd}</div>
          <div className="mt-3 text-xs">
            {features.cost ? (
              <>
                Type <kbd className="rounded border px-1 font-mono">/</kbd> for commands and skills · drop or paste files to attach them
              </>
            ) : (
              'Drop or paste files to attach them · plugins and skills are in the session panel'
            )}
          </div>
        </div>
      </div>
    )
  }

  const draw = (item: TranscriptItem, at: number) => {
    if (item.type === 'thinking' && !view.showThinking) return null
    // AskUserQuestion / ExitPlanMode are shown by their permission card
    if (item.type === 'tool' && (item.name === 'AskUserQuestion' || item.name === 'ExitPlanMode') && items.some((i) => i.type === 'permission' && i.toolUseId === item.toolUseId)) return null
    const asks = item.type === 'permission' ? item.agentId : undefined
    return (
      <Item
        key={item.key}
        item={item}
        fresh={at > old}
        idle={idle && (item.type === 'user' || item.type === 'turn')}
        pending={isPendingPermission(item, view)}
        busy={item.type === 'permission' && deciding}
        agentId={item.type === 'tool' ? agents?.find((a) => a.toolUseId === item.toolUseId)?.id : undefined}
        asker={asks && (agents?.find((a) => a.id === asks)?.name ?? view.tasks.find((t) => t.taskId === asks)?.description ?? 'subagent')}
        fileUrl={fileUrl}
        onDecide={onDecide}
        onRewind={onRewind}
        onFork={onFork}
        onOpenAgent={onOpenAgent}
      />
    )
  }

  return (
    <div className="flex flex-col gap-3" data-testid="transcript">
      {from > 0 && <div ref={top} className="h-px" data-testid="earlier" />}
      {items.slice(from).map((item, i) => draw(item, from + i))}
      {view.state === 'running' && view.queued.map((text, i) => (
        <div key={`${i}-${text}`} className="ml-auto max-w-[80%] rounded-2xl rounded-br-sm border border-dashed px-3.5 py-2 text-sm text-muted-foreground" data-testid="queued-message">
          <span className="mb-0.5 flex items-center gap-1 text-xs">
            <Clock className="size-3" />
            Waits until {name} gets to it
          </span>
          <span className="line-clamp-4 whitespace-pre-wrap">{text}</span>
        </div>
      ))}
      {sending.map((o) => (
        <div key={o.id} className="enter-pop ml-auto max-w-[80%] origin-bottom-right rounded-2xl rounded-br-sm bg-secondary px-3.5 py-2 text-sm whitespace-pre-wrap" data-testid="sending-message">
          {o.attached.map((a) => (
            <span key={a.id} className="mb-1 flex items-center gap-1.5 text-xs text-muted-foreground">
              {a.kind === 'image' ? <ImageIcon className="size-3.5 shrink-0" /> : <FileText className="size-3.5 shrink-0" />}
              <span className="truncate">{a.name}</span>
            </span>
          ))}
          {o.text}
        </div>
      ))}
      {working ? (
        <div className="enter-fade flex items-center gap-3 text-sm" data-testid="agent-working" role="status">
          <Mark className="spin-slow size-4" label={null} />
          <span className="shimmer-text">Working…</span>
          {since !== undefined && <Elapsed since={since} />}
        </div>
      ) : (
        sending.length > 0 && (
          <div className="flex items-center gap-3 text-sm text-muted-foreground" role="status">
            <Mark className="spin-slow size-4" label={null} />
            Sending…
          </div>
        )
      )}
    </div>
  )
}
