import { useQueries, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { limitsOf } from '@/host-sessions/limits'
import type { PlanOfLogin, PlanUsage as Usage } from '@/host-sessions/protocol'
import { cn } from '@/lib/utils'
import { usePhone } from './phone'
import type { AgentProvider } from './providers'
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

function Login({ plan, first, current }: { plan: PlanOfLogin; /** right below the name of the agent */ first: boolean; /** what the dot says */ current?: string }) {
  const windows = plan.usage?.windows ?? []
  const others = windows.filter((w) => !COLUMNS.some((c) => c.key === w.key))
  return (
    <tr className={cn(!first && 'border-t')} data-login={plan.profile}>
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

/** How much of its plan each login has used. */
export const plansQuery = ({ api, scope, features }: AgentProvider) => ({ queryKey: [scope, 'plans'], queryFn: () => api.plans(), enabled: features.planUsage, retry: false, staleTime: LOOK_MS, refetchInterval: LOOK_MS }) as const

/** The limit that is reached first. */
export const fullestOf = (plan: PlanOfLogin | undefined) => plan?.usage?.windows.reduce<Limit | undefined>((a, b) => (a && a.utilization >= b.utilization ? a : b), undefined)

/** A limit in a few words, with its ring. */
export function LimitText({ limit, className }: { limit: Limit; className?: string }) {
  return (
    <>
      <Ring pct={limit.utilization} color={strokeOf(limit.utilization)} className="size-4.5" />
      <span>
        <span className={cn('font-medium', textOf(limit.utilization))}>{Math.round(limit.utilization)}%</span>
        <span className={className}> {nameOf(limit)}</span>
      </span>
    </>
  )
}

/** Whose plan the ring is about. */
export interface PlanOwner {
  provider: AgentProvider
  /** none: the usual one */
  profile?: string
  /** for an agent whose limits depend on it */
  model?: string | null
}

/** How much of its plan the login of the open conversation has used: its fullest limit; a click shows all of them, for every agent and login. */
export function PlanUsage({ providers, owner, className }: { providers: AgentProvider[]; owner: PlanOwner; className?: string }) {
  const qc = useQueryClient()
  const [open, setOpen] = useState(false)
  const phone = usePhone()
  const withPlans = providers.filter((p) => p.features.planUsage)
  const plans = useQueries({ queries: withPlans.map(plansQuery) })
  // while somebody looks at it, it isn't one from minutes ago
  useQueries({
    queries: withPlans.map(({ scope, api }) => ({
      queryKey: [scope, 'plans-now'],
      queryFn: async () => {
        const now = await api.plans(true)
        qc.setQueryData([scope, 'plans'], now)
        return now
      },
      enabled: open,
      retry: false,
      staleTime: 0,
      gcTime: 0,
      refetchInterval: 60_000,
    })),
  })
  const all = withPlans.map((provider, i) => ({ provider, plans: plans[i].data ?? [] })).filter((a) => a.plans.some((p) => p.usage?.windows.length))
  // one without a plan, such as omp, leaves the first one there
  const own = all.find((a) => a.provider.scope === owner.provider.scope) ?? all[0]
  if (!own) return null
  const { limitsByModel } = own.provider.features
  const current = limitsByModel ? limitsOf(own.plans, owner.model) : (own.plans.find((p) => p.profile === owner.profile) ?? own.plans[0])
  const fullest = fullestOf(current)
  const its = own.provider.scope === owner.provider.scope
  const marks = its && own.plans.length > 1
  return (
    <Popover open={open} onOpenChange={setOpen} modal={phone}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className={cn('flex h-8 shrink-0 items-center gap-2 rounded-lg px-2 text-[13px] text-muted-foreground tabular-nums max-md:h-11 transition-colors duration-150 hover:bg-secondary aria-expanded:bg-secondary', className)}
          title={`Plan usage of ${own.provider.name}${own.provider.host ? ` on ${own.provider.host.name}` : ''}`}
          aria-label={fullest && current ? `Plan usage of ${current.profile}: ${Math.round(fullest.utilization)}%, ${nameOf(fullest)}` : 'Plan usage'}
          data-testid="plan-ring"
        >
          {!its && <own.provider.Mark className="size-3.5" label={null} />}
          {fullest ? <LimitText limit={fullest} className="hidden sm:inline" /> : <Ring pct={0} color={strokeOf(0)} className="size-4.5" />}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" collisionPadding={12} className="phone-sheet max-md:[--sheet-x:1rem] max-h-(--radix-popover-content-available-height) w-84 max-w-[calc(100vw-1.5rem)] gap-0 overflow-y-auto px-4 pt-1 pb-3.5" aria-label="Plan usage" data-testid="plan-table">
        <table className="w-full text-sm tabular-nums">
          <thead>
            <tr className="text-xs text-muted-foreground">
              <th scope="col" className="sr-only">
                Login
              </th>
              {COLUMNS.map((c) => (
                <th key={c.key} scope="col" className="py-2 text-right font-normal">
                  {c.title}
                </th>
              ))}
            </tr>
          </thead>
          {all.map(({ provider: { id, scope, host, name, Mark, features }, plans: of }) => (
            <tbody key={scope} data-agent={id} data-host={host?.id}>
              {all.length > 1 && (
                <tr className="border-t">
                  <th scope="rowgroup" colSpan={COLUMNS.length + 1} className="pt-3 pb-1 text-left text-xs font-medium text-muted-foreground">
                    <span className="flex items-center gap-1.5">
                      <Mark className="size-3.5" label={null} />
                      {name}
                      {host && <span className="font-normal">on {host.name}</span>}
                    </span>
                  </th>
                </tr>
              )}
              {of.map((p) => (
                <Login key={p.profile} plan={p} first={all.length > 1 && p === of[0]} current={marks && p === current ? (features.limitsByModel ? 'the limits of the open conversation' : 'the login of the open conversation') : undefined} />
              ))}
            </tbody>
          ))}
        </table>
        <p className="border-t pt-2.5 text-xs text-muted-foreground">Used so far, and when it starts over.{marks && ` The green dot marks the ${limitsByModel ? 'limits' : 'login'} of the open conversation.`}</p>
      </PopoverContent>
    </Popover>
  )
}
