import { TriangleAlert } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { useStopDeployment, useStopLauncher } from '@/api/hooks'
import type { Deployment, DeploymentUse } from '@/api/types'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { formatRelative } from '@/lib/format'
import { doneText, leftText } from '@/lib/jobs'
import { listed, nameOf, stateOf, type Up } from './data'

/** what stopping it does to its nodes */
function outcome(u: Up): string {
  const { d, l } = u
  const free = `${listed(u.nodeIds)} ${u.nodeIds.length > 1 ? 'become' : 'becomes'} free.`
  if (!l) return d.engine === 'llama-swap' ? 'llama-swap unloads it, and loads it again when a request asks for it.' : free
  const state = stateOf(u)
  if (state === 'deploying') return `SparkMan ends the model copy or check. What was copied stays on the nodes, and the next start picks up from there. ${free}`
  if (state === 'failed') return `${l.stopScript ? `SparkMan runs ${l.stopScript} on ${l.nodeIds[0]}, then ends` : 'SparkMan ends'} whatever ${l.startScript} left running there. ${free}`
  return free
}

/** who loses it; with another copy of the model up, the gateway sends its callers there */
function Warning({ use, d, copy, now }: { use: DeploymentUse; d: Deployment; copy: boolean; now: number }) {
  const running = (d.running ?? 0) > 0
  const recent = running || use.callers.some((c) => now - c.lastAt < 120_000)
  const Line = ({ says, who }: { says: string; who: string }) => (
    <div>
      <div>{says}</div>
      <div className="mt-0.5 text-xs break-words text-muted-foreground">{who}</div>
    </div>
  )
  const lines: ReactNode[] = [
    ...use.work.map((w) => <Line key={w.id} says={`A job is using it${w.progress?.total ? `: ${doneText(w.progress)} done${w.progress.left ? `, ${leftText(w.progress.left)} left` : ''}` : ''}.`} who={w.name} />),
    ...(use.callers.length
      ? [<Line key="people" says={`${recent ? 'In use right now.' : 'Used in the last hour.'} ${copy ? 'Their next requests go to the other copy.' : 'Their next request gets an error.'}`} who={use.callers.map((c) => `${c.name}, ${formatRelative(c.lastAt, now)}`).join(' · ')} />]
      : use.direct && !use.work.length
        ? [<Line key="direct" says={`${recent ? 'In use right now' : 'Used in the last hour'}, straight at its engine.`} who={`last request ${formatRelative(use.direct.lastAt, now)}`} />]
        : []),
  ]
  if (!lines.length) {
    // an engine that counts no requests can't say whether someone calls it directly
    const nobody = d.running == null ? 'Nobody used it through the gateway in the last hour.' : 'Nobody is using it.'
    return <p className="text-sm">{running ? 'A request is running on it.' : `${nobody}${use.lastUsedAt ? ` Last used ${formatRelative(use.lastUsedAt, now)}.` : ''}`}</p>
  }
  return (
    <div className="flex gap-2.5 rounded-md border border-level-warn/40 bg-level-warn/10 px-3 py-2.5 text-sm" data-testid="stop-warning">
      <TriangleAlert className="mt-0.5 size-4 shrink-0 text-level-warn" />
      <div className="flex min-w-0 flex-col gap-2">{lines}</div>
    </div>
  )
}

/** Asks before a model stops: which nodes that frees, and who is using it. `up` = everything that runs; `stop` opens it. */
export function useStopDialog(up: Up[], use: Map<string, DeploymentUse>, now: number): { stop: (u: Up) => void; dialog: ReactNode } {
  const launcher = useStopLauncher()
  const other = useStopDeployment()
  // the model stays while the dialog fades out
  const [{ u, open }, set] = useState<{ u: Up | null; open: boolean }>({ u: null, open: false })
  const close = () => set({ u, open: false })
  const failed = u !== null && stateOf(u) === 'failed'
  const by = u && use.get(u.d.id)
  const copy = u !== null && up.some((x) => x.d.id !== u.d.id && x.d.model === u.d.model && stateOf(x) === 'serving')
  return {
    stop: (x) => set({ u: x, open: true }),
    dialog: (
      <Dialog open={open} onOpenChange={(o) => !o && close()}>
        {u && (
          <DialogContent>
            <DialogHeader>
              <DialogTitle>
                {failed ? 'Clean up after' : 'Stop'} {nameOf(u)}?
              </DialogTitle>
              <DialogDescription>{outcome(u)}</DialogDescription>
            </DialogHeader>
            {by && !failed && stateOf(u) !== 'deploying' && <Warning use={by} d={u.d} copy={copy} now={now} />}
            <DialogFooter>
              <Button variant="outline" onClick={close}>
                Cancel
              </Button>
              <Button
                variant="destructive"
                onClick={() => {
                  ;(u.l ? launcher : other).mutate(u.d.id)
                  close()
                }}
              >
                {failed ? 'Clean up' : 'Stop model'}
              </Button>
            </DialogFooter>
          </DialogContent>
        )}
      </Dialog>
    ),
  }
}
