import { Link } from '@tanstack/react-router'
import { Play } from 'lucide-react'
import type { ReactNode } from 'react'
import type { Launcher } from '@/api/types'
import { NodesChain } from '@/components/nodes-chain'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { formatNumber, formatRelative } from '@/lib/format'
import { publicId } from '@/lib/model-names'
import { baseName, canStart, inTheWay, mayStart, type Fleet } from './data'
import type { LauncherActions } from './launcher-actions'
import { canEdit, modelLabel } from './launcher-text'

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="flex min-w-0 flex-col gap-3">
      <h2 className="text-sm font-medium">{title}</h2>
      {children}
    </section>
  )
}

const STATE: Record<Exclude<Launcher['state'], 'idle'>, string> = { deploying: 'Copying its model', starting: 'Starting now', serving: 'Running now', down: 'Down', stopping: 'Stopping', failed: 'Failed' }

/** Everywhere a setup can run, and whether it can right now. */
export function SetUpOn({ places, current, fleet, act, now }: { places: Launcher[]; current: string; fleet: Fleet; act: LauncherActions; now: number }) {
  return (
    <Section title="Set up on">
      <Card className="gap-0 py-0">
        {places.map((l) => {
          const ok = canStart(l, fleet)
          const nodes = <NodesChain ids={l.nodeIds} dim={(id) => fleet.block(id) !== null} />
          const way = inTheWay([l], fleet)
          return (
            <div key={l.id} className="flex min-h-11 items-center gap-x-4 border-b px-4 py-1.5 last:border-0" data-testid="place-row">
              <div className="flex min-w-0 flex-1 items-center gap-x-4 gap-y-1 max-md:flex-col max-md:items-start max-md:py-1">
                {/* each place is a launcher of its own, with its own notes and history */}
                {l.id === current ? (
                  nodes
                ) : (
                  <Link to="/deployments/$deploymentId" params={{ deploymentId: l.id }} title={`Open ${l.name}`} className="rounded-md transition-opacity hover:opacity-80">
                    {nodes}
                  </Link>
                )}
                <span className="min-w-0 text-xs text-muted-foreground max-md:max-w-full md:flex-1 md:truncate" title={l.detail ?? undefined}>
                  {l.state !== 'idle' ? <span className="text-foreground">{STATE[l.state]}</span> : ok ? <span className="text-brand">Free</span> : 'by' in way ? `In use by ${way.by}` : way.state}
                  {l.detail && ` · ${l.detail}`}
                </span>
                <span className="text-xs text-muted-foreground tabular-nums">{l.lastStartedAt ? `last started ${formatRelative(l.lastStartedAt, now)}` : 'never started'}</span>
              </div>
              {canEdit(l) && (ok || mayStart(l, fleet)) && (
                <Button size="sm" variant="outline" disabled={act.starting} onClick={() => act.start(l)}>
                  <Play />
                  {ok ? 'Start' : 'Start anyway…'}
                </Button>
              )}
            </div>
          )
        })}
      </Card>
    </Section>
  )
}

function Row({ label, mono = true, children }: { label: string; mono?: boolean; children: ReactNode }) {
  return (
    <div className="grid gap-x-4 gap-y-0.5 border-b px-4 py-2.5 last:border-0 sm:grid-cols-[140px_minmax(0,1fr)]">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className={mono ? 'min-w-0 font-mono text-xs leading-5 break-words' : 'min-w-0 text-sm break-words'}>{children}</dd>
    </div>
  )
}

const Muted = ({ children }: { children: ReactNode }) => <span className="font-sans text-sm text-muted-foreground">{children}</span>

/** How a launcher starts its model, and what its author wrote down. */
export function SetupAndNotes({ l }: { l: Launcher }) {
  return (
    <div className="grid gap-4 md:gap-6 lg:grid-cols-2">
      <Section title="Setup">
        <Card className="gap-0 py-0" data-testid="setup">
          <dl>
            <Row label="Version" mono={false}>
              {l.version || <Muted>Not set</Muted>}
            </Row>
            {(l.title || baseName(l.name) !== l.name) && (
              <Row label="Full name" mono={false}>
                {l.name}
              </Row>
            )}
            {l.title && l.models.length === 1 && l.models[0] !== publicId(l.title) && <Row label="Exact model name"><span title="The engine’s own name for it. The gateway answers to this one too, and always with this build.">{l.models[0]}</span></Row>}
            <Row label="Folder">{l.dir}</Row>
            <Row label="Start script">{l.startScript}</Row>
            {l.stopScript && <Row label="Stop script">{l.stopScript}</Row>}
            {l.sudo && (
              <Row label="Runs as" mono={false}>
                <span className="text-level-warn">root</span>
              </Row>
            )}
            <Row label="Library model">{l.model ? <span title={l.model.dir}>{modelLabel(l.model.key)}</span> : <Muted>none: the scripts find their own weights</Muted>}</Row>
            <Row label="Port">{l.port}</Row>
            <Row label="Engine key">{l.engineKey ? <span className="font-sans text-sm">{l.engineKeySet ? 'Set' : 'Made at the next start'}</span> : <Muted>None</Muted>}</Row>
            {l.contextWindow != null && <Row label="Context window">{formatNumber(l.contextWindow)}</Row>}
            {l.maxOutput != null && <Row label="Max output tokens">{formatNumber(l.maxOutput)}</Row>}
          </dl>
        </Card>
      </Section>
      <Section title="Notes">
        <Card className="px-4 text-sm leading-relaxed break-words whitespace-pre-line">{l.notes || <span className="text-muted-foreground">No notes</span>}</Card>
      </Section>
    </div>
  )
}
