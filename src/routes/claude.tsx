import { createFileRoute } from '@tanstack/react-router'
import { SessionPage } from '@/features/host-sessions/session-page'
import { CLAUDE } from '@/features/host-sessions/providers'

export const Route = createFileRoute('/claude')({
  validateSearch: (s: Record<string, unknown>): { session?: string } => ({
    session: typeof s.session === 'string' && s.session ? s.session : undefined,
  }),
  component: ClaudeRoute,
})

function ClaudeRoute() {
  const { session } = Route.useSearch()
  const navigate = Route.useNavigate()
  return <SessionPage provider={CLAUDE} sessionId={session ?? null} onSelect={(id) => void navigate({ search: { session: id ?? undefined } })} />
}
