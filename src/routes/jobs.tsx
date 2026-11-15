import { createFileRoute } from '@tanstack/react-router'
import { JobsPage } from '@/features/jobs/jobs-page'

export const Route = createFileRoute('/jobs')({
  validateSearch: (s: Record<string, unknown>): { id?: string } => ({
    id: typeof s.id === 'string' && /^job-[0-9a-z]{1,12}-[0-9a-f]{6}$/.test(s.id) ? s.id : undefined,
  }),
  component: JobsRoute,
})

function JobsRoute() {
  const { id } = Route.useSearch()
  const navigate = Route.useNavigate()
  return <JobsPage jobId={id} onSelect={(next) => void navigate({ replace: true, search: (p) => ({ ...p, id: next }) })} />
}
