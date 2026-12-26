import { useId } from 'react'
import { cn } from '@/lib/utils'

const ARCH = 'M89.6992 93.695C94.3659 97.195 101.366 94.8617 94.9492 88.445C75.6992 69.7783 79.7825 18.445 55.8659 18.445C31.9492 18.445 36.0325 69.7783 16.7825 88.445C9.78251 95.445 17.3658 97.195 22.0325 93.695C40.1159 81.445 38.9492 59.8617 55.8659 59.8617C72.7825 59.8617 71.6159 81.445 89.6992 93.695Z'

/** Antigravity's arch (from antigravity.google) in Google's colors, blue at its feet; `mono` inherits currentColor. */
export function AntigravityMark({ className, label = 'Antigravity', mono = false }: { className?: string; label?: string | null; mono?: boolean }) {
  const id = useId()
  const a11y = label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true }
  return (
    <svg viewBox="11 12 90 90" {...a11y} className={cn('size-5 shrink-0', className)}>
      {!mono && (
        <defs>
          <linearGradient id={`${id}top`} x1=".2" y1="0" x2=".8" y2="0">
            <stop offset="0" stopColor="#00b95c" />
            <stop offset=".45" stopColor="#fbbc04" />
            <stop offset="1" stopColor="#fc413d" />
          </linearGradient>
          <linearGradient id={`${id}feet`} x1="0" y1="0" x2="0" y2="1">
            <stop offset=".2" stopColor="#3186ff" stopOpacity="0" />
            <stop offset=".65" stopColor="#3186ff" />
          </linearGradient>
        </defs>
      )}
      <path fill={mono ? 'currentColor' : `url(#${id}top)`} d={ARCH} />
      {!mono && <path fill={`url(#${id}feet)`} d={ARCH} />}
    </svg>
  )
}

/** Rail/menu icon. */
export function AntigravityIcon({ className }: { className?: string }) {
  return <AntigravityMark mono label={null} className={cn('size-4', className)} />
}
