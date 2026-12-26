import { createFileRoute, redirect } from '@tanstack/react-router'
import { SessionPage } from '@/features/host-sessions/session-page'
import { OMP } from '@/features/host-sessions/providers'
import { lastView } from '@/host-sessions/last-view'
import { openFrom } from '@/host-sessions/split'

export const Route = createFileRoute('/omp')({
  validateSearch: openFrom,
  // from another page, it goes on with what was open; from this one it is the way back to the list
  beforeLoad: ({ search, cause }) => {
    const { open } = lastView('omp')
    if (cause === 'enter' && !search.session && open.session) throw redirect({ to: '/omp', search: open, replace: true })
  },
  component: OmpRoute,
})

function OmpRoute() {
  const open = Route.useSearch()
  const navigate = Route.useNavigate()
  return <SessionPage provider={OMP} open={open} onOpen={(search, replace) => void navigate({ search, replace })} />
}
