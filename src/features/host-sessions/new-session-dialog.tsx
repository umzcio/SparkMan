import { useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { EFFORTS, FALLBACK_MODELS, MIN_TOKEN_BUDGET, type CreateSessionBody, type Effort, type FallbackModel, type HostMode, type SessionOptions } from '@/host-sessions/protocol'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { ProfileField, useProfiles } from './profile-picker'
import { useProvider } from './providers'

/** The models served here, with the one to start with: what somebody picked, or else the one used last. */
function useLocalModels(open: boolean) {
  const { api, id, features } = useProvider()
  const { data: models } = useQuery({ queryKey: [id, 'models'], queryFn: api.models, enabled: open && features.localModels, retry: false })
  const { data: sessions } = useQuery({ queryKey: [id, 'sessions'], queryFn: api.listSessions, enabled: open && features.localModels, retry: false })
  const [picked, setModel] = useState<string | null>(null)
  const served = (m: string | null | undefined) => models?.some((x) => x.value === m)
  const model = served(picked) ? picked : (sessions?.find((s) => served(s.model))?.model ?? models?.[0]?.value ?? null)
  return { models, model, setModel }
}

const WHERE = { claude: 'sparkman.new-session-in', codex: 'sparkman.new-session-in.codex', omp: 'sparkman.new-session-in.omp' }

export function NewSessionDialog({
  open, onOpenChange, defaultCwd, windows = false, sandboxOff, sandboxNote, creating, onCreate,
}: {
  open: boolean
  onOpenChange: (o: boolean) => void
  defaultCwd: string
  /** Codex and omp: it can be open in tmux and here at the same time */
  windows?: boolean
  /** why commands can't run in a sandbox on the host */
  sandboxOff?: string
  /** they can, but somebody should look at this */
  sandboxNote?: string
  creating: boolean
  /** `tmux`: in a tmux session of its own, by that name if it has one */
  onCreate: (body: CreateSessionBody, tmux?: { name?: string }) => void
}) {
  const [cwd, setCwd] = useState(defaultCwd)
  const provider = useProvider()
  const [mode, setMode] = useState<HostMode>(provider.defaultMode)
  const profiles = useProfiles()
  const [picked, setPicked] = useState<string | null>(null)
  const profile = picked ?? profiles[0]?.name
  const { models, model, setModel } = useLocalModels(open)
  const [effort, setEffort] = useState<Effort | 'auto'>('auto')
  const [budget, setBudget] = useState('')
  const [tokens, setTokens] = useState('')
  const [fallback, setFallback] = useState<FallbackModel | 'none'>('none')
  const [sandbox, setSandbox] = useState(false)
  const [dirs, setDirs] = useState('')
  const inTmux = provider.features.terminals || windows
  const [picksTmux, setTmux] = useState(() => localStorage.getItem(WHERE[provider.id]) === 'tmux')
  const tmux = inTmux && picksTmux
  const [name, setName] = useState('')
  const folder = cwd.trim().split('/').filter(Boolean).at(-1) ?? ''
  useEffect(() => {
    if (!open) return
    setCwd(defaultCwd)
    setName('')
  }, [open, defaultCwd])

  const efforts = provider.features.localModels ? (models?.find((m) => m.value === model)?.supportedEffortLevels ?? []) : EFFORTS

  const options = (): SessionOptions | undefined => {
    const o: SessionOptions = {}
    if (effort !== 'auto' && efforts.includes(effort)) o.effort = effort
    const b = Number(budget)
    if (!tmux && budget.trim() && b > 0) o.maxBudgetUsd = b
    if (!tmux && tokens.trim() && Number(tokens) > 0) o.tokenBudget = Math.round(Number(tokens) * 1000)
    if (fallback !== 'none') o.fallbackModel = fallback
    if (!tmux && sandbox) o.sandbox = true
    const extra = dirs.split('\n').map((d) => d.trim()).filter(Boolean)
    if (extra.length) o.additionalDirectories = extra
    return Object.keys(o).length ? o : undefined
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* don't hand focus back to the trigger: the chat composer takes it */}
      <DialogContent className="max-h-[calc(100dvh-1.5rem)] overflow-y-auto" onCloseAutoFocus={(e) => e.preventDefault()}>
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault()
            const body = { cwd: cwd.trim() || undefined, mode, options: options(), ...(profile ? { profile } : {}), ...(model ? { model } : {}) }
            if (tmux) onCreate(body, name.trim() ? { name: name.trim() } : {})
            else onCreate(body)
          }}
        >
          <DialogHeader>
            <DialogTitle>New {provider.program} session</DialogTitle>
            <DialogDescription>
              {provider.id === 'codex'
                ? 'Runs on this SparkMan host with its Codex login, config.toml and AGENTS.md files.'
                : provider.id === 'omp'
                ? 'Runs on this SparkMan host with one of your own models, and the project’s AGENTS.md files.'
                : profiles.length > 1
                  ? 'Runs on this SparkMan host with the login you pick, its settings and CLAUDE.md files.'
                  : 'Runs on this SparkMan host with its Claude Code login, settings and CLAUDE.md files.'}
            </DialogDescription>
          </DialogHeader>
          {profiles.length > 1 && profile && (
            <div className="flex flex-col gap-2">
              <Label htmlFor="session-profile">Profile</Label>
              <ProfileField id="session-profile" profiles={profiles} value={profile} onChange={setPicked} />
            </div>
          )}
          {provider.features.localModels && (
            <div className="flex flex-col gap-2">
              <Label htmlFor="session-model">Model</Label>
              <Select value={model ?? ''} onValueChange={setModel} disabled={!models?.length}>
                <SelectTrigger id="session-model" className="w-full">
                  <SelectValue placeholder={models ? 'No model is being served right now' : 'Looking up the models…'}>
                    <span className="truncate">{models?.find((m) => m.value === model)?.displayName}</span>
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {models?.map((m) => (
                    <SelectItem key={m.value} value={m.value}>
                      <span className="flex flex-col">
                        <span>{m.displayName}</span>
                        <span className="text-xs text-muted-foreground">{m.description}</span>
                      </span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          <div className="flex flex-col gap-2">
            <Label htmlFor="session-cwd">Working directory</Label>
            <Input id="session-cwd" value={cwd} onChange={(e) => setCwd(e.target.value)} className="font-mono" spellCheck={false} />
          </div>
          {inTmux && (
            <div className="flex flex-col gap-2">
              <Label id="session-where">Runs in</Label>
              <ToggleGroup
                type="single"
                variant="outline"
                value={tmux ? 'tmux' : 'here'}
                onValueChange={(v) => {
                  if (!v) return
                  setTmux(v === 'tmux')
                  localStorage.setItem(WHERE[provider.id], v)
                }}
                aria-labelledby="session-where"
                className="w-full"
              >
                <ToggleGroupItem value="here" className="flex-1 data-[state=on]:border-brand data-[state=on]:bg-brand/15 data-[state=on]:text-brand">SparkMan</ToggleGroupItem>
                <ToggleGroupItem value="tmux" className="flex-1 data-[state=on]:border-brand data-[state=on]:bg-brand/15 data-[state=on]:text-brand">tmux</ToggleGroupItem>
              </ToggleGroup>
              {tmux && <Input value={name} onChange={(e) => setName(e.target.value)} placeholder={folder || 'Name'} aria-label="Name of the tmux session" maxLength={40} spellCheck={false} />}
              <p className="text-xs text-muted-foreground">
                {tmux ? 'You can use it here and in a terminal on the host at the same time. It goes on when SparkMan restarts.' : provider.id === 'codex' ? 'You can open it in tmux later. It goes on when SparkMan restarts.' : `You can ${windows ? 'open' : 'move'} it ${windows ? 'in' : 'to'} tmux later. A restart of SparkMan ends what it is doing.`}
              </p>
            </div>
          )}
          <div className="flex flex-col gap-2">
            <Label htmlFor="session-mode">Permission mode</Label>
            <Select value={mode} onValueChange={(v) => setMode(v as HostMode)}>
              <SelectTrigger id="session-mode" className="w-full">
                <SelectValue>{provider.modes.find((m) => m.value === mode)?.label}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {provider.modes.filter((m) => m.value !== provider.optInMode).map((m) => (
                  <SelectItem key={m.value} value={m.value}>
                    {m.label} — <span className="text-muted-foreground">{m.hint}</span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {(!provider.features.localModels || efforts.length > 0) && <details className="group rounded-md border px-3 py-2 text-sm">
            <summary className="cursor-pointer text-muted-foreground select-none group-open:mb-3">
              Advanced — {tmux && provider.features.fallbackModel ? 'effort, fallback model, directories' : provider.features.budget ? 'effort, limits, fallback model, sandbox' : 'reasoning effort'}
            </summary>
            <div className="flex flex-col gap-3">
              <div className="grid grid-cols-2 gap-3">
                <div className="flex flex-col gap-2">
                  <Label htmlFor="session-effort">Effort</Label>
                  <Select value={effort} onValueChange={(v) => setEffort(v as Effort | 'auto')}>
                    <SelectTrigger id="session-effort" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="auto">Model default</SelectItem>
                      {efforts.map((e) => (
                        <SelectItem key={e} value={e}>
                          {e}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                {provider.features.budget && !tmux && (
                  <div className="flex flex-col gap-2">
                    <Label htmlFor="session-budget">Stop at (USD)</Label>
                    <Input id="session-budget" type="number" min="0" step="0.5" inputMode="decimal" placeholder="no limit" value={budget} onChange={(e) => setBudget(e.target.value)} />
                  </div>
                )}
                {provider.features.tokenBudget && !tmux && (
                  <div className="flex flex-col gap-2">
                    <Label htmlFor="session-tokens">Token budget (thousands)</Label>
                    <Input id="session-tokens" type="number" min={MIN_TOKEN_BUDGET / 1000} step="any" inputMode="decimal" placeholder="no limit" value={tokens} onChange={(e) => setTokens(e.target.value)} />
                  </div>
                )}
                {provider.features.fallbackModel && (
                  <div className="flex flex-col gap-2">
                    <Label htmlFor="session-fallback">If the model is overloaded</Label>
                    <Select value={fallback} onValueChange={(v) => setFallback(v as FallbackModel | 'none')}>
                      <SelectTrigger id="session-fallback" className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="none">Wait for it</SelectItem>
                        {FALLBACK_MODELS.map((m) => (
                          <SelectItem key={m} value={m}>
                            Use {m[0].toUpperCase() + m.slice(1)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                )}
              </div>
              {provider.features.tokenBudget && !tmux && tokens.trim() !== '' && <p className="text-xs text-muted-foreground">A hint, not a limit: Claude sees how many tokens are left for this session and tries to get by with them. What it loads at the start counts too.</p>}
              {provider.features.sandbox && !tmux && (
                <div className="flex items-start justify-between gap-3">
                  <Label htmlFor="session-sandbox" className="flex flex-col items-start gap-0.5">
                    Run commands in a sandbox
                    <span className="text-xs font-normal text-muted-foreground">
                      {sandboxOff ? `Not available: ${sandboxOff}` : 'They only change files in the working directory, and ask before they go to a new website. SSH and Docker mostly won’t work.'}
                    </span>
                    {!sandboxOff && sandboxNote && <span className="text-xs font-normal text-level-warn wrap-anywhere">{sandboxNote}</span>}
                  </Label>
                  <Switch id="session-sandbox" checked={sandbox} onCheckedChange={setSandbox} disabled={!!sandboxOff} />
                </div>
              )}
              {provider.features.additionalDirectories && (
                <div className="flex flex-col gap-2">
                  <Label htmlFor="session-dirs">Additional directories</Label>
                  <Textarea id="session-dirs" rows={2} placeholder="/srv/models (one per line)" value={dirs} onChange={(e) => setDirs(e.target.value)} className="font-mono text-xs" spellCheck={false} />
                </div>
              )}
            </div>
          </details>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={creating || (provider.features.localModels && !model)}>
              {creating && tmux ? 'Starting…' : 'Start session'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
