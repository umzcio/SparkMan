import { createFileRoute, redirect } from '@tanstack/react-router'
import { SessionPage } from '@/features/host-sessions/session-page'
import { CLAUDE } from '@/features/host-sessions/providers'
import { lastView } from '@/host-sessions/last-view'
import { openFrom } from '@/host-sessions/split'

export const Route = createFileRoute('/claude')({
  validateSearch: openFrom,
  // from another page, it goes on with what was open; from this one it is the way back to the list
  beforeLoad: ({ search, cause }) => {
    const { open } = lastView('claude')
    if (cause === 'enter' && !search.session && open.session) throw redirect({ to: '/claude', search: open, replace: true })
  },
  component: ClaudeRoute,
})

function ClaudeRoute() {
  const open = Route.useSearch()
  const navigate = Route.useNavigate()
  return <SessionPage provider={CLAUDE} open={open} onOpen={(search, replace) => void navigate({ search, replace })} />
}
