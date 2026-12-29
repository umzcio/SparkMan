import { useMutation } from '@tanstack/react-query'
import { Square, SquareTerminal } from 'lucide-react'
import { useLayoutEffect, useRef } from 'react'
import { toast } from 'sonner'
import type { ShellRun } from '@/host-sessions/protocol'
import type { ShellText } from '@/host-sessions/shell'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { CopyAction } from './copy-action'
import { useProvider } from './providers'
import { Elapsed } from './steps'
import { When } from './when'

const LINK = /(https?:\/\/[^\s<>"'`]*[^\s<>"'`.,;:!?)\]}])/

/** What a command printed: a sign-in gives a link to open. */
function Printed({ text }: { text: string }) {
  return text.split(LINK).map((part, i) =>
    i % 2 ? (
      <a key={i} href={part} target="_blank" rel="noreferrer" className="text-foreground underline underline-offset-2 hover:no-underline">
        {part}
      </a>
    ) : (
      part
    ),
  )
}

/** A command somebody ran in the session, with what it printed; `run`: it isn't part of the conversation yet, or never will be. */
export function ShellBlock({ command, output, cut, at, fresh, itemKey, run }: ShellText & { cut?: boolean; at?: number; fresh?: boolean; itemKey?: string; run?: ShellRun & { onStop: () => Promise<unknown> } }) {
  const { name } = useProvider()
  const box = useRef<HTMLPreElement>(null)
  /** somebody went up in it to read */
  const away = useRef(false)
  useLayoutEffect(() => {
    if (run && box.current && !away.current) box.current.scrollTop = box.current.scrollHeight
  }, [output, run])
  const stop = useMutation({ mutationFn: async () => run?.onStop(), onError: (e: Error) => toast.error(e.message) })
  const running = run?.state === 'running'
  return (
    <div className={cn('group/shell overflow-hidden rounded-lg border bg-card md:ml-7', fresh && 'enter-fade-up')} data-message={itemKey} data-testid={run ? 'shell-run' : 'shell-block'}>
      <div className="flex items-start gap-2 px-3 py-2 text-xs">
        <SquareTerminal className="mt-px size-3.5 shrink-0 text-muted-foreground" aria-label="You ran" />
        <span className="line-clamp-6 min-w-0 flex-1 font-mono break-words whitespace-pre-wrap" data-testid="shell-command">{command}</span>
        <span className="-my-1 flex shrink-0 items-center gap-1.5 text-muted-foreground">
          {command && <CopyAction label="Copy command" what={() => ({ text: command })} className="group-hover/shell:opacity-100" />}
          {running && <Elapsed since={run.at} />}
          {running && (
            <Button size="sm" variant="outline" className="h-6 px-2 text-xs max-md:h-9 max-md:px-3" onClick={() => stop.mutate()} disabled={stop.isPending || stop.isSuccess}>
              <Square className="size-2.5 fill-current" />
              Stop
            </Button>
          )}
          {!run && at && <When at={at} className="text-[11px]" />}
        </span>
      </div>
      {output !== undefined && output !== '' && (
        <div className="relative border-t">
          <pre
            ref={box}
            onScroll={(e) => (away.current = e.currentTarget.scrollHeight - e.currentTarget.scrollTop - e.currentTarget.clientHeight > 24)}
            className="max-h-80 overflow-auto px-3 py-2 pr-10 font-mono text-xs break-words whitespace-pre-wrap"
            data-testid="shell-output"
          >
            {cut && <span className="text-muted-foreground">[…]{'\n'}</span>}
            <Printed text={output} />
          </pre>
          <CopyAction label="Copy output" what={() => ({ text: output })} className="absolute top-1.5 right-1.5 group-hover/shell:opacity-100" />
        </div>
      )}
      {(run || output === '') && (
        <p className={cn('border-t px-3 py-1.5 text-xs text-muted-foreground', run?.state === 'untold' && 'text-level-warn')} data-testid="shell-note">
          {running ? (output ? `${name} gets this when it’s done.` : 'Nothing printed yet.') : run?.state === 'stopped' ? `Stopped. ${name} hasn’t seen it.` : run ? `It’s done, but ${name} couldn’t be told: ${run.error}` : 'It printed nothing.'}
        </p>
      )}
    </div>
  )
}
