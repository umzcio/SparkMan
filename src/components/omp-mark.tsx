import { useId } from 'react'
import { cn } from '@/lib/utils'

// The omp mark, from github.com/can1357/oh-my-pi (MIT)
/** omp's logo in its own colors; `mono` inherits currentColor. */
export function OmpMark({ className, label = 'omp', mono = false }: { className?: string; label?: string | null; mono?: boolean }) {
  const id = useId()
  const a11y = label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true }
  return (
    <svg viewBox="8 11 49 49" {...a11y} className={cn('size-5 shrink-0', className)}>
      {!mono && (
        <defs>
          <linearGradient id={id} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#f84fcc" />
            <stop offset=".5" stopColor="#9362f4" />
            <stop offset="1" stopColor="#00c2ca" />
          </linearGradient>
        </defs>
      )}
      <path fill={mono ? 'currentColor' : `url(#${id})`} d="M10 14h45v9h-9v33h-9V23h-9v22h-9V23h-9z" />
    </svg>
  )
}

/** Rail/menu icon. */
export function OmpIcon({ className }: { className?: string }) {
  return <OmpMark mono label={null} className={cn('size-4', className)} />
}
