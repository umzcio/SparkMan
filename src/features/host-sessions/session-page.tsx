import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronLeft, PanelLeftClose, PanelLeftOpen, PanelRight, Paperclip, Plus, Search, SquareTerminal, UserRound } from 'lucide-react'
import { useCallback, useContext, useEffect, useMemo, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react'
import { createPortal } from 'react-dom'
import { toast } from 'sonner'
import type { Attachment } from '@/host-sessions/attachments'
import { modelLabel, type Effort, type HostMode, type PermissionDecisionBody, type SessionSummary, type TmuxWindow } from '@/host-sessions/protocol'
import { arrange, folderName, type AgentId } from '@/host-sessions/arrange'
import { forgetDrafts } from '@/host-sessions/drafts'
import { comeBack, keepView, type View } from '@/host-sessions/last-view'
import { keepListView, useListView } from '@/host-sessions/list-view'
import { SPARKCODE } from '@/host-sessions/old-pages'
import { idOn, whereIs } from '@/host-sessions/on-host'
import { show } from '@/host-sessions/on-screen'
import { sentTexts } from '@/host-sessions/reduce-events'
import { boxes as boxesOf, even, fitted, goesInto, idsIn, instead, more, MOST, only, pixels, place, splits, usual, without, type Side, type Tree } from '@/host-sessions/layout'
import { follow, look, order, toOpen, treeOf, type Open } from '@/host-sessions/split'
import { useHostSession } from '@/host-sessions/use-host-session'
import { HostMark } from '@/components/host-mark'
import { PageBody, PageHeader } from '@/components/page-header'
import { CopyButton } from '@/components/copy-button'
import { EmptyState } from '@/components/query-state'
import { SparkCodeMark } from '@/components/sparkcode-mark'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { formatCompact, formatUsd } from '@/lib/format'
import { useKeyboardStaysAway } from '@/lib/use-coarse-pointer'
import { useHosts } from '@/host-sessions/use-hosts'
import { useMedia } from '@/lib/use-media'
import { useSeenHeight } from '@/lib/use-seen-height'
import { cn } from '@/lib/utils'
import { ChatFiles } from './chat-files'
import { ChatScroll } from './chat-scroll'
import { Composer, TakesKeyboard, type MenuCommand } from './composer'
import { DragLayer, LayoutMenu, Lines, placed, SplitMenu, useSize, type Drop, type StartDrag } from './layout-view'
import { HostsButton, machinesOf, MachineTag, type Machine } from './hosts'
import { MessageBoxProvider, useTakeBack, type MessageBox } from './message-box'
import { ModePicker } from './mode-picker'
import { MuteButton } from './mute-button'
import { NewSession } from './new-session'
import { NewVersion, type Newer } from './new-version'
import { PastPanel } from './past-panel'
import { AskDock, ChatHeader, ListHeader, PhoneMenuTarget, usePhone, usePhoneMenu, type PhoneMenu } from './phone'
import { PlanUsage } from './plan-usage'
import { ProfilePicker, useProfiles } from './profile-picker'
import { Prompts } from './prompts'
import { ANTIGRAVITY, CLAUDE, CODEX, GROK, KIMI, OMP, ProviderProvider, PROVIDERS, useProvider } from './providers'
import { ReplyTo } from './reply-to'
import { RewindDialog } from './rewind-dialog'
import { ContextMeter, currentModel, ModelMenu } from './session-controls'
import { Activity, SessionList } from './session-list'
import { NeedsDot, SessionMark } from './session-mark'
import { SessionPanel } from './session-panel'
import { PaneTitle, ShownSessions, SmallBox, TitleRow, WIDE } from './split-view'
import { useSavedViews, ViewTabs } from './view-tabs'
import { asking, PastSubagents, SubagentPanel, SubagentStrip, useSubagents } from './subagents'
import { OpenInTmux, Place, TerminalPanel, ToTerminal, useOpenInTmux } from './terminal-panel'
import { Transcript } from './transcript'
import { useAgent, useAgentsElsewhere, type Agent } from './use-agent'
import { useAttachments } from './use-attachments'
import { useMarks, useSeen } from './use-marks'
import { useOutbox } from './use-outbox'

const onError = (e: Error) => toast.error(e.message)

function ChatPanel({ sessionId, allowBypass, lookupOnly = false, ownRules = false, tmux, window, newer, onOpenSession }: { sessionId: string; /** what its list says about the version in its window */ newer?: Newer; allowBypass: boolean; /** it has SparkMan's tools and nothing else */ lookupOnly?: boolean; /** it asks as it is set up in its terminal */ ownRules?: boolean; tmux?: TmuxWindow; /** Codex and omp: it is open there as well; null when it could be */ window?: TmuxWindow | null; onOpenSession: (id: string) => void }) {
  const { api, scope, features } = useProvider()
  const { load, reconnect } = useHostSession(api, sessionId)
  const qc = useQueryClient()
  const [panelOpen, setPanelOpen] = useState(false)
  const [rewindUuid, setRewindUuid] = useState<string | null>(null)
  const refreshList = () => void qc.invalidateQueries({ queryKey: [scope, 'sessions'] })
  const profiles = useProfiles()
  const view = load.status === 'ready' ? load.view : null
  const profile = view?.profile ?? null
  // when it starts, asks or gets done, or a subagent does, both lists change: don't wait for their next look
  const pulse = view ? `${view.state} ${view.items.filter((i) => i.type === 'permission' && !i.resolution).length} ${view.tasks.map((t) => t.status).join()}` : ''
  useEffect(() => {
    void qc.invalidateQueries({ queryKey: [scope, sessionId, 'subagents'] })
    void qc.invalidateQueries({ queryKey: [scope, 'sessions'] })
  }, [qc, scope, sessionId, pulse])
  const caps = useQuery({
    queryKey: [scope, sessionId, 'caps', profile, view?.commandsVersion ?? 0],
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
  const stopShell = useCallback(() => api.stopShell(sessionId), [api, sessionId])
  const retryBlocked = useCallback((call: string) => api.retryBlocked(sessionId, call), [api, sessionId])
  const items = view?.items
  const earlier = useMemo(() => (items ? sentTexts(items) : []), [items])
  const { mutate: toBackground } = useMutation({ mutationFn: (toolUseId: string) => api.toBackground(sessionId, toolUseId), onError })
  const fork = useMutation({
    mutationFn: (atUuid: string) => api.fork(sessionId, atUuid),
    onSuccess: (s) => {
      qc.setQueryData([scope, 'sessions'], (all: SessionSummary[] | undefined) => [s, ...(all ?? []).filter((x) => x.id !== s.id)])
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

  const row = useContext(TitleRow)
  /** where a question goes on a phone */
  const [dock, setDock] = useState<HTMLElement | null>(null)
  const [toTmux, setToTmux] = useState(false)
  const [pickProfile, setPickProfile] = useState(false)
  const openInTmux = useOpenInTmux(sessionId)
  const turns = view ? view.items.filter((i) => i.type === 'turn').length : 0
  const running = view?.state === 'running'
  const runningTasks = view ? view.tasks.filter((t) => t.status === 'running').length : 0
  const lastTokens = view && [...view.items].reverse().find((i) => i.type === 'turn' && i.tokens !== undefined)
  const spent = !view ? '–' : features.cost ? formatUsd(view.costUsd) : lastTokens?.type === 'turn' && lastTokens.tokens !== undefined ? `${formatCompact(lastTokens.tokens)} tok` : '–'
  const started = view?.items.some((i) => i.type === 'user') ?? false
  const atTop = usePhoneMenu(
    view && {
      line: [folderName(view.cwd), ...(spent === '–' ? [] : [spent])].join(' · '),
      busy: runningTasks > 0,
      actions: [
        ...(features.movesToTmux && turns > 0 ? [{ key: 'tmux', icon: SquareTerminal, label: tmux ? 'Back to tmux' : 'To tmux', onSelect: () => setToTmux(true) }] : []),
        ...(window === null ? [{ key: 'tmux', icon: SquareTerminal, label: 'Open in tmux', disabled: openInTmux.isPending, onSelect: () => openInTmux.mutate() }] : []),
        { key: 'details', icon: PanelRight, label: 'Session details', note: runningTasks > 0 ? `${runningTasks} running in the background` : view.cwd, onSelect: () => setPanelOpen(true) },
        ...(profiles.length > 1 ? [{ key: 'login', icon: UserRound, label: 'Login', note: profile ?? profiles[0].name, disabled: running || setProfile.isPending, onSelect: () => setPickProfile(true) }] : []),
      ],
    },
  )

  if (load.status === 'error') return <EmptyState title="Couldn’t open this session" description={load.message} action={<Button variant="outline" onClick={reconnect}>Try again</Button>} />
  if (load.status !== 'ready' || !view) return <Skeleton className="h-full w-full" />

  const { connection } = load
  const asks = asking(view)
  const model = currentModel(caps.data?.models ?? [], view.model)
  const agent = agents.find((a) => a.id === agentId)
  const doing = new Map(view.tasks.flatMap((t) => (t.status === 'running' && t.summary ? [[t.taskId, t.summary] as const] : [])))
  const actions = (
    <span className="ml-auto flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
      {features.movesToTmux && turns > 0 && <ToTerminal lookupOnly={lookupOnly} sessionId={sessionId} view={view} tmux={tmux} />}
      {window === null && <OpenInTmux sessionId={sessionId} />}
      <span className="px-1 font-mono tabular-nums" data-testid="session-spend">
        {spent}
      </span>
      <Button variant="ghost" size="icon" className="relative size-7" onClick={() => setPanelOpen(true)} aria-label="Session details">
        <PanelRight />
        {runningTasks > 0 && <span className="absolute top-1 right-1 size-1.5 rounded-full bg-level-info" />}
      </Button>
    </span>
  )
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
      {atTop ? (
        <ToTerminal lookupOnly={lookupOnly} sessionId={sessionId} view={view} tmux={tmux} menu={{ open: toTmux, onOpenChange: setToTmux }} />
      ) : row !== null ? (
        row && createPortal(actions, row)
      ) : (
        <div className="flex items-center gap-2 border-b py-1.5 pr-2 pl-4">
          <span className="min-w-0 truncate font-mono text-xs text-muted-foreground" title={view.cwd}>
            {view.cwd}
          </span>
          {actions}
        </div>
      )}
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
              <AskDock value={atTop ? dock : null}>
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
                  onStopShell={stopShell} onRetryBlocked={retryBlocked}
                />
              </AskDock>
            </ReplyTo>
          </ChatFiles>
        </ChatScroll>
        {atTop && <div ref={setDock} className="flex max-h-[60%] shrink-0 flex-col gap-2 overflow-y-auto px-2 not-empty:pt-1 not-empty:pb-2" data-testid="ask-dock" />}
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
                <ProfilePicker profile={profile} profiles={profiles} started={started} disabled={running || setProfile.isPending} menu={atTop ? { open: pickProfile, onOpenChange: setPickProfile } : undefined} onChange={(p) => setProfile.mutate(p)} />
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
                <NewVersion sessionId={sessionId} update={newer?.update} restartFailed={newer?.restartFailed} busy={running || runningTasks > 0 || agents.some((a) => a.state === 'running') || asks.size > 0} />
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
          shell={!lookupOnly}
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

/** What one conversation needs from the page. */
interface PaneProps {
  sessionId: string
  /** the one it is a session of */
  agent: Agent
  /** goes on with another one in its place */
  onSelect: (id: string) => void
}

/** Claude Code was told not to go on, or didn't run at all. */
function NotStarted({ name, first }: { name: string; /** what it was meant to be told */ first?: string }) {
  return (
    <div className="grid h-full place-items-center">
      <EmptyState title="Claude Code didn’t start" description={`tmux ${name} is still there, with a shell in it. What it says there may tell why.${first ? ' Your message wasn’t sent.' : ''}`} action={first && <CopyButton value={first} label="Copy your message" />} />
    </div>
  )
}

/** One conversation, wherever it runs. */
function Pane({ sessionId, agent: { terminals, known, sessions, past, health }, onSelect }: PaneProps) {
  const own = sessions?.find((s) => s.id === sessionId)
  const listed = terminals.find((t) => t.id === sessionId)
  // /clear and /resume go on with another conversation in the same tmux window: stay with the window
  const [seen, setSeen] = useState<{ id: string; pane?: string; /** the tmux session it was still starting in */ starting?: string; first?: string } | null>(null)
  const starting = listed?.starting ? listed.tmux?.session : undefined
  if (listed && (listed.id !== seen?.id || listed.tmux?.pane !== seen.pane || starting !== seen.starting)) setSeen({ id: listed.id, pane: listed.tmux?.pane, starting, first: listed.first })
  const next = !listed && seen?.pane && seen.id === sessionId ? terminals.find((t) => t.tmux?.pane === seen.pane) : undefined
  // the same for one that is open here as well
  const [seenOpen, setSeenOpen] = useState<{ id: string; pane: string } | null>(null)
  if (own?.window && (own.id !== seenOpen?.id || own.window.pane !== seenOpen.pane)) setSeenOpen({ id: own.id, pane: own.window.pane })
  const nextId = next?.id ?? (own && !own.window && seenOpen?.id === own.id ? sessions?.find((s) => s.window?.pane === seenOpen.pane)?.id : undefined)
  useEffect(() => {
    if (nextId) onSelect(nextId)
  }, [nextId, onSelect])
  const terminal = listed ?? next
  if (terminal) return <TerminalPanel key={terminal.tmux?.pane ?? terminal.id} session={terminal} />
  if (seen?.starting && seen.id === sessionId) return <NotStarted name={seen.starting} first={seen.first} />
  // it may be one in a terminal
  if (!known) return <Skeleton className="h-full w-full" />
  const ended = own ? undefined : past.list?.find((s) => s.id === sessionId)
  if (ended) return <PastPanel key={ended.id} session={ended} />
  // or one that just ended
  if (!own && past.looking) return <Skeleton className="h-full w-full" />
  return <ChatPanel key={sessionId} sessionId={sessionId} allowBypass={health?.allowBypass ?? false} lookupOnly={own?.options.lookupOnly} ownRules={own?.ownRules} tmux={own?.tmux} window={health?.windows && own ? (own.window ?? null) : undefined} newer={own} onOpenSession={onSelect} />
}

/** Nothing can be asked there; its sessions in tmux go on meanwhile. */
function HostAway({ machine: { name, os, why } }: { machine: Machine }) {
  return (
    <div className="grid h-full place-items-center" data-testid="host-away">
      <EmptyState
        title={
          <span className="inline-flex items-center gap-2">
            <HostMark os={os} state="offline" className="size-4.5" />
            {name} is offline
          </span>
        }
        description={
          <>
            This session comes back when the host does.
            {why && <span className="mt-1 block text-xs wrap-anywhere">{why}</span>}
          </>
        }
      />
    </div>
  )
}

const LIST = 'sparkman.session-list'

const inBox = (at: EventTarget) => at instanceof Element && at.closest('[data-box]') !== null

/** The box of one place, where the page finds it. */
function Boxed({ at, setBoxes, children }: { at: number; setBoxes: Dispatch<SetStateAction<Record<number, MessageBox | null>>>; children: ReactNode }) {
  return <MessageBoxProvider onBox={useCallback((box: MessageBox | null) => setBoxes((all) => ({ ...all, [at]: box })), [at, setBoxes])}>{children}</MessageBoxProvider>
}

/** so many layouts back */
const UNDO = 30

/** so long the list waits for all agents before it shows those it has */
const PATIENCE_MS = 1500

/** SparkCode: the sessions of every coding agent, on this machine and others, side by side. */
export function SessionPage({ open, onOpen }: { open: Open; onOpen: OnOpen }) {
  const [claude, codex, omp, antigravity, kimi, grok] = [useAgent(CLAUDE), useAgent(CODEX), useAgent(OMP), useAgent(ANTIGRAVITY), useAgent(KIMI), useAgent(GROK)]
  const local = [claude, codex, omp, antigravity, kimi, grok]
  const { hosts, known: hostsKnown } = useHosts()
  const elsewhere = useAgentsElsewhere(hosts)
  const agents = [...local, ...elsewhere.agents]
  const here = agents.filter((a) => a.health)
  const rows = useMemo(() => [claude.rows, codex.rows, omp.rows, antigravity.rows, kimi.rows, grok.rows, ...elsewhere.agents.map((a) => a.rows)].flat(), [claude.rows, codex.rows, omp.rows, antigravity.rows, kimi.rows, grok.rows, elsewhere.agents])
  const rowOf = (s: string) => rows.find((r) => r.id === s)
  /** one that ends is in no list for a moment */
  const whose = useRef(new Map<string, AgentId>())
  for (const r of rows) whose.current.set(r.id, r.agent)
  const agentOf = (s: string) => agents.find((a) => a.provider.id === whose.current.get(s) && a.provider.host?.id === whereIs(s).host)
  /** nothing more is on its way about where a session is */
  const settledOn = (s: string) => {
    const { host: on } = whereIs(s)
    if (on === undefined) return local.every((a) => a.settled)
    const its = elsewhere.agents.filter((a) => a.provider.host?.id === on)
    return hosts.some((h) => h.id === on) ? its.length > 0 && its.every((a) => a.settled) : hostsKnown
  }
  const [patient, setPatient] = useState(true)
  useEffect(() => {
    const over = setTimeout(() => setPatient(false), PATIENCE_MS)
    return () => clearTimeout(over)
  }, [])
  const listed = patient ? local.every((a) => a.missing !== undefined || (a.sessions && a.known)) : here.some((a) => a.sessions)
  const host = local.find((a) => a.health)?.health?.host
  const machines = machinesOf(host, hosts, rows)
  const machineOf = (s: string | null | undefined) => (s && machines.length > 1 ? machines.find((m) => m.id === (whereIs(s).host ?? '')) : undefined)
  const listView = useListView()

  const [start] = useState(() => comeBack('sparkcode', open))
  const [kept, setPlaces] = useState(start.places)
  const places = follow(kept, open)
  if (places !== kept) setPlaces(places)
  const { shown } = places
  const phone = usePhone()
  useSeenHeight(phone)
  const [phoneMenu, setPhoneMenu] = useState<PhoneMenu | null>(null)
  const [promptsOpen, setPromptsOpen] = useState(false)
  const { rename } = useMarks()
  const active = shown.find((p) => p.key === places.active)
  const sessionId = active?.id ?? null
  const wide = useMedia(WIDE)
  /** below that, the name of the open one is at the top of the page */
  const titled = useMedia('(min-width: 64rem)')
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
  /** the tab somebody is in */
  const [tab, setTab] = useState(start.tab)
  const views = useSavedViews(open, rows, tab)
  const { current: currentTab, changed: tabChanged } = views
  const currentTabId = currentTab?.view.id
  // whoever gets to a saved view some other way is in its tab as well
  const onScreen = JSON.stringify(open)
  /** what was on the screen when somebody picked another tab: until that one is there, the page is still in the old one */
  const leaving = useRef<string | null>(null)
  useEffect(() => {
    if (leaving.current === onScreen) return
    leaving.current = null
    if (currentTabId) setTab(currentTabId)
  }, [onScreen, currentTabId])
  /** which one was used last in each tab */
  const usedIn = useRef(new Map<string, string>())
  useEffect(() => {
    if (currentTabId && sessionId) usedIn.current.set(currentTabId, sessionId)
  }, [currentTabId, sessionId])
  const left = JSON.stringify({ open, active: idAt(places.active), last: idAt(places.last), big, ...((currentTabId ?? tab) ? { tab: currentTabId ?? tab } : {}) } satisfies View)
  useEffect(() => keepView('sparkcode', left), [left])
  useEffect(() => forgetDrafts(), [])
  useKeyboardStaysAway()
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
  /** where the only one that is open puts its buttons */
  const [titleRows, setTitleRows] = useState<Record<number, HTMLElement | null>>({})

  const inTab = currentTab !== undefined
  const latest = useRef({ places, onOpen, tree, open, size, inTab })
  latest.current = { places, onOpen, tree, open, size, inTab }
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
  const goToTab = ({ id, open: to }: { id: string; open: Open }) => {
    const t = treeOf(to)
    const ids = idsIn(t)
    const used = usedIn.current.get(id)
    setTab(id)
    setPlaces((p) => look(p, used && ids.includes(used) ? used : ids[0]))
    if (JSON.stringify(toOpen(t)) === JSON.stringify(toOpen(tree))) return setBig(false)
    leaving.current = onScreen
    rearrange(t)
  }
  /** Other sizes: a view that is on the screen as it was saved keeps them by itself. */
  const resize = (t: Tree) => {
    const to = toOpen(t)
    if (currentTab && !tabChanged && to.session !== undefined) views.change(currentTab, { open: { ...to, session: to.session } })
    rearrange(t, true)
  }
  const drop = useCallback((id: string, { at, side }: Drop) => {
    setPlaces((p) => look(p, id))
    rearrange(place(latest.current.tree, id, at ?? id, side))
  }, [rearrange])
  const dragging = useRef<StartDrag>(null)
  const drag = useCallback<StartDrag>((e, id, title) => dragging.current?.(e, id, title), [])
  /** in the place of the active one, unless it is open already; a saved view stays as it is, and what isn't in it is on its own */
  const onSelect = useCallback((id: string) => {
    const { places: now, open: was, tree: t, onOpen: go, inTab } = latest.current
    const at = now.shown.find((p) => p.key === now.active)
    setHeld(null)
    if (now.shown.some((p) => p.id === id)) return setPlaces((p) => look(p, id))
    // undoing a layout later doesn't take this one away along with it
    if (now.shown.length > 1) setBefore((all) => [...all, was].slice(-UNDO))
    if (inTab) {
      leaving.current = JSON.stringify(was)
      setTab(undefined)
      setBig(false)
    }
    go(at && !inTab ? toOpen(instead(t!, at.id, id)) : { session: id })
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
  useEffect(() => show({ page: SPARKCODE, seen: inSight.split(','), go: onSelect }), [inSight, onSelect])
  const [newOpen, setNewOpen] = useState(false)
  /** where the new one goes, when that is beside another one */
  const [spot, setSpot] = useState<Drop | null>(null)
  const begin = (at: Drop | null) => {
    setSpot(at)
    setNewOpen(true)
  }
  const onNew = (ids: string[]) => {
    setNewOpen(false)
    if (ids.length > 1) {
      setPlaces((p) => look(p, ids[0]))
      rearrange(usual(ids))
    } else if (spot?.at && idsIn(latest.current.tree).includes(spot.at)) drop(ids[0], spot)
    else onSelect(ids[0])
  }

  useSeen(rows, inSight ? inSight.split(',') : [])
  const titleOf = (s: string) => rowOf(s)?.title ?? 'Session'
  /** of the session on screen, which takes the whole page on a phone */
  const openTitle = sessionId ? titleOf(sessionId) : null
  const activeRow = sessionId ? rowOf(sessionId) : undefined
  const othersNeed = rows.some((r) => r.state === 'needs' && r.id !== sessionId)
  /** those that could come next to the others, the ones that need somebody first */
  const others = useMemo(() => {
    const { needs, pinned, working, recent } = arrange(rows)
    return [...needs, ...pinned, ...working, ...recent].filter((r) => !shown.some((p) => p.id === r.id))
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
      onEven={tree && shown.length > 1 ? () => resize(even(tree)) : null}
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
  const plan = here.length > 0 && <PlanUsage providers={here.map((a) => a.provider)} owner={{ provider: (sessionId ? agentOf(sessionId) : undefined)?.provider ?? here[0].provider, profile: activeRow?.profile, model: activeRow?.model }} className={cn(openTitle && 'hidden lg:flex')} />
  const hostsButton = machines.length > 1 && <HostsButton machines={machines} agents={agents} className={cn(openTitle && 'hidden lg:grid')} />
  const header = phone ? (
    openTitle ? (
      <>
        <ChatHeader
          title={openTitle}
          mark={activeRow && <SessionMark row={activeRow} />}
          host={machineOf(sessionId)?.name}
          line={activeRow ? folderName(activeRow.cwd) : ''}
          menu={phoneMenu}
          othersNeed={othersNeed}
          onBack={() => onOpen({})}
          onNew={() => begin(null)}
          onPrompts={() => setPromptsOpen(true)}
          // nothing can be typed into a terminal outside tmux
          onRename={activeRow && (activeRow.where !== 'terminal' || activeRow.tmux) ? (title) => rename({ agent: activeRow.agent, id: activeRow.id, title }) : undefined}
        />
        <Prompts box={active ? (boxes[active.key] ?? null) : null} off={newOpen} menu={{ open: promptsOpen, onOpenChange: setPromptsOpen }} />
      </>
    ) : (
      <ListHeader onNew={here.length > 0 ? () => begin(null) : undefined}>
        {plan}
        {hostsButton}
      </ListHeader>
    )
  ) : (
    <PageHeader
      crumbs={[{ label: 'SparkMan', to: '/' }, { label: 'SparkCode' }]}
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
          <SparkCodeMark className={cn('size-5 text-brand', openTitle && 'hidden lg:block')} />
          <span className={cn(openTitle && 'sr-only lg:not-sr-only')}>SparkCode</span>
          {activeRow && <SessionMark row={activeRow} className="lg:hidden" />}
          {openTitle && <span className="truncate text-base font-medium lg:hidden">{openTitle}</span>}
        </span>
      }
      description={
        <div className="flex min-w-0 items-center gap-2">
          {/* always as wide: the tabs stay where they are */}
          <div className={cn('min-w-0', views.tabs?.length ? 'flex-1 lg:w-36 lg:flex-none' : 'max-w-80 flex-1')}>{listed ? <Activity rows={rows} active={sessionId} short={titled && Boolean(views.tabs?.length)} onSelect={onSelect} /> : <Skeleton className="h-4 w-28" />}</div>
          <div className="hidden min-w-0 items-center gap-2 lg:flex">
            {views.tabs && (views.tabs.length > 0 || shown.length > 0) && <span className="h-5 w-px shrink-0 bg-border" aria-hidden />}
            <ViewTabs views={views} open={open} rows={rows} off={newOpen} onGo={goToTab} />
          </div>
        </div>
      }
      actions={
        here.length > 0 && (
          <>
            {here.some((a) => a.health?.fake) && <Badge variant="outline" className="hidden text-level-warn sm:inline-flex">simulated agents</Badge>}
            {/* on a phone the name of the open conversation needs the room */}
            {plan}
            {hostsButton}
            {sessionId && <MuteButton sessionId={sessionId} className="hidden sm:inline-flex" />}
            {layouts}
            <Prompts box={active ? (boxes[active.key] ?? null) : null} off={newOpen} />
            <Button size="sm" onClick={() => begin(null)} aria-label="New session">
              <Plus />
              <span className={cn(openTitle && 'hidden sm:inline')}>New<span className="max-sm:hidden"> session</span></span>
            </Button>
          </>
        )
      }
    />
  )

  if (here.length === 0) {
    return (
      <>
        {elsewhere.watch}
        {header}
        <PageBody>
          {local.some((a) => a.missing === undefined) ? (
            <Skeleton className="h-96 w-full" />
          ) : (
            <EmptyState
              title="No agent is available on this host"
              description={
                <span className="mt-2 flex flex-col gap-3 text-left">
                  {local.map(({ provider: { id, name, Mark, setupHint } }) => (
                    <span key={id} className="flex gap-3">
                      <Mark className="mt-0.5 size-5 shrink-0" label={null} />
                      <span>
                        <span className="font-medium text-foreground">{name}</span> {setupHint}
                      </span>
                    </span>
                  ))}
                </span>
              }
            />
          )}
        </PageBody>
      </>
    )
  }

  return (
    <>
      {elsewhere.watch}
      {header}
      <PageBody className="p-0 max-md:relative max-md:top-(--seen-top,0px) md:p-4">
        {/* phones and tablets show one pane at a time: the session list, or the open chat */}
        <div className={cn('grid h-[calc(var(--seen-height,100dvh)-3.25rem)] min-h-64 md:h-[calc(100svh-7.5rem)] md:min-h-[28rem] md:gap-4', (listOn || !sessionId) && 'lg:grid-cols-[18rem_minmax(0,1fr)]')}>
          <ShownSessions value={{ active: sessionId, open: shown.map((p) => p.id), beside: wide && sessionId && shown.length < MOST ? beside : null, drag: wide ? drag : null }}>
            <Card className={cn('min-h-0 gap-0 overflow-hidden py-0 max-md:rounded-none max-md:bg-transparent max-md:ring-0', sessionId && (listOn ? 'hidden lg:flex' : 'hidden'))}>
              {listed ? <SessionList rows={rows} agents={PROVIDERS.map((p) => p.id).filter((id) => here.some((a) => a.provider.id === id))} view={listView} host={host} others={hosts} onView={keepListView} onSelect={onSelect} /> : <Skeleton className="m-2 h-40" />}
            </Card>
          </ShownSessions>
          <div ref={setStage} className={cn('relative min-h-0 min-w-0', shown.length === 0 && 'hidden lg:block')} data-testid="stage">
            {/* always in the same order: one that moves in the page would lose where it was scrolled to */}
            {[...shown].sort((a, b) => a.key - b.key).map((p) => {
              const isActive = p.key === places.active
              const box = onStage.get(p.id)
              const use = () => setPlaces((now) => look(now, p.id))
              const title = titleOf(p.id)
              const row = rowOf(p.id)
              const agent = agentOf(p.id)
              const machine = machineOf(p.id)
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
                  className={cn('group/pane absolute gap-0 overflow-hidden py-0 transition-shadow duration-150 [container-type:size] max-md:rounded-none max-md:bg-transparent max-md:ring-0', split && isActive && 'ring-foreground/30', !box && 'hidden')}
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
                  {titled && (
                    <PaneTitle
                      title={title}
                      // beside others, one that runs here has it in the row below
                      cwd={split && row?.where === 'here' ? undefined : row?.cwd}
                      host={machine && <MachineTag machine={machine} className={cn(split && 'hidden @md:inline-flex')} />}
                      alone={!split}
                      active={isActive}
                      state={row && <SessionMark row={{ ...row, unread: false }} />}
                      big={big && split}
                      at={p.key}
                      setRows={setTitleRows}
                      splits={wide &&
                        <>
                          {splitter('right')}
                          {splitter('bottom')}
                        </>
                      }
                      onDrag={(e) => split && !big && drag(e, p.id, title)}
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
                          {machine?.state === 'offline' ? (
                            <HostAway machine={machine} />
                          ) : agent ? (
                            <ProviderProvider value={agent.provider}>
                              <TitleRow value={titled && !split ? (titleRows[p.key] ?? undefined) : null}>
                                <PhoneMenuTarget value={phone && isActive ? setPhoneMenu : null}>
                                  <Pane sessionId={whereIs(p.id).id} agent={agent} onSelect={(to) => onOpen(toOpen(instead(tree!, p.id, idOn(agent.provider.host?.id, to))))} />
                                </PhoneMenuTarget>
                              </TitleRow>
                            </ProviderProvider>
                          ) : settledOn(p.id) ? (
                            <div className="grid h-full place-items-center">
                              <EmptyState
                                title="This session isn’t there"
                                description="It may have been deleted, or its agent isn’t running right now."
                                action={
                                  <Button variant="outline" onClick={() => rearrange(without(tree, p.id))}>
                                    Close
                                  </Button>
                                }
                              />
                            </div>
                          ) : (
                            <Skeleton className="h-full w-full" />
                          )}
                        </Boxed>
                      </SmallBox>
                    </TakesKeyboard>
                  </div>
                </Card>
              )
            })}
            {/* of a part of them, the sizes aren't those of the whole */}
            {stage && view && idsIn(view).length === shown.length && <Lines tree={view} stage={stage} onChange={resize} />}
            {shown.length === 0 && (
              <Card className="h-full gap-0 overflow-hidden py-0">
                <div className="grid h-full place-items-center">
                  <EmptyState
                    title="Pick a session, or start one"
                    description="Choose a folder and an agent, and say what it should do."
                    action={
                      <Button onClick={() => begin(null)}>
                        <Plus />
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
      <NewSession open={newOpen} onOpenChange={setNewOpen} agents={agents} rows={rows} machines={machines} near={spot?.at ? rowOf(spot.at) : activeRow} only={listView.agents.length === 1 ? listView.agents[0] : undefined} onStarted={onNew} />
    </>
  )
}
