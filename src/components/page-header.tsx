import { Link } from '@tanstack/react-router'
import { FlaskConical, Unplug } from 'lucide-react'
import { Fragment, type ReactNode } from 'react'
import { Badge } from '@/components/ui/badge'
import { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from '@/components/ui/breadcrumb'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useFleetDataSource, useSimulatorOn, type FleetArea } from '@/lib/data-source'
import type { NavPath } from '@/lib/nav'
import { cn } from '@/lib/utils'

export function PageHeader({
  crumbs, title, description, actions, tabs, fleetData = true, compact = false,
}: {
  crumbs: { label: string; to?: NavPath }[]
  title: ReactNode
  description?: ReactNode
  actions?: ReactNode
  /** a page's view switcher, on its own row under the title, so it stays put while the views' own controls change */
  tabs?: ReactNode
  /**
   * false on pages that don't show fleet data (the host agents are always real); an area name on pages
   * whose data comes from that one area, so the badge goes away as soon as it's live.
   */
  fleetData?: boolean | FleetArea
  /** one low row, for a page that needs the height for itself */
  compact?: boolean
}) {
  const source = useFleetDataSource(typeof fleetData === 'string' ? fleetData : undefined)
  const notLive = fleetData !== false && source !== 'live'
  const simulatorOn = useSimulatorOn()
  const simulated = notLive && simulatorOn
  const disconnected = notLive && !simulatorOn
  if (compact) {
    return (
      <header className="flex h-14 shrink-0 items-center justify-between gap-3 border-b px-4 md:px-6">
        <div className="flex min-w-0 flex-1 items-center gap-4">
          <h1 className="min-w-0 text-lg font-semibold tracking-tight">{title}</h1>
          {description && <div className="hidden min-w-0 flex-1 basis-0 text-sm text-muted-foreground md:block">{description}</div>}
        </div>
        {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
      </header>
    )
  }
  return (
    <header className="flex flex-col gap-4 border-b px-4 pt-4 pb-4 md:gap-5 md:px-6 md:pb-5">
      <div className="flex items-center justify-between gap-3">
      <Breadcrumb className="hidden md:block">
        <BreadcrumbList>
          {crumbs.map((c, i) => (
            <Fragment key={c.label}>
              {i > 0 && <BreadcrumbSeparator />}
              <BreadcrumbItem>
                {c.to && i < crumbs.length - 1 ? (
                  <BreadcrumbLink asChild>
                    <Link to={c.to}>{c.label}</Link>
                  </BreadcrumbLink>
                ) : (
                  <BreadcrumbPage>{c.label}</BreadcrumbPage>
                )}
              </BreadcrumbItem>
            </Fragment>
          ))}
        </BreadcrumbList>
      </Breadcrumb>
        {simulated && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Badge variant="outline" className="ml-auto cursor-default gap-1.5 border-level-warn/40 text-level-warn" data-testid="simulated-badge" tabIndex={0}>
                <FlaskConical className="size-3" />
                Simulated fleet data
              </Badge>
            </TooltipTrigger>
            <TooltipContent className="max-w-64">Nodes, metrics, logs and deployments on this page come from SparkMan’s built-in simulator, not the real Sparks.</TooltipContent>
          </Tooltip>
        )}
        {disconnected && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Badge variant="outline" className="ml-auto cursor-default gap-1.5 text-muted-foreground" data-testid="not-connected-badge" tabIndex={0}>
                <Unplug className="size-3" />
                Not connected yet
              </Badge>
            </TooltipTrigger>
            <TooltipContent className="max-w-64">This page’s backend isn’t built yet, so it shows nothing rather than simulated data.</TooltipContent>
          </Tooltip>
        )}
      </div>
      {/* with tabs, phones show title, tabs, then the rest, so the tabs sit at the same height on every view; wider
          screens keep title and controls on one row with the tabs under them */}
      <div className={cn('flex flex-wrap items-end justify-between gap-4', tabs && 'contents md:flex')}>
        <div className={cn('min-w-0', tabs && 'contents md:block')}>
          <h1 className="text-2xl font-semibold tracking-tight md:text-3xl">{title}</h1>
          {description && <div className={cn('mt-1.5 text-sm text-muted-foreground', tabs && 'order-3 -mt-2.5 md:order-none md:mt-1.5')}>{description}</div>}
        </div>
        {actions && <div className={cn('flex max-w-full min-w-0 flex-wrap items-center gap-2', tabs && 'order-4 md:order-none')}>{actions}</div>}
      </div>
      {tabs && <div className="order-2 max-w-full min-w-0 md:order-none">{tabs}</div>}
    </header>
  )
}

export function PageBody({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn('flex flex-col gap-4 p-4 md:gap-6 md:p-6', className)}>{children}</div>
}
