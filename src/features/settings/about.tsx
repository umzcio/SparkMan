import { useQuery } from '@tanstack/react-query'
import { hostsApi } from '@/host-sessions/session-api'
import { BrandFigure } from '@/components/brand-mark'
import { useFleetDataSource } from '@/lib/data-source'
import { Group, LinkRow } from './row'

const REPO = 'https://github.com/umzcio/SparkMan'

const when = (t: number) => {
  const d = new Date(t)
  const day = d.toDateString() === new Date().toDateString() ? 'today' : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
  return `${day}, ${d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`
}

export function About() {
  const source = useFleetDataSource()
  const { data: host } = useQuery({ queryKey: ['host'], queryFn: hostsApi.here, retry: false })
  return (
    <>
      <Group>
        <div className="flex items-center gap-4 px-4 py-5 md:gap-6 md:px-6" data-testid="about-hero">
          <BrandFigure className="h-24 w-auto shrink-0 md:h-32" alt="SparkMan" />
          <div className="min-w-0">
            <div className="text-xl font-semibold tracking-tight">SparkMan{host?.version && ` ${host.version}`}</div>
            <div className="mt-1 flex flex-col gap-0.5 text-sm text-muted-foreground">
              {host?.build?.commit && <span>Code <span className="font-mono text-[13px]">{host.build.commit}</span></span>}
              {host?.since && <span>Running since {when(host.since)}</span>}
              {source !== 'live' && <span className="text-level-warn">{source === 'simulated' ? 'The Sparks here are simulated' : 'Some pages have no backend yet'}</span>}
            </div>
          </div>
        </div>
      </Group>
      <Group>
        <LinkRow href={`${REPO}/blob/main/CHANGELOG.md`} label="What’s new" hint="The changes in each version" />
        <LinkRow href={REPO} label="Source code" hint="On GitHub" />
      </Group>
    </>
  )
}
