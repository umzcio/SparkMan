import { useRouter } from '@tanstack/react-router'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { useTheme } from 'next-themes'
import { useQuery } from '@tanstack/react-query'
import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { useGatewayInfo, useNodes } from '@/api/hooks'
import { PageBody, PageHeader } from '@/components/page-header'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { hostsApi } from '@/host-sessions/session-api'
import { useSimulatorOn } from '@/lib/data-source'
import { useMedia } from '@/lib/use-media'
import { useTempUnit } from '@/lib/use-temp-unit'
import { cn } from '@/lib/utils'
import { useNoticesHere } from '@/notices/here'
import { About } from './about'
import { Gateway } from './gateway'
import { Account, General, themeName } from './general'
import { Notifications } from './notifications'
import { SETTINGS_SECTIONS, type SettingsSection } from './sections'
import { Simulator } from './simulator'
import { LookForUpdates, SparkCode, useUpdateCount } from './sparkcode'
import { Sparks } from './sparks'

const BODY: Record<SettingsSection, (props: { phone: boolean }) => ReactNode> = {
  general: General,
  notifications: Notifications,
  sparkcode: SparkCode,
  gateway: Gateway,
  sparks: Sparks,
  simulator: Simulator,
  about: About,
}
const ACTION: Partial<Record<SettingsSection, () => ReactNode>> = { sparkcode: LookForUpdates }

/** How each section stands, for the list of them: one doesn't have to be opened to see it. */
function useStates(): Partial<Record<SettingsSection, { text: string; calls?: boolean }>> {
  const { theme } = useTheme()
  const [unit] = useTempUnit()
  const here = useNoticesHere()
  const updates = useUpdateCount()
  const gateway = useGatewayInfo()
  const nodes = useNodes()
  const host = useQuery({ queryKey: ['host'], queryFn: hostsApi.here, retry: false })
  const up = nodes.data?.filter((n) => n.status !== 'offline').length ?? 0
  return {
    general: { text: `${themeName(theme)}, °${unit}` },
    notifications: { text: here === 'on' || here === 'app' ? 'On' : 'Off' },
    ...(updates !== null && { sparkcode: updates ? { text: `${updates} update${updates > 1 ? 's' : ''}`, calls: true } : { text: 'Up to date' } }),
    ...(gateway.data && { gateway: { text: `Logs ${gateway.data.keepDays} days` } }),
    ...(nodes.data && { sparks: { text: up === nodes.data.length ? `${up} connected` : `${up} of ${nodes.data.length} connected` } }),
    ...(host.data?.version && { about: { text: host.data.version } }),
  }
}

/** How the list is parted on a phone. */
const PARTS: SettingsSection[][] = [['general', 'notifications'], ['sparkcode', 'gateway', 'sparks'], ['simulator', 'about']]

export function SettingsPage({ section, onSection }: { section?: SettingsSection; onSection: (s: SettingsSection | undefined, replace: boolean) => void }) {
  const phone = useMedia('(max-width: 767px)')
  const { history } = useRouter()
  // the failure switches only exist on the simulator
  const simulatorOn = useSimulatorOn()
  const states = useStates()
  const sections = SETTINGS_SECTIONS.filter((s) => s.id !== 'simulator' || simulatorOn)
  const current = sections.find((s) => s.id === section) ?? (phone ? undefined : sections[0])

  /** came here from the list: back is one step back, as a swipe does it */
  const fromList = useRef(false)
  const back = () => (fromList.current ? history.back() : onSection(undefined, true))
  const last = useRef(current?.id)
  useLayoutEffect(() => {
    if (last.current === current?.id) return
    last.current = current?.id
    if (!current) fromList.current = false
    window.scrollTo(0, 0)
  }, [current])

  const entry = ({ id, label, icon: Icon }: (typeof sections)[number]) => {
    const active = !phone && id === current?.id
    const state = states[id]
    return (
      <button
        key={id}
        type="button"
        onClick={() => {
          fromList.current = phone
          onSection(id, !phone)
        }}
        aria-current={active ? 'page' : undefined}
        data-testid={`settings-nav-${id}`}
        className={cn(
          'flex w-full items-center gap-3 text-left transition-colors duration-150',
          phone ? 'min-h-13 px-4 active:bg-press' : 'rounded-lg px-3 py-2.5 text-sm',
          !phone && (active ? 'bg-secondary font-medium text-foreground' : 'text-muted-foreground hover:bg-hover/60 hover:text-foreground'),
        )}
      >
        <Icon className={cn('shrink-0', phone ? 'size-5 text-brand' : 'size-4', active && 'text-brand')} />
        {label}
        {state && <span className={cn('ml-auto truncate pl-2 font-normal', phone ? 'text-[15px]' : 'text-xs', state.calls ? 'text-brand' : 'text-muted-foreground')}>{state.text}</span>}
        {phone && <ChevronRight className={cn('size-4 shrink-0 text-muted-foreground/70', !state && 'ml-auto')} />}
      </button>
    )
  }

  const Body = current && BODY[current.id]
  const Action = current && ACTION[current.id]
  const open = current && Body && (
    <div key={current.id} className={cn('flex min-w-0 flex-col gap-7', phone ? 'enter-from-right' : 'enter-fade pb-6')}>
      <div className="flex min-h-9 items-center justify-between gap-3">
        {phone ? <h1 className="text-[1.7rem] font-bold tracking-tight">{current.label}</h1> : <h2 className="text-xl font-semibold tracking-tight">{current.label}</h2>}
        {Action && <Action />}
      </div>
      <Body phone={phone} />
    </div>
  )

  if (phone) {
    return open ? (
      <PageBody className="gap-0 pt-1.5 pb-10">
        <Button variant="ghost" onClick={back} className="-ml-2.5 h-11 w-fit gap-0.5 px-1.5 text-base font-normal text-brand hover:text-brand">
          <ChevronLeft className="size-5" />
          Settings
        </Button>
        {open}
      </PageBody>
    ) : (
      <PageBody className="gap-5 pt-5 pb-10">
        <h1 className="text-[1.7rem] font-bold tracking-tight">Settings</h1>
        <Account />
        <nav aria-label="Settings sections" className="flex flex-col gap-5">
          {PARTS.map((part, i) => <Card key={i} className="gap-0 divide-y overflow-hidden py-0">{sections.filter((s) => part.includes(s.id)).map(entry)}</Card>)}
        </nav>
      </PageBody>
    )
  }
  return (
    <>
      <PageHeader fleetData={false} crumbs={[{ label: 'Maintain', to: '/updates' }, { label: 'Settings' }]} title="Settings" />
      <PageBody>
        <div className="mx-auto grid w-full max-w-6xl grid-cols-[13rem_minmax(0,1fr)] gap-6 lg:grid-cols-[15rem_minmax(0,1fr)] lg:gap-10">
          <nav aria-label="Settings sections" className="sticky top-6 flex flex-col gap-0.5 self-start">
            {sections.map(entry)}
          </nav>
          {open}
        </div>
      </PageBody>
    </>
  )
}
