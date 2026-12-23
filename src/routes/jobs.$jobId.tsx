import { createFileRoute } from '@tanstack/react-router'
import { JobDetailPage } from '@/features/jobs/job-detail-page'

export const Route = createFileRoute('/jobs/$jobId')({ component: JobRoute })

function JobRoute() {
  const { jobId } = Route.useParams()
  return <JobDetailPage key={jobId} id={jobId} />
}
