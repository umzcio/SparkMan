import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ArrowUpCircle, LoaderCircle } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import type { Listed, RestartBody } from '@/host-sessions/protocol'
import { cn } from '@/lib/utils'
import { usePhone } from './phone'
import { useProvider } from './providers'
import { barButton } from './session-controls'

/** What a list says about a session whose window runs an older version of its agent than there is by now. */
export type Newer = Pick<Listed, 'update' | 'restartFailed'>

/** A later version of the agent is there than the one in this session's window: closes it and opens the same conversation again, when somebody wants that. */
export function NewVersion({ sessionId, update, restartFailed, busy }: Newer & { sessionId: string; /** it, or something it started, is at work or waits for an answer */ busy: boolean }) {
  const { api, scope, name } = useProvider()
  const qc = useQueryClient()
  const phone = usePhone()
  const [open, setOpen] = useState(false)
  const settled = () => Promise.all([qc.invalidateQueries({ queryKey: [scope, 'sessions'] }), qc.invalidateQueries({ queryKey: [scope, 'terminals'] })])
  const onError = (e: Error) => void toast.error(e.message)
  const restart = useMutation({
    mutationFn: (when: RestartBody['when']) => api.restart(sessionId, when),
    // by the end the list may know already, and `update` is gone
    onMutate: () => update?.to,
    onSuccess: (_, when, to) => {
      setOpen(false)
      if (when === 'now') toast.success(`${name} runs ${to ?? 'the new version'} now`)
    },
    onError,
    onSettled: settled,
  })
  const skip = useMutation({ mutationFn: (to: string) => api.mark(sessionId, { skip: to }), onSuccess: () => setOpen(false), onError, onSettled: settled })
  if (!update) return null
  const { from, to, restart: planned } = update
  const now = planned === 'now' || (restart.isPending && restart.variables === 'now')
  const pending = restart.isPending || skip.isPending
  return (
    <Popover open={open} onOpenChange={setOpen} modal={phone}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className={cn(barButton, 'text-brand hover:text-brand max-md:min-w-11 max-md:justify-center')}
          aria-label={now ? `${name} starts anew` : planned ? `${name} restarts with ${to} when it’s done` : `${name} ${to} is ready`}
          data-testid="new-version"
        >
          {now ? <LoaderCircle className="size-4 shrink-0 animate-spin" /> : <ArrowUpCircle className="size-4 shrink-0" />}
          <span className="hidden whitespace-nowrap tabular-nums @roomy:inline">{now ? 'Restarting…' : planned ? 'Restarts when done' : `${to} ready`}</span>
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" collisionPadding={12} className="phone-sheet w-80 max-w-[calc(100vw-1.5rem)] max-md:[--sheet-x:1rem]">
        <div className="flex flex-col gap-1">
          <p className="text-sm font-medium">{name} {to} is ready</p>
          <p className="text-xs text-muted-foreground tabular-nums">This session still runs {from}.</p>
        </div>
        <p className="text-xs text-muted-foreground">
          {planned === 'waiting'
            ? 'It restarts as soon as the reply, its subagents and its background commands are done.'
            : `A restart closes it and opens the same conversation in the same window${busy ? ', once the reply, its subagents and its background commands are done' : ''}. The first message afterwards can use more of your plan when the conversation is long.`}
        </p>
        {restartFailed && <p className="text-xs wrap-anywhere text-level-error" role="alert">The restart didn’t work: {restartFailed}</p>}
        <div className="flex flex-wrap items-center gap-2">
          {planned === 'waiting' ? (
            <Button size="sm" variant="outline" disabled={pending} onClick={() => restart.mutate('never')}>Don’t restart</Button>
          ) : (
            <>
              <Button size="sm" disabled={pending || now} onClick={() => restart.mutate(busy ? 'done' : 'now')}>
                {busy ? 'Restart when it’s done' : 'Restart now'}
              </Button>
              <Button size="sm" variant="ghost" className="text-muted-foreground" disabled={pending || now} title={`Nothing more about ${to} here`} onClick={() => skip.mutate(to)}>Not now</Button>
            </>
          )}
        </div>
      </PopoverContent>
    </Popover>
  )
}
