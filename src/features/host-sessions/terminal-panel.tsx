import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Eye, FolderOpen, Hand, Paperclip, SquareTerminal, UserRound } from 'lucide-react'
import { useCallback, useState } from 'react'
import { toast } from 'sonner'
import type { Attachment } from '@/host-sessions/attachments'
import { type HostMode, type TerminalAnswerBody, type TerminalSession, type TmuxWindow } from '@/host-sessions/protocol'
import type { SessionView } from '@/host-sessions/reduce-events'
import { useTranscript } from '@/host-sessions/use-host-session'
import { CopyButton } from '@/components/copy-button'
import { EmptyState } from '@/components/query-state'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'
import { ChatScroll } from './chat-scroll'
import { Composer } from './composer'
import { useProvider } from './providers'
import { TerminalContext } from './session-controls'
import { modelLabel, PastSubagents, SubagentPanel, SubagentStrip, useSubagents } from './subagents'
import { TerminalQuestion } from './terminal-question'
import { Transcript } from './transcript'
import { useAttachments } from './use-attachments'
import { useOutbox } from './use-outbox'

const NOBODY: ReadonlyMap<string, unknown> = new Map()
const onError = (e: Error) => toast.error(e.message)

/** The sessions in terminals on the host; none for Codex, and on a server that can't look. */
export function useTerminals(): { terminals: TerminalSession[]; /** false until the host has said which there are */ known: boolean } {
  const { api, id, features } = useProvider()
  const q = useQuery({ queryKey: [id, 'terminals'], queryFn: api.terminals, enabled: features.terminals, refetchInterval: 2500, retry: false })
  return { terminals: q.data ?? [], known: !features.terminals || !q.isPending }
}

function TakeOverDialog({ session, subagents, open, taking, onOpenChange, onTake }: { session: TerminalSession; subagents: number; open: boolean; taking: boolean; onOpenChange: (open: boolean) => void; onTake: (wait: boolean) => void }) {
  const { name } = useProvider()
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
          <li>Claude Code ends in its terminal.</li>
          <li>
            The whole conversation goes on here, as <b>{session.profile}</b>. You can move it to tmux later, and then use it here and there.
          </li>
          {busy && (
            <li className="text-level-warn">
              {subagents > 0 ? `If you stop it now, its ${subagents === 1 ? 'subagent ends' : `${subagents} subagents end`} too, with anything else it runs in the background.` : 'If you stop it now, anything it runs in the background ends too.'}
            </li>
          )}
          <li>Here, a restart of SparkMan interrupts it. In tmux it doesn’t.</li>
        </ul>
        <DialogFooter>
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
  const { api, id } = useProvider()
  return useQuery({ queryKey: [id, 'terminals', session.id, 'screen'], queryFn: () => api.screen(session.id), enabled: session.tmux !== undefined, refetchInterval: 1500, retry: false })
}

/** Writes to a session in tmux and answers what it asks there: the same Claude serves the window and this page. */
function TmuxControls({ session, tmux, onSend }: { session: TerminalSession; tmux: TmuxWindow; onSend: (text: string, attached: Attachment[]) => Promise<unknown> }) {
  const { api, id, name } = useProvider()
  const qc = useQueryClient()
  const attachments = useAttachments()
  const place = `tmux ${tmux.session}`
  const key = [id, 'terminals', session.id, 'screen']
  const screen = useScreen(session)
  const refresh = () => qc.invalidateQueries({ queryKey: [id, 'terminals'] })
  const answer = useMutation({
    mutationFn: (body: TerminalAnswerBody) => api.answerTerminal(session.id, body),
    onSuccess: (now) => {
      qc.setQueryData(key, now)
      void qc.invalidateQueries({ queryKey: [id, 'terminals'], exact: true })
    },
    onError: (e: Error) => {
      onError(e)
      void refresh()
    },
  })
  const stop = useMutation({ mutationFn: () => api.stopTerminal(session.id), onSuccess: refresh, onError })
  const blocked = screen.data?.blocked ?? (screen.isError ? screen.error.message : undefined)
  const open = screen.data && !screen.data.ready && !blocked ? screen.data : null
  const working = session.state === 'working'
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
          running={working}
          commands={[]}
          suggestion={null}
          attachments={attachments}
          placeholder={working ? `${name} is working. Your message waits its turn.` : `Message ${name} in ${place}`}
          blocked={blocked ?? (open ? (session.state === 'waiting' ? 'Answer the question first' : `Close what is open in ${place} first`) : undefined)}
          onSend={onSend}
          onStop={() => stop.mutate()}
        />
      </div>
    </div>
  )
}

/** A session outside tmux: nothing can be typed into it from here, but it can move here. */
function TakeOver({ session, subagents }: { session: TerminalSession; subagents: number }) {
  const { api, id } = useProvider()
  const qc = useQueryClient()
  const [asking, setAsking] = useState(false)
  const refresh = () => Promise.all([qc.invalidateQueries({ queryKey: [id, 'terminals'] }), qc.invalidateQueries({ queryKey: [id, 'sessions'] })])
  const take = useMutation({
    mutationFn: (wait: boolean) => api.take(session.id, wait),
    onSuccess: async () => {
      setAsking(false)
      await refresh()
    },
    onError,
  })
  const cancel = useMutation({ mutationFn: () => api.cancelTake(session.id), onSuccess: refresh, onError })
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-t px-4 py-3">
      <p className="min-w-0 flex-1 basis-64 text-sm text-muted-foreground">
        {session.taking
          ? 'It moves here as soon as Claude is done.'
          : `${session.state === 'waiting' ? 'Claude waits for an answer. Give it in the terminal, or take the session over.' : 'You’re watching. Answer it in its terminal, or take it over.'} Sessions in tmux can be written to from here.`}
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
  )
}

/** The names Claude Code has for them in its own window. */
const MODE_NAMES: Partial<Record<HostMode, string>> = { default: 'Manual mode', acceptEdits: 'Accept edits', plan: 'Plan mode', auto: 'Auto mode', dontAsk: 'Don’t ask', bypassPermissions: 'Bypass permissions' }

/** What Claude Code runs with in a terminal, as its last answer says; the mode is the one its window shows. */
function Facts({ session, view, model }: { session: TerminalSession; view: SessionView; model: string }) {
  const now = useScreen(session).data?.mode
  // a question covers it
  const [mode, setMode] = useState<HostMode | undefined>(now)
  if (now && now !== mode) setMode(now)
  const shown = now ?? mode ?? view.mode
  return (
    <span className="flex flex-1 items-center gap-3" data-testid="terminal-facts">
      <span className="text-foreground" title={model}>
        {modelLabel(model)}
      </span>
      {view.effort && <span title="How hard Claude thinks before it answers">{view.effort} effort</span>}
      <span title="Permission mode">
        {MODE_NAMES[shown] ?? shown}
      </span>
      <span className="-mr-2 ml-auto">
        <TerminalContext sessionId={session.id} model={model} tokens={view.contextTokens} />
      </span>
    </span>
  )
}

/** A session in a terminal: read along, look at its subagents, and write to it when it runs in tmux. */
export function TerminalPanel({ session }: { session: TerminalSession }) {
  const { api, id, Mark } = useProvider()
  const qc = useQueryClient()
  const sessionId = session.id
  // the host says at once when a session starts, asks or gets done: the looks at it every few seconds are only for the rest
  const onTerminals = useCallback(
    async (sessions: TerminalSession[]) => {
      await qc.cancelQueries({ queryKey: [id, 'terminals'], exact: true })
      qc.setQueryData([id, 'terminals'], sessions)
      void qc.invalidateQueries({ queryKey: [id, 'terminals', sessionId, 'screen'] })
      void qc.invalidateQueries({ queryKey: [id, sessionId, 'subagents'] })
    },
    [qc, id, sessionId],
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
        void qc.invalidateQueries({ queryKey: [id, 'terminals'] })
      }
    },
    [api, qc, id, sessionId],
  )
  const { sending, send, sent } = useOutbox(sessionId, view, post)
  const fileUrl = useCallback((name: string) => api.fileUrl(sessionId, name), [api, sessionId])
  const agents = useSubagents(session.id)
  const [agentId, setAgentId] = useState<string | null>(null)
  const agent = agents.find((a) => a.id === agentId)

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="terminal-panel">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b px-4 py-2.5 text-xs text-muted-foreground">
        <Badge variant="outline" className="gap-1.5 border-level-info/40 text-level-info">
          {session.tmux ? <SquareTerminal className="size-3" /> : <Eye className="size-3" />}
          {session.tmux ? `tmux ${session.tmux.session}` : 'Watching a terminal'}
        </Badge>
        <span className="flex items-center gap-1.5">
          <UserRound className="size-3.5" />
          {session.profile}
        </span>
        <span className="hidden min-w-0 items-center gap-1.5 font-mono sm:flex">
          <FolderOpen className="size-3.5 shrink-0" />
          <span className="truncate">{session.cwd}</span>
        </span>
        {!agent && <PastSubagents agents={agents} onOpen={setAgentId} />}
        <span className="flex w-full items-center gap-3 whitespace-nowrap sm:ml-auto sm:w-auto">
          {session.state === 'working' && (
            <span className="hidden items-center gap-1.5 text-claude sm:flex" data-testid="session-running">
              <Mark className="spin-slow size-3" label={null} />
              working
            </span>
          )}
          {view?.model && <Facts session={session} view={view} model={view.model} />}
        </span>
      </div>
      {agent && <SubagentPanel key={agent.id} sessionId={session.id} agent={agent} cwd={session.cwd} deciding={false} canStop={false} onDecide={() => undefined} onBack={() => setAgentId(null)} />}
      {/* kept while a subagent is on screen: a half-written message must still be there afterwards */}
      <div className={cn('flex min-h-0 flex-1 flex-col', agent && 'hidden')}>
        <SubagentStrip agents={agents} asks={NOBODY} onOpen={setAgentId} />
        <ChatScroll latest={view ? `${view.lastSeq}` : ''} sent={sent}>
          {load.status === 'error' && <EmptyState title="Couldn’t read this conversation" description={load.message} action={<Button variant="outline" onClick={reconnect}>Try again</Button>} />}
          {load.status === 'loading' && <Skeleton className="h-24 w-full" />}
          {load.status === 'ready' && <Transcript key={sessionId} view={{ ...load.view, state: session.state === 'working' ? 'running' : 'idle' }} sending={sending} since={session.since} readOnly agents={agents} fileUrl={fileUrl} onOpenAgent={setAgentId} />}
        </ChatScroll>
        {session.tmux ? <TmuxControls session={session} tmux={session.tmux} onSend={send} /> : <TakeOver session={session} subagents={agents.filter((a) => a.state === 'running').length} />}
      </div>
    </div>
  )
}

/** Go on with a SparkMan session in a terminal: in tmux from here, or by hand. */
export function ToTerminal({ sessionId, view, tmux }: { sessionId: string; view: SessionView; tmux?: TmuxWindow }) {
  const { api, id, name } = useProvider()
  const qc = useQueryClient()
  const [open, setOpen] = useState(false)
  const command = useQuery({ queryKey: [id, sessionId, 'terminal', view.profile], queryFn: () => api.terminalCommand(sessionId), enabled: open && view.state !== 'running', retry: false })
  const move = useMutation({
    mutationFn: () => api.toTerminal(sessionId),
    onSuccess: async (to) => {
      setOpen(false)
      toast.success(`It goes on in tmux ${to.session}`)
      await Promise.all([qc.invalidateQueries({ queryKey: [id, 'terminals'] }), qc.invalidateQueries({ queryKey: [id, 'sessions'] })])
    },
    onError,
  })
  const working = view.state === 'running'
  return (
    <>
      <Button size="sm" variant="outline" className="h-7" onClick={() => setOpen(true)}>
        <SquareTerminal />
        {tmux ? 'Back to tmux' : 'To tmux'}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{tmux ? 'Back to tmux?' : 'Go on in tmux?'}</DialogTitle>
            <DialogDescription>
              {working ? `${name} is working. Stop it or wait for the answer first.` : command.error ? command.error.message : `It goes on in tmux${tmux ? ` ${tmux.session}` : ''}, with everything said here. After that you can use it there and on this page.`}
            </DialogDescription>
          </DialogHeader>
          {command.data && !working && (
            <>
              <p className="text-sm text-muted-foreground">Or start it yourself in any terminal on the host:</p>
              <div className="flex items-center gap-2 rounded-md border bg-surface-2 py-1.5 pr-1.5 pl-3 font-mono text-xs">
                <span className="min-w-0 flex-1 break-all">{command.data.command}</span>
                <CopyButton value={command.data.command} />
              </div>
            </>
          )}
          <DialogFooter>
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
