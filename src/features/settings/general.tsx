import { useQuery } from '@tanstack/react-query'
import { useTheme } from 'next-themes'
import { RadioGroup } from 'radix-ui'
import { claudeApi } from '@/host-sessions/session-api'
import { TempUnitToggle } from '@/components/temp-unit-toggle'
import { Button } from '@/components/ui/button'
import { getSession, signOut } from '@/features/auth/login-screen'
import { cn } from '@/lib/utils'
import { Group, Row } from './row'

/** Who is signed in; without sign-in on this host, the login that Tailscale says. */
export function Account() {
  const session = useQuery({ queryKey: ['auth', 'session'], queryFn: getSession, staleTime: 60_000 })
  const off = session.data?.authEnabled === false
  const health = useQuery({ queryKey: ['claude', 'health'], queryFn: claudeApi.health, retry: false, enabled: off })
  const user = session.data?.user ?? health.data?.user ?? null
  // an address that is too long for a phone goes on below at its @
  const at = user?.indexOf('@') ?? -1
  if (!session.data) return <Group><Row label="…" /></Group>
  return (
    <Group>
      <Row
        label={<span className="font-medium" data-testid="account">{at > 0 ? <>{user!.slice(0, at)}<wbr />{user!.slice(at)}</> : (user ?? 'This host')}</span>}
        hint={off ? 'Sign-in is off on this host' : 'Signed in'}
        icon={<span className="grid size-10 shrink-0 place-items-center rounded-full bg-primary/15 font-semibold text-brand uppercase" aria-hidden>{(user ?? 'S').slice(0, 1)}</span>}
      >
        {!off && (
          <Button variant="outline" size="sm" className="max-md:h-9" onClick={() => void signOut()} data-testid="sign-out">
            Sign out
          </Button>
        )}
      </Row>
    </Group>
  )
}

/** A page of SparkMan, very small, in the colors of a theme. */
function Preview({ theme }: { theme: 'dark' | 'light' }) {
  return (
    <span className={cn(theme, 'grid flex-1 grid-cols-[0.8rem_minmax(0,1fr)] gap-1.5 bg-background p-1.5')}>
      <span className="rounded-[3px] bg-foreground/12" />
      <span className="flex flex-col gap-1.5">
        <span className="h-1.5 w-2/3 rounded-[3px] bg-primary" />
        <span className="h-5 rounded-[3px] bg-foreground/12" />
        <span className="h-1.5 w-2/5 rounded-[3px] bg-foreground/12" />
      </span>
    </span>
  )
}

const THEMES = [
  { value: 'dark', label: 'Dark', shows: ['dark'] },
  { value: 'light', label: 'Light', shows: ['light'] },
  { value: 'system', label: 'Automatic', shows: ['light', 'dark'] },
] as const

export const themeName = (theme: string | undefined) => THEMES.find((t) => t.value === theme)?.label ?? 'Dark'

export function General({ phone }: { phone: boolean }) {
  const { theme, setTheme } = useTheme()
  return (
    <>
      {/* a phone has it above the list */}
      {!phone && <Account />}
      <Group title="Look" foot={`Only for this ${phone ? 'phone' : 'browser'}. Automatic follows the light or dark mode of the device.`}>
        <RadioGroup.Root value={theme} onValueChange={setTheme} aria-label="Theme" className="grid grid-cols-3 gap-3 p-4 md:px-5">
          {THEMES.map(({ value, label, shows }) => (
            <RadioGroup.Item key={value} value={value} className="group flex flex-col items-center gap-2 text-sm text-muted-foreground outline-none data-[state=checked]:font-medium data-[state=checked]:text-foreground md:items-start md:text-[13px]">
              <span className="flex h-17 w-full overflow-hidden rounded-lg border ring-2 ring-transparent ring-offset-2 ring-offset-card transition-shadow duration-150 group-hover:ring-press group-focus-visible:ring-ring/50 group-data-[state=checked]:ring-primary" aria-hidden>
                {shows.map((t) => <Preview key={t} theme={t} />)}
              </span>
              {label}
            </RadioGroup.Item>
          ))}
        </RadioGroup.Root>
        <Row label="Temperatures">
          <TempUnitToggle labels={phone ? 'short' : 'long'} />
        </Row>
      </Group>
    </>
  )
}
