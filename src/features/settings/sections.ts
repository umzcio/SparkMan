import { CodeXml, Bell, FlaskConical, Info, Plug, Server, SlidersHorizontal, type LucideIcon } from 'lucide-react'

export const SETTINGS_SECTIONS = [
  { id: 'general', label: 'General', icon: SlidersHorizontal },
  { id: 'notifications', label: 'Notifications', icon: Bell },
  { id: 'sparkcode', label: 'SparkCode', icon: CodeXml },
  { id: 'gateway', label: 'Gateway', icon: Plug },
  { id: 'sparks', label: 'Sparks', icon: Server },
  { id: 'simulator', label: 'Simulator', icon: FlaskConical },
  { id: 'about', label: 'About', icon: Info },
] as const satisfies readonly { id: string; label: string; icon: LucideIcon }[]

export type SettingsSection = (typeof SETTINGS_SECTIONS)[number]['id']

/** What they were called until 12/2026, for links from then. */
const BEFORE: Record<string, SettingsSection> = { appearance: 'general', fleet: 'sparks', 'claude-codex': 'sparkcode', hosts: 'sparkcode' }

export const sectionOf = (said: unknown): SettingsSection | undefined =>
  typeof said === 'string' ? (Object.hasOwn(BEFORE, said) ? BEFORE[said] : SETTINGS_SECTIONS.find((s) => s.id === said)?.id) : undefined
