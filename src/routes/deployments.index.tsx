import { createFileRoute } from '@tanstack/react-router'
import { DeploymentsPage, type DeploymentsSearch } from '@/features/deployments/deployments-page'

export const Route = createFileRoute('/deployments/')({
  validateSearch: (s: Record<string, unknown>): DeploymentsSearch => ({
    view: s.view === 'launchers' ? 'launchers' : undefined,
    q: typeof s.q === 'string' && s.q ? s.q : undefined,
    node: typeof s.node === 'string' && s.node ? s.node : undefined,
    ready: s.ready === true || undefined,
  }),
  component: DeploymentsRoute,
})

function DeploymentsRoute() {
  const search = Route.useSearch()
  const navigate = Route.useNavigate()
  return <DeploymentsPage search={search} onSearch={(p, replace) => void navigate({ replace, search: (prev) => ({ ...prev, ...p }) })} />
}
