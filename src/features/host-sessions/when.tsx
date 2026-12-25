import { allOf, clockOf, dayName } from '@/host-sessions/when'
import { cn } from '@/lib/utils'

/** The time something was said; whoever points at it sees the day and the seconds, too. */
export function When({ at, className }: { at: number; className?: string }) {
  return (
    <time dateTime={new Date(at).toISOString()} title={allOf(at)} className={cn('whitespace-nowrap tabular-nums select-none', className)} data-testid="when">
      {clockOf(at)}
    </time>
  )
}

/** Between two things said on different days. */
export function DayLine({ at }: { at: number }) {
  return (
    <div className="text-center text-xs text-muted-foreground select-none" data-testid="day">
      {dayName(at, Date.now())}
    </div>
  )
}
