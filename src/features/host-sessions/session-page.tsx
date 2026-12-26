import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronLeft, PanelLeftClose, PanelLeftOpen, PanelRight, Paperclip, Plus, Search } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react'
import { toast } from 'sonner'
import type { Attachment } from '@/host-sessions/attachments'
import { modelLabel, type CreateSessionBody, type StartInTmuxBody, type Effort, type HostMode, type PermissionDecisionBody, type SessionSummary, type TerminalSession, type TmuxWindow } from '@/host-sessions/protocol'
import { arrange, toRows, type Row } from '@/host-sessions/arrange'
import { forgetDrafts } from '@/host-sessions/drafts'
import { comeBack, keepView, type View } from '@/host-sessions/last-view'
import { show } from '@/host-sessions/on-screen'
import { sentTexts } from '@/host-sessions/reduce-events'
import { boxes as boxesOf, even, fitted, goesInto, idsIn, instead, more, MOST, only, pixels, place, splits, without, type Side, type Tree } from '@/host-sessions/layout'
import { follow, look, order, toOpen, treeOf, type Open } from '@/host-sessions/split'
import { useHostSession } from '@/host-sessions/use-host-session'
import { PageBody, PageHeader } from '@/components/page-header'
import { EmptyState } from '@/components/query-state'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { formatCompact, formatUsd } from '@/lib/format'
import { useMedia } from '@/lib/use-media'
import { cn } from '@/lib/utils'
import { ChatFiles } from './chat-files'
import { ChatScroll } from './chat-scroll'
import { Composer, TakesKeyboard, type MenuCommand } from './composer'
import { DragLayer, LayoutMenu, Lines, placed, SplitMenu, useSize, type Drop, type StartDrag } from './layout-view'
import { MessageBoxProvider, useTakeBack, type MessageBox } from './message-box'
import { ModePicker } from './mode-picker'
import { MuteButton } from './mute-button'
import { NewSessionDialog } from './new-session-dialog'
import { PastPanel, usePast } from './past-panel'
import { PlanUsage } from './plan-usage'
import { ProfilePicker, useProfiles } from './profile-picker'
import { Prompts } from './prompts'
import { ProviderProvider, useProvider, type AgentProvider } from './providers'
import { ReplyTo } from './reply-to'
import { RewindDialog } from './rewind-dialog'
import { ContextMeter, currentModel, ModelMenu } from './session-controls'
import { Activity, NeedsDot, SessionList } from './session-list'
import { SessionPanel } from './session-panel'
import { PaneTitle, ShownSessions, SmallBox, WIDE } from './split-view'
import { asking, PastSubagents, SubagentPanel, SubagentStrip, useSubagents } from './subagents'
import { OpenInTmux, Place, TerminalPanel, ToTerminal, useTerminals } from './terminal-panel'
import { Transcript } from './transcript'
import { useAttachments } from './use-attachments'
import { useSeen } from './use-marks'
import { useOutbox } from './use-outbox'

const onError = (e: Error) => toast.error(e.message)

function ChatPanel({ sessionId, allowBypass, lookupOnly = false, ownRules = false, tmux, window, onOpenSession }: { sessionId: string; allowBypass: boolean; /** it has SparkMan's tools and nothing else */ lookupOnly?: boolean; /** it asks as it is set up in its terminal */ ownRules?: boolean; tmux?: TmuxWindow; /** Codex and omp: it is open there as well; null when it could be */ window?: TmuxWindow | null; onOpenSession: (id: string) => void }) {
  const { api, id, features } = useProvider()
  const { load, reconnect } = useHostSession(api, sessionId)
  const qc = useQueryClient()
  const [panelOpen, setPanelOpen] = useState(false)
  const [rewindUuid, setRewindUuid] = useState<string | null>(null)
  const refreshList = () => void qc.invalidateQueries({ queryKey: [id, 'sessions'] })
  const profiles = useProfiles()
  const view = load.status === 'ready' ? load.view : null
  const profile = view?.profile ?? null
  // when it starts, asks or gets done, or a subagent does, both lists change: don't wait for their next look
  const pulse = view ? `${view.state} ${view.items.filter((i) => i.type === 'permission' && !i.resolution).length} ${view.tasks.map((t) => t.status).join()}` : ''
  useEffect(() => {
    void qc.invalidateQueries({ queryKey: [id, sessionId, 'subagents'] })
    void qc.invalidateQueries({ queryKey: [id, 'sessions'] })
  }, [qc, id, sessionId, pulse])
  const caps = useQuery({
    queryKey: [id, sessionId, 'caps', profile, view?.commandsVersion ?? 0],
    queryFn: () => api.capabilities(sessionId),
    enabled: view !== null,
    retry: false,
    staleTime: Infinity,
    refetchInterval: features.picksModel ? 30_000 : false,
    // not across logins: the account and its models are another one's
    placeholderData: (previous, query) => (query?.queryKey[3] === profile ? previous : undefined),
  })
  const attachments = useAttachments(sessionId)
  const agents = useSubagents(sessionId)
  const [agentId, setAgentId] = useState<string | null>(null)
  const send = useMutation({
    mutationFn: (v: { text: string; attached: Attachment[] }) =>
      api.sendMessage(
        sessionId,
        v.text,
        v.attached.flatMap((a) => (a.kind === 'image' ? [a.image] : [])),
        v.attached.flatMap((a) => (a.kind === 'file' ? [a.file] : [])),
      ),
    onSuccess: refreshList,
    onError,
  })
  const { mutateAsync } = send
  const { sending, send: sendNow, sent } = useOutbox(sessionId, view, useCallback((text: string, attached: Attachment[]) => mutateAsync({ text, attached }), [mutateAsync]))
  const fileUrl = useCallback((name: string) => api.fileUrl(sessionId, name), [api, sessionId])
  const decide = useMutation({ mutationFn: (v: { requestId: string; body: PermissionDecisionBody }) => api.decide(sessionId, v.requestId, v.body), onError })
  const { mutate: decideNow } = decide
  const onDecide = useCallback((requestId: string, body: PermissionDecisionBody) => decideNow({ requestId, body }), [decideNow])
  const setMode = useMutation({ mutationFn: (mode: HostMode) => api.setMode(sessionId, mode), onSuccess: refreshList, onError })
  const setModel = useMutation({ mutationFn: (model: string) => api.setModel(sessionId, model), onSuccess: refreshList, onError })
  const setEffort = useMutation({ mutationFn: (effort: Effort) => api.setEffort(sessionId, effort), onError })
  const setProfile = useMutation({ mutationFn: (name: string) => api.setProfile(sessionId, name), onSuccess: refreshList, onError })
  const setThinking = useMutation({ mutationFn: (enabled: boolean) => api.setThinking(sessionId, enabled), onError })
  const stop = useMutation({ mutationFn: () => api.interrupt(sessionId), onError })
  const takeBack = useTakeBack(sessionId, attachments, () => api.takeBack(sessionId))
  const items = view?.items
  const earlier = useMemo(() => (items ? sentTexts(items) : []), [items])
  const { mutate: toBackground } = useMutation({ mutationFn: (toolUseId: string) => api.toBackground(sessionId, toolUseId), onError })
  const fork = useMutation({
    mutationFn: (atUuid: string) => api.fork(sessionId, atUuid),
    onSuccess: (s) => {
      refreshList()
      toast.success('Forked into a new session')
      onOpenSession(s.id)
    },
    onError,
  })

  const commands = useMemo<MenuCommand[]>(() => {
    if (!caps.data) return []
    const hidden = new Set(caps.data.terminalCommands)
    return caps.data.commands.filter((c) => !hidden.has(c.name)).map((c) => ({ ...c, skill: caps.data.skills.includes(c.name) }))
  }, [caps.data])

  if (load.status === 'error') return <EmptyState title="Couldn’t open this session" description={load.message} action={<Button variant="outline" onClick={reconnect}>Try again</Button>} />
  if (load.status !== 'ready' || !view) return <Skeleton className="h-full w-full" />

  const { connection } = load
  const running = view.state === 'running'
  const turns = view.items.filter((i) => i.type === 'turn').length
  const runningTasks = view.tasks.filter((t) => t.status === 'running').length
  const asks = asking(view)
  const model = currentModel(caps.data?.models ?? [], view.model)
  const agent = agents.find((a) => a.id === agentId)
  const doing = new Map(view.tasks.flatMap((t) => (t.status === 'running' && t.summary ? [[t.taskId, t.summary] as const] : [])))
  const lastTokens = [...view.items].reverse().find((i) => i.type === 'turn' && i.tokens !== undefined)
  return (
    <div className="relative flex h-full min-h-0 flex-col" {...attachments.drop}>
      {attachments.dragging && (
        <div className="enter-fade pointer-events-none absolute inset-2 z-20 grid place-items-center rounded-lg border-2 border-dashed border-claude/60 bg-background/85 text-sm" data-testid="drop-here">
          <span className="flex items-center gap-2">
            <Paperclip className="size-4" />
            Drop files to attach them
          </span>
        </div>
      )}
      {connection !== 'live' && (
        <div className="enter-fade flex items-center gap-2 border-b border-level-warn/30 bg-level-warn/10 px-4 py-1.5 text-xs text-level-warn" role="status" data-testid="stream-status">
          {connection === 'reconnecting' ? 'Reconnecting to the host…' : 'Disconnected from the host agent.'}
          {connection === 'closed' && (
            <Button size="sm" variant="outline" className="ml-auto h-6" onClick={reconnect}>
              Retry
            </Button>
          )}
        </div>
      )}
      <div className="flex items-center gap-2 border-b py-1.5 pr-2 pl-4">
        <span className="min-w-0 truncate font-mono text-xs text-muted-foreground" title={view.cwd}>
          {view.cwd}
        </span>
        <span className="ml-auto flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
          {features.movesToTmux && turns > 0 && <ToTerminal lookupOnly={lookupOnly} sessionId={sessionId} view={view} tmux={tmux} />}
          {window === null && <OpenInTmux sessionId={sessionId} />}
          <span className="px-1 font-mono tabular-nums" data-testid="session-spend">
            {features.cost ? formatUsd(view.costUsd) : lastTokens?.type === 'turn' && lastTokens.tokens !== undefined ? `${formatCompact(lastTokens.tokens)} tok` : '–'}
          </span>
          <Button variant="ghost" size="icon" className="relative size-7" onClick={() => setPanelOpen(true)} aria-label="Session details">
            <PanelRight />
            {runningTasks > 0 && <span className="absolute top-1 right-1 size-1.5 rounded-full bg-level-info" />}
          </Button>
        </span>
      </div>
      {agent && (
        <SubagentPanel
          key={agent.id}
          sessionId={sessionId}
          agent={agent}
          cwd={view.cwd}
          permission={asks.get(agent.id)}
          deciding={decide.isPending}
          canStop
          onDecide={onDecide}
          onBack={() => setAgentId(null)}
        />
      )}
      {/* kept while a subagent is on screen: a half-written message must still be there afterwards */}
      <div className={cn('flex min-h-0 flex-1 flex-col', agent && 'hidden')}>
        <SubagentStrip agents={agents} asks={asks} doing={doing} onOpen={setAgentId} />
        <ChatScroll latest={`${view.lastSeq}`} sent={sent}>
          <ChatFiles sessionId={sessionId}>
            <ReplyTo>
              <Transcript
                view={view}
                sending={sending}
                deciding={decide.isPending}
                agents={agents}
                fileUrl={fileUrl}
                onDecide={onDecide}
                onRewind={setRewindUuid}
                onFork={fork.mutate}
                onOpenAgent={setAgentId}
                onBackground={features.manageTasks ? toBackground : undefined}
                onTakeBack={takeBack.mutate}
                takingBack={takeBack.isPending}
              />
            </ReplyTo>
          </ChatFiles>
        </ChatScroll>
        <Composer
          sessionId={sessionId}
          running={running}
          commands={commands}
          suggestion={view.suggestion}
          attachments={attachments}
          placeholder={turns === 0 && !running ? 'Describe a task or ask a question' : undefined}
          bar={
            <>
              {window && <Place also tmux={window} cwd={view.cwd} />}
              {profiles.length > 1 && (
                <ProfilePicker profile={profile} profiles={profiles} started={view.items.some((i) => i.type === 'user')} disabled={running || setProfile.isPending} onChange={(p) => setProfile.mutate(p)} />
              )}
              {lookupOnly ? (
                <span className="flex h-8 min-w-0 items-center gap-1.5 px-2 text-[13px] text-muted-foreground" title="It has SparkMan’s lookups and nothing else: no commands and no files. Start a new session to have Claude do something." data-testid="lookup-only">
                  <Search className="size-3.5 shrink-0" />
                  <span className="truncate">Lookups only</span>
                </span>
              ) : (
                <ModePicker mode={view.mode} own={ownRules && !setMode.isSuccess ? 'Its own rules' : undefined} allowBypass={allowBypass} onChange={(m) => setMode.mutate(m)} disabled={setMode.isPending} />
              )}
              <PastSubagents agents={agents} onOpen={setAgentId} />
              {/* the name of one's own model can be long */}
              <span className={cn('ml-auto flex min-w-0 items-center gap-0.5 @roomy:gap-1', features.picksModel ? 'flex-1 justify-end' : 'shrink-0')}>
                <ModelMenu
                  label={model?.displayName ?? (view.model ? (features.picksModel ? view.model.replace(/^\w+\//, '') : modelLabel(view.model)) : 'Model')}
                  effort={view.effort}
                  models={caps.data?.models ?? (caps.isError ? [] : undefined)}
                  current={model}
                  busy={setModel.isPending || setEffort.isPending}
                  thinking={{ on: view.showThinking, busy: setThinking.isPending, onChange: (on) => setThinking.mutate(on) }}
                  onModel={(m) => setModel.mutate(m.value)}
                  onEffort={(e) => setEffort.mutate(e)}
                />
                <ContextMeter sessionId={sessionId} turns={turns} />
              </span>
            </>
          }
          earlier={earlier}
          onTakeBack={running && view.queued.length > 0 ? takeBack.mutate : undefined}
          onSend={sendNow}
          onStop={() => stop.mutate()}
        />
      </div>
      <SessionPanel open={panelOpen} onOpenChange={setPanelOpen} sessionId={sessionId} view={view} caps={caps.data} />
      <RewindDialog sessionId={sessionId} userUuid={rewindUuid} onClose={() => setRewindUuid(null)} />
    </div>
  )
}

/** `replace`: without a step back to what was before */
type OnOpen = (open: Open, replace?: boolean) => void

/** The chat page for one host agent (Claude Code, Codex or omp). */
export function SessionPage({ provider, ...rest }: { provider: AgentProvider; open: Open; onOpen: OnOpen }) {
  return (
    <ProviderProvider value={provider}>
      <SessionPageBody {...rest} />
    </ProviderProvider>
  )
}

/** What one conversation needs from the page. */
interface PaneProps {
  sessionId: string
  terminals: TerminalSession[]
  /** the host has said which there are */
  known: boolean
  own: SessionSummary | undefined
  /** the session that is in a tmux window now */
  inWindow: (pane: string) => string | undefined
  past: ReturnType<typeof usePast>
  allowBypass: boolean
  /** sessions can be open in tmux and here at the same time */
  windows: boolean
  /** goes on with another one in its place */
  onSelect: (id: string) => void
}

/** Claude Code was told not to go on, or didn't run at all. */
function NotStarted({ name }: { name: string }) {
  return (
    <div className="grid h-full place-items-center">
      <EmptyState title="Claude Code didn’t start" description={`tmux ${name} is still there, with a shell in it. What it says there may tell why.`} />
    </div>
  )
}

/** One conversation, wherever it runs. */
function Pane({ sessionId, terminals, known, own, inWindow, past, allowBypass, windows, onSelect }: PaneProps) {
  const { features } = useProvider()
  const listed = terminals.find((t) => t.id === sessionId)
  // /clear and /resume go on with another conversation in the same tmux window: stay with the window
  const [seen, setSeen] = useState<{ id: string; pane?: string; /** the tmux session it was still starting in */ starting?: string } | null>(null)
  const starting = listed?.starting ? listed.tmux?.session : undefined
  if (listed && (listed.id !== seen?.id || listed.tmux?.pane !== seen.pane || starting !== seen.starting)) setSeen({ id: listed.id, pane: listed.tmux?.pane, starting })
  const next = !listed && seen?.pane && seen.id === sessionId ? terminals.find((t) => t.tmux?.pane === seen.pane) : undefined
  // the same for one that is open here as well
  const [seenOpen, setSeenOpen] = useState<{ id: string; pane: string } | null>(null)
  if (own?.window && (own.id !== seenOpen?.id || own.window.pane !== seenOpen.pane)) setSeenOpen({ id: own.id, pane: own.window.pane })
  const nextId = next?.id ?? (own && !own.window && seenOpen?.id === own.id ? inWindow(seenOpen.pane) : undefined)
  useEffect(() => {
    if (nextId) onSelect(nextId)
  }, [nextId, onSelect])
  const terminal = listed ?? next
  if (terminal) return <TerminalPanel key={terminal.tmux?.pane ?? terminal.id} session={terminal} />
  if (seen?.starting && seen.id === sessionId) return <NotStarted name={seen.starting} />
  // it may be one in a terminal
  if (!known) return <Skeleton className="h-full w-full" />
  const ended = own ? undefined : past.data?.find((s) => s.id === sessionId)
  if (ended) return <PastPanel key={ended.id} session={ended} />
  // or one that just ended
  if (!own && features.terminals && (past.isPending || past.isPlaceholderData)) return <Skeleton className="h-full w-full" />
  return <ChatPanel key={sessionId} sessionId={sessionId} allowBypass={allowBypass} lookupOnly={own?.options.lookupOnly} ownRules={own?.ownRules} tmux={own?.tmux} window={windows && own ? (own.window ?? null) : undefined} onOpenSession={onSelect} />
}

const LIST = 'sparkman.session-list'

const inBox = (at: EventTarget) => at instanceof Element && at.closest('[data-box]') !== null

function Dot({ state }: { state: Row['state'] | undefined }) {
  const { Mark } = useProvider()
  if (state === 'needs') return <NeedsDot />
  return state === 'working' ? <Mark className="spin-slow size-3 shrink-0" label="working" /> : <span className="size-1.5 shrink-0 rounded-full bg-muted-foreground/50" />
}

/** The box of one place, where the page finds it. */
function Boxed({ at, setBoxes, children }: { at: number; setBoxes: Dispatch<SetStateAction<Record<number, MessageBox | null>>>; children: ReactNode }) {
  return <MessageBoxProvider onBox={useCallback((box: MessageBox | null) => setBoxes((all) => ({ ...all, [at]: box })), [at, setBoxes])}>{children}</MessageBoxProvider>
}

/** so many layouts back */
const UNDO = 30

function SessionPageBody({ open, onOpen }: { open: Open; onOpen: OnOpen }) {
  const { api, id, name, program, Mark, features, setupHint } = useProvider()
  const qc = useQueryClient()
  const health = useQuery({ queryKey: [id, 'health'], queryFn: api.health, retry: false })
  const sessions = useQuery({ queryKey: [id, 'sessions'], queryFn: api.listSessions, refetchInterval: 2500, enabled: health.isSuccess })
  const { terminals, known } = useTerminals()
  const [start] = useState(() => comeBack(id, open))
  const [kept, setPlaces] = useState(start.places)
  const places = follow(kept, open)
  if (places !== kept) setPlaces(places)
  const { shown } = places
  const active = shown.find((p) => p.key === places.active)
  const sessionId = active?.id ?? null
  const wide = useMedia(WIDE)
  const tree = useMemo(() => treeOf(open), [open])
  const [stage, setStage] = useState<HTMLDivElement | null>(null)
  const size = useSize(stage)
  /** one of several has it all */
  const [big, setBig] = useState(start.big)
  /** what of it is on screen */
  const view = useMemo(() => {
    const ids = order(places)
    return big || !wide ? only(tree, ids.slice(0, 1)) : size ? fitted(tree, ids, size) : tree
  }, [tree, places, big, wide, size])
  const onStage = useMemo(() => (view ? boxesOf(view).panes : new Map<string, never>()), [view])
  const split = wide && shown.length > 1
  const idAt = (key: number) => shown.find((p) => p.key === key)?.id
  const left = JSON.stringify({ open, active: idAt(places.active), last: idAt(places.last), big } satisfies View)
  useEffect(() => keepView(id, left), [id, left])
  useEffect(() => forgetDrafts(), [])
  /** the active one whose box stays at one line: somebody pressed in the conversation, which must not move under the pointer */
  const [held, setHeld] = useState<number | null>(null)
  const pressed = useRef(false)
  useEffect(() => {
    const over = new AbortController()
    for (const up of ['pointerup', 'pointercancel']) window.addEventListener(up, () => (pressed.current = false), { capture: true, signal: over.signal })
    return () => over.abort()
  }, [])
  const [listOn, setListOn] = useState(() => localStorage.getItem(LIST) !== 'off')
  /** the message boxes by their place */
  const [boxes, setBoxes] = useState<Record<number, MessageBox | null>>({})

  const latest = useRef({ places, onOpen, tree, open, size })
  latest.current = { places, onOpen, tree, open, size }
  /** the layouts before this one */
  const [before, setBefore] = useState<Open[]>([])
  /** Another arrangement of what is open, which can be undone. */
  const rearrange = useCallback((to: Tree | null, replace = false) => {
    const { open: was, onOpen: go } = latest.current
    setBefore((all) => [...all, was].slice(-UNDO))
    setBig(false)
    setHeld(null)
    go(toOpen(to), replace)
  }, [])
  const drop = useCallback((id: string, { at, side }: Drop) => {
    setPlaces((p) => look(p, id))
    rearrange(place(latest.current.tree, id, at ?? id, side))
  }, [rearrange])
  const dragging = useRef<StartDrag>(null)
  const drag = useCallback<StartDrag>((e, id, title) => dragging.current?.(e, id, title), [])
  /** in the place of the active one, unless it is open already */
  const onSelect = useCallback((id: string) => {
    const { places: now, open: was, tree: t, onOpen: go } = latest.current
    const at = now.shown.find((p) => p.key === now.active)
    setHeld(null)
    if (now.shown.some((p) => p.id === id)) return setPlaces((p) => look(p, id))
    // undoing a layout later doesn't take this one away along with it
    if (now.shown.length > 1) setBefore((all) => [...all, was].slice(-UNDO))
    go(at ? toOpen(instead(t!, at.id, id)) : { session: id })
  }, [])
  const beside = useCallback((id: string) => {
    setPlaces((p) => look(p, id))
    const { places: now, tree: t, size: s } = latest.current
    const [at, other] = order(now)
    const added = s ? more(t, id, at, s) : null
    // where there is no room, in the place of the other one
    rearrange(added ?? (t && other ? instead(t, other, id) : { id }))
  }, [rearrange])
  const inSight = [...onStage.keys()].join()
  useEffect(() => show({ page: `/${id}`, seen: inSight.split(','), go: onSelect }), [id, inSight, onSelect])
  // a session that left its terminal may be one of ours now
  const inTerminals = terminals.map((t) => t.id).join()
  useEffect(() => void qc.invalidateQueries({ queryKey: [id, 'sessions'] }), [qc, id, inTerminals])
  const past = usePast(features.terminals && health.isSuccess && known, `${inTerminals};${sessions.data?.map((s) => s.id).sort().join()}`)
  const [newOpen, setNewOpen] = useState(false)
  /** where the new one goes, when that is beside another one */
  const [spot, setSpot] = useState<Drop | null>(null)
  const begin = (at: Drop | null) => {
    setSpot(at)
    setNewOpen(true)
  }
  const onNew = (id: string) => (spot?.at && idsIn(latest.current.tree).includes(spot.at) ? drop(id, spot) : onSelect(id))
  const create = useMutation({
    mutationFn: (body: CreateSessionBody) => api.createSession(body),
    onSuccess: (s) => {
      setNewOpen(false)
      void qc.invalidateQueries({ queryKey: [id, 'sessions'] })
      onNew(s.id)
    },
    onError,
  })

  const createInTmux = useMutation({
    mutationFn: ({ name, ...body }: StartInTmuxBody) => api.startInTmux({ ...body, ...(name ? { name } : {}) }),
    onSuccess: (s) => {
      setNewOpen(false)
      qc.setQueryData([id, 'terminals'], (all: TerminalSession[] | undefined) => [...(all ?? []).filter((t) => t.id !== s.id), s])
      onNew(s.id)
    },
    onError,
  })

  const rows = useMemo(() => toRows(terminals, sessions.data ?? [], past.data ?? []), [terminals, sessions.data, past.data])
  useSeen(rows, inSight ? inSight.split(',') : [])
  const rowOf = (s: string) => rows.find((r) => r.id === s)
  const titleOf = (s: string) => rowOf(s)?.title ?? 'Session'
  /** of the session on screen, which takes the whole page on a phone */
  const openTitle = sessionId ? titleOf(sessionId) : null
  const listed = sessions.data !== undefined && known
  const othersNeed = rows.some((r) => r.state === 'needs' && r.id !== sessionId)
  /** those that could come next to the others, the ones that need somebody first */
  const others = useMemo(() => {
    const { needs, working, recent } = arrange(rows)
    return [...needs, ...working, ...recent].filter((r) => !shown.some((p) => p.id === r.id))
  }, [rows, shown])
  const lay = (of: (ids: string[]) => Tree, many: number) => {
    const ids = [...order(places), ...others.map((r) => r.id)].slice(0, many)
    // those that stay are where they were, as far as that goes
    const open = idsIn(tree)
    rearrange(of([...ids].sort((a, b) => (open.includes(a) ? open.indexOf(a) : MOST) - (open.includes(b) ? open.indexOf(b) : MOST))))
  }
  const layouts = wide && (
    <LayoutMenu
      why={(t, many) => (many > shown.length + others.length ? 'there aren’t that many sessions' : size && !goesInto(t, size) ? 'needs a larger window' : null)}
      onPick={lay}
      onEven={tree && shown.length > 1 ? () => rearrange(even(tree), true) : null}
      onUndo={
        before.length > 0
          ? () => {
              setBefore(before.slice(0, -1))
              setBig(false)
              onOpen(before.at(-1)!)
            }
          : null
      }
    />
  )
  const header = (
    <PageHeader
      crumbs={[{ label: 'SparkMan', to: '/' }, { label: name }]}
      fleetData={false}
      compact
      title={
        <span className="flex min-w-0 items-center gap-2.5">
          {openTitle && (
            <Button variant="ghost" size="icon" className="relative -ml-2 lg:hidden" onClick={() => onOpen({})} aria-label={othersNeed ? 'Sessions: another one needs you' : 'Sessions'} data-testid="back-to-sessions">
              <ChevronLeft />
              {othersNeed && <NeedsDot className="absolute top-1.5 right-1.5" />}
            </Button>
          )}
          {openTitle && (
            <Button
              variant="ghost"
              size="icon"
              className="-ml-2 hidden text-muted-foreground lg:inline-flex"
              onClick={() => {
                setListOn(!listOn)
                localStorage.setItem(LIST, listOn ? 'off' : 'on')
              }}
              aria-label={listOn ? 'Hide the list of sessions' : 'Show the list of sessions'}
              title={listOn ? 'Hide the list of sessions' : 'Show the list of sessions'}
            >
              {listOn ? <PanelLeftClose /> : <PanelLeftOpen />}
            </Button>
          )}
          <Mark className={cn('size-5 shrink-0', openTitle && 'hidden lg:block')} label={null} />
          <span className={cn(openTitle && 'sr-only lg:not-sr-only')}>{name}</span>
          {openTitle && <span className="truncate text-base font-medium lg:hidden">{openTitle}</span>}
        </span>
      }
      description={health.isError ? 'Not available on this host' : listed ? <Activity rows={rows} active={sessionId} onSelect={onSelect} /> : <Skeleton className="h-4 w-48" />}
      actions={
        health.data && (
          <>
            {health.data.fake && <Badge variant="outline" className="hidden text-level-warn sm:inline-flex">simulated agent</Badge>}
            {/* on a phone the name of the open conversation needs the room */}
            <PlanUsage profile={sessionId ? rowOf(sessionId)?.profile : undefined} model={sessionId ? rowOf(sessionId)?.model : undefined} className={cn(openTitle && 'hidden lg:flex')} />
            {sessionId && <MuteButton sessionId={sessionId} className="hidden sm:inline-flex" />}
            {layouts}
            <Prompts box={active ? (boxes[active.key] ?? null) : null} />
            <Button size="sm" onClick={() => begin(null)} aria-label="New session">
              <Plus />
              <span className={cn(openTitle && 'hidden sm:inline')}>New session</span>
            </Button>
          </>
        )
      }
    />
  )

  if (health.isPending) {
    return (
      <>
        {header}
        <PageBody>
          <Skeleton className="h-96 w-full" />
        </PageBody>
      </>
    )
  }
  if (health.isError) {
    return (
      <>
        {header}
        <PageBody>
          <EmptyState
            title={`${name} isn’t available on this host`}
            description={
              <>
                {health.error.message}. {setupHint}
              </>
            }
          />
        </PageBody>
      </>
    )
  }

  return (
    <>
      {header}
      <PageBody className="p-3 md:p-4">
        {/* phones and tablets show one pane at a time: the session list, or the open chat */}
        <div className={cn('grid h-[calc(100dvh-8.25rem)] min-h-[22rem] gap-3 md:h-[calc(100svh-7.5rem)] md:min-h-[28rem] md:gap-4', (listOn || !sessionId) && 'lg:grid-cols-[18rem_minmax(0,1fr)]')}>
          <ShownSessions value={{ active: sessionId, open: shown.map((p) => p.id), beside: wide && sessionId && shown.length < MOST ? beside : null, drag: wide ? drag : null }}>
            <Card className={cn('min-h-0 gap-0 overflow-hidden py-0', sessionId && (listOn ? 'hidden lg:flex' : 'hidden'))}>
              {listed ? <SessionList rows={rows} onSelect={onSelect} /> : <Skeleton className="m-2 h-40" />}
            </Card>
          </ShownSessions>
          <div ref={setStage} className={cn('relative min-h-0 min-w-0', shown.length === 0 && 'hidden lg:block')} data-testid="stage">
            {/* always in the same order: one that moves in the page would lose where it was scrolled to */}
            {[...shown].sort((a, b) => a.key - b.key).map((p) => {
              const isActive = p.key === places.active
              const box = onStage.get(p.id)
              const use = () => setPlaces((now) => look(now, p.id))
              const title = titleOf(p.id)
              const own = box && size ? { w: pixels(box.w, size.w), h: pixels(box.h, size.h) } : null
              const splitter = (side: Side & ('right' | 'bottom')) => (
                <SplitMenu
                  title={title}
                  side={side}
                  rows={others}
                  off={shown.length >= MOST ? `${MOST} is the most` : own && splits(own, side) ? null : 'Too small to split'}
                  onPick={(to) => drop(to, { at: p.id, side })}
                  onNew={() => begin({ at: p.id, side })}
                />
              )
              return (
                <Card
                  key={p.key}
                  className={cn('group/pane absolute gap-0 overflow-hidden py-0 transition-shadow duration-150 [container-type:size]', split && isActive && 'ring-foreground/30', !box && 'hidden')}
                  style={box && placed(box)}
                  data-testid="pane"
                  data-pane={p.id}
                  data-place={shown.indexOf(p)}
                  data-active={isActive}
                  onPointerDownCapture={() => {
                    pressed.current = true
                    if (!isActive) setHeld(p.key)
                    use()
                  }}
                  onClickCapture={(e) => inBox(e.target) && setHeld(null)}
                  onKeyDownCapture={(e) => inBox(e.target) && setHeld(null)}
                  onFocusCapture={(e) => {
                    if (!pressed.current && inBox(e.target)) setHeld(null)
                    use()
                  }}
                >
                  {split && (
                    <PaneTitle
                      title={title}
                      active={isActive}
                      state={<Dot state={rowOf(p.id)?.state} />}
                      big={big}
                      splits={
                        <>
                          {splitter('right')}
                          {splitter('bottom')}
                        </>
                      }
                      onDrag={(e) => !big && drag(e, p.id, title)}
                      onBig={() => {
                        setHeld(null)
                        setBig(!big)
                      }}
                      onClose={() => rearrange(without(tree, p.id))}
                    />
                  )}
                  <div className="min-h-0 flex-1">
                    <TakesKeyboard value={isActive}>
                      {/* one below another has less room for the conversation */}
                      <SmallBox value={box !== undefined && box.h[0] < 0.75 && (!isActive || held === p.key)}>
                        <Boxed at={p.key} setBoxes={setBoxes}>
                          <Pane
                            sessionId={p.id}
                            terminals={terminals}
                            known={known}
                            own={sessions.data?.find((s) => s.id === p.id)}
                            inWindow={(pane) => sessions.data?.find((s) => s.window?.pane === pane)?.id}
                            past={past}
                            allowBypass={health.data.allowBypass}
                            windows={health.data.windows === true}
                            onSelect={(to) => onOpen(toOpen(instead(tree!, p.id, to)))}
                          />
                        </Boxed>
                      </SmallBox>
                    </TakesKeyboard>
                  </div>
                </Card>
              )
            })}
            {/* of a part of them, the sizes aren't those of the whole */}
            {stage && view && idsIn(view).length === shown.length && <Lines tree={view} stage={stage} onChange={(t) => rearrange(t, true)} />}
            {shown.length === 0 && (
              <Card className="h-full gap-0 overflow-hidden py-0">
                <div className="grid h-full place-items-center">
                  <EmptyState
                    title={`Start a ${program} session`}
                    description="Pick a working directory and a permission mode. You can switch modes any time, just like in the terminal."
                    action={
                      <Button onClick={() => begin(null)}>
                        <Mark mono label={null} className="size-4" />
                        New session
                      </Button>
                    }
                  />
                </div>
              </Card>
            )}
            <DragLayer ref={dragging} stage={stage} open={shown.map((p) => p.id)} onDrop={drop} />
          </div>
        </div>
      </PageBody>
      <NewSessionDialog windows={health.data.windows} open={newOpen} onOpenChange={setNewOpen} defaultCwd={health.data.defaultCwd} sandboxOff={health.data.sandboxOff} sandboxNote={health.data.sandboxNote} creating={create.isPending || createInTmux.isPending} onCreate={(b, tmux) => (tmux && features.movesToTmux ? createInTmux.mutate({ cwd: b.cwd, mode: b.mode, profile: b.profile, options: b.options, ...tmux }) : create.mutate({ ...b, ...(tmux ? { tmux } : {}) }))} />
    </>
  )
}
