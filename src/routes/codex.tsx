import { createFileRoute } from '@tanstack/react-router'
import { SessionPage } from '@/features/host-sessions/session-page'
import { CODEX } from '@/features/host-sessions/providers'
import { openFrom } from '@/host-sessions/split'

export const Route = createFileRoute('/codex')({
  validateSearch: openFrom,
  component: CodexRoute,
})

function CodexRoute() {
  const open = Route.useSearch()
  const navigate = Route.useNavigate()
  return <SessionPage provider={CODEX} open={open} onOpen={(search) => void navigate({ search })} />
}
