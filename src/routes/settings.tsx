import { createFileRoute } from '@tanstack/react-router'
import { SettingsPage } from '@/features/settings/settings-page'
import { sectionOf, type SettingsSection } from '@/features/settings/sections'

export const Route = createFileRoute('/settings')({
  // without a section: the first one, or the list of them on a phone
  validateSearch: (s: Record<string, unknown>): { section?: SettingsSection } => ({ section: sectionOf(s.section) }),
  component: SettingsRoute,
})

function SettingsRoute() {
  const { section } = Route.useSearch()
  const navigate = Route.useNavigate()
  return <SettingsPage section={section} onSection={(to, replace) => void navigate({ replace, search: { section: to } })} />
}
