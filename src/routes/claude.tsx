import { createFileRoute } from '@tanstack/react-router'
import { SessionPage } from '@/features/host-sessions/session-page'
import { CLAUDE } from '@/features/host-sessions/providers'
import { openFrom } from '@/host-sessions/split'

export const Route = createFileRoute('/claude')({
  validateSearch: openFrom,
  component: ClaudeRoute,
})

function ClaudeRoute() {
  const open = Route.useSearch()
  const navigate = Route.useNavigate()
  return <SessionPage provider={CLAUDE} open={open} onOpen={(search) => void navigate({ search })} />
}
