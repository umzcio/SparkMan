import { CircleAlert, Loader, Play, Square, TriangleAlert } from 'lucide-react'
import type { Launcher, ModelDeploy } from '@/api/types'
import { Button } from '@/components/ui/button'
import { Progress } from '@/components/ui/progress'
import { listed, span, stateOf, stateWord, type Fleet, type Up } from './data'
import type { LauncherActions } from './launcher-actions'
import { gb } from './launcher-text'
import { Fact } from './used-by'

const mbps = (r: number | null) => (r ? `${Math.round(r / 1e6)} MB/s` : '')

/** a launcher's model on its way to the nodes: the copy, then the hash check */
function Copying({ d }: { d: ModelDeploy }) {
  const step = d.hosts.length > 1 ? ` (${d.hosts.indexOf(d.host ?? '') + 1} of ${d.hosts.length})` : ''
  const copying = d.phase === 'copying'
  const done = copying ? d.bytesDone : d.hashDone
  const total = copying ? d.bytesTotal : d.hashTotal
  const pct = total ? (100 * done) / total : 0
  const title = copying ? `Copying to ${d.host}${step}` : d.phase === 'hashing' ? `sha256 check on ${d.host}${step}` : `Comparing ${d.host ?? 'nodes'}${step} with the library`
  return (
    <div data-testid="launcher-deploy">
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <span className="truncate" title={title}>
          {title}
        </span>
        <span className="shrink-0 font-mono text-xs text-muted-foreground tabular-nums">{mbps(d.rate)}</span>
      </div>
      {(copying || d.phase === 'hashing') && (
        <>
          <Progress value={pct} aria-label={copying ? 'Copy progress' : 'Hash check progress'} className="mt-2 h-1.5" />
          <div className="mt-1.5 flex justify-between gap-3 font-mono text-xs text-muted-foreground tabular-nums">
            <span>
              {gb(done)} of {gb(total)}
            </span>
            <span>{Math.floor(pct)}%</span>
          </div>
        </>
      )}
      {d.verified.length > 0 && <div className="mt-0.5 text-xs text-muted-foreground">Checked: {d.verified.join(', ')}</div>}
    </div>
  )
}

/** What a model is doing when it isn't serving: on its way up or down, or why it isn't there. */
export function Doing({ u, fleet, now, act, onStop }: { u: Up; fleet: Fleet; now: number; act: LauncherActions; onStop: (u: Up) => void }) {
  const { d, l } = u
  const state = stateOf(u)
  const log = (x: Launcher) => (
    <Button variant="link" size="sm" className="h-auto p-0 text-xs" onClick={() => act.log(x)}>
      Show log
    </Button>
  )
  const says = 'mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-muted-foreground tabular-nums'
  if (state === 'deploying' || state === 'starting' || state === 'stopping') {
    return (
      <Fact icon={Loader} spin tone="text-level-info">
        {state === 'deploying' && l?.deploy ? (
          <Copying d={l.deploy} />
        ) : (
          <>
            <div className="text-sm">{stateWord(u)}</div>
            <div className={says}>
              {state === 'starting' && <span>for {span(now - (l?.startedAt ?? d.createdAt))}</span>}
              {l && log(l)}
            </div>
          </>
        )}
      </Fact>
    )
  }
  const failed = state === 'failed'
  const away = u.nodeIds.filter((id) => fleet.nodes.get(id)?.live === null)
  const why = l?.detail ?? (away.length ? `${listed(away)} ${away.length > 1 ? 'are' : 'is'} not answering` : null)
  return (
    <Fact icon={failed ? CircleAlert : TriangleAlert} tone={failed ? 'border-level-error/40 bg-level-error/10 text-level-error' : 'border-level-warn/40 bg-level-warn/10 text-level-warn'}>
      <div className="text-sm">{stateWord(u)}</div>
      <div className={says}>
        {why && <span className="break-words">{why}</span>}
        {l && log(l)}
      </div>
      {failed && l && (
        <div className="mt-2 flex flex-wrap gap-2">
          <Button size="sm" variant="outline" disabled={act.starting} onClick={() => act.start(l)}>
            <Play />
            Start again
          </Button>
          <Button size="sm" variant="outline" onClick={() => onStop(u)}>
            <Square />
            Clean up
          </Button>
        </div>
      )}
    </Fact>
  )
}
