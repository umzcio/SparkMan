import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useLeaderboard } from '@/api/hooks'
import { PageBody, PageHeader } from '@/components/page-header'
import { EmptyState, QueryState } from '@/components/query-state'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { BuildDetail } from './build-detail'
import { CompareView } from './compare-view'
import { BoardProvider, type Board, type Tab, defaultCompare, fmtDate, makeBoard } from './data'
import { NO_FILTERS, type Filters } from './filters'
import { LeaderboardView } from './leaderboard-view'
import { RunSuiteView } from './run-view'

export type View = 'board' | 'compare' | 'run' | 'benches' | 'showcase'

/** The view switch shared by every Benchmarks view, the existing quick benches included. */
export function BenchViewTabs({ view, onView }: { view: View; onView: (v: View) => void }) {
  const list = useRef<HTMLDivElement>(null)
  // on a narrow screen the list scrolls: keep the current view's tab in sight
  useLayoutEffect(() => {
    const el = list.current
    const active = el?.querySelector<HTMLElement>('[data-state="active"]')
    if (el && active && el.scrollWidth > el.clientWidth) el.scrollLeft = active.offsetLeft - (el.clientWidth - active.offsetWidth) / 2
  }, [view])
  return (
    <Tabs value={view} onValueChange={(v) => onView(v as View)} className="max-w-full min-w-0">
      <TabsList ref={list} aria-label="Benchmarks view" className="w-full max-w-full justify-start overflow-x-auto sm:w-fit">
        <TabsTrigger value="board" className="px-3" data-testid="view-board">
          Leaderboard
        </TabsTrigger>
        <TabsTrigger value="compare" className="px-3" data-testid="view-compare">
          Compare
        </TabsTrigger>
        <TabsTrigger value="run" className="px-3" data-testid="view-run">
          Run suite
        </TabsTrigger>
        <TabsTrigger value="benches" className="px-3" data-testid="view-benches">
          Quick benches
        </TabsTrigger>
        <TabsTrigger value="showcase" className="px-3" data-testid="view-showcase">
          Showcase
        </TabsTrigger>
      </TabsList>
    </Tabs>
  )
}

export interface LeaderboardSearch {
  view: View
  cat: Tab
  build?: string
  /** builds to compare as asked for in the URL (unknown ids are dropped) */
  ids?: string[]
  /** the full-suite run shown in Run suite */
  run?: string
}

export function LeaderboardPage({ search, onSearch }: { search: LeaderboardSearch; onSearch: (p: Partial<LeaderboardSearch>) => void }) {
  const query = useLeaderboard()
  const board = useMemo(() => (query.data ? makeBoard(query.data) : null), [query.data])
  const build = search.build && board ? board.buildById(search.build) : null
  return (
    <>
      <PageHeader
        fleetData={false}
        crumbs={[{ label: 'AI Gateway', to: '/gateway' }, { label: 'Benchmarks', to: '/benchmarks' }, ...(build ? [{ label: build.name }] : [])]}
        title="Benchmarks"
        description={
          board ? (
            <span data-testid="last-updated">
              Newest measurement {fmtDate(board.data.lastMeasured)} · {board.builds.length} builds · ZR Eval Suite {board.data.suite}
              {board.data.resultCount > 0 && ` · ${board.data.resultCount} SparkMan result${board.data.resultCount === 1 ? '' : 's'}`}
            </span>
          ) : (
            'Every build we have measured'
          )
        }
        tabs={<BenchViewTabs view={search.view} onView={(v) => onSearch({ view: v, build: undefined })} />}
      />
      <PageBody>
        <QueryState
          query={query}
          skeleton={<Skeleton className="h-[32rem] w-full" />}
          isEmpty={(d) => d.builds.length === 0}
          empty={
            <EmptyState
              title="No builds on the leaderboard yet"
              description={
                query.data?.seedProblem && query.data.seedProblem !== 'not connected'
                  ? `No historic seed (${query.data.seedProblem}), and no full-suite result stored yet.`
                  : 'Results appear here once a full suite has run, or once the site seed is in place.'
              }
            />
          }
        >
          {() => (board ? <BoardViews board={board} search={search} onSearch={onSearch} /> : null)}
        </QueryState>
        <footer className="border-t pt-4 text-xs text-muted-foreground">
          Leaderboard layout after{' '}
          <a className="underline underline-offset-2 hover:text-foreground" href="https://arena.ai/leaderboard" target="_blank" rel="noreferrer">
            arena.ai
          </a>{' '}
          (shared ranks from overlapping intervals, the frontier chart) and{' '}
          <a className="underline underline-offset-2 hover:text-foreground" href="https://benchlm.ai/" target="_blank" rel="noreferrer">
            BenchLM
          </a>{' '}
          (no imputed tests, compare names no winner without shared tests). Every number traces to a file or a stored result; hover it to see which.
        </footer>
      </PageBody>
    </>
  )
}

function BoardViews({ board, search, onSearch }: { board: Board; search: LeaderboardSearch; onSearch: (p: Partial<LeaderboardSearch>) => void }) {
  const [filters, setFilters] = useState<Filters>(NO_FILTERS)
  const build = search.build ? board.buildById(search.build) : null
  const open = (id: string) => onSearch({ view: 'board', build: id })
  const asked = (search.ids ?? []).filter((id) => board.buildById(id)).slice(0, 3)
  const ids = asked.length >= 2 ? asked : defaultCompare(board)
  return (
    <BoardProvider value={board}>
      {search.view === 'board' && build ? (
        <BuildDetail build={build} onBack={() => onSearch({ build: undefined })} onCompare={(next) => onSearch({ view: 'compare', build: undefined, ids: next })} onRun={(id) => onSearch({ view: 'run', build: id, run: undefined })} />
      ) : search.view === 'compare' && ids.length >= 2 ? (
        <CompareView ids={ids} onIds={(next) => onSearch({ ids: next })} onOpen={open} />
      ) : search.view === 'run' ? (
        <RunSuiteView buildId={search.build} runId={search.run} onRun={(id) => onSearch({ run: id })} onOpenBuild={(id) => onSearch({ view: 'board', build: id, run: undefined })} />
      ) : search.view === 'compare' ? (
        <EmptyState title="Fewer than two builds" description="Compare needs at least two builds on the leaderboard." />
      ) : (
        <LeaderboardView tab={search.cat} onTab={(cat) => onSearch({ cat })} filters={filters} onFilters={setFilters} onOpen={open} />
      )}
    </BoardProvider>
  )
}
