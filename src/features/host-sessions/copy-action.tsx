import { Check, Copy } from 'lucide-react'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { toClipboard, type Copied } from './copying'

/**
 * Copies something in the chat. It takes no room of its own and stays out of sight until somebody points at what it
 * belongs to; `className` says where it is and what that is. With a finger there is no pointing, so there it is always seen.
 */
export function CopyAction({ label, what, className }: { label: string; what: () => Copied; className?: string }) {
  const [done, setDone] = useState(false)
  useEffect(() => {
    if (!done) return
    const over = setTimeout(() => setDone(false), 1500)
    return () => clearTimeout(over)
  }, [done])
  const copy = () => toClipboard(what()).then(() => setDone(true), () => toast.error('Clipboard unavailable in this browser'))
  const Icon = done ? Check : Copy
  return (
    <button
      type="button"
      onClick={() => void copy()}
      aria-label={done ? 'Copied' : label}
      title={label}
      className={cn(
        'grid size-6 shrink-0 max-md:size-10 place-items-center rounded-md text-muted-foreground opacity-0 transition-[color,background-color,opacity] duration-150 hover:bg-accent hover:text-foreground focus-visible:opacity-100 pointer-coarse:opacity-100',
        className,
        done && 'text-brand opacity-100 hover:text-brand',
      )}
    >
      <Icon className="size-3.5" />
    </button>
  )
}

/** A box or a table, with the button that copies it: in the corner, or on it where something is written up to the edge. */
export function WithCopy({ label, what, onCorner, className, children }: { label: string; what: () => Copied; onCorner?: boolean; className?: string; children: React.ReactNode }) {
  return (
    <div className={cn('group/copy relative', className)}>
      {children}
      <CopyAction label={label} what={what} className={cn('absolute border bg-card group-hover/copy:opacity-100', 'max-md:border-0', onCorner ? '-top-3 -right-4 max-md:static max-md:-mb-2 max-md:-ml-3 max-md:bg-transparent' : 'top-1.5 right-1.5 max-md:top-0.5 max-md:right-0.5 max-md:bg-surface-2')} />
    </div>
  )
}
