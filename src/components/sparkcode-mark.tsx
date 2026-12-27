import { cn } from '@/lib/utils'

/** SparkCode: code with a spark in it. */
export function SparkCodeMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden className={cn('size-4 shrink-0', className)}>
      <path d="m7 7-5 5 5 5M17 7l5 5-5 5" />
      <path d="M12.9 6.5 9.6 12.4h4.8l-3.3 5.1" />
    </svg>
  )
}
