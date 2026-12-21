import { createFileRoute } from '@tanstack/react-router'
import type { BenchKind } from '@/api/types'
import { BenchmarksPage } from '@/features/benchmarks/benchmarks-page'
import { TABS, type Tab } from '@/features/benchmarks/leaderboard/data'
import { BenchViewTabs, LeaderboardPage, type View } from '@/features/benchmarks/leaderboard/leaderboard-page'
import { BENCH_KINDS } from '@/lib/bench'
import { ShowcasePage } from '@/features/benchmarks/showcase/showcase-page'

const VIEWS: View[] = ['board', 'compare', 'run', 'benches', 'showcase']

interface Search {
  node?: string
  kind?: BenchKind
  view?: View
  cat?: Tab
  build?: string
  ids?: string
  run?: string
}

export const Route = createFileRoute('/benchmarks')({
  validateSearch: (s: Record<string, unknown>): Search => ({
    node: typeof s.node === 'string' && s.node ? s.node : undefined,
    kind: BENCH_KINDS.some((k) => k.id === s.kind) && s.kind !== 'decode' ? (s.kind as BenchKind) : undefined,
    view: VIEWS.includes(s.view as View) && s.view !== 'board' ? (s.view as View) : undefined,
    cat: TABS.some((t) => t.id === s.cat) && s.cat !== 'overall' ? (s.cat as Tab) : undefined,
    build: typeof s.build === 'string' && s.build ? s.build : undefined,
    ids: typeof s.ids === 'string' && s.ids ? s.ids : undefined,
    run: typeof s.run === 'string' && s.run ? s.run : undefined,
  }),
  component: BenchmarksRoute,
})

function BenchmarksRoute() {
  const { node, kind: askedKind, view: askedView, cat = 'overall', build, ids, run } = Route.useSearch()
  const kind = askedKind ?? 'decode'
  // links that name a node or a bench kind (bookmarks, older links) open the quick benches
  const view: View = askedView ?? (node || askedKind ? 'benches' : 'board')
  const navigate = Route.useNavigate()
  const go = (p: Partial<Search>) => void navigate({ search: (prev) => ({ ...prev, ...p }) })
  if (view === 'showcase') return <ShowcasePage nav={<BenchViewTabs view="showcase" onView={(v) => go({ view: v === 'board' ? undefined : v })} />} />
  if (view === 'benches') {
    return (
      <BenchmarksPage
        nodeId={node}
        kind={kind}
        nav={<BenchViewTabs view="benches" onView={(v) => go({ view: v === 'board' ? undefined : v, node: undefined, kind: undefined })} />}
        onNode={(n) => void navigate({ replace: true, search: (p) => ({ ...p, node: n }) })}
        onKind={(k) => void navigate({ replace: true, search: (p) => ({ ...p, kind: k === 'decode' ? undefined : k }) })}
      />
    )
  }
  return (
    <LeaderboardPage
      search={{ view, cat, build, ids: ids?.split(','), run }}
      onSearch={(p) =>
        go({
          ...('view' in p ? { view: p.view === 'board' ? undefined : p.view } : {}),
          ...('cat' in p ? { cat: p.cat === 'overall' ? undefined : p.cat } : {}),
          ...('build' in p ? { build: p.build } : {}),
          ...('ids' in p ? { ids: p.ids?.join(',') } : {}),
          ...('run' in p ? { run: p.run } : {}),
        })
      }
    />
  )
}
