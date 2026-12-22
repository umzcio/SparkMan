import { createFileRoute } from '@tanstack/react-router'
import type { TimeRange } from '@/api/types'
import { DeploymentDetailPage } from '@/features/deployments/deployment-detail-page'

const RANGES: TimeRange[] = ['1h', '6h', '24h', '7d']

export const Route = createFileRoute('/deployments/$deploymentId')({
  validateSearch: (s: Record<string, unknown>): { range?: TimeRange } => ({
    range: RANGES.includes(s.range as TimeRange) && s.range !== '1h' ? (s.range as TimeRange) : undefined,
  }),
  component: DeploymentRoute,
})

function DeploymentRoute() {
  const { deploymentId } = Route.useParams()
  const { range = '1h' } = Route.useSearch()
  const navigate = Route.useNavigate()
  return <DeploymentDetailPage key={deploymentId} id={deploymentId} range={range} onRange={(r) => void navigate({ replace: true, search: { range: r === '1h' ? undefined : r } })} />
}
