import { Link } from '@tanstack/react-router'
import { Archive, ArchiveRestore, ArrowDown, ArrowUp, ArrowUpDown, ChevronRight, HardDriveDownload, KeyRound, Loader, MoreHorizontal, Pencil, Play, Plus, ScrollText, ShieldCheck, Square, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useArchiveLauncher, useDeleteLauncher, useDeployLauncherModel, useLauncherLog, useLaunchers, useLibrary, useNodes, useRotateLauncherKey, useSaveLauncher, useStartLauncher, useStopLauncher } from '@/api/hooks'
import type { Launcher, LauncherInput, LauncherState, LibraryEntry, ModelCap, ModelDeploy } from '@/api/types'
import { NodesChain } from '@/components/nodes-chain'
import { EmptyState, QueryState } from '@/components/query-state'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Progress } from '@/components/ui/progress'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Textarea } from '@/components/ui/textarea'
import { formatDateTime, formatRelative } from '@/lib/format'
import { cn } from '@/lib/utils'

const STATE_CLASS: Record<LauncherState, string> = {
  idle: 'text-muted-foreground',
  deploying: 'text-level-info',
  starting: 'text-level-info',
  serving: 'text-brand',
  down: 'text-level-warn',
  stopping: 'text-level-info',
  failed: 'text-level-error',
}

const canEdit = (l: Launcher) => l.state === 'idle' || l.state === 'failed'
const subtitle = (l: Launcher) => (l.models.length ? `${l.models.join(', ')} · ${l.engine}` : l.notes || `:${l.port}`)

/** decimal units, as the server's deploy messages and the library index count them */
const gb = (b: number) => `${(b / 1e9).toFixed(1)} GB`
const mbps = (r: number | null) => (r ? `${Math.round(r / 1e6)} MB/s` : '')

/** a library entry by what people call it: the HF repo and short revision, or the folder */
const entryLabel = (e: Pick<LibraryEntry, 'kind' | 'repo' | 'revision' | 'path'>) => (e.kind === 'hf' && e.repo ? `${e.repo} @${(e.revision ?? '').slice(0, 8)}` : e.path)
/** the same from a key alone (the launcher row has no library lookup) */
const keyLabelOf = (key: string) => {
  const m = /models--([^_]+?)--(.+)__snapshots__([^_]+)$/.exec(key)
  return m ? `${m[1]}/${m[2]} @${m[3].slice(0, 8)}` : key.split('__').join('/')
}

/** the model deploy under the launcher's state: copy progress, then the hash check */
function DeployLine({ d, state }: { d: ModelDeploy; state: LauncherState }) {
  if (state !== 'deploying') {
    if (d.phase !== 'verified') return null
    return (
      <div className="mt-0.5 flex max-w-60 items-start gap-1 text-xs whitespace-normal text-muted-foreground" data-testid="launcher-deploy">
        <ShieldCheck className="mt-0.5 size-3 shrink-0 text-brand" />
        Model checked on {d.verified.join(', ')}
      </div>
    )
  }
  const step = d.hosts.length > 1 ? ` (${d.hosts.indexOf(d.host ?? '') + 1} of ${d.hosts.length})` : ''
  const copying = d.phase === 'copying'
  const done = copying ? d.bytesDone : d.hashDone
  const total = copying ? d.bytesTotal : d.hashTotal
  const pct = total ? (100 * done) / total : 0
  const title = copying ? `Copying to ${d.host}${step}` : d.phase === 'hashing' ? `sha256 check on ${d.host}${step}` : `Comparing ${d.host ?? 'nodes'}${step} with the library`
  return (
    <div className="mt-1 flex w-64 flex-col gap-1 text-xs text-muted-foreground" data-testid="launcher-deploy">
      <div className="flex items-baseline justify-between gap-2">
        <span className="truncate" title={title}>{title}</span>
        <span className="shrink-0 font-mono tabular-nums">{mbps(d.rate)}</span>
      </div>
      {(copying || d.phase === 'hashing') && (
        <>
          <Progress value={pct} aria-label={copying ? 'Copy progress' : 'Hash check progress'} />
          <div className="flex justify-between font-mono tabular-nums">
            <span>{gb(done)} of {gb(total)}</span>
            <span>{Math.floor(pct)}%</span>
          </div>
        </>
      )}
      {d.verified.length > 0 && <div>Checked: {d.verified.join(', ')}</div>}
    </div>
  )
}

type SortKey = 'name' | 'nodes' | 'state' | 'lastStarted'
type StateFilter = 'all' | 'running' | 'idle' | 'failed'
const RUNNING: LauncherState[] = ['deploying', 'starting', 'serving', 'down', 'stopping']
// the State column's order: what's running first, then trouble, then idle
const STATE_ORDER: Record<LauncherState, number> = { serving: 0, starting: 1, deploying: 1, stopping: 2, down: 3, failed: 4, idle: 5 }

function matches(l: Launcher, query: string, state: StateFilter, node: string): boolean {
  if (state === 'running' && !RUNNING.includes(l.state)) return false
  if (state === 'idle' && l.state !== 'idle') return false
  if (state === 'failed' && l.state !== 'failed') return false
  if (node !== 'all' && !l.nodeIds.includes(node)) return false
  const q = query.trim().toLowerCase()
  return !q || [l.name, l.notes, l.dir, l.startScript, ...l.nodeIds, ...l.models].some((t) => t.toLowerCase().includes(q))
}

function compare(a: Launcher, b: Launcher, key: SortKey): number {
  switch (key) {
    case 'name': return a.name.localeCompare(b.name)
    case 'nodes': return a.nodeIds.length - b.nodeIds.length || a.nodeIds[0].localeCompare(b.nodeIds[0])
    case 'state': return STATE_ORDER[a.state] - STATE_ORDER[b.state]
    // never started sorts as the oldest
    case 'lastStarted': return (a.lastStartedAt ?? 0) - (b.lastStartedAt ?? 0)
  }
}

function SortHead({ label, k, sort, onSort, className }: { label: string; k: SortKey; sort: { key: SortKey; desc: boolean }; onSort: (k: SortKey) => void; className?: string }) {
  const on = sort.key === k
  const Icon = !on ? ArrowUpDown : sort.desc ? ArrowDown : ArrowUp
  return (
    <TableHead className={className} aria-sort={on ? (sort.desc ? 'descending' : 'ascending') : 'none'}>
      <button type="button" onClick={() => onSort(k)} className={cn('inline-flex items-center gap-1 hover:text-foreground', on && 'text-foreground')}>
        {label}
        <Icon className={cn('size-3', !on && 'opacity-40')} />
      </button>
    </TableHead>
  )
}

/** Deployments → Launchers: the user's own start/stop scripts, one node or a whole ring. */
export function LaunchersCard() {
  const launchers = useLaunchers()
  const start = useStartLauncher()
  const stop = useStopLauncher()
  const remove = useDeleteLauncher()
  const archive = useArchiveLauncher()
  const deployModel = useDeployLauncherModel()
  const rotateKey = useRotateLauncherKey()
  const nodes = useNodes()
  const [editing, setEditing] = useState<Launcher | 'new' | null>(null)
  const [logOf, setLogOf] = useState<Launcher | null>(null)
  const [stopping, setStopping] = useState<Launcher | null>(null)
  const [deleting, setDeleting] = useState<Launcher | null>(null)
  const [rotating, setRotating] = useState<Launcher | null>(null)
  const [query, setQuery] = useState('')
  const [stateFilter, setStateFilter] = useState<StateFilter>('all')
  const [nodeFilter, setNodeFilter] = useState('all')
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: 'lastStarted', desc: true })
  const [showArchived, setShowArchived] = useState(false)
  // a new column starts in its natural direction: newest first for dates, A-Z and running-first otherwise
  const onSort = (key: SortKey) => setSort((s) => (s.key === key ? { key, desc: !s.desc } : { key, desc: key === 'lastStarted' }))
  const filtering = query.trim() !== '' || stateFilter !== 'all' || nodeFilter !== 'all'

  return (
    <section aria-labelledby="launchers-heading" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 id="launchers-heading" className="text-sm font-medium">
            Launchers
          </h2>
          <p className="text-sm text-muted-foreground">Your own start and stop scripts. SparkMan runs them on the head and manages the model once it answers.</p>
        </div>
        <Button variant="outline" size="sm" onClick={() => setEditing('new')}>
          <Plus />
          Add launcher
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-2" role="search" aria-label="Filter launchers">
        <Input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search name, notes, folder, node" aria-label="Search launchers" className="h-8 w-72" />
        <Select value={stateFilter} onValueChange={(v) => setStateFilter(v as StateFilter)}>
          <SelectTrigger size="sm" className="w-36" aria-label="State">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All states</SelectItem>
            <SelectItem value="running">Running</SelectItem>
            <SelectItem value="idle">Idle</SelectItem>
            <SelectItem value="failed">Failed</SelectItem>
          </SelectContent>
        </Select>
        <Select value={nodeFilter} onValueChange={setNodeFilter}>
          <SelectTrigger size="sm" className="w-36" aria-label="Node">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All nodes</SelectItem>
            {(nodes.data ?? []).map((n) => (
              <SelectItem key={n.id} value={n.id}>
                {n.id}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {filtering && (
          <Button variant="ghost" size="sm" onClick={() => { setQuery(''); setStateFilter('all'); setNodeFilter('all') }}>
            Clear
          </Button>
        )}
      </div>
      <QueryState
        query={launchers}
        isEmpty={(list) => list.length === 0}
        empty={<EmptyState title="No launchers" description="Add a launcher to put a model on the fleet: a model from the library, or a folder on the head node with your start.sh (and stop.sh)." />}
      >
        {(list) => {
          const now = launchers.dataUpdatedAt
          const shown = list.filter((l) => matches(l, query, stateFilter, nodeFilter)).sort((a, b) => (sort.desc ? -1 : 1) * compare(a, b, sort.key) || a.name.localeCompare(b.name))
          const current = shown.filter((l) => !l.archived)
          const archived = shown.filter((l) => l.archived)
          const table = (rows: Launcher[], dim: boolean) => (
            <Card className="py-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <SortHead label="Launcher" k="name" sort={sort} onSort={onSort} />
                    <SortHead label="Nodes" k="nodes" sort={sort} onSort={onSort} />
                    <TableHead>Scripts</TableHead>
                    <SortHead label="State" k="state" sort={sort} onSort={onSort} />
                    <SortHead label="Last started" k="lastStarted" sort={sort} onSort={onSort} />
                    <TableHead />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((l) => (
                    <TableRow key={l.id} data-testid="launcher-row" className={cn(dim && 'text-muted-foreground')}>
                      {/* these wrap, so the row keeps its last columns and buttons on screen */}
                      <TableCell className="min-w-52 whitespace-normal">
                        <Link to="/deployments/$deploymentId" params={{ deploymentId: l.id }} className="font-medium hover:underline">
                          {l.name}
                        </Link>
                        {/* one line, cut to the column; the whole text on hover */}
                        <div className="max-w-xs truncate font-mono text-xs text-muted-foreground" title={subtitle(l)}>
                          {subtitle(l)}
                        </div>
                      </TableCell>
                      <TableCell>
                        <NodesChain ids={l.nodeIds} />
                      </TableCell>
                      <TableCell className="min-w-44 font-mono text-xs break-all whitespace-normal">
                        {/* one block, so the phone card layout keeps the lines together */}
                        <div className="min-w-0">
                        {l.sudo && <span className="mr-1 font-sans text-level-warn">root</span>}
                        {l.engineKey && (
                          <span className="mr-1 inline-flex items-center gap-0.5 font-sans text-muted-foreground" title={l.engineKeySet ? 'Engine key: set' : 'Engine key: not set yet (made at the next start)'}>
                            <KeyRound className="size-3" aria-hidden />
                            {l.engineKeySet ? 'key' : 'key not set'}
                          </span>
                        )}
                        {l.dir}/{l.startScript}
                        {l.stopScript && <div className="text-muted-foreground">{l.stopScript}</div>}
                        {l.model && (
                          <div className="mt-1 flex items-center gap-1 font-sans text-muted-foreground" title={`${l.model.key.split('__').join('/')} → ${l.model.dir}`}>
                            <HardDriveDownload className="size-3 shrink-0" aria-label="Library model" />
                            {keyLabelOf(l.model.key)}
                          </div>
                        )}
                        </div>
                      </TableCell>
                      <TableCell>
                        <div className="min-w-0">
                        <span className={cn('inline-flex items-center gap-1.5 text-sm font-medium capitalize', STATE_CLASS[l.state])}>
                          {(l.state === 'deploying' || l.state === 'starting' || l.state === 'stopping') && <Loader className="size-3.5 motion-safe:animate-spin" />}
                          {l.state === 'deploying' ? 'copying' : l.state}
                        </span>
                        {l.detail && <div className={cn('max-w-sm text-xs whitespace-normal', l.state === 'failed' ? 'text-level-error' : 'text-muted-foreground')}>{l.detail}</div>}
                        {l.deploy && <DeployLine d={l.deploy} state={l.state} />}
                        </div>
                      </TableCell>
                      <TableCell className="text-sm whitespace-nowrap text-muted-foreground" title={l.lastStartedAt ? formatDateTime(l.lastStartedAt) : undefined}>
                        {l.lastStartedAt ? formatRelative(l.lastStartedAt, now) : 'never'}
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="flex items-center justify-end gap-1">
                          {canEdit(l) ? (
                            <Button size="sm" variant="outline" disabled={start.isPending} onClick={() => start.mutate(l.id)}>
                              <Play />
                              Start
                            </Button>
                          ) : (
                            <Button size="sm" variant="outline" disabled={l.state === 'stopping'} onClick={() => setStopping(l)}>
                              <Square />
                              Stop
                            </Button>
                          )}
                          <DropdownMenu modal={false}>
                            <DropdownMenuTrigger asChild>
                              <Button size="icon" variant="ghost" className="size-8" aria-label={`${l.name} actions`}>
                                <MoreHorizontal />
                              </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end" className="w-56">
                              <DropdownMenuItem onSelect={() => setLogOf(l)}>
                                <ScrollText />
                                Show log
                              </DropdownMenuItem>
                              <DropdownMenuItem disabled={l.state === 'stopping'} onSelect={() => setEditing(l)}>
                                <Pencil />
                                Edit
                              </DropdownMenuItem>
                              {l.model && (
                                <DropdownMenuItem disabled={!canEdit(l) || deployModel.isPending} onSelect={() => deployModel.mutate(l.id)}>
                                  <HardDriveDownload />
                                  Copy model to nodes
                                </DropdownMenuItem>
                              )}
                              {l.engineKey && (
                                <DropdownMenuItem disabled={!canEdit(l) || rotateKey.isPending} onSelect={() => setRotating(l)}>
                                  <KeyRound />
                                  New engine key…
                                </DropdownMenuItem>
                              )}
                              {l.state === 'failed' && (
                                <DropdownMenuItem onSelect={() => setStopping(l)}>
                                  <Square />
                                  Clean up (run stop)
                                </DropdownMenuItem>
                              )}
                              {l.archived ? (
                                <DropdownMenuItem onSelect={() => archive.mutate({ id: l.id, archived: false })}>
                                  <ArchiveRestore />
                                  Unarchive
                                </DropdownMenuItem>
                              ) : (
                                <DropdownMenuItem disabled={!canEdit(l)} onSelect={() => archive.mutate({ id: l.id, archived: true })}>
                                  <Archive />
                                  Archive
                                </DropdownMenuItem>
                              )}
                              <DropdownMenuSeparator />
                              <DropdownMenuItem variant="destructive" disabled={!canEdit(l)} onSelect={() => setDeleting(l)}>
                                <Trash2 />
                                Delete
                              </DropdownMenuItem>
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </Card>
          )
          return (
            <>
              {current.length > 0 ? table(current, false) : <p className="text-sm text-muted-foreground">{filtering ? 'No launcher matches these filters.' : 'Every launcher is archived.'}</p>}
              {archived.length > 0 && (
                <div className="flex flex-col gap-2">
                  <Button variant="ghost" size="sm" className="self-start" aria-expanded={showArchived} onClick={() => setShowArchived((v) => !v)}>
                    <ChevronRight className={cn('transition-transform', showArchived && 'rotate-90')} />
                    Archived ({archived.length})
                  </Button>
                  {showArchived && table(archived, true)}
                </div>
              )}
            </>
          )
        }}
      </QueryState>
      <LauncherSheet editing={editing} onClose={() => setEditing(null)} />
      <LauncherLogSheet launcher={logOf} onClose={() => setLogOf(null)} />
      <Dialog open={stopping !== null} onOpenChange={(o) => !o && setStopping(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Stop {stopping?.name}?</DialogTitle>
            <DialogDescription>
              {stopping?.state === 'deploying' ? 'SparkMan ends the model copy or check. What was copied stays on the nodes and the next start picks up from there.' : stopping?.stopScript ? `SparkMan runs ${stopping.stopScript} on ${stopping.nodeIds[0]}, then ends whatever ${stopping.startScript} left running.` : `SparkMan ends ${stopping?.startScript} and everything it started on ${stopping?.nodeIds[0]}.`}{' '}
              {stopping?.state !== 'deploying' && 'Agents requesting its models get 404 from the gateway.'}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setStopping(null)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                if (stopping) stop.mutate(stopping.id)
                setStopping(null)
              }}
            >
              Stop
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={rotating !== null} onOpenChange={(o) => !o && setRotating(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>New engine key for {rotating?.name}?</DialogTitle>
            <DialogDescription>
              The engine gets the new key when you start it next; the old one stops working then. Anything that calls the engine directly with the old key is refused after that restart. SparkMan and the gateway switch over on their own.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRotating(null)}>
              Cancel
            </Button>
            <Button
              onClick={() => {
                if (rotating) rotateKey.mutate(rotating.id)
                setRotating(null)
              }}
            >
              Make a new key
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={deleting !== null} onOpenChange={(o) => !o && setDeleting(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete {deleting?.name}?</DialogTitle>
            <DialogDescription>SparkMan forgets this launcher. Your scripts on {deleting?.nodeIds[0]} stay where they are.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleting(null)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                if (deleting) remove.mutate(deleting.id)
                setDeleting(null)
              }}
            >
              Delete
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  )
}

const CAP_LABELS: [ModelCap, string][] = [
  ['tools', 'Call tools'],
  ['thinking', 'Think (reasoning)'],
  ['images', 'Read images'],
]

const EMPTY: LauncherInput = { name: '', nodeIds: [], dir: '~/', startScript: 'start.sh', stopScript: 'stop.sh', port: 8888, sudo: false, caps: ['tools'], maxOutput: null, contextWindow: null, notes: '', model: null, engineKey: false }
const NO_MODEL = '__none__'

/** where the server puts an entry when the form leaves the folder empty (HF snapshots into the HF cache) */
function defaultModelDir(e: LibraryEntry): string {
  const m = /models--([^/]+?)--([^/]+)\/snapshots\/([^/]+)$/.exec(e.path)
  return m ? `~/.cache/huggingface/hub/models--${m[1]}--${m[2]}/snapshots/${m[3]}` : `~/models/library/${e.path}`
}

function LauncherSheet({ editing, onClose }: { editing: Launcher | 'new' | null; onClose: () => void }) {
  return (
    <Sheet open={editing !== null} onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-[460px]">
        {editing !== null && <LauncherForm key={editing === 'new' ? 'new' : editing.id} editing={editing} onClose={onClose} />}
      </SheetContent>
    </Sheet>
  )
}

function LauncherForm({ editing, onClose }: { editing: Launcher | 'new'; onClose: () => void }) {
  const nodes = useNodes()
  const save = useSaveLauncher()
  const init = editing === 'new' ? EMPTY : editing
  const [form, setForm] = useState<LauncherInput>({ name: init.name, nodeIds: init.nodeIds, dir: init.dir, startScript: init.startScript, stopScript: init.stopScript, port: init.port, sudo: init.sudo, caps: init.caps ?? [], maxOutput: init.maxOutput, contextWindow: init.contextWindow ?? null, notes: init.notes, model: init.model ?? null, engineKey: init.engineKey === true })
  const library = useLibrary()
  // partial downloads can't be served, so they are never offered
  const entries = (library.data ?? []).filter((e) => !e.problem)
  const picked = form.model ? entries.find((e) => e.key === form.model!.key) : undefined
  const [port, setPort] = useState(String(init.port))
  const [maxOut, setMaxOut] = useState(init.maxOutput === null ? '' : String(init.maxOutput))
  const [ctxWin, setCtxWin] = useState(init.contextWindow == null ? '' : String(init.contextWindow))

  const head = form.nodeIds[0]
  // a running launcher keeps how it starts; only what describes the model can change
  const locked = editing !== 'new' && !canEdit(editing)
  const set = (p: Partial<LauncherInput>) => setForm((f) => ({ ...f, ...p }))
  const ids = (nodes.data ?? []).map((n) => n.id)

  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    save.mutate({ id: editing === 'new' ? null : editing.id, input: { ...form, port: Number(port), maxOutput: maxOut ? Number(maxOut) : null, contextWindow: ctxWin ? Number(ctxWin) : null, stopScript: form.stopScript?.trim() || null } }, { onSuccess: onClose })
  }

  return (
    <form onSubmit={submit} className="flex min-h-full flex-col">
      <SheetHeader>
        <SheetTitle>{editing === 'new' ? 'Add launcher' : `Edit ${editing.name}`}</SheetTitle>
        <SheetDescription>SparkMan runs the start script on the head over SSH, detached, and the model counts as serving once the port answers /v1/models.</SheetDescription>
      </SheetHeader>
      <div className="flex flex-col gap-5 px-4">
        {locked && <p className="text-sm text-muted-foreground">It’s running, so its nodes, folder, scripts, port, root setting, model and engine key setting are fixed until you stop it.</p>}
        <div className="flex flex-col gap-2">
          <Label htmlFor="ln-name">Name</Label>
          <Input id="ln-name" value={form.name} onChange={(e) => set({ name: e.target.value })} placeholder="GLM ring (TensorFold)" required />
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="ln-head">Head node</Label>
          <Select disabled={locked} value={head ?? ''} onValueChange={(v) => set({ nodeIds: [v, ...form.nodeIds.filter((x) => x !== v)] })}>
            <SelectTrigger id="ln-head" className="w-full">
              <SelectValue placeholder="Where the scripts run" />
            </SelectTrigger>
            <SelectContent>
              {ids.map((id) => (
                <SelectItem key={id} value={id}>
                  {id}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <fieldset className="flex flex-col gap-2" disabled={!head || locked}>
          <legend className="mb-1 text-sm font-medium">Other nodes it uses</legend>
          <p className="mb-1 text-xs text-muted-foreground">Ranks your script starts elsewhere. They show as busy and rollouts skip them while it runs.</p>
          <div className="grid grid-cols-2 gap-2">
            {ids.filter((id) => id !== head).map((id) => (
              <div key={id} className="flex items-center gap-2">
                <Checkbox
                  id={`ln-node-${id}`}
                  checked={form.nodeIds.includes(id)}
                  onCheckedChange={(c) => set({ nodeIds: c === true ? [...form.nodeIds, id] : form.nodeIds.filter((x) => x !== id) })}
                />
                <Label htmlFor={`ln-node-${id}`} className="font-mono font-normal">
                  {id}
                </Label>
              </div>
            ))}
          </div>
        </fieldset>
        <div className="flex flex-col gap-2">
          <Label htmlFor="ln-dir">Folder on the head</Label>
          <Input id="ln-dir" disabled={locked} className="font-mono" value={form.dir} onChange={(e) => set({ dir: e.target.value })} placeholder="~/swap" required />
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="ln-model">Model (library entry)</Label>
          <Select
            disabled={locked}
            value={form.model?.key ?? NO_MODEL}
            onValueChange={(v) => {
              const e = entries.find((x) => x.key === v)
              set({ model: e ? { key: e.key, dir: defaultModelDir(e) } : null })
            }}
          >
            <SelectTrigger id="ln-model" className="w-full">
              <SelectValue placeholder={library.isLoading ? 'Loading the library…' : 'None'} />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NO_MODEL}>None: the scripts find their own weights</SelectItem>
              {form.model && !picked && <SelectItem value={form.model.key}>{keyLabelOf(form.model.key)} (not in the library)</SelectItem>}
              {entries.map((e) => (
                <SelectItem key={e.key} value={e.key}>
                  <span className="truncate">{entryLabel(e)}</span>
                  <span className="ml-auto pl-2 font-mono text-xs text-muted-foreground tabular-nums">{gb(e.bytes)}</span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-xs text-muted-foreground">
            {library.isError ? 'Could not read the models library.' : 'Each start copies what a node lacks from the library and checks every file’s sha256 on every node before the start script runs. The script gets the folder as SPARKMAN_MODEL_DIR.'}
          </p>
        </div>
        {form.model && (
          <div className="flex flex-col gap-2">
            <Label htmlFor="ln-model-dir">Model folder on every node</Label>
            <Input id="ln-model-dir" disabled={locked} className="font-mono" value={form.model.dir} onChange={(e) => set({ model: { key: form.model!.key, dir: e.target.value } })} placeholder={picked ? defaultModelDir(picked) : '~/models/…'} />
            <p className="text-xs text-muted-foreground">Where your scripts expect the weights. Hugging Face entries default to the HF cache, so MODEL_ID plus the revision resolve.</p>
          </div>
        )}
        <div className="grid grid-cols-2 gap-3">
          <div className="flex flex-col gap-2">
            <Label htmlFor="ln-start">Start script</Label>
            <Input id="ln-start" disabled={locked} className="font-mono" value={form.startScript} onChange={(e) => set({ startScript: e.target.value })} required />
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="ln-stop">Stop script</Label>
            <Input id="ln-stop" disabled={locked} className="font-mono" value={form.stopScript ?? ''} onChange={(e) => set({ stopScript: e.target.value })} placeholder="optional" />
          </div>
        </div>
        <div className="flex items-start gap-2">
          <Checkbox id="ln-sudo" disabled={locked} checked={form.sudo} onCheckedChange={(c) => set({ sudo: c === true })} className="mt-0.5" />
          <div className="flex flex-col gap-1">
            <Label htmlFor="ln-sudo" className="font-normal">
              Run as root
            </Label>
            <p className="text-xs text-muted-foreground">Runs both scripts with sudo on the head, for scripts written to run as root (like llama-swap's). The SSH user needs passwordless sudo there.</p>
          </div>
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="ln-port">Port</Label>
          <Input id="ln-port" disabled={locked} className="w-32 font-mono" inputMode="numeric" value={port} onChange={(e) => setPort(e.target.value.replace(/\D/g, ''))} required />
          <p className="text-xs text-muted-foreground">Where the model answers OpenAI /v1/models on the head.</p>
        </div>
        <div className="flex items-start gap-2">
          <Checkbox id="ln-engine-key" disabled={locked} checked={form.engineKey === true} onCheckedChange={(c) => set({ engineKey: c === true })} className="mt-0.5" />
          <div className="flex flex-col gap-1">
            <Label htmlFor="ln-engine-key" className="font-normal">
              Engine API key
            </Label>
            <p className="text-xs text-muted-foreground">
              For engines that need a key to listen beyond the head itself. SparkMan makes one, copies it to the head at each start, and passes its file to the start
              script as <span className="font-mono">SPARKMAN_ENGINE_KEY_FILE</span> (use it as the engine’s key file). SparkMan and the gateway send it on every
              call; it is never shown here.
            </p>
            {editing !== 'new' && editing.engineKey && (
              <p className="text-xs" data-testid="engine-key-status">
                Engine key: {editing.engineKeySet ? 'set' : 'not set (made at the next start)'}
              </p>
            )}
          </div>
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="ln-maxout">Max output tokens</Label>
          <Input id="ln-maxout" className="w-32 font-mono" inputMode="numeric" value={maxOut} onChange={(e) => setMaxOut(e.target.value.replace(/\D/g, ''))} placeholder="optional" />
          <p className="text-xs text-muted-foreground">The reply cap your start script sets (like --max-tokens). Engines don’t report it.</p>
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="ln-ctx">Context window</Label>
          <Input id="ln-ctx" className="w-32 font-mono" inputMode="numeric" value={ctxWin} onChange={(e) => setCtxWin(e.target.value.replace(/\D/g, ''))} placeholder="optional" />
          <p className="text-xs text-muted-foreground">Read from the engine when it reports one. Set it for engines that don’t, like TensorFold’s Zig engine (its --context).</p>
        </div>
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-sm font-medium">Model can</legend>
          <div className="flex flex-wrap gap-x-5 gap-y-2">
            {CAP_LABELS.map(([cap, label]) => (
              <div key={cap} className="flex items-center gap-2">
                <Checkbox
                  id={`ln-cap-${cap}`}
                  checked={form.caps.includes(cap)}
                  onCheckedChange={(c) => set({ caps: c === true ? [...form.caps, cap] : form.caps.filter((x) => x !== cap) })}
                />
                <Label htmlFor={`ln-cap-${cap}`} className="font-normal">
                  {label}
                </Label>
              </div>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">Engines don’t report these; the gateway’s model registry passes them on to clients like Kimi Code.</p>
        </fieldset>
        <div className="flex flex-col gap-2">
          <Label htmlFor="ln-notes">Notes</Label>
          <Textarea id="ln-notes" value={form.notes} onChange={(e) => set({ notes: e.target.value })} rows={2} />
        </div>
      </div>
      <SheetFooter className="mt-auto">
        <Button type="submit" disabled={save.isPending || !head}>
          {editing === 'new' ? 'Add launcher' : 'Save'}
        </Button>
      </SheetFooter>
    </form>
  )
}

/** what a launcher's scripts printed on the head, polled while open */
export function LauncherLogSheet({ launcher, onClose }: { launcher: Launcher | null; onClose: () => void }) {
  const log = useLauncherLog(launcher?.id ?? null)
  const pre = useRef<HTMLPreElement>(null)
  // follow the tail unless the reader scrolled up
  useEffect(() => {
    const el = pre.current
    if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 80) el.scrollTop = el.scrollHeight
  }, [log.data])
  return (
    <Sheet open={launcher !== null} onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="w-full sm:max-w-[760px]">
        <SheetHeader>
          <SheetTitle>{launcher?.name} log</SheetTitle>
          <SheetDescription className="font-mono text-xs break-all">
            {launcher?.nodeIds[0]}: ~/.cache/sparkman/launch/{launcher?.id}.log
          </SheetDescription>
        </SheetHeader>
        <pre ref={pre} data-testid="launcher-log" className="mx-4 mb-4 min-h-0 flex-1 overflow-auto rounded-lg border bg-surface-2 p-3 font-mono text-xs break-all whitespace-pre-wrap">
          {log.isError ? (log.error instanceof Error ? log.error.message : 'Could not read the log') : log.data || (log.isLoading ? 'Loading…' : 'Nothing yet. The log starts when the launcher does.')}
        </pre>
      </SheetContent>
    </Sheet>
  )
}
