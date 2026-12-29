import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronDown, Eye, Hand, Paperclip, SquareTerminal, UserRound } from 'lucide-react'
import { useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import type { Attachment } from '@/host-sessions/attachments'
import { folderName } from '@/host-sessions/arrange'
import { CLAUDE_MODES, modelLabel, TERMINAL_MODES, type HostMode, type ModeOption, type PickModelBody, type SlashCommandInfo, type TerminalAnswerBody, type TerminalSession, type TmuxWindow } from '@/host-sessions/protocol'
import { sentTexts, type SessionView } from '@/host-sessions/reduce-events'
import { useTranscript } from '@/host-sessions/use-host-session'
import { CopyButton } from '@/components/copy-button'
import { draftOf, putBack } from '@/host-sessions/drafts'
import { EmptyState } from '@/components/query-state'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'
import { ChatFiles } from './chat-files'
import { ChatScroll } from './chat-scroll'
import { Composer, SessionBar, type MenuCommand } from './composer'
import { useTakeBack } from './message-box'
import { ModePicker } from './mode-picker'
import { NewVersion } from './new-version'
import { useProvider } from './providers'
import { OneLine, SmallBox } from './split-view'
import { ReplyTo } from './reply-to'
import { barButton, currentModel, ModelMenu, ModelText, TerminalContext } from './session-controls'
import { usePhone, usePhoneMenu } from './phone'
import { PastSubagents, SubagentPanel, SubagentStrip, useSubagents } from './subagents'
import { TerminalQuestion } from './terminal-question'
import { Transcript } from './transcript'
import { useAttachments, type Attachments } from './use-attachments'
import { useOutbox } from './use-outbox'

const NOBODY: ReadonlyMap<string, unknown> = new Map()
const NO_COMMANDS: MenuCommand[] = []
const toMenu = (all: SlashCommandInfo[]): MenuCommand[] => all.map((c) => ({ ...c, skill: c.builtin !== true }))
const onError = (e: Error) => toast.error(e.message)

function TakeOverDialog({ session, subagents, open, taking, onOpenChange, onTake }: { session: TerminalSession; subagents: number; open: boolean; taking: boolean; onOpenChange: (open: boolean) => void; onTake: (wait: boolean) => void }) {
  const { name, program, outlivesSparkMan } = useProvider()
  const busy = session.state !== 'idle' || subagents > 0
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Take over {session.title}?</DialogTitle>
          <DialogDescription>
            {session.state === 'working' ? `${name} is working in it right now.` : session.state === 'waiting' ? `${name} waits for an answer in it right now.` : busy ? `${name} is done, but something it started is still running.` : `${name} isn’t working in it right now.`}
          </DialogDescription>
        </DialogHeader>
        <ul className="list-disc space-y-1.5 pl-5 text-sm">
          <li>{program} ends in its terminal.</li>
          <li>
            The whole conversation goes on here{session.profile && <>, as <b>{session.profile}</b></>}. You can move it to tmux later, and then use it here and there.
          </li>
          {busy && (
            <li className="text-level-warn">
              {subagents > 0 ? `If you stop it now, its ${subagents === 1 ? 'subagent ends' : `${subagents} subagents end`} too, with anything else it runs in the background.` : 'If you stop it now, anything it runs in the background ends too.'}
            </li>
          )}
          <li>{outlivesSparkMan ? 'A restart of SparkMan doesn’t interrupt it here.' : 'Here, a restart of SparkMan interrupts it. In tmux it doesn’t.'}</li>
        </ul>
        <DialogFooter className="max-md:[&>button]:h-11">
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          {busy && (
            <Button variant="destructive" disabled={taking} onClick={() => onTake(false)}>
              Stop it and take over
            </Button>
          )}
          <Button disabled={taking} onClick={() => onTake(busy)}>
            {busy ? 'Take over when it’s done' : 'Take over'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** What the window of a session in tmux shows right now. */
function useScreen(session: TerminalSession) {
  const { api, scope } = useProvider()
  return useQuery({ queryKey: [scope, 'terminals', session.id, 'screen'], queryFn: () => api.screen(session.id), enabled: session.tmux !== undefined, refetchInterval: 1500, retry: false })
}

/** Writes to a session in tmux and answers what it asks there: the same Claude serves the window and this page. */
function TmuxControls({ session, tmux, view, past, attachments, onTakeBack, onSend }: { session: TerminalSession; tmux: TmuxWindow; view: SessionView | null; past: ReactNode; attachments: Attachments; onTakeBack: () => void; onSend: (text: string, attached: Attachment[]) => Promise<unknown> }) {
  const { api, scope } = useProvider()
  const qc = useQueryClient()
  const items = view?.items
  const earlier = useMemo(() => (items ? sentTexts(items) : []), [items])
  const place = `tmux ${tmux.session}`
  const key = [scope, 'terminals', session.id, 'screen']
  const screen = useScreen(session)
  const refresh = () => qc.invalidateQueries({ queryKey: [scope, 'terminals'] })
  const answer = useMutation({
    mutationFn: (body: TerminalAnswerBody) => api.answerTerminal(session.id, body),
    onSuccess: (now) => {
      qc.setQueryData(key, now)
      void qc.invalidateQueries({ queryKey: [scope, 'terminals'], exact: true })
    },
    onError: (e: Error) => {
      onError(e)
      void refresh()
    },
  })
  const commands = useQuery({ queryKey: [scope, 'terminal-commands', session.id], queryFn: () => api.terminalCommands(session.id), select: toMenu, retry: false, staleTime: 60_000 })
  const stop = useMutation({ mutationFn: () => api.stopTerminal(session.id), onSuccess: refresh, onError })
  // a message for one that is starting waits on the server until it is up
  const starting = session.starting === true && screen.data?.blocked !== undefined
  const blocked = starting ? undefined : screen.data?.blocked ?? (screen.isError ? screen.error.message : undefined)
  const pick = useMutation({ mutationFn: (body: PickModelBody) => api.pickModel(session.id, body), onSettled: refresh, onError })
  const mode = useMutation({
    mutationFn: (to: HostMode) => api.setTerminalMode(session.id, to),
    onSuccess: (now) => qc.setQueryData(key, now),
    onError: (e: Error) => {
      onError(e)
      void refresh()
    },
  })
  // the list it is picked from is on screen for a moment: that isn't a question
  const open = screen.data && !screen.data.ready && !blocked && !starting && !pick.isPending ? screen.data : null
  const working = session.state === 'working'
  const wait = blocked ?? (open ? (open.title ? `Close ${open.title} first` : session.state === 'waiting' ? 'Answer the question first' : `Close what is open in ${place} first`) : undefined)
  return (
    <div className="relative flex min-h-0 flex-col" {...attachments.drop}>
      {attachments.dragging && (
        <div className="enter-fade pointer-events-none absolute inset-2 z-20 grid place-items-center rounded-lg border-2 border-dashed border-claude/60 bg-background/85 text-sm" data-testid="drop-here">
          <span className="flex items-center gap-2">
            <Paperclip className="size-4" />
            Drop files to attach them
          </span>
        </div>
      )}
      {open && <TerminalQuestion screen={open} place={place} asks={session.state === 'waiting'} busy={answer.isPending} onAnswer={(body) => answer.mutate(body)} />}
      <div className="shrink-0">
        <Composer
          sessionId={session.id}
          running={working && !starting}
          placeholder={starting ? 'Claude Code is starting. Messages wait.' : undefined}
          commands={commands.data ?? NO_COMMANDS}
          suggestion={null}
          attachments={attachments}
          blocked={wait}
          bar={view && <TerminalBar session={session} view={view} past={past} change={{ not: wait ?? (starting ? 'Claude Code is starting' : undefined), pick: { now: pick.isPending ? pick.variables : null, on: pick.mutate }, mode: { now: mode.isPending ? mode.variables : null, on: mode.mutate } }} />}
          earlier={earlier}
          onTakeBack={working && !wait && view && view.queued.length > 0 ? onTakeBack : undefined}
          onSend={onSend}
          onStop={() => stop.mutate()}
        />
      </div>
    </div>
  )
}

/** A session outside tmux: nothing can be typed into it from here, but it can move here. */
function TakeOver({ session, view, past, subagents }: { session: TerminalSession; view: SessionView | null; past: ReactNode; subagents: number }) {
  const { api, scope, name, reachable } = useProvider()
  const qc = useQueryClient()
  const [asking, setAsking] = useState(false)
  const refresh = () => Promise.all([qc.invalidateQueries({ queryKey: [scope, 'terminals'] }), qc.invalidateQueries({ queryKey: [scope, 'sessions'] })])
  const take = useMutation({
    mutationFn: (wait: boolean) => api.take(session.id, wait),
    onSuccess: async () => {
      setAsking(false)
      await refresh()
    },
    onError,
  })
  const cancel = useMutation({ mutationFn: () => api.cancelTake(session.id), onSuccess: refresh, onError })
  if (useContext(SmallBox)) return <OneLine>{session.taking ? `It moves here as soon as ${name} is done.` : session.state === 'waiting' ? `${name} waits for an answer.` : 'You’re watching.'}</OneLine>
  return (
    <div className="shrink-0 px-2 pb-1.5 md:px-4 md:pb-2" data-box="full">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-foreground/10 bg-surface-2 px-4 py-3 dark:bg-foreground/[0.09]">
        <p className="min-w-0 flex-1 basis-64 text-sm text-muted-foreground">
          {session.taking
            ? `It moves here as soon as ${name} is done.`
            : `${session.state === 'waiting' ? `${name} waits for an answer. Give it in the terminal, or take the session over.` : 'You’re watching. Answer it in its terminal, or take it over.'} ${reachable}`}
        </p>
        {session.taking ? (
          <Button variant="outline" onClick={() => cancel.mutate()} disabled={cancel.isPending}>
            Don’t take over
          </Button>
        ) : (
          <Button onClick={() => setAsking(true)} disabled={take.isPending}>
            <Hand />
            Take over
          </Button>
        )}
        <TakeOverDialog session={session} subagents={subagents} open={asking} taking={take.isPending} onOpenChange={setAsking} onTake={(wait) => take.mutate(wait)} />
      </div>
      {view && (
        <SessionBar>
          <TerminalBar session={session} view={view} past={past} />
        </SessionBar>
      )}
    </div>
  )
}

/** As Claude Code names them in its own window. */
const MODE_NAMES: Partial<Record<HostMode, string>> = { default: 'Manual mode', plan: 'Plan mode', auto: 'Auto mode', bypassPermissions: 'Bypass permissions' }
const MODES: ModeOption[] = CLAUDE_MODES.map((m) => ({ ...m, label: MODE_NAMES[m.value] ?? m.label }))

interface Changing<T> {
  now: T | null
  on: (to: T) => void
}

/** Where a session runs: its window, login and folder. */
export function Place({ tmux, profile, cwd, also = false }: { tmux?: TmuxWindow; profile?: string; cwd: string; /** it runs here, and is open there as well */ also?: boolean }) {
  const attach = tmux && `tmux attach -t ${/^[\w-]+$/.test(tmux.session) ? tmux.session : `'${tmux.session.replaceAll("'", `'\\''`)}'`}`
  const facts = [
    [also ? 'Also open in' : 'Runs in', tmux ? `tmux ${tmux.session}` : 'a terminal'],
    ...(profile ? [['Profile', profile]] : []),
    ['Folder', cwd],
  ]
  const phone = usePhone()
  return (
    <Popover modal={phone}>
      <PopoverTrigger asChild>
        <button type="button" className={cn(barButton, 'max-md:min-w-11 max-md:justify-center @roomy:shrink')} aria-label="Where it runs">
          {tmux ? <SquareTerminal className="size-4 shrink-0" /> : <Eye className="size-4 shrink-0" />}
          <span className="hidden truncate text-foreground @roomy:inline">{tmux ? `tmux ${tmux.session}` : 'Watching a terminal'}</span>
          <ChevronDown className="hidden size-3.5 shrink-0 @roomy:block" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" collisionPadding={12} className="phone-sheet w-80 max-w-[calc(100vw-1.5rem)] max-md:[--sheet-x:1rem]">
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
          {facts.map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="text-muted-foreground">{k}</dt>
              <dd className="min-w-0 break-all">{v}</dd>
            </div>
          ))}
        </dl>
        {attach && (
          <div className="flex items-center gap-2 rounded-md border bg-surface-2 py-1 pr-1 pl-2.5 font-mono text-xs">
            <span className="min-w-0 flex-1 break-all">{attach}</span>
            <CopyButton value={attach} />
          </div>
        )}
      </PopoverContent>
    </Popover>
  )
}

/** What Claude Code runs as and with in a terminal, as its last answer says; the mode is the one its window shows. */
function TerminalBar({ session, view, past, change }: { session: TerminalSession; view: SessionView; past: ReactNode; /** only in tmux: `now` is on its way, `not` says why nothing can be changed */ change?: { not?: string; pick: Changing<PickModelBody>; mode: Changing<HostMode> } }) {
  const { api, scope, features } = useProvider()
  const screen = useScreen(session).data
  const now = screen?.mode
  // a question covers it
  const [mode, setMode] = useState<HostMode | undefined>(now)
  if (now && now !== mode) setMode(now)
  const shown = change?.mode.now ?? now ?? mode ?? view.mode
  const pick = change?.pick
  const models = useQuery({ queryKey: [scope, 'terminal-models', session.profile], queryFn: () => api.terminalModels(session.id), enabled: change !== undefined, retry: false, staleTime: (q) => (q.state.data?.length ? 10 * 60_000 : 0) })
  // those of an agent whose models have names of their own
  const all = useQuery({ queryKey: [scope, 'models'], queryFn: () => api.models(), enabled: !change && features.picksModel, retry: false, staleTime: 10 * 60_000 })
  // the latest word on it: what is being changed, what was picked, and else what the last answer ran with
  const model = pick?.now?.model ?? view.picked?.model
  const effort = pick?.now?.effort ?? view.picked?.effort ?? (model ? null : view.effort)
  const list = models.data ?? all.data ?? (models.isError ? [] : undefined)
  const current = model ? list?.find((m) => m.displayName === model) : view.model ? currentModel(list ?? [], view.model) : undefined
  const label = model ?? (features.picksModel && current ? current.displayName : view.model ? modelLabel(view.model) : 'Model')
  return (
    <>
      <Place tmux={session.tmux} profile={session.profile} cwd={session.cwd} />
      {session.profile && (
        <span className="hidden min-w-0 items-center gap-1.5 px-2 text-[13px] text-muted-foreground @roomy:flex" title="Profile">
          <UserRound className="size-4 shrink-0" />
          <span className="truncate">{session.profile}</span>
        </span>
      )}
      {!features.profiles ? null : change ? (
        <ModePicker
          mode={shown}
          modes={MODES.filter((m) => m.value === shown || TERMINAL_MODES.some((t) => t === m.value && !screen?.lacks?.includes(t)))}
          title={change.not ?? 'Permission mode'}
          allowBypass={false}
          disabled={change.not !== undefined || change.mode.now !== null || change.pick.now !== null}
          onChange={change.mode.on}
        />
      ) : (
        <span className="truncate px-1.5 text-[13px] text-muted-foreground @roomy:px-2" title="Permission mode">
          {MODES.find((m) => m.value === shown)?.label ?? shown}
        </span>
      )}
      {past}
      <span className="ml-auto flex min-w-0 shrink-0 items-center gap-0.5 @roomy:gap-1">
        <NewVersion sessionId={session.id} update={session.update} restartFailed={session.restartFailed} busy={session.state !== 'idle' || session.subagents > 0} />
        {pick ? (
          <ModelMenu
            label={label}
            effort={effort}
            models={list}
            current={current}
            disabled={change?.not}
            busy={pick.now !== null}
            hint="Only for this session. A new effort counts from your next message. After a switch to another model, the next answer takes longer."
            onModel={(m) => pick.on({ model: m.displayName })}
            onEffort={(e) => pick.on({ effort: e })}
          />
        ) : (
          view.model && <ModelText label={label} effort={effort} />
        )}
        {view.model && <TerminalContext sessionId={session.id} model={view.model} tokens={view.contextTokens} />}
      </span>
    </>
  )
}

/** A session in a terminal: read along, look at its subagents, and write to it when it runs in tmux. */
export function TerminalPanel({ session }: { session: TerminalSession }) {
  const { api, scope } = useProvider()
  const qc = useQueryClient()
  const sessionId = session.id
  // the host says at once when a session starts, asks or gets done: the looks at it every few seconds are only for the rest
  const onTerminals = useCallback(
    async (sessions: TerminalSession[]) => {
      await qc.cancelQueries({ queryKey: [scope, 'terminals'], exact: true })
      qc.setQueryData([scope, 'terminals'], sessions)
      void qc.invalidateQueries({ queryKey: [scope, 'terminals', sessionId, 'screen'] })
      void qc.invalidateQueries({ queryKey: [scope, sessionId, 'subagents'] })
    },
    [qc, scope, sessionId],
  )
  const { load, reconnect } = useTranscript(api, sessionId, session.cwd, undefined, onTerminals)
  const view = load.status === 'ready' ? load.view : null
  const post = useCallback(
    async (text: string, attached: Attachment[]) => {
      try {
        await api.sendToTerminal(
          sessionId,
          text,
          attached.flatMap((a) => (a.kind === 'image' ? [a.image] : [])),
          attached.flatMap((a) => (a.kind === 'file' ? [a.file] : [])),
        )
      } catch (err) {
        onError(err as Error)
        throw err
      } finally {
        void qc.invalidateQueries({ queryKey: [scope, 'terminals'] })
      }
    },
    [api, qc, scope, sessionId],
  )
  const { sending, send, sent } = useOutbox(sessionId, view, post, session.firstFailed ? undefined : session.first)
  // a command that opened something has arrived, though the conversation only says so once that is closed
  const opened = useScreen(session).data?.ready === false
  const underway = useMemo(() => (opened ? sending.filter((o) => !o.text.startsWith('/')) : sending), [opened, sending])
  const { first, firstFailed } = session
  useEffect(() => {
    if (!first || !firstFailed || draftOf(sessionId).text.includes(first)) return
    putBack(sessionId, { text: first, items: [] })
    toast.error(firstFailed)
  }, [sessionId, first, firstFailed])
  const fileUrl = useCallback((name: string) => api.fileUrl(sessionId, name), [api, sessionId])
  const attachments = useAttachments(sessionId)
  const takeBack = useTakeBack(sessionId, attachments, () => api.takeBackInTerminal(sessionId))
  const stopShell = useCallback(() => api.stopShell(sessionId), [api, sessionId])
  const retryBlocked = useCallback((call: string) => api.retryBlocked(sessionId, call), [api, sessionId])
  const agents = useSubagents(session.id)
  const [agentId, setAgentId] = useState<string | null>(null)
  const agent = agents.find((a) => a.id === agentId)
  const past = <PastSubagents agents={agents} onOpen={setAgentId} />
  usePhoneMenu({ line: [folderName(session.cwd), session.tmux ? `tmux ${session.tmux.session}` : 'in a terminal'].join(' · '), actions: [] })

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="terminal-panel">
      {agent && <SubagentPanel key={agent.id} sessionId={session.id} agent={agent} cwd={session.cwd} deciding={false} canStop={false} onDecide={() => undefined} onBack={() => setAgentId(null)} />}
      {/* kept while a subagent is on screen: a half-written message must still be there afterwards */}
      <div className={cn('flex min-h-0 flex-1 flex-col', agent && 'hidden')}>
        <SubagentStrip agents={agents} asks={NOBODY} onOpen={setAgentId} />
        <ChatScroll latest={view ? `${view.lastSeq}` : ''} sent={sent}>
          {load.status === 'error' && <EmptyState title="Couldn’t read this conversation" description={load.message} action={<Button variant="outline" onClick={reconnect}>Try again</Button>} />}
          {load.status === 'loading' && <Skeleton className="h-24 w-full" />}
          {load.status === 'ready' && (
            <ChatFiles key={sessionId} sessionId={sessionId}>
              <ReplyTo>
                <Transcript view={{ ...load.view, state: session.state === 'working' ? 'running' : 'idle' }} sending={underway} since={session.since} readOnly agents={agents} fileUrl={fileUrl} onOpenAgent={setAgentId} onTakeBack={session.tmux && takeBack.mutate} takingBack={takeBack.isPending} onStopShell={stopShell} onRetryBlocked={retryBlocked} />
              </ReplyTo>
            </ChatFiles>
          )}
        </ChatScroll>
        {session.tmux ? <TmuxControls session={session} tmux={session.tmux} view={view} past={past} attachments={attachments} onTakeBack={takeBack.mutate} onSend={send} /> : <TakeOver session={session} view={view} past={past} subagents={agents.filter((a) => a.state === 'running').length} />}
      </div>
    </div>
  )
}

/** Go on with a SparkMan session in a terminal: in tmux from here, or by hand. */
export function ToTerminal({ sessionId, view, tmux, lookupOnly = false, menu }: { /** it opens from elsewhere, and has no button here */ menu?: { open: boolean; onOpenChange: (open: boolean) => void }; sessionId: string; view: SessionView; tmux?: TmuxWindow; /** here it has SparkMan's tools and nothing else */ lookupOnly?: boolean }) {
  const { api, scope, name } = useProvider()
  const qc = useQueryClient()
  const [own, setOwn] = useState(false)
  const { open, onOpenChange: setOpen } = menu ?? { open: own, onOpenChange: setOwn }
  const command = useQuery({ queryKey: [scope, sessionId, 'terminal', view.profile], queryFn: () => api.terminalCommand(sessionId), enabled: open && view.state !== 'running', retry: false })
  const move = useMutation({
    mutationFn: () => api.toTerminal(sessionId),
    onSuccess: async (to) => {
      setOpen(false)
      toast.success(`It goes on in tmux ${to.session}`)
      await Promise.all([qc.invalidateQueries({ queryKey: [scope, 'terminals'] }), qc.invalidateQueries({ queryKey: [scope, 'sessions'] })])
    },
    onError,
  })
  const working = view.state === 'running'
  return (
    <>
      {!menu && (
        <Button size="sm" variant="outline" className="h-7" onClick={() => setOpen(true)}>
          <SquareTerminal />
          {tmux ? 'Back to tmux' : 'To tmux'}
        </Button>
      )}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{tmux ? 'Back to tmux?' : 'Go on in tmux?'}</DialogTitle>
            <DialogDescription>
              {working ? `${name} is working. Stop it or wait for the answer first.` : command.error ? command.error.message : `It goes on in tmux${tmux ? ` ${tmux.session}` : ''}, with everything said here. After that you can use it there and on this page.`}
            </DialogDescription>
          </DialogHeader>
          {lookupOnly && <p className="text-sm">Here it only looks things up. In a terminal it can also run commands and change files, as any session there.</p>}
          {command.data && !working && (
            <>
              <p className="text-sm text-muted-foreground">Or start it yourself in any terminal on the host:</p>
              <div className="flex items-center gap-2 rounded-md border bg-surface-2 py-1.5 pr-1.5 pl-3 font-mono text-xs">
                <span className="min-w-0 flex-1 break-all">{command.data.command}</span>
                <CopyButton value={command.data.command} />
              </div>
            </>
          )}
          <DialogFooter className="max-md:[&>button]:h-11">
            <Button variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button onClick={() => move.mutate()} disabled={working || command.isError || move.isPending}>
              <SquareTerminal />
              {move.isPending ? 'Starting…' : 'Start it in tmux'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

/** Codex and omp: opens the session in a tmux window as well. It stays here, and both show the same. */
export function useOpenInTmux(sessionId: string) {
  const { api, scope } = useProvider()
  const qc = useQueryClient()
  return useMutation({
    mutationFn: () => api.openWindow(sessionId),
    onSuccess: async (to) => {
      toast.success(`Open in tmux ${to.session} as well`)
      await qc.invalidateQueries({ queryKey: [scope, 'sessions'] })
    },
    onError,
  })
}

export function OpenInTmux({ sessionId }: { sessionId: string }) {
  const open = useOpenInTmux(sessionId)
  return (
    <Button size="sm" variant="outline" className="h-7" onClick={() => open.mutate()} disabled={open.isPending}>
      <SquareTerminal />
      {open.isPending ? 'Opening…' : 'Open in tmux'}
    </Button>
  )
}
