import { ArrowUp, CircleAlert, Clock, FileText, GitBranch, ImageIcon, Info, Pencil, SquareTerminal, TriangleAlert, Undo2 } from 'lucide-react'
import { Fragment, memo, useContext, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { PermissionDecisionBody, SubagentInfo } from '@/host-sessions/protocol'
import { isPendingPermission, type SessionView, type TodoItem, type TranscriptItem } from '@/host-sessions/reduce-events'
import { quotesIn } from '@/host-sessions/quotes'
import { asWritten, shellIn } from '@/host-sessions/shell'
import { toBlocks, type Block } from '@/host-sessions/steps'
import { newDays } from '@/host-sessions/when'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { formatBytes, formatCompact, formatDuration, formatUsd } from '@/lib/format'
import { cn } from '@/lib/utils'
import { AttachedLink, NoFilesYet, WithPaths } from './chat-files'
import { ChatMenu } from './chat-menu'
import { useWindow } from './chat-scroll'
import { CopyAction } from './copy-action'
import { plainHtml } from './plain-html'
import { Markdown } from './markdown'
import { PermissionCard } from './permission-card'
import { AskDock } from './phone'
import { usePicturePopup } from './picture-popup'
import { BlockedCalls } from './blocked-calls'
import { useProvider } from './providers'
import { ShellBlock } from './shell-block'
import { Elapsed, Steps } from './steps'
import { TodoList } from './tool-info'
import type { Outgoing } from './use-outbox'
import { DayLine, When } from './when'

const NOTICE_ICON = { info: Info, warning: TriangleAlert, error: CircleAlert }
const NOTICE_CLS = { info: 'text-muted-foreground', warning: 'text-level-warn', error: 'text-level-error' }

function IconAction({ label, onClick, children, testId }: { label: string; onClick: () => void; children: React.ReactNode; testId?: string }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button size="icon" variant="ghost" className="size-6 text-muted-foreground max-md:size-10" onClick={onClick} aria-label={label} data-testid={testId}>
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
  /** the subagent that asks for permission */
  asker?: string
  fileUrl?: (name: string) => string
  onDecide?: (requestId: string, body: PermissionDecisionBody) => void
  onRewind?: (userUuid: string) => void
  onFork?: (assistantUuid: string) => void
}

/** The pictures that came with a message. */
function SentPictures({ names, fileUrl }: { names: string[]; fileUrl: (name: string) => string }) {
  const { link, popup } = usePicturePopup(names, fileUrl, 'Attached picture')
  return (
    <span className="mb-1.5 flex flex-wrap gap-1.5">
      {names.map((n) => link(n, <img src={fileUrl(n)} alt="Attached picture" loading="lazy" className="h-40 max-w-full rounded-lg object-scale-down" />))}
      {popup}
    </span>
  )
}

/** What somebody wrote, with what they quoted set apart. */
function Written({ text }: { text: string }) {
  const parts = quotesIn(text)
  if (parts.length === 1 && !parts[0].quoted) return <WithPaths text={text} />
  return parts.map((p, i) =>
    p.quoted ? (
      <blockquote key={i} className="my-1.5 border-l-2 border-foreground/25 pl-2.5 text-muted-foreground first:mt-0.5 last:mb-0.5">
        <WithPaths text={p.text} />
      </blockquote>
    ) : (
      <div key={i}>
        <WithPaths text={p.text} />
      </div>
    ),
  )
}

/** What the agent said. The button is beside its end, and in a long answer as far down as the screen shows of it. */
function Answer({ item, fresh }: { item: Extract<TranscriptItem, { type: 'assistant' }>; fresh: boolean }) {
  const { Mark } = useProvider()
  const said = useRef<HTMLDivElement>(null)
  return (
    <div className={cn('group/answer relative flex gap-3 max-md:flex-col max-md:gap-0 md:max-w-[92%] @md:max-w-[min(92%,calc(100%-2.75rem))]', fresh && 'enter-fade')} data-message={item.streaming ? undefined : item.key} data-testid="assistant-message">
      <Mark className="mt-0.5 size-4 max-md:hidden" label={null} />
      <div className="min-w-0 flex-1" ref={said} data-said>
        <NoFilesYet until={!item.streaming}>
          <Markdown text={item.text} />
        </NoFilesYet>
        {item.streaming && <span className="ml-0.5 inline-block h-4 w-[3px] translate-y-0.5 rounded-full bg-claude motion-safe:animate-pulse" aria-hidden />}
      </div>
      {!item.streaming && (
        <div className="pointer-events-none absolute inset-y-0 left-full flex flex-col justify-end pl-1.5 max-md:static max-md:-mb-2 max-md:flex-row max-md:items-center max-md:justify-start max-md:gap-1 max-md:pl-0">
          <CopyAction label="Copy message" what={() => ({ text: item.text, html: said.current ? plainHtml(said.current) : undefined })} className="pointer-events-auto sticky bottom-2 -ml-1 group-hover/answer:opacity-100 max-md:static max-md:-ml-3" />
          {/* a phone has no room for it: there, the line at the end of the turn says when */}
          {item.at && <When at={item.at} className="pointer-events-auto mb-0.5 hidden text-[11px] leading-4 text-muted-foreground @md:block" />}
        </div>
      )}
    </div>
  )
}

/** What waits for an answer stands above the message box on a phone, and in the conversation once it has one. */
function Asked({ docked, className, children }: { docked: boolean; className: string; children: ReactNode }) {
  const dock = useContext(AskDock)
  if (docked && dock) return createPortal(<div className="shrink-0">{children}</div>, dock)
  return <div className={className}>{children}</div>
}

/** One thing in the chat. A long chat has hundreds, and only the ones that change are drawn again. */
const Item = memo(function Item({ item, fresh, idle, pending, busy, asker, fileUrl, onDecide, onRewind, onFork }: ItemProps) {
  const { features } = useProvider()
  switch (item.type) {
    case 'user': {
      const shell = shellIn(item.text)
      if (shell) return <ShellBlock {...shell} at={item.at} fresh={fresh} itemKey={item.key} />
      return (
        <div className="group ml-auto flex max-w-[80%] items-start gap-1 max-md:max-w-[88%] max-md:flex-col-reverse max-md:items-end max-md:gap-0">
          {item.uuid && idle && features.rewind && (
            <span className="mt-1 opacity-0 transition-opacity duration-150 group-focus-within:opacity-100 group-hover:opacity-100 max-md:opacity-100">
              <IconAction label="Rewind files to before this message" onClick={() => onRewind?.(item.uuid!)} testId="rewind-button">
                <Undo2 />
              </IconAction>
            </span>
          )}
          {/* one above the other where the message needs the width */}
          <span className="flex shrink-0 flex-col items-end justify-between self-stretch max-md:flex-row max-md:items-center max-md:justify-end @md:flex-row @md:gap-1">
            {item.text && <CopyAction label="Copy message" what={() => ({ text: item.text })} className="group-hover:opacity-100 @md:mt-1 @md:self-start" />}
            {item.at && <When at={item.at} className="mr-1 text-[11px] leading-4 text-muted-foreground @md:mb-1" />}
          </span>
          <div className={cn('whitespace-pre-wrap rounded-2xl rounded-br-sm bg-secondary px-3.5 py-2 text-sm max-md:text-[15px]', item.rewound && 'opacity-70')} data-message={item.key} data-testid="user-message">
            {item.pictures && fileUrl ? (
              <SentPictures names={item.pictures} fileUrl={fileUrl} />
            ) : item.images ? (
              <span className="mb-1 flex items-center gap-1 text-xs text-muted-foreground">
                <ImageIcon className="size-3" />
                {item.images} image{item.images === 1 ? '' : 's'}
              </span>
            ) : null}
            {item.files?.map((f) => (
              <span key={f.name} className="mb-1 flex items-center gap-1.5 text-xs text-muted-foreground">
                <FileText className="size-3.5 shrink-0" />
                <AttachedLink name={f.name} className="truncate" />
                <span className="shrink-0">{formatBytes(f.size)}</span>
              </span>
            ))}
            <Written text={item.text} />
          </div>
        </div>
      )
    }
    case 'assistant':
      return <Answer item={item} fresh={fresh} />
    // all other steps are drawn together, by Steps
    case 'thinking':
      return null
    case 'tool':
      return (
        <div className={cn('rounded-lg md:ml-7 border bg-card px-3 py-2', fresh && 'enter-fade-up')}>
          <TodoList todos={item.input.todos as TodoItem[]} />
        </div>
      )
    case 'permission':
      return (
        <Asked docked={pending} className={cn('md:ml-7', fresh && 'enter-pop')}>
          <PermissionCard
            toolName={item.toolName}
            input={item.input}
            reason={item.reason}
            always={item.always}
            onlyThere={item.onlyThere}
            remembered={item.remembered}
            subagent={asker}
            resolution={item.resolution}
            pending={pending}
            busy={busy}
            onDecide={(body) => onDecide?.(item.requestId, body)}
          />
        </Asked>
      )
    case 'turn':
      return (
        <div className="group flex items-center gap-3 text-xs text-muted-foreground" data-testid="turn-end">
          <span className={cn('h-px flex-1 origin-right bg-border', fresh && 'draw-x')} />
          <span className={cn('font-mono tabular-nums', fresh && 'enter-fade')}>
            {item.isError ? 'stopped' : 'done'}{item.durationMs > 0 && ` · ${formatDuration(item.durationMs)}`}
            {/* a terminal's transcript doesn't say what a turn cost */}
            {item.tokens !== undefined && !features.cost ? ` · ${formatCompact(item.tokens)} tokens` : item.costUsd > 0 ? ` · ${formatUsd(item.costUsd)} total` : ''}
            {item.at && (
              <span className="@md:hidden">
                {' · '}
                <When at={item.at} />
              </span>
            )}
          </span>
          {item.checkpoint && idle && features.fork && (
            <span className="opacity-0 transition-opacity duration-150 group-focus-within:opacity-100 group-hover:opacity-100 max-md:opacity-100">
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
        <div className={cn('flex items-start gap-2 rounded-lg md:ml-7 border border-level-error/40 bg-level-error/10 px-3 py-2 text-sm text-level-error', fresh && 'enter-fade-up')}>
          <CircleAlert className="mt-0.5 size-4 shrink-0" />
          {item.message}
        </div>
      )
    case 'notice': {
      const Icon = NOTICE_ICON[item.level]
      return (
        <div className={cn('flex items-start gap-2 text-xs md:ml-7', NOTICE_CLS[item.level], fresh && 'enter-fade')} data-testid="notice">
          <Icon className="mt-px size-3.5 shrink-0" />
          {item.text}
        </div>
      )
    }
    case 'command':
      return (
        <div className={cn('group/output ml-7 rounded-lg border bg-card', fresh && 'enter-fade-up')} data-testid="command-output">
          <div className="flex items-center gap-1.5 border-b px-3 py-1.5 text-xs text-muted-foreground">
            <SquareTerminal className="size-3.5" />
            Command output
            <CopyAction label="Copy" what={() => ({ text: item.text })} className="-my-1 ml-auto group-hover/output:opacity-100" />
          </div>
          <pre className="max-h-80 overflow-auto px-3 py-2 font-mono text-xs whitespace-pre-wrap">{item.text}</pre>
        </div>
      )
  }
})

const NONE: Outgoing[] = []

/** When it was said, or when the first of these steps began. */
function saidAt(b: Block): number | undefined {
  const it = b.type === 'steps' ? b.steps[0] : b.item
  return 'at' in it ? it.at : undefined
}

export function Transcript({
  view, sending = NONE, since, readOnly = false, task = false, deciding = false, agents, fileUrl, onDecide, onRewind, onFork, onOpenAgent, onBackground, onTakeBack, takingBack, onStopShell, onRetryBlocked,
}: {
  view: SessionView
  /** messages that aren't in the conversation yet */
  sending?: Outgoing[]
  /** when it began to work */
  since?: number
  /** somebody else's conversation: nothing to answer, rewind or fork */
  readOnly?: boolean
  /** a subagent's: what it was told isn't a message of the reader's */
  task?: boolean
  deciding?: boolean
  /** the session's subagents, which the steps that started them lead to */
  agents?: SubagentInfo[]
  /** where the pictures and files of a message are, and those the agent looked at */
  fileUrl?: (name: string) => string
  onOpenAgent?: (id: string) => void
  /** let a tool call go on in the background */
  onBackground?: (toolUseId: string) => void
  /** the messages that wait go back into the message box */
  onTakeBack?: () => void
  takingBack?: boolean
  onStopShell?: () => Promise<unknown>
  onRetryBlocked?: (id: string) => Promise<unknown>
} & Pick<ItemProps, 'onDecide' | 'onRewind' | 'onFork'>) {
  const { Mark, name, features } = useProvider()
  const { items, showThinking } = view
  const blocks = useMemo(() => toBlocks(items, { showThinking }), [items, showThinking])
  const mine = useMemo(() => (task ? -1 : blocks.findLastIndex((b) => b.type !== 'steps' && b.item.type === 'user')), [blocks, task])
  const { from, top, mark, above, toMine } = useWindow(blocks.length, mine)
  const drawn = blocks.slice(from)
  const days = newDays(drawn.map(saidAt), Date.now())
  const agentOf = useMemo(() => new Map(agents?.flatMap((a) => (a.toolUseId ? [[a.toolUseId, a.id]] : []))), [agents])
  // what was there when it opened doesn't move in
  const [opened] = useState(items.at(-1)?.key)
  const old = opened === undefined ? -1 : items.findIndex((i) => i.key === opened)
  const last = items.at(-1)
  const waitingOnOperator = items.some((i) => isPendingPermission(i, view))
  const streaming = last?.type === 'assistant' && last.streaming
  const working = view.state === 'running' && !waitingOnOperator && !streaming && !(view.shell?.window && view.shell.state === 'running')
  const idle = view.state === 'idle' && !readOnly

  if (items.length === 0 && sending.length === 0 && !view.shell) {
    return (
      <div className="grid flex-1 place-items-center text-center text-sm text-muted-foreground">
        <div className="enter-fade">
          <Mark className="mx-auto mb-3 size-8" label={null} />
          Ask {name} to do something on this host.
          <div className="mt-1 font-mono text-xs">{view.cwd}</div>
          <div className="mt-3 text-xs">
            {features.commands ? (
              <>
                Type <kbd className="rounded border px-1 font-mono">/</kbd> for commands and skills, <kbd className="rounded border px-1 font-mono">!</kbd> to run a shell command · drop or paste files to attach them
              </>
            ) : (
              'Type ! to run a shell command · drop or paste files to attach them · plugins and skills are in the session panel'
            )}
          </div>
        </div>
      </div>
    )
  }

  const draw = (block: Block, last: boolean) => {
    const fresh = block.at > old
    if (block.type === 'steps') {
      return (
        <div key={block.key} className={cn(fresh && 'enter-fade')}>
          <Steps steps={block.steps} open={block.open} working={view.state === 'running'} last={last} agents={agentOf} fileUrl={fileUrl} onOpenAgent={onOpenAgent} onBackground={onBackground} />
        </div>
      )
    }
    const { item } = block
    const asks = item.type === 'permission' ? item.agentId : undefined
    return (
      <Item
        key={block.key}
        item={item}
        fresh={fresh}
        idle={idle && (item.type === 'user' || item.type === 'turn')}
        pending={isPendingPermission(item, view)}
        busy={item.type === 'permission' && deciding}
        asker={asks && (agents?.find((a) => a.id === asks)?.name ?? view.tasks.find((t) => t.taskId === asks)?.description ?? 'subagent')}
        fileUrl={fileUrl}
        onDecide={onDecide}
        onRewind={onRewind}
        onFork={onFork}
      />
    )
  }

  return (
    <ChatMenu items={items} className="flex flex-col gap-3" data-testid="transcript">
      {above && (
        // in a low one it would cover the times: there it comes for whoever points at the conversation
        <div className="sticky top-0 z-10 -mb-3 flex h-0 justify-center transition-opacity duration-150 low:justify-end low:pointer-fine:not-focus-within:not-group-hover/pane:opacity-0">
          <button
            type="button"
            onClick={toMine}
            aria-label="Your last message"
            title="Your last message"
            className="enter-pop flex h-fit items-center gap-1.5 rounded-full border bg-popover px-3 py-1.5 text-xs whitespace-nowrap text-popover-foreground shadow-md transition-colors duration-150 hover:bg-accent max-md:h-11 max-md:px-4 max-md:text-sm low:px-1.5 max-md:low:px-3.5"
            data-testid="to-mine"
          >
            <ArrowUp className="size-3.5" />
            <span className="low:hidden">Your last message</span>
          </button>
        </div>
      )}
      {from > 0 && <div ref={top} className="h-px" data-testid="earlier" />}
      {drawn.map((b, i) => (
        <Fragment key={b.key}>
          {days.has(i) && <DayLine at={saidAt(b)!} />}
          {from + i === mine && <div ref={mark} className="-mb-3 h-0" />}
          {draw(b, from + i === blocks.length - 1)}
        </Fragment>
      ))}
      {view.state === 'running' && view.queued.map((text, i) => (
        <div key={`${i}-${text}`} className="ml-auto max-w-[80%] rounded-2xl rounded-br-sm border border-dashed px-3.5 py-2 text-sm text-muted-foreground" data-testid="queued-message">
          <span className="mb-0.5 flex items-center gap-1 text-xs">
            <Clock className="size-3" />
            Waits until {name} gets to it
          </span>
          <div className="line-clamp-4 whitespace-pre-wrap">
            <Written text={asWritten(text)} />
          </div>
        </div>
      ))}
      {onRetryBlocked && <BlockedCalls calls={view.blocked} onRetry={onRetryBlocked} />}
      {view.shell && <ShellBlock key={view.shell.id} command={view.shell.command} output={view.shell.output} cut={view.shell.cut} fresh run={{ ...view.shell, onStop: onStopShell ?? (async () => undefined) }} />}
      {view.state === 'running' && view.queued.length > 0 && onTakeBack && (
        <Button size="sm" variant="ghost" className="enter-fade -mt-2 ml-auto h-7 text-xs text-muted-foreground" onClick={onTakeBack} disabled={takingBack}>
          <Pencil />
          {view.queued.length === 1 ? 'Edit' : view.queued.length === 2 ? 'Edit both' : `Edit all ${view.queued.length}`}
          <kbd className="hidden rounded border px-1 font-mono text-[10px] md:inline pointer-coarse:hidden">↑</kbd>
        </Button>
      )}
      {sending.map((o) => (
        <div key={o.id} className="enter-pop ml-auto max-w-[80%] origin-bottom-right rounded-2xl rounded-br-sm bg-secondary px-3.5 py-2 text-sm whitespace-pre-wrap" data-testid="sending-message">
          {o.attached.map((a) => (
            <span key={a.id} className="mb-1 flex items-center gap-1.5 text-xs text-muted-foreground">
              {a.kind === 'image' ? <ImageIcon className="size-3.5 shrink-0" /> : <FileText className="size-3.5 shrink-0" />}
              <span className="truncate">{a.name}</span>
            </span>
          ))}
          <Written text={o.text} />
        </div>
      ))}
      {working ? (
        <div className="enter-fade flex items-center gap-3 text-sm" data-testid="agent-working" role="status">
          <Mark className="spin-slow size-4" label={null} />
          <span className="shimmer-text">{view.compacting ? 'Summarizing the conversation to make room…' : 'Working…'}</span>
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
    </ChatMenu>
  )
}
