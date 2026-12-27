import { createFileRoute } from '@tanstack/react-router'
import { toSparkCode } from '@/host-sessions/old-pages'
import { openFrom } from '@/host-sessions/split'

export const Route = createFileRoute('/codex')({
  validateSearch: openFrom,
  beforeLoad: ({ search }) => toSparkCode('codex', search),
})
