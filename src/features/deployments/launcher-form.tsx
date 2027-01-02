import { useState } from 'react'
import { useLibrary, useNodes, useSaveLauncher } from '@/api/hooks'
import type { Launcher, LauncherInput, LibraryEntry, ModelCap } from '@/api/types'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Textarea } from '@/components/ui/textarea'
import { makerOf, publicId } from '@/lib/model-names'
import { canEdit, gb, modelLabel } from './launcher-text'

/** a library entry by what people call it: the HF repo and short revision, or the folder */
const entryLabel = (e: Pick<LibraryEntry, 'kind' | 'repo' | 'revision' | 'path'>) => (e.kind === 'hf' && e.repo ? `${e.repo} @${(e.revision ?? '').slice(0, 8)}` : e.path)

const CAP_LABELS: [ModelCap, string][] = [
  ['tools', 'Call tools'],
  ['thinking', 'Think (reasoning)'],
  ['images', 'Read images'],
]

const EMPTY: LauncherInput = { name: '', title: '', build: '', version: '', maker: '', nodeIds: [], dir: '~/', startScript: 'start.sh', stopScript: 'stop.sh', port: 8888, sudo: false, caps: ['tools'], maxOutput: null, contextWindow: null, notes: '', project: '', model: null, engineKey: false }
const NO_MODEL = '__none__'

/** where the server puts an entry when the form leaves the folder empty (HF snapshots into the HF cache) */
function defaultModelDir(e: LibraryEntry): string {
  const m = /models--([^/]+?)--([^/]+)\/snapshots\/([^/]+)$/.exec(e.path)
  return m ? `~/.cache/huggingface/hub/models--${m[1]}--${m[2]}/snapshots/${m[3]}` : `~/models/library/${e.path}`
}

/** Add or edit a launcher. */
export function LauncherSheet({ editing, onClose }: { editing: Launcher | 'new' | null; onClose: () => void }) {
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
  const [form, setForm] = useState<LauncherInput>({ name: init.name, title: init.title ?? '', build: init.build ?? '', version: init.version ?? '', maker: init.maker ?? '', nodeIds: init.nodeIds, dir: init.dir, startScript: init.startScript, stopScript: init.stopScript, port: init.port, sudo: init.sudo, caps: init.caps ?? [], maxOutput: init.maxOutput, contextWindow: init.contextWindow ?? null, notes: init.notes, project: init.project ?? '', model: init.model ?? null, engineKey: init.engineKey === true })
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
        <SheetTitle className="pr-8">{editing === 'new' ? 'Add launcher' : `Edit ${editing.name}`}</SheetTitle>
        <SheetDescription>SparkMan runs the start script on the head over SSH, detached, and the model counts as serving once the port answers /v1/models.</SheetDescription>
      </SheetHeader>
      <div className="flex flex-col gap-5 px-4">
        {locked && <p className="text-sm text-muted-foreground">It’s running, so its nodes, folder, scripts, port, root setting, model and engine key setting are fixed until you stop it.</p>}
        <div className="flex flex-col gap-2">
          <Label htmlFor="ln-name">Name</Label>
          <Input id="ln-name" value={form.name} onChange={(e) => set({ name: e.target.value })} placeholder="GLM ring (TensorFold)" required />
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="ln-title">Title</Label>
          <Input id="ln-title" value={form.title ?? ''} maxLength={60} onChange={(e) => set({ title: e.target.value })} placeholder="GLM 5.3 Flash" />
          <p className="text-xs text-muted-foreground">
            {publicId(form.title ?? '') ? (
              <>
                The gateway lists it as <span className="font-mono break-all">{publicId(form.title ?? '')}</span>. Its exact model name goes on working.
              </>
            ) : (
              'For a model people use: what the pages and the gateway call it. Leave it empty for tests.'
            )}
          </p>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div className="flex flex-col gap-2">
            <Label htmlFor="ln-build">Build</Label>
            <Input id="ln-build" value={form.build ?? ''} maxLength={80} onChange={(e) => set({ build: e.target.value })} placeholder="EXL3, 4-bit" />
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="ln-version">Version</Label>
            <Input id="ln-version" value={form.version ?? ''} maxLength={60} onChange={(e) => set({ version: e.target.value })} placeholder="v1.7.2" />
          </div>
        </div>
        <p className="-mt-3 text-xs text-muted-foreground">Both stand small under the title.</p>
        <div className="flex flex-col gap-2">
          <Label htmlFor="ln-maker">Maker</Label>
          <Input id="ln-maker" value={form.maker ?? ''} maxLength={96} onChange={(e) => set({ maker: e.target.value.trim() })} placeholder={makerOf(form.model?.key.split('__')[0], form.title, form.name) ?? 'zai-org'} />
        </div>
        <p className="-mt-3 text-xs text-muted-foreground">The maker is a Hugging Face organization, for the logo; it is filled in by itself when SparkMan knows the model.</p>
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
              {form.model && !picked && <SelectItem value={form.model.key}>{modelLabel(form.model.key)} (not in the library)</SelectItem>}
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
          <Label htmlFor="ln-project">Project</Label>
          <Input id="ln-project" value={form.project ?? ''} maxLength={40} onChange={(e) => set({ project: e.target.value })} placeholder="optional" />
          <p className="text-xs text-muted-foreground">
            A full suite waits until a node’s GPU has been quiet for 15 minutes. Load from launchers and jobs of the same project doesn’t count.
          </p>
        </div>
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
