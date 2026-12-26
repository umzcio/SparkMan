import type { ReactNode } from 'react'
import type { AlwaysAllow, PermissionDecisionBody } from '@/host-sessions/protocol'
import type { Resolution } from '@/host-sessions/reduce-events'
import { cn } from '@/lib/utils'

export type Decide = (body: PermissionDecisionBody) => void

export interface CardProps {
  toolName: string
  input: Record<string, unknown>
  reason?: string
  /** what can be allowed for good */
  always?: AlwaysAllow
  /** only somebody at the window in tmux can answer */
  onlyThere?: boolean
  /** it was */
  remembered?: boolean
  /** the subagent that asks; the agent itself when left out */
  subagent?: string
  resolution?: Resolution
  pending: boolean
  busy: boolean
  onDecide: Decide
}

export function Shell({ icon, title, pending, resolution, labels, children, actions }: { icon: ReactNode; title: string; pending: boolean; resolution?: Resolution; labels?: [string, string]; children: ReactNode; actions: ReactNode }) {
  const [allowLabel, denyLabel] = labels ?? ['Approved', 'Denied']
  return (
    <div className={cn('rounded-lg border px-3 py-2.5 text-sm transition-colors duration-300', pending ? 'attention-pulse border-level-warn/50 bg-level-warn/10' : 'bg-card')} data-testid="permission-card">
      <div className="flex items-center gap-2">
        {icon}
        <span className="font-medium">{title}</span>
        {!pending && (
          <span className={cn('enter-fade ml-auto text-xs', resolution === 'allow' ? 'text-brand' : resolution === 'deny' ? 'text-level-error' : 'text-muted-foreground')}>
            {resolution === 'allow' ? allowLabel : resolution === 'deny' ? denyLabel : resolution === 'elsewhere' ? 'Answered in a terminal' : 'Expired'}
          </span>
        )}
      </div>
      {children}
      <div className="collapsible" data-open={pending} inert={!pending}>
        <div>
          <div className="flex flex-wrap gap-2 pt-2">{actions}</div>
        </div>
      </div>
    </div>
  )
}

export const iconCls = (pending: boolean) => cn('size-4 shrink-0', pending ? 'text-level-warn' : 'text-muted-foreground')
