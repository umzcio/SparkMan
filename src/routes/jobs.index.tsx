import { createFileRoute, redirect } from '@tanstack/react-router'
import type { EndedJobState } from '@/api/types'
import { JobsPage } from '@/features/jobs/jobs-page'

const ENDED: EndedJobState[] = ['done', 'failed', 'stopped', 'lost']
const text = (v: unknown) => (typeof v === 'string' && v ? v : undefined)

interface JobsSearch {
  q?: string
  project?: string
  result?: EndedJobState
  /** how many finished jobs are listed, once more were asked for */
  show?: number
  /** a job, as links were before each one had its own page */
  id?: string
}

export const Route = createFileRoute('/jobs/')({
  validateSearch: (s: Record<string, unknown>): JobsSearch => ({
    // a search for a number arrives as one
    q: typeof s.q === 'number' ? String(s.q) : text(s.q),
    project: text(s.project),
    result: ENDED.find((r) => r === s.result),
    show: Number.isInteger(s.show) && (s.show as number) > 0 ? (s.show as number) : undefined,
    id: text(s.id),
  }),
  beforeLoad: ({ search }) => {
    if (search.id) throw redirect({ to: '/jobs/$jobId', params: { jobId: search.id }, replace: true })
  },
  component: JobsRoute,
})

function JobsRoute() {
  const search = Route.useSearch()
  const navigate = Route.useNavigate()
  return <JobsPage filter={search} onFilter={(next) => void navigate({ replace: true, resetScroll: false, search: next })} />
}
