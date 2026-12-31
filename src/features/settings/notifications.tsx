import { useMutation, useQueries } from '@tanstack/react-query'
import { toast } from 'sonner'
import { PROVIDERS, providerOn } from '@/features/host-sessions/providers'
import { idOn, whereIs } from '@/host-sessions/on-host'
import { useHosts } from '@/host-sessions/use-hosts'
import { noticesApi } from '@/notices/api'
import { setNoticesHere, useNoticesHere, type Here } from '@/notices/here'
import { isPhone } from '@/notices/phone'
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
  app: 'They arrive as long as the app is running, also with its window closed. How they look and sound is up to macOS: System Settings > Notifications > SparkMan.',
  on: 'They arrive while SparkMan is open in a tab, also in the background.',
  off: 'They arrive while SparkMan is open in a tab, also in the background.',
  blocked: 'This browser was told not to show any from SparkMan. Allow them in its settings for this site first.',
  'home-screen': 'An iPhone or iPad only shows them for apps on its Home Screen. In Safari, tap Share, then Add to Home Screen. Open SparkMan from there and switch them on here.',
  unsupported: 'This browser has no notifications.',
}
const ON_PHONE = 'They arrive also while SparkMan is closed. What they say is encrypted on the way, and only this phone can read it. One about a conversation somebody is reading elsewhere stays away.'

const SWITCHES: Array<{ key: (typeof NOTICE_SWITCHES)[number]; label: string; hint: string }> = [
  { key: 'answer', label: 'An answer to you', hint: 'Claude, Codex, omp, Antigravity, Kimi or Grok answered your message, and once more when everything it started for that is done. What it does by itself stays silent.' },
  { key: 'asks', label: 'It needs you', hint: 'A question, or something that waits for your OK.' },
  { key: 'failed', label: 'It stopped with an error', hint: 'A limit was reached, a login ran out, or the connection broke for good.' },
  { key: 'critical', label: 'Critical incidents', hint: 'Several that open within two minutes of each other ring once.' },
  { key: 'warning', label: 'Warnings', hint: 'Incidents that can wait, such as a disk that fills up.' },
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
          <Button size="sm" variant="outline" onClick={() => onChange(ids.filter((x) => x !== id))}>
            Unmute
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
  return (
    <>
      <Group title="Here">
        <Row label={here === 'app' ? 'Notifications in this app' : phone ? 'Notifications on this phone' : 'Notifications in this browser'} htmlFor="notices-here" hint={phone && (here === 'on' || here === 'off') ? ON_PHONE : HERE[here]}>
          {here === 'app' ? (
            <Badge variant="outline" className="border-brand/40 text-brand">from the app</Badge>
          ) : (
            <Switch id="notices-here" checked={here === 'on'} disabled={here === 'blocked' || here === 'unsupported' || here === 'home-screen'} onCheckedChange={(on) => void setNoticesHere(on).catch(onError)} />
          )}
        </Row>
        {(here === 'on' || here === 'app') && (
          <Row label="Try it" hint="Goes to every app, browser and phone that has them on.">
            <Button size="sm" variant="outline" onClick={() => test.mutate()} disabled={test.isPending}>
              Send a test
            </Button>
          </Row>
        )}
      </Group>
      <QueryState query={settings} skeleton={<Skeleton className="h-80" />}>
        {(s) => (
          <>
            <Group title="What to tell you, on every device">
              {SWITCHES.map(({ key, label, hint }) => (
                <Row key={key} label={label} hint={hint} htmlFor={`notices-${key}`}>
                  <Switch id={`notices-${key}`} checked={s[key]} onCheckedChange={(on) => change({ [key]: on })} />
                </Row>
              ))}
            </Group>
            {s.muted.length > 0 && <Muted ids={s.muted} onChange={(muted) => change({ muted })} />}
            <p className="px-1 text-xs text-muted-foreground">Nothing rings for a conversation you’re looking at. To silence one for good, open it and click the bell at the top.</p>
          </>
        )}
      </QueryState>
    </>
  )
}
