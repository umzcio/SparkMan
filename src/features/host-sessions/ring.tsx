import { cn } from '@/lib/utils'

/** How much of something is used; `color` is that of its stroke. */
export function Ring({ pct, color, className }: { pct: number; color: string; className?: string }) {
  const r = 6
  const c = 2 * Math.PI * r
  return (
    <svg viewBox="0 0 16 16" className={cn('size-4 shrink-0 -rotate-90', className)} aria-hidden>
      <circle cx="8" cy="8" r={r} fill="none" strokeWidth="2.5" className="stroke-foreground/15" />
      <circle
        cx="8"
        cy="8"
        r={r}
        fill="none"
        strokeWidth="2.5"
        // a round end would be a dot where nothing is used
        strokeLinecap={pct > 0 ? 'round' : 'butt'}
        strokeDasharray={c}
        strokeDashoffset={c * (1 - Math.min(pct, 100) / 100)}
        className={cn('transition-[stroke-dashoffset] duration-500 ease-(--ease-out-strong)', color)}
      />
    </svg>
  )
}
