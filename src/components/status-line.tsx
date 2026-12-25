import type { ReactNode } from 'react'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'

export type StatusTone = 'ok' | 'warn' | 'error' | 'info' | 'muted'

export interface StatusItem {
  /** the fact, e.g. "11 online" */
  text: string
  /** colours the dot; omit for no dot */
  tone?: StatusTone
}

const DOT: Record<StatusTone, string> = {
  ok: 'bg-brand',
  warn: 'bg-level-warn',
  error: 'bg-level-error',
  info: 'bg-level-info',
  muted: 'bg-muted-foreground/60',
}

/** With the dot before it, where both have to go together. */
const Fact = ({ together, children }: { together: boolean; children: ReactNode }) => (together ? <span className="inline-flex h-5 items-center gap-x-2">{children}</span> : children)

/** A page's live subtitle: a few facts that answer "is anything wrong here?" at a glance. */
export function StatusLine({ items, oneLine = false }: { items: StatusItem[] | null; /** facts that don't fit are left out, the last ones first */ oneLine?: boolean }) {
  if (!items) return <Skeleton className="h-4 w-72" />
  return (
    <span className={cn('flex flex-wrap items-center gap-x-2', oneLine ? 'h-5 overflow-hidden' : 'gap-y-1')} data-testid="status-line">
      {/* so that the first one, too, goes to the next line, out of sight, rather than being cut */}
      {oneLine && <span className="-mr-2 h-5 w-0" aria-hidden />}
      {items.map((it, i) => (
        <Fact key={it.text} together={oneLine}>
          {i > 0 && (
            <span className="text-muted-foreground/40" aria-hidden>
              ·
            </span>
          )}
          <span className={cn('inline-flex items-center gap-1.5 tabular-nums', oneLine && 'whitespace-nowrap')}>
            {it.tone && <span className={cn('size-1.5 rounded-full', DOT[it.tone], it.tone !== 'ok' && it.tone !== 'muted' && 'motion-safe:animate-pulse')} aria-hidden />}
            {it.text}
          </span>
        </Fact>
      ))}
    </span>
  )
}
