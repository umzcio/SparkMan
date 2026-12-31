import { useIsFetching, useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronDown, Columns2, CornerDownLeft, Folder, Plus, ShieldCheck, X } from 'lucide-react'
import { useDeferredValue, useId, useRef, useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { folderName, hostOf, type AgentId, type Row } from '@/host-sessions/arrange'
import { changeDraft, draftOf, putBack, type Draft } from '@/host-sessions/drafts'
import { limitsOf } from '@/host-sessions/limits'
import { FALLBACK_MODELS, MIN_TOKEN_BUDGET, type ClaudeProfile, type Effort, type FallbackModel, type HostMode, type ModelOption, type SessionOptions, type SessionSummary, type TerminalSession } from '@/host-sessions/protocol'
import { idOn } from '@/host-sessions/on-host'
import { hostsApi, messageOf } from '@/host-sessions/session-api'
import { isShell, toSend } from '@/host-sessions/shell'
import { TOUCH, useCoarsePointer } from '@/lib/use-coarse-pointer'
import { cn } from '@/lib/utils'
import { AttachmentList, ShellHint } from './composer'
import { MachineTag, type Machine } from './hosts'
import type { MessageBox } from './message-box'
import { ModePicker } from './mode-picker'
import { levelOf } from './model-picker'
import { fullestOf, LimitText, plansQuery } from './plan-usage'
import { profilePlan, useProfilesOf } from './profile-picker'
import { Prompts } from './prompts'
import { providerOn, ProviderProvider } from './providers'
import { currentModel, ModelMenu } from './session-controls'
import type { Agent } from './use-agent'
import { useAttachments } from './use-attachments'
import { useDraft } from './use-draft'

/** what is written here and not sent yet is kept like that of a conversation */
const DRAFT = 'new-session'
const WHERE = 'sparkman.new-session-in'
const RECENT = 40
/** so many can have the same task */
const AT_ONCE = 4
const KEYS = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl'

/** What somebody picked for an agent; the rest is as it usually is. */
interface Picked {
  mode?: HostMode
  model?: string
  effort?: Effort
}

interface Place {
  /** the machine; empty for this one */
  on: string
  cwd: string
  /** the agent used there last */
  last?: AgentId
  /** those with a session that is open there */
  open: AgentId[]
}

const isOpen = (r: Row) => r.state !== 'recent' || r.where === 'terminal'
const named = (names: string[]) => (names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0])

const keyOf = (p: { on: string; cwd: string }) => `${p.on}:${p.cwd}`

/** The folders somebody worked in, the latest first; `usual` ones are there in any case. */
function placesOf(rows: Row[], usual: { on: string; cwd: string }[]): Place[] {
  const places = new Map<string, Place>()
  for (const r of rows.filter((x) => !x.hidden || isOpen(x)).sort((a, b) => b.at - a.at)) {
    const at = { on: hostOf(r), cwd: r.cwd }
    const p: Place = places.get(keyOf(at)) ?? { ...at, last: r.agent, open: [] }
    if (isOpen(r) && !p.open.includes(r.agent)) p.open.push(r.agent)
    places.set(keyOf(at), p)
  }
  const all = [...places.values()].slice(0, RECENT)
  return [...all, ...usual.filter((u) => !places.has(keyOf(u))).map((u) => ({ ...u, open: [] }))]
}

const LIKE = 'folders'

/** The folders on one machine that a path can go on with, without those that are in the list anyway. */
function Like({ on, typed, not, children }: { on: Machine; typed: string; not: Place[]; children: (cwd: string) => ReactNode }) {
  const like = useQuery({ queryKey: [LIKE, on.id, typed], queryFn: () => hostsApi.folders(on.id || undefined).like(typed), retry: false, staleTime: 10_000, placeholderData: (before: string[] | undefined) => before })
  const others = (like.data ?? []).filter((f) => !not.some((p) => p.on === on.id && p.cwd === f))
  return others.length > 0 && <CommandGroup heading={`On ${on.name}`}>{others.map(children)}</CommandGroup>
}

/** Where it runs: a folder of an earlier session, or any other by its path, on any machine. */
function Folders({ places, at, agents, machines, onPick }: { places: Place[]; at: string; agents: Agent[]; machines: Machine[]; onPick: (on: string, cwd: string) => void }) {
  const [find, setFind] = useState('')
  const typed = useDeferredValue(find.trim())
  const isPath = /^[/~]/.test(typed)
  const looking = useIsFetching({ queryKey: [LIKE] }) > 0
  const words = typed.toLowerCase().split(/\s+/)
  const machineOf = (on: string) => machines.find((m) => m.id === on)
  const several = machines.length > 1
  const hits = places.filter((p) => (isPath ? p.cwd.startsWith(typed) : words.every((w) => `${p.cwd} ${several ? (machineOf(p.on)?.name ?? '') : ''}`.toLowerCase().includes(w))))
  const item = (on: string, cwd: string, open: AgentId[] = [], tagged = several) => {
    const key = keyOf({ on, cwd })
    const machine = machineOf(on)
    return (
      <CommandItem key={key} value={key} disabled={machine?.state === 'offline'} data-checked={key === at} onSelect={() => onPick(on, cwd)} className="gap-2.5 py-1.5 pr-1.5 max-md:min-h-12 [&>svg:last-child]:hidden data-[checked=true]:bg-brand/12" title={cwd} data-testid="folder">
        <Folder className={cn('text-muted-foreground', key === at && 'text-brand')} />
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-center gap-2">
            <span className="min-w-0 flex-1 truncate">{folderName(cwd)}</span>
            {tagged && machine && <MachineTag machine={machine} />}
          </span>
          <span className="flex min-w-0 items-center gap-2">
            <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-muted-foreground">{cwd}</span>
            <span className="flex shrink-0 gap-1">
              {agents.flatMap(({ provider: { id, scope, host, name, Mark } }) => ((host?.id ?? '') === on && open.includes(id) ? [<Mark key={scope} className="size-3.5" label={`${name} is open there`} />] : []))}
            </span>
          </span>
        </span>
      </CommandItem>
    )
  }
  return (
    <Command shouldFilter={false} defaultValue={at} label="Folder" className="min-h-0 flex-1 bg-transparent p-0">
      <CommandInput value={find} onValueChange={setFind} placeholder={several ? 'Folder, host or path…' : 'Folder or path…'} className="max-md:text-base" autoCapitalize="off" autoCorrect="off" spellCheck={false} />
      <CommandList label="Folders" className="mt-1 max-h-none min-h-0 flex-1 pb-3">
        <CommandEmpty className="px-3 py-5 text-muted-foreground">{isPath && looking ? 'Looking…' : isPath ? `No such folder on ${several ? 'any host' : 'this host'}.` : 'Not used yet. Type its path, as in /srv/website.'}</CommandEmpty>
        {hits.length > 0 && <CommandGroup heading={isPath ? undefined : 'Recent folders'}>{hits.map((p) => item(p.on, p.cwd, p.open))}</CommandGroup>}
        {isPath && machines.filter((m) => m.state !== 'offline').map((m) => <Like key={m.id} on={m} typed={typed} not={hits}>{(f) => item(m.id, f, [], false)}</Like>)}
      </CommandList>
    </Command>
  )
}

const showAll = (el: HTMLElement | null) => el?.scrollIntoView({ block: 'nearest' })

/** One line of settings. */
function Setting({ name, id, children }: { name: string; id?: string; children: ReactNode }) {
  return (
    <div className="flex items-start gap-3">
      <span id={id} className="w-16 shrink-0 pt-1.5 text-[13px] text-muted-foreground sm:w-20">
        {name}
      </span>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1.5">{children}</div>
    </div>
  )
}
const Hint = ({ children, warn = false }: { children: ReactNode; warn?: boolean }) => <span className={cn('text-xs wrap-anywhere', warn ? 'text-level-warn' : 'text-muted-foreground')}>{children}</span>

const pill = 'inline-flex h-8 items-center gap-2 rounded-lg border px-2.5 text-[13px] text-muted-foreground tabular-nums'

/** The login it runs with, and how much of its plan is used. */
function Logins({ agent, profiles, profile, model, onPick }: { agent: Agent; profiles: ClaudeProfile[]; profile?: string; model: string | null; onPick: (name: string) => void }) {
  const id = useId()
  const { data: plans = [] } = useQuery(plansQuery(agent.provider))
  if (agent.provider.features.profiles && profiles.length > 1) {
    return (
      <Setting name="Login" id={id}>
        <div role="radiogroup" aria-labelledby={id} className="flex flex-wrap gap-1.5">
          {profiles.map((p) => {
            const limit = fullestOf(plans.find((x) => x.profile === p.name))
            const on = p.name === profile
            return (
              <button
                key={p.name}
                type="button"
                role="radio"
                aria-checked={on}
                aria-label={p.name}
                title={[profilePlan(p), p.email].filter(Boolean).join('\n')}
                onClick={() => onPick(p.name)}
                className={cn(pill, 'transition-colors duration-150 outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring', on && 'border-brand/60 bg-brand/12 hover:bg-brand/12')}
              >
                <span className="font-medium text-foreground">{p.name}</span>
                {limit && <LimitText limit={limit} className="max-sm:hidden" />}
              </button>
            )
          })}
        </div>
      </Setting>
    )
  }
  const limit = fullestOf(agent.provider.features.limitsByModel ? limitsOf(plans, model) : plans[0])
  if (!limit) return null
  return (
    <Setting name="Plan">
      <span className="inline-flex h-8 items-center gap-2 text-[13px] text-muted-foreground tabular-nums">
        <LimitText limit={limit} />
      </span>
    </Setting>
  )
}

interface Props {
  agents: Agent[]
  rows: Row[]
  /** this one first */
  machines: Machine[]
  /** the session somebody is in right now */
  near?: Row
  /** the only agent in the list, when somebody has it that way */
  only?: AgentId
  onStarted: (ids: string[]) => void
}

function Maker({ agents: everywhere, rows, machines, near, only, onStarted }: Props) {
  const qc = useQueryClient()
  const touch = useCoarsePointer()
  const reached = machines.filter((m) => m.state !== 'offline')
  /** where it runs when nobody chose a folder, on each machine */
  const usual = machines.flatMap(({ id }) => {
    const cwd = everywhere.find((a) => (a.provider.host?.id ?? '') === id && a.health)?.health?.defaultCwd
    return cwd ? [{ on: id, cwd }] : []
  })
  const all = placesOf(rows, usual)
  // as they were when the window opened: the list doesn't move under the pointer
  const [asked] = useState(() => all.map(keyOf))
  const at = (on: string) => asked.flatMap((key) => (key.startsWith(`${on}:`) ? [key.slice(on.length + 1)] : []))
  const there = useQueries({
    queries: reached.map(({ id }) => ({ queryKey: ['folders-there', id, at(id)], queryFn: () => hostsApi.folders(id || undefined).there(at(id)), retry: false, staleTime: 60_000 })),
    combine: (lists) => new Map(lists.flatMap((l, i) => (l.data ? [[reached[i].id, l.data] as const] : []))),
  })
  const places = asked.flatMap((key) => all.find((p) => keyOf(p) === key) ?? []).filter((p) => there.get(p.on)?.includes(p.cwd) ?? true)
  const [pickedPlace, setPlace] = useState<{ on: string; cwd: string } | null>(null)
  const open = places.filter((p) => reached.some((m) => m.id === p.on))
  const { on: where, cwd } = pickedPlace ?? open.find((p) => near && p.on === hostOf(near) && p.cwd === near.cwd) ?? open.at(0) ?? { on: reached.at(0)?.id ?? '', cwd: '/' }
  const machine = machines.find((m) => m.id === where)
  const agents = everywhere.filter((a) => (a.provider.host?.id ?? '') === where)
  const here = agents.filter((a) => a.health)
  const folder = folderName(cwd)

  const [pickedAgents, setPickedAgents] = useState<AgentId[] | null>(null)
  const [several, setSeveral] = useState(false)
  const last = only ?? places.find((p) => p.on === where && p.cwd === cwd)?.last
  const chosen = pickedAgents ? here.filter((a) => pickedAgents.includes(a.provider.id)) : here.filter((a) => a.provider.id === last).concat(here).slice(0, 1)
  const many = chosen.length > 1
  const [first] = chosen
  /** one that isn't on this host, and somebody asked for */
  const [lacks, setLacks] = useState<Agent | null>(null)

  const profiles = useProfilesOf(providerOn(machine?.id ? machine : undefined, 'claude'))
  const [pickedProfile, setProfile] = useState<string | null>(null)
  const profileOf = (a: Agent) => (a.provider.features.profiles ? ((profiles.find((p) => p.name === pickedProfile) ?? profiles.at(0))?.name) : undefined)

  const [picked, setPicked] = useState<Partial<Record<AgentId, Picked>>>({})
  const pick = (id: AgentId, what: Picked) => setPicked((now) => ({ ...now, [id]: { ...now[id], ...what } }))
  const lists = useQueries({
    queries: chosen.map((a) => {
      const profile = profileOf(a)
      return { queryKey: [a.provider.scope, 'models', ...(profile ? [profile] : [])], queryFn: () => a.provider.api.models(profile), retry: false, staleTime: 60_000 }
    }),
  })
  /** What each one starts with. */
  const setups = chosen.map((agent, i) => {
    const { provider } = agent
    const its = picked[provider.id] ?? {}
    const { data: models, error } = lists[i]
    const has = (m: string | null | undefined) => models?.find((x) => x.value === m)
    // an agent without a usual one goes on with the one used last
    const current: ModelOption | undefined = has(its.model) ?? (provider.features.picksModel ? (agent.sessions?.map((s) => has(s.model)).find(Boolean) ?? models?.find((m) => m.usual) ?? models?.[0]) : (models?.find((m) => m.usual) ?? currentModel(models ?? [], null)))
    const effort = its.effort && current?.supportedEffortLevels?.includes(its.effort) ? its.effort : undefined
    return { agent, provider, models, problem: error?.message, current, effort, mode: many ? provider.asksMode : (its.mode ?? provider.defaultMode), /** what is said about it to the host */ model: provider.features.picksModel || has(its.model) ? current?.value : undefined }
  })
  type Setup = (typeof setups)[number]
  const lost = setups.find((s) => s.provider.features.picksModel && s.models && !s.current) ?? setups.find((s) => s.provider.features.picksModel && s.problem)

  const [picksTmux, setTmux] = useState(() => localStorage.getItem(WHERE) === 'tmux')
  const canTmux = (a: Agent) => a.provider.features.movesToTmux || a.health?.windows === true
  const tmux = picksTmux && chosen.some(canTmux)
  const [name, setName] = useState('')

  const [more, setMore] = useState(false)
  const [budget, setBudget] = useState('')
  const [tokens, setTokens] = useState('')
  const [fallback, setFallback] = useState<FallbackModel | 'none'>('none')
  const [sandbox, setSandbox] = useState(false)
  const [dirs, setDirs] = useState('')
  const optionsOf = ({ agent, provider: { features }, effort }: Setup): SessionOptions | undefined => {
    const o: SessionOptions = effort ? { effort } : {}
    // they aren't on screen otherwise
    if (more && !many) {
      const extra = dirs.split('\n').map((d) => d.trim()).filter(Boolean)
      if (features.fallbackModel && fallback !== 'none') o.fallbackModel = fallback
      if (features.additionalDirectories && extra.length > 0) o.additionalDirectories = extra
      if (!(tmux && canTmux(agent))) {
        if (features.budget && Number(budget) > 0) o.maxBudgetUsd = Number(budget)
        if (features.tokenBudget && Number(tokens) > 0) o.tokenBudget = Math.round(Number(tokens) * 1000)
        if (features.sandbox && sandbox) o.sandbox = true
      }
    }
    return Object.keys(o).length > 0 ? o : undefined
  }

  const { text } = useDraft(DRAFT)
  const attachments = useAttachments(DRAFT)
  const box = useRef<HTMLTextAreaElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const [messageBox] = useState<MessageBox>(() => {
    const write = (next: string, caret: number) => {
      changeDraft(DRAFT, () => ({ text: next }))
      requestAnimationFrame(() => {
        box.current?.focus()
        box.current?.setSelectionRange(caret, caret)
      })
    }
    const now = () => draftOf(DRAFT).text
    return {
      text: now,
      insert: (added) => {
        const { selectionStart: from, selectionEnd: to } = box.current ?? { selectionStart: now().length, selectionEnd: now().length }
        const before = now().slice(0, from)
        const start = before && !/\s$/.test(before) ? `${before} ${added}` : before + added
        write(start + now().slice(to), start.length)
      },
      quote: (said) => write(`${now()}${said}`, now().length + said.length),
      putBack: () => false,
    }
  })

  /** one session can begin with a command; several would all run it */
  const command = !many && attachments.items.length === 0 && isShell(text)

  const startOne = async (setup: Setup, message: Draft): Promise<string> => {
    const { agent, provider, model, mode } = setup
    const { api, id, scope, features } = provider
    const profile = profileOf(agent)
    const body = { cwd, mode, options: optionsOf(setup), ...(profile ? { profile } : {}), ...(model ? { model } : {}) }
    const its = name.trim() || (many ? `${folder}-${id}` : '')
    const called = many || its ? { name: many && name.trim() ? `${its}-${id}`.slice(-40) : its.slice(0, 40) } : {}
    const images = message.items.flatMap((a) => (a.kind === 'image' ? [a.image] : []))
    const files = message.items.flatMap((a) => (a.kind === 'file' ? [a.file] : []))
    const said = toSend(message.text, message.items.length > 0, !many)
    const says = said !== '' || message.items.length > 0
    const inTmux = tmux && canTmux(agent)
    if (inTmux && features.movesToTmux) {
      // it takes a moment to be up: the host has the message until then
      const s = await api.startInTmux({ ...body, ...called, ...(says ? { first: messageOf(said, images, files) } : {}) })
      qc.setQueryData([scope, 'terminals'], (now: TerminalSession[] | undefined) => [...(now ?? []).filter((t) => t.id !== s.id), s])
      return idOn(where || undefined, s.id)
    }
    const s = await api.createSession({ ...body, ...(inTmux ? { tmux: called } : {}) })
    qc.setQueryData([scope, 'sessions'], (now: SessionSummary[] | undefined) => [s, ...(now ?? []).filter((x) => x.id !== s.id)])
    if (says) {
      api
        .sendMessage(s.id, said, images, files)
        .catch((e: Error) => {
          toast.error(e.message)
          putBack(s.id, message)
        })
        .finally(() => void qc.invalidateQueries({ queryKey: [scope, 'sessions'] }))
    }
    return idOn(where || undefined, s.id)
  }
  const start = useMutation({
    mutationFn: async () => {
      const message = draftOf(DRAFT)
      const done = await Promise.allSettled(setups.map((s) => startOne(s, message)))
      done.forEach((d, i) => d.status === 'rejected' && toast.error(`${setups[i].provider.name} couldn’t start: ${(d.reason as Error).message}`))
      const ids = done.flatMap((d) => (d.status === 'fulfilled' ? [d.value] : []))
      if (ids.length === 0) return
      changeDraft(DRAFT, () => ({ text: '', items: [] }))
      onStarted(ids)
    },
  })
  const ready = chosen.length > 0 && !lost && setups.every((s) => !s.provider.features.picksModel || s.model) && !start.isPending
  const go = () => ready && start.mutate()

  const onAgent = (a: Agent) => {
    const { id } = a.provider
    if (!a.health) return setLacks(a)
    setLacks(null)
    const now = chosen.map((c) => c.provider.id)
    if (!several) return setPickedAgents([id])
    if (now.includes(id)) return setPickedAgents(now.length > 1 ? now.filter((x) => x !== id) : now)
    if (now.length < AT_ONCE) setPickedAgents([...now, id])
  }
  const [folded, setFolded] = useState(true)
  const onPlace = (to: string, folder: string) => {
    setPlace({ on: to, cwd: folder })
    setLacks(null)
    setFolded(true)
    if (!touch) requestAnimationFrame(() => box.current?.focus())
  }

  const whereId = useId()
  const busy = rows.filter((r) => hostOf(r) === where && r.cwd === cwd && isOpen(r)).sort((a, b) => b.at - a.at)
  const features = first?.provider.features
  const hasMore = !many && features !== undefined && (features.budget || features.sandbox || features.additionalDirectories)
  const here1 = tmux && first && canTmux(first)
  const { sandboxOff, sandboxNote } = first?.health ?? {}
  const hostTag = machine && <MachineTag machine={machine} />

  return (
    <div
      className="grid h-full min-h-0 grid-rows-[auto_minmax(0,1fr)] md:grid-cols-[17.5rem_minmax(0,1fr)] md:grid-rows-[minmax(0,1fr)]"
      onKeyDown={(e) => {
        if (e.key !== 'Enter' || !(e.metaKey || e.ctrlKey) || e.nativeEvent.isComposing) return
        e.preventDefault()
        e.stopPropagation()
        go()
      }}
    >
      <aside className="flex min-h-0 flex-col border-border bg-card/60 max-md:border-b md:border-r" aria-label="Where it runs">
        <button type="button" className="flex h-14 items-center gap-2.5 pr-14 pl-4 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring md:hidden" aria-expanded={!folded} onClick={() => setFolded(!folded)} data-testid="folder-toggle">
          <Folder className="size-4 shrink-0 text-brand" />
          <span className="min-w-0 truncate text-sm">
            <span className="font-medium">{folder}</span> <span className="font-mono text-xs text-muted-foreground">{cwd}</span>
          </span>
          {machines.length > 1 && hostTag}
          <ChevronDown className={cn('size-4 shrink-0 text-muted-foreground transition-transform duration-150', !folded && 'rotate-180')} />
        </button>
        <div className={cn('flex min-h-0 flex-col px-1.5 max-md:h-[46dvh] md:flex-1 md:pt-2', folded && 'max-md:hidden')}>
          <Folders places={places} at={keyOf({ on: where, cwd })} agents={everywhere} machines={machines} onPick={onPlace} />
        </div>
      </aside>
      <section className="flex min-h-0 min-w-0 flex-col overflow-y-auto" {...attachments.drop}>
        <div className="flex flex-1 flex-col gap-4 px-4 pb-3 md:px-5">
          {/* it stays when the rest scrolls: the button that closes the window is beside it */}
          <div className="sticky top-0 z-10 -mx-4 -mb-2 flex shrink-0 items-center gap-2.5 bg-popover px-4 pt-4 pb-2 md:-mx-5 md:min-h-13 md:px-5 md:pr-14">
            <DialogTitle className="min-w-0 text-lg leading-tight font-semibold tracking-tight text-balance">
              What should {first ? named(chosen.map((a) => a.provider.name)) : 'it'} do in {folder}?
            </DialogTitle>
            <span className="max-md:hidden">{hostTag}</span>
          </div>
          <DialogDescription className="sr-only">Pick a folder and an agent, and describe the task.</DialogDescription>
          <div role="group" aria-label="Agent" className="grid shrink-0 grid-cols-3 gap-1 sm:grid-cols-6 sm:gap-1.5">
            {agents.map((a) => {
              const { id, name: called, Mark } = a.provider
              const on = chosen.includes(a)
              return (
                <button
                  key={id}
                  type="button"
                  aria-pressed={on}
                  aria-disabled={!a.health}
                  title={a.health ? undefined : `${called} isn’t available on ${where === '' ? 'this host' : machine?.name}`}
                  onClick={() => onAgent(a)}
                  className={cn(
                    'grid justify-items-center gap-1.5 rounded-xl bg-foreground/[0.03] px-0.5 pt-3 pb-2 text-[11px] text-muted-foreground sm:px-1 sm:text-xs ring-1 ring-transparent transition-[background-color,color,box-shadow,scale] duration-150 outline-none ring-inset hover:bg-foreground/[0.06] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring active:scale-[0.98]',
                    on && 'bg-brand/12 text-foreground ring-brand/60 hover:bg-brand/12',
                    !a.health && 'bg-transparent opacity-45 grayscale',
                  )}
                >
                  <Mark className="size-6" label={null} />
                  <span className="max-w-full truncate">{called}</span>
                </button>
              )
            })}
          </div>
          {lacks && (
            <p className="enter-fade -mt-1 text-xs text-muted-foreground" role="status">
              {lacks.missing ?? 'Not there'}. {lacks.provider.setupHint}
            </p>
          )}

          <div className={cn('flex shrink-0 grow flex-col rounded-2xl border border-foreground/10 bg-surface-2 transition-colors duration-150 focus-within:border-foreground/25 md:max-h-80 dark:bg-foreground/[0.06]', more && hasMore ? 'min-h-40 basis-40 md:min-h-24 md:basis-24' : 'min-h-40 basis-40', attachments.dragging && 'border-dashed border-brand/70')}>
            <input
              ref={fileInput}
              type="file"
              multiple
              hidden
              onChange={(e) => {
                attachments.add(e.target.files ?? [])
                e.target.value = ''
              }}
            />
            <AttachmentList attachments={attachments} />
            <textarea
              ref={box}
              value={text}
              onChange={(e) => changeDraft(DRAFT, () => ({ text: e.target.value }))}
              onPaste={(e) => {
                // text copied from an office program also comes with a picture of itself
                if (e.clipboardData.files.length === 0 || e.clipboardData.types.includes('text/plain')) return
                e.preventDefault()
                attachments.add(e.clipboardData.files)
              }}
              autoFocus={!touch}
              placeholder="Describe the task, or leave it empty and start with a blank session"
              aria-label="First message"
              className={cn('block min-h-0 w-full flex-1 resize-none bg-transparent px-4 pt-3 pb-1 text-base outline-none placeholder:text-muted-foreground md:text-[15px]', command && 'font-mono md:text-sm')}
            />
            <div className="flex items-center gap-0.5 px-2 pb-2">
              <Button type="button" variant="ghost" size="icon" className="rounded-lg" onClick={() => fileInput.current?.click()} aria-label="Attach files" title="Attach files">
                <Plus className="size-5" />
              </Button>
              <Prompts box={messageBox} inDialog />
              {command && first && <ShellHint name={first.provider.name} host={first.provider.host} />}
              {many ? (
                <span className="ml-auto flex items-center gap-1.5 px-2 text-[13px] text-muted-foreground" title={setups.map((s) => `${s.provider.name}: ${s.provider.modes.find((m) => m.value === s.mode)?.label}`).join('\n')}>
                  <ShieldCheck className="size-4" />
                  Ask first
                </span>
              ) : (
                setups.map((s) => (
                  <span key={s.provider.id} className="ml-auto flex min-w-0 items-center">
                    <ProviderProvider value={s.provider}>
                      <ModePicker mode={s.mode} allowBypass={false} onChange={(mode) => pick(s.provider.id, { mode })} />
                    </ProviderProvider>
                    <SetupModel setup={s} onPick={(what) => pick(s.provider.id, what)} />
                  </span>
                ))
              )}
            </div>
          </div>

          <div className="flex shrink-0 flex-col gap-2.5">
            {many ? (
              <Setting name="Each uses">
                {setups.map((s) => (
                  <span key={s.provider.id} className="inline-flex min-w-0 items-center rounded-lg border pl-2.5">
                    <s.provider.Mark className="size-3.5" />
                    <SetupModel setup={s} onPick={(what) => pick(s.provider.id, what)} />
                  </span>
                ))}
              </Setting>
            ) : (
              first && <Logins agent={first} profiles={profiles} profile={profileOf(first)} model={setups[0].current?.value ?? null} onPick={setProfile} />
            )}
            {chosen.some(canTmux) && (
              <Setting name="Runs in" id={whereId}>
                <ToggleGroup
                  type="single"
                  variant="outline"
                  size="sm"
                  value={tmux ? 'tmux' : 'here'}
                  onValueChange={(v) => {
                    if (!v) return
                    setTmux(v === 'tmux')
                    localStorage.setItem(WHERE, v)
                  }}
                  aria-labelledby={whereId}
                >
                  {[['tmux', 'tmux'], ['here', 'SparkMan']].map(([value, label]) => (
                    <ToggleGroupItem key={value} value={value} className="h-8 px-3 data-[state=on]:border-brand/60 data-[state=on]:bg-brand/12 data-[state=on]:text-foreground">
                      {label}
                    </ToggleGroupItem>
                  ))}
                </ToggleGroup>
                {tmux && <Input value={name} onChange={(e) => setName(e.target.value)} placeholder={folder} aria-label="Name of the tmux session" maxLength={40} spellCheck={false} autoCapitalize="off" className="h-8 w-40 max-md:text-base" />}
                <Hint>
                  {many
                    ? tmux
                      ? 'One tmux session each'
                      : 'They can go to tmux later'
                    : tmux
                      ? 'Use it here and in a terminal at the same time'
                      : first?.provider.outlivesSparkMan
                        ? 'It goes on when SparkMan restarts'
                        : `It can go to tmux later. A restart of ${where === '' ? 'SparkMan' : 'the helper there'} stops it`}
                </Hint>
              </Setting>
            )}
            {more && hasMore && (
              <div ref={showAll} className="enter-fade flex scroll-mb-18 flex-col gap-2.5">
                {!here1 && (features.budget || features.tokenBudget) && (
                  <Setting name="Stop at">
                    {features.budget && (
                      <label className="flex items-center gap-1.5 text-[13px] text-muted-foreground">
                        $
                        <Input type="number" min="0" step="0.5" inputMode="decimal" placeholder="no limit" value={budget} onChange={(e) => setBudget(e.target.value)} aria-label="Stop at (USD)" className="h-8 w-24 max-md:text-base" />
                      </label>
                    )}
                    {features.tokenBudget && (
                      <label className="flex items-center gap-1.5 text-[13px] text-muted-foreground">
                        <Input type="number" min={MIN_TOKEN_BUDGET / 1000} step="any" inputMode="decimal" placeholder="no budget" value={tokens} onChange={(e) => setTokens(e.target.value)} aria-label="Token budget (thousands)" className="h-8 w-26 max-md:text-base" />
                        K tokens
                      </label>
                    )}
                    {tokens.trim() !== '' && <Hint>A hint, not a limit: Claude sees how many tokens are left and tries to get by with them. What it loads at the start counts too.</Hint>}
                  </Setting>
                )}
                {features.fallbackModel && (
                  <Setting name="If it’s busy">
                    <Select value={fallback} onValueChange={(v) => setFallback(v as FallbackModel | 'none')}>
                      <SelectTrigger size="sm" aria-label="If the model is overloaded" className="w-40">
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
                    <Hint>When the model is overloaded</Hint>
                  </Setting>
                )}
                {features.sandbox && !here1 && (
                  <Setting name="Sandbox">
                    <Label className="flex min-h-8 flex-1 items-center gap-3 font-normal">
                      <Switch checked={sandbox} onCheckedChange={setSandbox} disabled={!!sandboxOff} aria-label="Run commands in a sandbox" />
                      <span className="flex flex-col gap-0.5">
                        <Hint>{sandboxOff ? `Not available: ${sandboxOff}` : 'Commands only change files in this folder, and ask before they go to a new website. SSH and Docker mostly won’t work.'}</Hint>
                        {!sandboxOff && sandboxNote && <Hint warn>{sandboxNote}</Hint>}
                      </span>
                    </Label>
                  </Setting>
                )}
                {features.additionalDirectories && (
                  <Setting name="Also open">
                    <Textarea rows={1} placeholder="/another/folder (one per line)" value={dirs} onChange={(e) => setDirs(e.target.value)} aria-label="Additional directories" className="min-h-8 flex-1 py-1.5 font-mono text-xs max-md:text-base" spellCheck={false} />
                  </Setting>
                )}
              </div>
            )}
          </div>

          {lost ? (
            <p className="text-xs text-level-warn" role="alert">
              {lost.provider.name} has no model to work with right now{lost.problem ? `: ${lost.problem}` : '.'}
            </p>
          ) : many ? (
            <p className="flex gap-2 text-xs text-muted-foreground">
              <Columns2 className="size-3.5 shrink-0" />
              They open side by side with the same task. They share the folder, so none of them changes anything without your OK.
            </p>
          ) : several ? (
            <p className="text-xs text-muted-foreground">Pick the others above, up to {AT_ONCE} in all.</p>
          ) : (
            busy.length > 0 && (
              <p className="truncate text-xs text-muted-foreground" data-testid="also-open">
                <span className="font-medium text-foreground">{busy[0].title}</span>
                {busy.length > 1 ? ` and ${busy.length - 1} more are` : ' is'} open in this folder.
              </p>
            )
          )}
        </div>
        <footer className="sticky bottom-0 flex shrink-0 items-center gap-1 border-t border-foreground/5 bg-popover px-2.5 py-2.5 md:px-3.5">
          {hasMore && (
            <Button type="button" variant="ghost" size="sm" className="text-muted-foreground" aria-expanded={more} onClick={() => setMore(!more)}>
              {more ? 'Fewer options' : 'More options'}
            </Button>
          )}
          {here.length > 1 && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="text-muted-foreground"
              aria-pressed={several}
              onClick={() => {
                if (several) setPickedAgents(first ? [first.provider.id] : null)
                setSeveral(!several)
              }}
            >
              <Columns2 className="max-sm:hidden" />
              {several ? 'Ask only one' : <>Ask several<span className="max-sm:hidden"> at once</span></>}
            </Button>
          )}
          <Button type="button" className="ml-auto" disabled={!ready} onClick={go} data-testid="start">
            {start.isPending ? 'Starting…' : many ? `Start all ${chosen.length}` : text.trim() || attachments.items.length > 0 ? `Start ${first?.provider.name ?? ''}` : 'Start blank'}
            <kbd className="flex items-center gap-1 font-sans text-[11px] opacity-65 max-md:hidden pointer-coarse:hidden">
              {KEYS}
              <CornerDownLeft className="size-3" />
            </kbd>
          </Button>
        </footer>
      </section>
    </div>
  )
}

/** The model one of them starts with, and how hard it thinks. */
function SetupModel({ setup: { provider, models, problem, current, effort }, onPick }: { setup: { provider: Agent['provider']; models?: ModelOption[]; problem?: string; current?: ModelOption; effort?: Effort }; onPick: (what: Picked) => void }) {
  return (
    <ProviderProvider value={provider}>
      <ModelMenu
        modal
        label={current?.displayName ?? (models || problem ? 'Usual model' : 'Model')}
        effort={effort ?? (current ? levelOf(current, null) : null)}
        models={models}
        problem={problem && `${provider.name} didn’t say which models there are: ${problem}`}
        current={current}
        busy={false}
        onModel={(m) => onPick({ model: m.value })}
        onEffort={(e) => onPick({ effort: e })}
      />
    </ProviderProvider>
  )
}

/** The window that starts a session: where, with whom, and what it should do. */
export function NewSession({ open, onOpenChange, ...rest }: Props & { open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        // a phone gives it all the room
        className="top-0 left-0 h-dvh w-full max-w-none translate-x-0 translate-y-0 gap-0 overflow-hidden rounded-none p-0 md:top-1/2 md:left-1/2 md:h-[39rem] md:max-h-[calc(100dvh-1.5rem)] md:max-w-[min(57.5rem,calc(100%-2rem))] md:-translate-x-1/2 md:-translate-y-1/2 md:rounded-2xl"
        // the message box takes the keyboard then, not the button that opened this
        onCloseAutoFocus={(e) => e.preventDefault()}
        onOpenAutoFocus={(e) => matchMedia(TOUCH).matches && e.preventDefault()}
        data-testid="new-session"
      >
        <Maker {...rest} />
        <DialogClose asChild>
          <Button variant="ghost" size="icon" className="absolute top-3 right-3 z-20 size-8 text-muted-foreground" aria-label="Close">
            <X />
          </Button>
        </DialogClose>
      </DialogContent>
    </Dialog>
  )
}
