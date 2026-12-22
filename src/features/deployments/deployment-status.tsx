import { Loader } from 'lucide-react'
import type { DeploymentStatus } from '@/api/types'
import { cn } from '@/lib/utils'

const STATUS_CLASS: Record<DeploymentStatus, string> = {
  pending: 'text-muted-foreground',
  loading: 'text-level-info',
  serving: 'text-brand',
  degraded: 'text-level-warn',
  stopped: 'text-muted-foreground',
}

export function DeploymentStatusText({ status }: { status: DeploymentStatus }) {
  return (
    <span className={cn('inline-flex items-center gap-1.5 text-sm font-medium capitalize', STATUS_CLASS[status])} data-testid="deployment-status">
      {(status === 'pending' || status === 'loading') && <Loader className="size-3.5 motion-safe:animate-spin" />}
      {status}
    </span>
  )
}
