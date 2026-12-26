import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { limitsOf } from '@/host-sessions/limits'
import type { PlanOfLogin, PlanUsage as Usage } from '@/host-sessions/protocol'
import { cn } from '@/lib/utils'
import { useProvider } from './providers'
import { Ring } from './ring'

type Limit = Usage['windows'][number]

const WARN = 75
const FULL = 90
const COLUMNS = [
  { key: 'five_hour', title: '5 hours', short: '5-hour' },
  { key: 'seven_day', title: 'Weekly', short: 'weekly' },
]
const nameOf = (w: Limit) => COLUMNS.find((c) => c.key === w.key)?.short ?? w.label
const strokeOf = (pct: number) => (pct >= FULL ? 'stroke-level-error' : pct >= WARN ? 'stroke-level-warn' : 'stroke-brand')
const textOf = (pct: number) => (pct >= FULL ? 'text-level-error' : pct >= WARN ? 'text-level-warn' : 'text-foreground')
const resets = (at: number) => new Date(at).toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' })

function LimitCell({ limit }: { limit?: Limit }) {
  if (!limit)
    return (
      <td className="py-2.5 text-right align-top text-muted-foreground">
        –<span className="block text-xs">no limit</span>
      </td>
    )
  return (
    <td className="py-2.5 text-right align-top">
      <span className="flex items-center justify-end gap-1.5">
        <Ring pct={limit.utilization} color={strokeOf(limit.utilization)} className="size-4.5" />
        <span className={cn('text-[15px] font-semibold tracking-tight', textOf(limit.utilization))}>{Math.round(limit.utilization)}%</span>
      </span>
      <span className="block text-xs text-muted-foreground" title={limit.resetsAt ? 'When it starts over' : undefined}>
        {limit.resetsAt ? resets(limit.resetsAt) : 'not started'}
      </span>
    </td>
  )
}

function Login({ plan, current }: { plan: PlanOfLogin; /** what the dot says */ current?: string }) {
  const windows = plan.usage?.windows ?? []
  const others = windows.filter((w) => !COLUMNS.some((c) => c.key === w.key))
  return (
    <tr className="border-t" data-login={plan.profile}>
      <th scope="row" className="py-2.5 pr-3 text-left align-top font-semibold">
        <span className="flex items-center gap-1.5">
          {plan.profile}
          {current && <span className="size-1.5 rounded-full bg-brand" role="img" aria-label={current} />}
        </span>
        {plan.plan && <span className="block text-xs font-normal text-muted-foreground">{plan.plan}</span>}
        {others.map((w) => (
          <span key={w.label} className="block text-xs font-normal text-muted-foreground">
            {w.label} <span className={textOf(w.utilization)}>{Math.round(w.utilization)}%</span>
          </span>
        ))}
      </th>
      {windows.length > 0 ? (
        COLUMNS.map((c) => <LimitCell key={c.key} limit={windows.find((w) => w.key === c.key)} />)
      ) : (
        <td colSpan={COLUMNS.length} className="py-2.5 text-right align-top text-muted-foreground">
          {plan.usage?.available === false ? 'no plan limits' : 'not known right now'}
        </td>
      )}
    </tr>
  )
}

const LOOK_MS = 5 * 60_000

/** How much of its plan the login of the open conversation has used: its fullest limit; a click shows all of them, for every login. */
export function PlanUsage({ profile, model, className }: { /** none: the usual one */ profile?: string; /** for an agent whose limits depend on it */ model?: string | null; className?: string }) {
  const { api, id, features } = useProvider()
  const qc = useQueryClient()
  const [open, setOpen] = useState(false)
  const key = [id, 'plans']
  const plans = useQuery({ queryKey: key, queryFn: () => api.plans(), enabled: features.planUsage, retry: false, staleTime: LOOK_MS, refetchInterval: LOOK_MS })
  // while somebody looks at it, it isn't one from minutes ago
  useQuery({
    queryKey: [id, 'plans-now'],
    queryFn: async () => {
      const now = await api.plans(true)
      qc.setQueryData(key, now)
      return now
    },
    enabled: open,
    retry: false,
    staleTime: 0,
    gcTime: 0,
    refetchInterval: 60_000,
  })
  const all = plans.data ?? []
  const current = features.limitsByModel ? limitsOf(all, model) : (all.find((p) => p.profile === profile) ?? all[0])
  if (!all.some((p) => p.usage?.windows.length)) return null
  const fullest = current?.usage?.windows.reduce<Limit | undefined>((a, b) => (a && a.utilization >= b.utilization ? a : b), undefined)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className={cn('flex h-8 shrink-0 items-center gap-2 rounded-lg px-2 text-[13px] text-muted-foreground tabular-nums transition-colors duration-150 hover:bg-secondary aria-expanded:bg-secondary', className)}
          title="Plan usage"
          aria-label={fullest && current ? `Plan usage of ${current.profile}: ${Math.round(fullest.utilization)}%, ${nameOf(fullest)}` : 'Plan usage'}
          data-testid="plan-ring"
        >
          <Ring pct={fullest?.utilization ?? 0} color={strokeOf(fullest?.utilization ?? 0)} className="size-4.5" />
          <span>
            <span className={cn('font-medium', fullest && textOf(fullest.utilization))}>{fullest ? `${Math.round(fullest.utilization)}%` : '–'}</span>
            {fullest && <span className="hidden sm:inline"> {nameOf(fullest)}</span>}
          </span>
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" collisionPadding={12} className="w-84 max-w-[calc(100vw-1.5rem)] gap-0 px-4 pt-1 pb-3.5" aria-label="Plan usage" data-testid="plan-table">
        <table className="w-full text-sm tabular-nums">
          <thead>
            <tr className="text-xs text-muted-foreground">
              <th scope="col" className="sr-only">
                {features.limitsByModel ? 'Models' : 'Login'}
              </th>
              {COLUMNS.map((c) => (
                <th key={c.key} scope="col" className="py-2 text-right font-normal">
                  {c.title}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {all.map((p) => (
              <Login key={p.profile} plan={p} current={all.length > 1 && p === current ? (features.limitsByModel ? 'the limits of the open conversation' : 'the login of the open conversation') : undefined} />
            ))}
          </tbody>
        </table>
        <p className="border-t pt-2.5 text-xs text-muted-foreground">Used so far, and when it starts over.{all.length > 1 && ` The green dot marks the ${features.limitsByModel ? 'limits' : 'login'} of the open conversation.`}</p>
      </PopoverContent>
    </Popover>
  )
}
