import { Archive, ArchiveRestore, HardDriveDownload, KeyRound, Pencil, Play, ScrollText, Trash2 } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import { useArchiveLauncher, useDeleteLauncher, useDeployLauncherModel, useRotateLauncherKey, useStartLauncher } from '@/api/hooks'
import type { Launcher } from '@/api/types'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenuItem, DropdownMenuSeparator } from '@/components/ui/dropdown-menu'
import { baseName, listed, mayStart, type Fleet } from './data'
import { LauncherSheet } from './launcher-form'
import { LauncherLogSheet } from './launcher-log'
import { canEdit } from './launcher-text'

/** a question before something that can't simply be undone */
export function Confirm({ open, title, children, action, destructive, onConfirm, onClose }: { open: boolean; title: string; children: ReactNode; action: string; destructive?: boolean; onConfirm: () => void; onClose: () => void }) {
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{children}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant={destructive ? 'destructive' : 'default'}
            onClick={() => {
              onConfirm()
              onClose()
            }}
          >
            {action}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** what is on a launcher's nodes that SparkMan would start beside */
function besides(l: Launcher, fleet: Fleet): string {
  const on = (kind: string) => l.nodeIds.filter((id) => fleet.block(id)?.kind === kind)
  const ollama = on('shared')
  return [
    ...(ollama.length ? [`${listed(ollama)} also ${ollama.length > 1 ? 'run' : 'runs'} Ollama, which loads its models when a request asks for one.`] : []),
    ...on('busy').map((id) => `${id} already has ${Math.round(fleet.nodes.get(id)?.live?.memUsedGB ?? 0)} GB of its memory in use, though no launcher runs there.`),
    'The model may not fit beside that.',
  ].join(' ')
}

export interface LauncherActions {
  add(): void
  edit(l: Launcher): void
  log(l: Launcher): void
  /** starts it, after a question when something else is on its nodes */
  start(l: Launcher): void
  starting: boolean
  rotate(l: Launcher): void
  remove(l: Launcher): void
  archive(l: Launcher, archived: boolean): void
  copyModel(l: Launcher): void
  /** the sheets and questions these open; render once */
  dialogs: ReactNode
}

/** Everything you can do with a launcher, for the lists and its own page; `onShow` opens the running models. */
export function useLauncherActions(fleet: Fleet | null, onShow?: () => void): LauncherActions {
  const startIt = useStartLauncher()
  const removeIt = useDeleteLauncher()
  const archiveIt = useArchiveLauncher()
  const copyIt = useDeployLauncherModel()
  const rotateIt = useRotateLauncherKey()
  const [editing, setEditing] = useState<Launcher | 'new' | null>(null)
  const [logOf, setLogOf] = useState<Launcher | null>(null)
  // the launcher stays while its question fades out
  const [asking, setAsking] = useState<{ what: 'start' | 'rotate' | 'remove'; l: Launcher; open: boolean } | null>(null)
  const start = (l: Launcher) =>
    startIt.mutate(l.id, { onSuccess: (x) => void toast.success(`Starting ${baseName(x.name)}`, onShow && { action: { label: 'Show', onClick: onShow } }) })
  const ask = (what: 'start' | 'rotate' | 'remove') => (l: Launcher) => setAsking({ what, l, open: true })
  const l = asking?.l
  const question = (what: 'start' | 'rotate' | 'remove') => ({ open: asking?.what === what && asking.open, onClose: () => setAsking((a) => a && { ...a, open: false }) })
  return {
    add: () => setEditing('new'),
    edit: setEditing,
    log: setLogOf,
    start: (l) => (fleet && mayStart(l, fleet) ? ask('start')(l) : start(l)),
    starting: startIt.isPending,
    rotate: ask('rotate'),
    remove: ask('remove'),
    archive: (l, archived) => archiveIt.mutate({ id: l.id, archived }),
    copyModel: (l) => copyIt.mutate(l.id),
    dialogs: (
      <>
        <LauncherSheet editing={editing} onClose={() => setEditing(null)} />
        <LauncherLogSheet launcher={logOf} onClose={() => setLogOf(null)} />
        {l && (
          <>
            <Confirm {...question('start')} title={`Start ${baseName(l.name)} anyway?`} action="Start anyway" onConfirm={() => start(l)}>
              {fleet && besides(l, fleet)}
            </Confirm>
            <Confirm {...question('rotate')} title={`New engine key for ${l.name}?`} action="Make a new key" onConfirm={() => rotateIt.mutate(l.id)}>
              The engine gets the new key when you start it next; the old one stops working then. Anything that calls the engine directly with the old key is refused after that restart. SparkMan and the gateway switch over on their own.
            </Confirm>
            <Confirm {...question('remove')} title={`Delete ${l.name}?`} action="Delete" destructive onConfirm={() => removeIt.mutate(l.id)}>
              SparkMan forgets this launcher. Your scripts on {l.nodeIds[0]} stay where they are.
            </Confirm>
          </>
        )}
      </>
    ),
  }
}

/** One launcher's menu. While it runs, only its log and its description are open. */
export function LauncherItems({ l, act, fleet }: { l: Launcher; act: LauncherActions; fleet: Fleet }) {
  const idle = canEdit(l)
  return (
    <>
      {idle && mayStart(l, fleet) && (
        <DropdownMenuItem onSelect={() => act.start(l)}>
          <Play />
          Start anyway…
        </DropdownMenuItem>
      )}
      <DropdownMenuItem onSelect={() => act.log(l)}>
        <ScrollText />
        Show log
      </DropdownMenuItem>
      <DropdownMenuItem disabled={l.state === 'stopping'} onSelect={() => act.edit(l)}>
        <Pencil />
        Edit launcher
      </DropdownMenuItem>
      {idle && (
        <>
          {l.model && (
            <DropdownMenuItem onSelect={() => act.copyModel(l)}>
              <HardDriveDownload />
              Copy model to nodes
            </DropdownMenuItem>
          )}
          {l.engineKey && (
            <DropdownMenuItem onSelect={() => act.rotate(l)}>
              <KeyRound />
              New engine key…
            </DropdownMenuItem>
          )}
          <DropdownMenuItem onSelect={() => act.archive(l, !l.archived)}>
            {l.archived ? <ArchiveRestore /> : <Archive />}
            {l.archived ? 'Unarchive' : 'Archive'}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onSelect={() => act.remove(l)}>
            <Trash2 />
            Delete
          </DropdownMenuItem>
        </>
      )}
    </>
  )
}
