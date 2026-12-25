import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Play, SquareTerminal } from 'lucide-react'
import { useCallback, useContext, useState } from 'react'
import { toast } from 'sonner'
import { EmptyState } from '@/components/query-state'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import type { PastSession, SessionSummary } from '@/host-sessions/protocol'
import { useTranscript } from '@/host-sessions/use-host-session'
import { formatRelative } from '@/lib/format'
import { cn } from '@/lib/utils'
import { ChatFiles } from './chat-files'
import { ChatScroll } from './chat-scroll'
import { useProvider } from './providers'
import { OneLine, SessionRow, SmallBox, useRowLook } from './split-view'
import { PastSubagents, SubagentPanel, useSubagents } from './subagents'
import { Transcript } from './transcript'

/** Sessions that ended; `changes` is whatever says that one may have come or gone. */
export function usePast(enabled: boolean, changes: string) {
  const { api, id } = useProvider()
  return useQuery({ queryKey: [id, 'past', changes], queryFn: api.past, enabled, refetchInterval: 60_000, placeholderData: (before: PastSession[] | undefined) => before })
}

const FEW = 5

export function PastList({ sessions, selected, onSelect }: { sessions: PastSession[]; selected: string | null; onSelect: (id: string) => void }) {
  const [all, setAll] = useState(false)
  const now = Date.now()
  const look = useRowLook()
  const shown = all ? sessions : sessions.filter((s, i) => i < FEW || look(s.id))
  return (
    <>
      <ul className="flex flex-col gap-1">
        {shown.map((s) => (
          <li key={s.id}>
            <SessionRow id={s.id} title={s.title}>
              <button
                type="button"
                onClick={() => onSelect(s.id)}
                aria-current={s.id === selected}
                data-testid="past-item"
                title={s.cwd}
                className={cn('w-full rounded-lg px-2.5 py-1.5 text-left transition-colors duration-150 hover:bg-muted/50 active:scale-[0.99]', look(s.id))}
              >
                <div className="truncate text-sm">{s.title}</div>
                <div className="truncate text-xs text-muted-foreground">
                  {formatRelative(s.updatedAt, now)} · {s.cwd}
                </div>
              </button>
            </SessionRow>
          </li>
        ))}
      </ul>
      {sessions.length > FEW && (
        <Button variant="ghost" size="sm" className="mt-1 w-full text-muted-foreground" onClick={() => setAll(!all)}>
          {all ? 'Show fewer' : `Show all ${sessions.length}`}
        </Button>
      )}
    </>
  )
}

/** A session that ended, to read, and to go on with here or in tmux. */
export function PastPanel({ session }: { session: PastSession }) {
  const { api, id } = useProvider()
  const qc = useQueryClient()
  const { load, reconnect } = useTranscript(api, session.id, session.cwd)
  const fileUrl = useCallback((name: string) => api.fileUrl(session.id, name), [api, session.id])
  const agents = useSubagents(session.id)
  const [agentId, setAgentId] = useState<string | null>(null)
  const agent = agents.find((a) => a.id === agentId)
  const refresh = () => Promise.all(['terminals', 'sessions', 'past'].map((key) => qc.invalidateQueries({ queryKey: [id, key] })))
  const onError = (e: Error) => {
    toast.error(e.message)
    void refresh()
  }
  const here = useMutation({
    mutationFn: () => api.resume(session.id),
    onSuccess: (s) => {
      // it is one of ours now: the same page goes on with it
      qc.setQueryData([id, 'sessions'], (all: SessionSummary[] | undefined) => [s, ...(all ?? []).filter((x) => x.id !== s.id)])
      return refresh()
    },
    onError,
  })
  const tmux = useMutation({
    mutationFn: () => api.resumeInTmux(session.id),
    onSuccess: (to) => {
      toast.success(`It goes on in tmux ${to.session}`)
      return refresh()
    },
    onError,
  })
  const busy = here.isPending || tmux.isPending
  const small = useContext(SmallBox)
  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="past-panel">
      {agent && <SubagentPanel key={agent.id} sessionId={session.id} agent={agent} cwd={session.cwd} deciding={false} canStop={false} onDecide={() => undefined} onBack={() => setAgentId(null)} />}
      <div className={cn('flex min-h-0 flex-1 flex-col', agent && 'hidden')}>
        <ChatScroll latest={load.status === 'ready' ? `${load.view.lastSeq}` : ''} sent={0}>
          {load.status === 'error' && <EmptyState title="Couldn’t read this conversation" description={load.message} action={<Button variant="outline" onClick={reconnect}>Try again</Button>} />}
          {load.status === 'loading' && <Skeleton className="h-24 w-full" />}
          {load.status === 'ready' && (
            <ChatFiles sessionId={session.id}>
              <Transcript view={{ ...load.view, state: 'idle' }} readOnly agents={agents} fileUrl={fileUrl} onOpenAgent={setAgentId} />
            </ChatFiles>
          )}
        </ChatScroll>
        {small ? (
          <OneLine>Ended. Last used {formatRelative(session.updatedAt, Date.now())}.</OneLine>
        ) : (
          <div className="shrink-0 px-2 pb-2 md:px-4 md:pb-3" data-box="full">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-foreground/10 bg-surface-2 px-4 py-3 dark:bg-foreground/[0.09]">
              <div className="min-w-0 flex-1 basis-56 text-sm text-muted-foreground">
                <p>
                  Ended. Last used {formatRelative(session.updatedAt, Date.now())}, in <code className="font-mono text-xs wrap-anywhere">{session.cwd}</code>.
                </p>
                <PastSubagents agents={agents} onOpen={setAgentId} />
              </div>
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" onClick={() => tmux.mutate()} disabled={busy}>
                  <SquareTerminal />
                  {tmux.isPending ? 'Starting…' : 'Resume in tmux'}
                </Button>
                <Button onClick={() => here.mutate()} disabled={busy}>
                  <Play />
                  Resume here
                </Button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
