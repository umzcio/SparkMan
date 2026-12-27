import type { Row } from '@/host-sessions/arrange'
import { cn } from '@/lib/utils'
import { providerOf } from './providers'

/** Amber: it waits for somebody. */
export const NeedsDot = ({ className }: { className?: string }) => <span className={cn('size-1.5 shrink-0 rounded-full bg-level-warn motion-safe:animate-pulse', className)} />

/** Whose session it is, and what it does: the logo turns while it works, and a dot says that it waits for somebody, or said something new. */
export function SessionMark({ row, className }: { row: Pick<Row, 'agent' | 'state' | 'unread'>; className?: string }) {
  const { Mark, name } = providerOf(row.agent)
  const working = row.state === 'working'
  const dot = '-top-0.5 -right-1 absolute size-2 rounded-full ring-2 ring-card'
  return (
    <span className={cn('relative grid size-5 shrink-0 place-items-center', className)}>
      <Mark className={cn('size-4', working && 'spin-slow')} label={working ? `${name}, working` : name} />
      {row.state === 'needs' ? <NeedsDot className={dot} /> : row.unread && !working && <span className={cn(dot, 'bg-brand')} role="img" aria-label="new" />}
    </span>
  )
}
