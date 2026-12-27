import { createFileRoute, redirect } from '@tanstack/react-router'
import { SessionPage } from '@/features/host-sessions/session-page'
import { lastView } from '@/host-sessions/last-view'
import { openFrom } from '@/host-sessions/split'

export const Route = createFileRoute('/sparkcode')({
  validateSearch: openFrom,
  // from another page, it goes on with what was open; from this one it is the way back to the list
  beforeLoad: ({ search, cause }) => {
    const { open } = lastView('sparkcode')
    if (cause === 'enter' && !search.session && open.session) throw redirect({ to: '/sparkcode', search: open, replace: true })
  },
  component: SparkCode,
})

function SparkCode() {
  const open = Route.useSearch()
  const navigate = Route.useNavigate()
  return <SessionPage open={open} onOpen={(search, replace) => void navigate({ search, replace })} />
}
