import { useDeploymentUse, useDeployments, useLaunchers, useNodes } from '@/api/hooks'
import { LiveBadge } from '@/components/live-badge'
import { PageBody, PageHeader } from '@/components/page-header'
import { EmptyState, QueryState } from '@/components/query-state'
import { StatusLine } from '@/components/status-line'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useDeploymentsStatus } from '@/features/status/page-status'
import { useNow } from '@/lib/use-now'
import { canStart, fleetOf, setupsOf } from './data'
import { useLauncherActions } from './launcher-actions'
import { LaunchersView, type LauncherFilter } from './launchers'
import { RunningView } from './running'

export interface DeploymentsSearch extends LauncherFilter {
  view?: 'launchers'
}

const Count = ({ n }: { n: number | undefined }) => <span className="text-muted-foreground tabular-nums">{n ?? '–'}</span>

/** What runs on the fleet and for whom, and the launchers that could run next. */
export function DeploymentsPage({ search, onSearch }: { search: DeploymentsSearch; onSearch: (p: Partial<DeploymentsSearch>, replace?: boolean) => void }) {
  const status = useDeploymentsStatus()
  const nodes = useNodes()
  const deployments = useDeployments()
  const launchers = useLaunchers()
  const use = useDeploymentUse()
  const now = useNow(5000)
  const view = search.view ?? 'running'
  const fleet = nodes.data && deployments.data ? fleetOf(nodes.data, deployments.data, launchers.data ?? []) : null
  // each visit to the launchers starts with all of them
  const show = (v: DeploymentsSearch['view'], ready?: boolean) => onSearch({ view: v, ready, q: undefined, node: undefined })
  const act = useLauncherActions(fleet, view === 'launchers' ? () => show(undefined) : undefined)
  const idle = launchers.data && setupsOf(launchers.data.filter((l) => !l.archived && l.state === 'idle'))
  const fits = fleet && idle?.filter((s) => s.places.some((l) => canStart(l, fleet))).length
  const free = fits == null ? '' : !launchers.data!.length ? 'No launchers yet' : fits ? `${fits} launcher${fits === 1 ? '' : 's'} can start here` : 'No launcher fits here'
  return (
    <>
      <PageHeader
        fleetData="deployments"
        crumbs={[{ label: 'AI Gateway', to: '/gateway' }, { label: 'Deployments' }]}
        title="Deployments"
        description={<StatusLine items={status} />}
        actions={<LiveBadge live />}
        tabs={
          <Tabs value={view} onValueChange={(v) => show(v === 'launchers' ? v : undefined)} className="max-w-full">
            <TabsList aria-label="Deployments view" className="max-md:w-full">
              <TabsTrigger value="running" className="px-3" data-testid="view-running">
                Running <Count n={fleet?.up.length} />
              </TabsTrigger>
              <TabsTrigger value="launchers" className="px-3" data-testid="view-launchers">
                Launchers <Count n={idle?.length} />
              </TabsTrigger>
            </TabsList>
          </Tabs>
        }
      />
      <PageBody>
        <QueryState query={deployments} skeleton={<Skeleton className="h-96 w-full" />}>
          {() => (
            <QueryState
              query={nodes}
              skeleton={<Skeleton className="h-96 w-full" />}
              isEmpty={(n) => !n.length && !fleet?.up.length}
              empty={<EmptyState title="No nodes yet" description="Models and launchers show up here once SparkMan has nodes to run them on." />}
            >
              {() =>
                view === 'running' ? (
                  <RunningView
                    fleet={fleet!}
                    use={use.data ?? (use.isError ? null : undefined)}
                    now={now}
                    act={act}
                    free={free}
                    onStart={() => show('launchers', true)}
                  />
                ) : (
                  <QueryState query={launchers} skeleton={<Skeleton className="h-96 w-full" />}>
                    {(list) => <LaunchersView launchers={list} fleet={fleet!} act={act} now={now} filter={search} onFilter={(p) => onSearch(p, true)} />}
                  </QueryState>
                )
              }
            </QueryState>
          )}
        </QueryState>
      </PageBody>
      {act.dialogs}
    </>
  )
}
