import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Eye, FolderOpen, Hand, Paperclip, SquareTerminal, UserRound } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import type { Attachment } from '@/host-sessions/attachments'
import type { TerminalAnswerBody, TerminalSession, TmuxWindow } from '@/host-sessions/protocol'
import type { SessionView } from '@/host-sessions/reduce-events'
import { useTranscript } from '@/host-sessions/use-host-session'
import { CopyButton } from '@/components/copy-button'
import { EmptyState } from '@/components/query-state'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'
import { Composer } from './composer'
import { useProvider } from './providers'
import { SubagentPanel, SubagentStrip, useSubagents } from './subagents'
import { TerminalQuestion } from './terminal-question'
import { Transcript } from './transcript'
import { useAttachments } from './use-attachments'

const NOBODY: ReadonlyMap<string, unknown> = new Map()
const onError = (e: Error) => toast.error(e.message)

/** The sessions in terminals on the host; none for Codex, and on a server that can't look. */
export function useTerminals(): TerminalSession[] {
  const { api, id, features } = useProvider()
  const q = useQuery({ queryKey: [id, 'terminals'], queryFn: api.terminals, enabled: features.terminals, refetchInterval: 2500, retry: false })
  return q.data ?? []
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

/** Writes to a session in tmux and answers what it asks there: the same Claude serves the window and this page. */
function TmuxControls({ session, tmux }: { session: TerminalSession; tmux: TmuxWindow }) {
  const { api, id, name } = useProvider()
  const qc = useQueryClient()
  const attachments = useAttachments()
  const place = `tmux ${tmux.session}`
  const key = [id, 'terminals', session.id, 'screen']
  const screen = useQuery({ queryKey: key, queryFn: () => api.screen(session.id), refetchInterval: 1500, retry: false })
  const refresh = () => qc.invalidateQueries({ queryKey: [id, 'terminals'] })
  const send = useMutation({
    mutationFn: (v: { text: string; attached: Attachment[] }) =>
      api.sendToTerminal(
        session.id,
        v.text,
        v.attached.flatMap((a) => (a.kind === 'image' ? [a.image] : [])),
        v.attached.flatMap((a) => (a.kind === 'file' ? [a.file] : [])),
      ),
    onSuccess: refresh,
    onError,
  })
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
          sending={send.isPending}
          commands={[]}
          suggestion={null}
          attachments={attachments}
          placeholder={working ? `${name} is working in ${place}. What you send now waits until it gets there.` : `Message ${name} in ${place}`}
          blocked={blocked ?? (open ? (session.state === 'waiting' ? 'Answer the question first' : `Close what is open in ${place} first`) : undefined)}
          onSend={(text, attached) => send.mutateAsync({ text, attached })}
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

/** A session in a terminal: read along, look at its subagents, and write to it when it runs in tmux. */
export function TerminalPanel({ session }: { session: TerminalSession }) {
  const { api, Mark } = useProvider()
  const { load, reconnect } = useTranscript(api, session.id, session.cwd)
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
        <span className="flex min-w-0 items-center gap-1.5 font-mono">
          <FolderOpen className="size-3.5 shrink-0" />
          <span className="truncate">{session.cwd}</span>
        </span>
        {session.state === 'working' && (
          <span className="ml-auto flex items-center gap-1.5 text-claude" data-testid="session-running">
            <Mark className="spin-slow size-3" label={null} />
            working
          </span>
        )}
      </div>
      {agent && <SubagentPanel key={agent.id} sessionId={session.id} agent={agent} cwd={session.cwd} deciding={false} canStop={false} onDecide={() => undefined} onBack={() => setAgentId(null)} />}
      {/* kept while a subagent is on screen: a half-written message must still be there afterwards */}
      <div className={cn('flex min-h-0 flex-1 flex-col', agent && 'hidden')}>
        <SubagentStrip agents={agents} asks={NOBODY} onOpen={setAgentId} />
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
          {load.status === 'error' && <EmptyState title="Couldn’t read this conversation" description={load.message} action={<Button variant="outline" onClick={reconnect}>Try again</Button>} />}
          {load.status === 'loading' && <Skeleton className="h-24 w-full" />}
          {load.status === 'ready' && <Transcript view={{ ...load.view, state: session.state === 'working' ? 'running' : 'idle' }} readOnly agents={agents} fileUrl={(name) => api.fileUrl(session.id, name)} onOpenAgent={setAgentId} />}
        </div>
        {session.tmux ? <TmuxControls session={session} tmux={session.tmux} /> : <TakeOver session={session} subagents={agents.filter((a) => a.state === 'running').length} />}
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
