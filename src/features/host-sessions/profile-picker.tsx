import { useQuery } from '@tanstack/react-query'
import { UserRound } from 'lucide-react'
import type { ClaudeProfile } from '@/host-sessions/protocol'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { cn } from '@/lib/utils'
import { useProvider, type AgentProvider } from './providers'
import { barSelect } from './session-controls'

/** The Claude Code logins on the host. Empty for Codex, and on a server without them. */
export const useProfiles = (): ClaudeProfile[] => useProfilesOf(useProvider())

export function useProfilesOf({ api, id, features }: AgentProvider): ClaudeProfile[] {
  const profiles = useQuery({ queryKey: [id, 'profiles'], queryFn: api.profiles, enabled: features.profiles, retry: false, staleTime: 60_000 })
  return profiles.data ?? []
}

/** "Enterprise · Example Labs": what a login is paid by. */
export const profilePlan = (p: ClaudeProfile): string => [p.plan, p.organization].filter(Boolean).join(' · ')

function ProfileOption({ profile, note }: { profile: ClaudeProfile; note?: string }) {
  const plan = profilePlan(profile)
  return (
    <span className="flex flex-col">
      <span>{profile.name}</span>
      {plan && <span className="text-xs text-muted-foreground">{plan}</span>}
      {profile.email && <span className="text-xs text-muted-foreground">{profile.email}</span>}
      {note && <span className="text-xs text-level-warn">{note}</span>}
    </span>
  )
}

/** The login of an open session. Changing it keeps the conversation, so only profiles that share its history can be picked. */
export function ProfilePicker({ profile, profiles, started, disabled, menu, onChange }: { profile: string | null; profiles: ClaudeProfile[]; started: boolean; disabled?: boolean; /** it opens from elsewhere, and has no button here */ menu?: { open: boolean; onOpenChange: (open: boolean) => void }; onChange: (name: string) => void }) {
  // sessions from before there was a choice run as the host's own login, which comes first
  const name = profile ?? profiles[0]?.name ?? ''
  const current = profiles.find((p) => p.name === name)
  const canMove = (p: ClaudeProfile) => !started || !current || p.history === current.history
  return (
    <Select value={current ? name : ''} onValueChange={onChange} disabled={disabled} {...menu}>
      <SelectTrigger size="sm" className={cn(barSelect, 'max-w-44', menu && 'hidden')} aria-label="Profile">
        <UserRound className="size-4" />
        <SelectValue placeholder={name}>
          <span className="hidden truncate @roomy:inline">{name}</span>
        </SelectValue>
      </SelectTrigger>
      <SelectContent className="phone-sheet" position="popper" side="top" align="start" collisionPadding={12}>
        {profiles.map((p) => (
          <SelectItem key={p.name} value={p.name} disabled={!canMove(p)}>
            <ProfileOption profile={p} {...(canMove(p) ? {} : { note: 'Keeps its own history: start a new session' })} />
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
