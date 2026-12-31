import { Link, type LinkProps } from '@tanstack/react-router'
import { ChevronRight } from 'lucide-react'
import type { ReactNode } from 'react'
import { Card } from '@/components/ui/card'
import { Label } from '@/components/ui/label'
import { cn } from '@/lib/utils'

const ROW = 'relative flex min-h-14 items-center gap-4 px-4 py-3 md:px-5'

export function RowText({ label, hint, htmlFor }: { label: ReactNode; hint?: ReactNode; htmlFor?: string }) {
  return (
    <div className="min-w-0 flex-1 wrap-anywhere">
      {htmlFor ? (
        // all of the row switches it
        <Label htmlFor={htmlFor} className="block text-base leading-snug font-normal after:absolute after:inset-0 after:content-[''] md:text-sm md:font-medium">{label}</Label>
      ) : (
        <div className="text-base leading-snug md:text-sm md:font-medium">{label}</div>
      )}
      {hint && <div className="mt-0.5 text-[13px] leading-snug text-muted-foreground md:text-xs">{hint}</div>}
    </div>
  )
}

/** One setting: what it is on the left, the control on the right. `wide`: one that needs the whole width on a phone. */
export function Row({ label, hint, htmlFor, icon, wide = false, children }: { label: ReactNode; hint?: ReactNode; /** a switch */ htmlFor?: string; icon?: ReactNode; wide?: boolean; children?: ReactNode }) {
  return (
    <div className={cn(ROW, htmlFor && 'transition-colors duration-150 has-[button:not(:disabled)]:hover:bg-hover/50', wide && 'max-md:flex-col max-md:items-stretch max-md:gap-3')}>
      {icon}
      <RowText label={label} hint={hint} htmlFor={htmlFor} />
      {children && <div className="relative shrink-0 max-md:origin-right max-md:has-[[role=switch]]:ml-3 max-md:has-[[role=switch]]:scale-140">{children}</div>}
    </div>
  )
}

/** A row that leads somewhere else. */
export function LinkRow({ label, hint, href, ...to }: { label: string; hint?: string; href?: string } & Pick<LinkProps, 'to' | 'search'>) {
  const className = cn(ROW, 'transition-colors duration-150 hover:bg-hover/50 active:bg-press')
  const inside = (
    <>
      <RowText label={label} hint={hint} />
      <ChevronRight className="size-4 shrink-0 text-muted-foreground/70" />
    </>
  )
  return href ? <a href={href} target="_blank" rel="noreferrer" className={className}>{inside}</a> : <Link {...to} className={className}>{inside}</Link>
}

export function Group({ title, foot, bare = false, children }: { title?: string; foot?: ReactNode; /** no box: only to read */ bare?: boolean; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2.5">
      {title && <h3 className="px-0.5 text-sm font-medium md:text-[13px]">{title}</h3>}
      {bare ? children : <Card className="gap-0 divide-y overflow-hidden py-0">{children}</Card>}
      {foot && <p className="px-0.5 text-[13px] leading-relaxed text-muted-foreground md:text-xs">{foot}</p>}
    </section>
  )
}

/** What is good to know and can't be changed here: no box, so that it doesn't look like a setting. */
export function Facts({ facts }: { facts: [what: string, value: ReactNode][] }) {
  return (
    <dl className="grid gap-x-8 px-0.5 text-sm md:grid-cols-[max-content_minmax(0,1fr)] md:gap-y-2 md:text-[13px]">
      {facts.map(([what, value]) => (
        <div key={what} className="contents">
          <dt className="text-muted-foreground">{what}</dt>
          <dd className="min-w-0 wrap-anywhere max-md:mb-2.5">{value}</dd>
        </div>
      ))}
    </dl>
  )
}

export const Mono = ({ children }: { children: ReactNode }) => <span className="font-mono text-[13px] md:text-xs">{children}</span>
