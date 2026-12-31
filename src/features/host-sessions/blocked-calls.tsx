import { useMutation } from '@tanstack/react-query'
import { ShieldAlert, X } from 'lucide-react'
import { useState } from 'react'
import { isAway, putAway } from '@/host-sessions/blocked-away'
import type { BlockedCall } from '@/host-sessions/protocol'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { CopyAction } from './copy-action'
import { useProvider } from './providers'
import { Chevron, Unfold } from './steps'
import { When } from './when'


/** Something auto mode refused, whole, with the way to allow it to be tried again. */
function Blocked({ call, onRetry, onHide }: { call: BlockedCall; onRetry: () => Promise<unknown>; onHide: () => void }) {
  const { name } = useProvider()
  const retry = useMutation({ mutationFn: onRetry })
  const allowed = call.state === 'allowed'
  return (
    <div className="enter-fade-up group/blocked overflow-hidden rounded-lg border border-level-warn/50 bg-level-warn/10 text-sm md:ml-7" data-testid="blocked-call">
      <div className="flex items-start gap-2 px-3 pt-2.5">
        <ShieldAlert className="mt-0.5 size-4 shrink-0 text-level-warn" />
        <div className="min-w-0 flex-1">
          <p className="font-medium">
            {call.again ? 'Auto mode blocked this again' : 'Auto mode blocked this'}
            {call.reason && <span className="font-normal text-muted-foreground"> · {call.reason}</span>}
          </p>
          {(call.description || call.agent) && <p className="truncate text-xs text-muted-foreground">{[call.description, call.agent && `subagent ${call.agent}`].filter(Boolean).join(' · ')}</p>}
        </div>
        <When at={call.at} className="mt-0.5 shrink-0 text-[11px] text-muted-foreground" />
        <Button size="icon" variant="ghost" className="-mt-1 -mr-1 size-7 shrink-0 text-muted-foreground max-md:size-11" onClick={onHide} aria-label="Hide" title="Hide">
          <X className="size-4" />
        </Button>
      </div>
      <div className="relative mx-3 mt-2">
        <pre className="max-h-60 overflow-auto rounded-md bg-surface-2 px-3 py-2 pr-10 font-mono text-xs leading-relaxed break-words whitespace-pre-wrap" tabIndex={0} data-testid="blocked-command">{call.command}</pre>
        <CopyAction label="Copy command" what={() => ({ text: call.command })} className="absolute top-1 right-1 group-hover/blocked:opacity-100" />
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5">
        {!allowed && (
          <Button size="sm" variant="outline" className="max-md:h-11 max-md:px-4" disabled={retry.isPending} onClick={() => retry.mutate()}>
            {retry.isPending ? 'Allowing…' : call.again ? 'Allow another retry' : 'Allow a retry'}
          </Button>
        )}
        <p className={cn('min-w-0 flex-1 basis-56 text-xs', retry.error ? 'text-level-error' : 'text-muted-foreground')} role={retry.error ? 'alert' : undefined}>
          {retry.error ? retry.error.message : allowed
            ? `You allowed a retry. Auto mode checks it again when ${name} runs it.`
            : call.again
              ? 'You had allowed it, but auto mode has the last word. To run it yourself, send it with ! in front.'
              : `${name}${call.agent ? ' itself' : ''} may run exactly this once more. Auto mode checks it again.`}
        </p>
      </div>
    </div>
  )
}

/** What auto mode refused since somebody last wrote something: one line below the conversation, which opens. */
export function BlockedCalls({ calls, onRetry }: { calls: BlockedCall[]; onRetry: (id: string) => Promise<unknown> }) {
  const [open, setOpen] = useState(false)
  const [, hidden] = useState(0)
  const left = calls.filter((c) => !isAway(c.id))
  if (left.length === 0) return null
  const hide = (...ids: string[]) => {
    putAway(ids)
    hidden((n) => n + 1)
  }
  const [{ description, command }] = left
  return (
    <div data-testid="blocked-calls">
      <div className="enter-fade flex max-w-2xl items-center gap-1 text-sm text-muted-foreground md:ml-7">
        <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="flex min-w-0 items-center gap-1.5 py-1 text-left transition-colors duration-150 hover:text-foreground max-md:min-h-11" data-testid="blocked-line">
          <ShieldAlert className="size-3.5 shrink-0 text-level-warn" />
          <span className="min-w-0 truncate">{left.length === 1 ? `Auto mode blocked: ${description ?? command.split('\n')[0]}` : `Auto mode blocked ${left.length} actions`}</span>
          <Chevron open={open} />
        </button>
        <Button size="icon" variant="ghost" className="size-6 shrink-0 text-muted-foreground max-md:size-11" onClick={() => hide(...left.map((c) => c.id))} aria-label={left.length === 1 ? 'Hide it' : 'Hide all'} title={left.length === 1 ? 'Hide it' : 'Hide all'}>
          <X className="size-3.5" />
        </Button>
      </div>
      <Unfold open={open}>
        {() => (
          <div className="flex flex-col gap-3 pt-1.5">
            {left.map((c) => (
              <Blocked key={c.id} call={c} onRetry={() => onRetry(c.id)} onHide={() => hide(c.id)} />
            ))}
          </div>
        )}
      </Unfold>
    </div>
  )
}
