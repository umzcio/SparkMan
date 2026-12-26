import { createFileRoute, redirect } from '@tanstack/react-router'
import { SessionPage } from '@/features/host-sessions/session-page'
import { ANTIGRAVITY } from '@/features/host-sessions/providers'
import { lastView } from '@/host-sessions/last-view'
import { openFrom } from '@/host-sessions/split'

export const Route = createFileRoute('/antigravity')({
  validateSearch: openFrom,
  // from another page, it goes on with what was open; from this one it is the way back to the list
  beforeLoad: ({ search, cause }) => {
    const { open } = lastView('antigravity')
    if (cause === 'enter' && !search.session && open.session) throw redirect({ to: '/antigravity', search: open, replace: true })
  },
  component: AntigravityRoute,
})

function AntigravityRoute() {
  const open = Route.useSearch()
  const navigate = Route.useNavigate()
  return <SessionPage provider={ANTIGRAVITY} open={open} onOpen={(search, replace) => void navigate({ search, replace })} />
}
