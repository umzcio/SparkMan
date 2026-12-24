import type { ReactNode } from 'react'
import { Card } from '@/components/ui/card'
import { Label } from '@/components/ui/label'
import { cn } from '@/lib/utils'

/** One setting: what it is (and why) on the left, the control on the right. */
export function Row({ label, hint, htmlFor, children, stack = false }: { label: string; hint?: ReactNode; htmlFor?: string; children: ReactNode; stack?: boolean }) {
  return (
    <div className={cn('flex flex-col gap-3 px-5 py-4', !stack && 'sm:flex-row sm:items-center sm:justify-between sm:gap-8')}>
      <div className="min-w-0">
        <Label htmlFor={htmlFor} className="text-sm font-medium">
          {label}
        </Label>
        {hint && <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p>}
      </div>
      <div className={cn('shrink-0', stack && 'w-full')}>{children}</div>
    </div>
  )
}

export function Group({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      {title && <h3 className="px-1 text-xs font-medium tracking-wide text-muted-foreground uppercase">{title}</h3>}
      <Card className="gap-0 divide-y py-0">{children}</Card>
    </section>
  )
}
