import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import { Smartphone, Tablet } from 'lucide-react'
import { toast } from 'sonner'
import { PROVIDERS, providerOn } from '@/features/host-sessions/providers'
import { idOn, whereIs } from '@/host-sessions/on-host'
import { useHosts } from '@/host-sessions/use-hosts'
import { noticesApi } from '@/notices/api'
import { setNoticesHere, useNoticesHere, type Here } from '@/notices/here'
import { deviceName, isPhone, ownPhoneId } from '@/notices/phone'
import type { NOTICE_SWITCHES } from '@/notices/protocol'
import { useNoticeSettings } from '@/notices/use-notice-settings'
import { QueryState } from '@/components/query-state'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { Group, Row } from './row'

const onError = (e: Error) => toast.error(e.message)

const HERE: Record<Here, string> = {
  app: 'While the app is running, also with its window closed. How they look and sound: System Settings > Notifications > SparkMan.',
  on: 'While SparkMan is open in a tab, also in the background',
  off: 'While SparkMan is open in a tab, also in the background',
  blocked: 'This browser was told not to show any from SparkMan. Allow them in its settings for this site first.',
  'home-screen': 'An iPhone or iPad only shows them for apps on its Home Screen. In Safari, tap Share, then Add to Home Screen. Open SparkMan from there and switch them on here.',
  unsupported: 'This browser has no notifications.',
}

type Switches = Array<{ key: (typeof NOTICE_SWITCHES)[number]; label: string; hint: string }>
const TALKS: Switches = [
  { key: 'answer', label: 'Answers', hint: 'An agent answered your message, or finished what it started for it' },
  { key: 'asks', label: 'Needs you', hint: 'A question, or something that waits for your OK' },
  { key: 'failed', label: 'Errors', hint: 'It stopped: a limit, a login, or the connection' },
]
const SPARKS: Switches = [
  { key: 'critical', label: 'Critical incidents', hint: 'Several within two minutes ring once' },
  { key: 'warning', label: 'Warnings', hint: 'What can wait, such as a disk that fills up' },
]

function Muted({ ids, onChange }: { ids: string[]; onChange: (ids: string[]) => void }) {
  const { hosts } = useHosts()
  const names = useQueries({
    queries: [undefined, ...hosts].flatMap((host) =>
      PROVIDERS.map(({ id }) => providerOn(host, id)).flatMap(({ scope, api }) => [
        { queryKey: [scope, 'sessions'], queryFn: api.listSessions, retry: false, enabled: host?.online !== false },
        // most agents have them as well
        { queryKey: [scope, 'terminals'], queryFn: api.terminals, retry: false, enabled: host?.online !== false },
      ]).map((q) => ({ ...q, select: (all: { id: string; title: string }[]) => all.map((s) => [idOn(host?.id, s.id), host ? `${s.title} (${host.name})` : s.title] as const) })),
    ),
    combine: (all) => new Map(all.flatMap((q) => q.data ?? [])),
  })
  return (
    <Group title="Silent conversations">
      {ids.map((id) => (
        <Row key={id} label={names.get(id) ?? `A conversation that ended (${whereIs(id).id.slice(0, 8)})`}>
          <Button size="sm" variant="ghost" className="text-muted-foreground max-md:h-9" onClick={() => onChange(ids.filter((x) => x !== id))}>
            Unmute
          </Button>
        </Row>
      ))}
    </Group>
  )
}

const added = (t: number) => (new Date(t).toDateString() === new Date().toDateString() ? 'Added today' : `Added ${new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`)

/** The phones and tablets the host calls. */
function Phones({ here }: { here: Here }) {
  const qc = useQueryClient()
  // `here`: it was switched on or off on this one. What was known when it last stood like that is too old
  const phones = useQuery({ queryKey: ['notices', 'phones', here], queryFn: noticesApi.phones, retry: false, staleTime: 0 })
  const own = useQuery({ queryKey: ['notices', 'own-phone', here], queryFn: ownPhoneId, retry: false, staleTime: 0 })
  const remove = useMutation({
    mutationFn: async (id: string) => void (id === own.data ? await setNoticesHere(false) : await noticesApi.forgetPhone(id)),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['notices', 'phones'] }),
    onError,
  })
  if (!phones.data) return null
  const list = phones.data.phones
  return (
    <Group title="Phones and tablets" foot={list.length > 0 ? 'One that is removed gets nothing more, until somebody switches them on there again.' : undefined}>
      {list.length === 0 && <Row label={<span className="text-muted-foreground">None yet</span>} hint="Open SparkMan on the phone, and switch notifications on in its Settings." />}
      {list.map(({ id, name, added: at }) => (
        <Row
          key={id}
          label={<>{name}{id === own.data && <Badge variant="outline" className="ml-2 border-brand/40 text-brand">this one</Badge>}</>}
          hint={at === null ? undefined : added(at)}
          icon={<span className="grid size-9 shrink-0 place-items-center rounded-lg bg-surface-2 text-muted-foreground">{/iPad|tablet/.test(name) ? <Tablet className="size-4" /> : <Smartphone className="size-4" />}</span>}
        >
          <Button size="sm" variant="ghost" className="text-muted-foreground max-md:h-9" disabled={remove.isPending} aria-label={`Remove ${name}`} onClick={() => remove.mutate(id)}>
            Remove
          </Button>
        </Row>
      ))}
    </Group>
  )
}

export function Notifications() {
  const here = useNoticesHere()
  const { settings, change } = useNoticeSettings()
  const test = useMutation({ mutationFn: noticesApi.test, onError })
  const phone = isPhone()
  const name = deviceName()
  const works = here === 'on' || here === 'off'
  return (
    <>
      <Group>
        <Row
          label={here === 'app' ? 'Notifications in this app' : phone ? `Notifications on this ${/^i/.test(name) ? name : 'phone'}` : 'Notifications in this browser'}
          htmlFor={here === 'app' ? undefined : 'notices-here'}
          hint={phone && works ? 'Also while SparkMan is closed. Only this device can read what they say.' : HERE[here]}
        >
          {here === 'app' ? (
            <Badge variant="outline" className="border-brand/40 text-brand">from the app</Badge>
          ) : (
            <Switch id="notices-here" checked={here === 'on'} disabled={!works} onCheckedChange={(on) => void setNoticesHere(on).catch(onError)} />
          )}
        </Row>
        {(here === 'on' || here === 'app') && (
          <Row label="Try it" hint="Goes to every device that has them on">
            <Button size="sm" variant="outline" className="max-md:h-9" onClick={() => test.mutate()} disabled={test.isPending}>
              Send a test
            </Button>
          </Row>
        )}
      </Group>
      <QueryState query={settings} skeleton={<Skeleton className="h-80" />}>
        {(s) => {
          const rows = (switches: Switches) => switches.map(({ key, label, hint }) => (
            <Row key={key} label={label} hint={hint} htmlFor={`notices-${key}`}>
              <Switch id={`notices-${key}`} checked={s[key]} onCheckedChange={(on) => change({ [key]: on })} />
            </Row>
          ))
          return (
            <>
              <Group title="Conversations">{rows(TALKS)}</Group>
              <Group title="Sparks" foot="What rings is the same on all your devices. Nothing rings for a conversation you’re looking at; to silence one for good, click the bell at its top.">{rows(SPARKS)}</Group>
              <Phones here={here} />
              {s.muted.length > 0 && <Muted ids={s.muted} onChange={(muted) => change({ muted })} />}
            </>
          )
        }}
      </QueryState>
    </>
  )
}
