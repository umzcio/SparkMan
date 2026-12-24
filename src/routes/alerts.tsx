import { createFileRoute } from '@tanstack/react-router'
import { AlertsPage } from '@/features/alerts/alerts-page'

export const Route = createFileRoute('/alerts')({
  // the incident whose details are open: where a notification leads
  validateSearch: (s: Record<string, unknown>): { incident?: string } => ({ incident: typeof s.incident === 'string' && s.incident ? s.incident : undefined }),
  component: AlertsRoute,
})

function AlertsRoute() {
  const { incident } = Route.useSearch()
  const navigate = Route.useNavigate()
  return <AlertsPage openId={incident ?? null} onOpen={(id) => void navigate({ search: { incident: id ?? undefined }, replace: true })} />
}
