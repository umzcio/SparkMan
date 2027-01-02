import { existsSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { serveStatic } from '@hono/node-server/serve-static'
import { getConnInfo } from '@hono/node-server/conninfo'
import { Hono, type Context } from 'hono'
import { compress } from 'hono/compress'
import { streamSSE, type SSEStreamingApi } from 'hono/streaming'
import { bodyLimit } from 'hono/body-limit'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { SESSION_COOKIE, SESSION_MAX_AGE_S, type AuthStore } from './auth.ts'
import { foldersLike, stillThere } from './host-sessions/folders.ts'
import { MCP_PATH, type FleetMcp } from './claude/fleet-mcp.ts'
import {
  EFFORTS,
  TERMINAL_MODES,
  MAX_ATTACHMENTS,
  FALLBACK_MODELS,
  MAX_FILE_BYTES,
  MIN_TOKEN_BUDGET,
  MAX_IMAGE_BASE64,
  MAX_TITLE,
  isClaudeMode,
  isCodexMode,
  isAntigravityMode, isGrokMode, isKimiMode,
  isOmpMode,
  type HostMode,
  type PluginActionBody,
  type PluginInfo,
  type Effort,
  type Capabilities,
  type ContextUsage,
  type ContextWindow,
  type CreateSessionBody,
  type EventEnvelope,
  type FileAttachment,
  type ForkBody,
  type HealthResponse,
  type ImageAttachment,
  type McpActionBody,
  type McpServerInfo,
  type ModelOption,
  type PermissionDecisionBody,
  type PickModelBody,
  type Listed,
  type MarksBody,
  type PlanOfLogin,
  type PlanUsage,
  type RewindBody,
  type RewindResult,
  type SendMessageBody,
  type SessionDetail,
  type SessionSummary,
  type SlashCommandInfo,
  type SetModeBody,
  type ClaudeMode,
  type StartInTmuxBody,
  type SetEffortBody,
  type SetModelBody,
  type SetProfileBody,
  type ClaudeProfile,
  type AgentUpdates,
  type AgentVersions,
  type RestartBody,
  type UpdateAnswer,
  type HostInfo,
  type SetThinkingBody,
  type SubagentInfo,
  type TakeOverBody,
  type TerminalAnswerBody,
  type TakenBack,
  type TerminalScreen,
  type TerminalSession,
  type TranscriptDetail,
  type PastSession,
  type TmuxWindow,
} from '../src/host-sessions/protocol.ts'
import { commandIn } from '../src/host-sessions/shell.ts'
import { allowText, BlockedCalls } from './claude/blocked.ts'
import type { ClaudeProfiles } from './claude/profiles.ts'
import type { ModelFacts } from './claude/models.ts'
import type { PastSessions } from './claude/past.ts'
import { isPictureName } from './claude/pictures.ts'
import type { Terminals } from './claude/terminals.ts'
import type { SandboxState } from './claude/sandbox.ts'
import { pictureType, saveAttachments, withFiles } from './host-sessions/files.ts'
import { mountFiles } from './host-sessions/file-routes.ts'
import { BusyError, UnsupportedError, type HostSession } from './host-sessions/host-session.ts'
import type { Line } from './host-sessions/lines.ts'
import type { AgentName, AgentPrograms } from './host-sessions/agent-updates.ts'
import { marksError } from './host-sessions/marks.ts'
import { reopenIn, Restarts, type Installed, type Restart } from './host-sessions/restarts.ts'
import { promptError, type PromptStore } from './host-sessions/prompts.ts'
import { viewError, type ViewStore } from './host-sessions/views.ts'
import type { Notices } from './notices/notices.ts'
import type { Push } from './notices/push.ts'
import { mountPush, mountSeen, noteSeen } from './notices/push-routes.ts'
import { mountNotices } from './notices/routes.ts'
import { ShellRuns, type StartShell } from './host-sessions/shell.ts'
import { ForkError, type SessionStore } from './host-sessions/store.ts'
import type { AgentWindows } from './host-sessions/windows.ts'
import type { OtherHosts } from './other-hosts/hosts.ts'
import { mountOtherHosts } from './other-hosts/routes.ts'
import { mountFleet } from './fleet/routes.ts'
import type { FleetService } from './fleet/service.ts'
import { opencodeManifest, publicBase } from './gateway/proxy.ts'
import { listedModels, type GatewayDb } from './gateway/store.ts'

export interface AppConfig {
  store: SessionStore
  /** the Claude Code logins on this host; without them there is nothing to choose */
  claudeProfiles?: ClaudeProfiles
  /** the Claude Code sessions in terminals on this host */
  terminals?: Terminals
  /** what one of those did and said last */
  terminalLine?: (id: string) => Line | null
  /** which models a Claude Code login can use, and how much fits into their context */
  claudeModels?: ModelFacts
  /** Codex on the host; its routes (/api/codex) exist only when this is set */
  codexStore?: SessionStore
  /** Codex runs as a service of its own: its sessions can be opened in tmux, too */
  codexWindows?: AgentWindows
  /** Codex's sessions in terminals, those that ended, and subagents */
  codexElsewhere?: AgentElsewhere
  /** what is used of Codex's plan */
  codexPlans?: (fresh: boolean) => Promise<PlanOfLogin[]>
  codexModels?: () => Promise<ModelOption[]>
  /** omp on the host (/api/omp), and the models it can use right now */
  omp?: { store: SessionStore; models: () => Promise<ModelOption[]>; windows?: AgentWindows; elsewhere?: AgentElsewhere }
  /** Google's Antigravity CLI on the host (/api/antigravity), its models and what is used of its plan */
  antigravity?: { store: SessionStore; models: () => Promise<ModelOption[]>; plans: (fresh: boolean) => Promise<PlanOfLogin[]>; windows?: AgentWindows; elsewhere?: AgentElsewhere }
  /** Kimi Code on the host (/api/kimi), its models and what is used of its plan */
  kimi?: { store: SessionStore; models: () => Promise<ModelOption[]>; plans: (fresh: boolean) => Promise<PlanOfLogin[]>; windows?: AgentWindows; elsewhere?: AgentElsewhere }
  /** Grok Build on the host (/api/grok), its models and what is used of its plan */
  grok?: { store: SessionStore; models: () => Promise<ModelOption[]>; plans: (fresh: boolean) => Promise<PlanOfLogin[]>; windows?: AgentWindows; elsewhere?: AgentElsewhere }
  /** extra Host names allowed besides loopback names and *.ts.net (e.g. a custom tailnet domain) */
  allowedHosts?: string[]
  /** expose bypassPermissions (opt-in) */
  allowBypass?: boolean
  /** texts to write from, for every agent here */
  prompts?: PromptStore
  views?: ViewStore
  /** what somebody who isn't looking is told */
  notices?: Notices
  /** calls the phones */
  push?: Push
  /** SparkMan's own folders and files, which hold logins: only Markdown in them is shown to anybody */
  ownPlaces?: string[]
  /** sessions that ended, from Claude Code's history */
  past?: PastSessions
  /** whether Claude can look things up in SparkMan */
  lookups?: () => boolean
  /** whether Claude Code's sandbox works here */
  sandbox?: () => Promise<SandboxState>
  /** Tailscale logins allowed to use the agent (lower-case). Empty = no tailnet access. */
  allowedUsers: string[]
  defaultCwd: string
  /** the machine this runs on */
  host?: HostInfo
  /** other machines whose agents are shown here, too */
  otherHosts?: OtherHosts
  agentVersions?: () => Promise<AgentVersions>
  /** updates of the agents' programs, and what runs of them */
  agentPrograms?: AgentPrograms
  installed?: Installed
  runningVersion?: (pid: number, agent: AgentName) => Promise<string | null>
  restarts?: Restarts
  /** how a command that somebody runs in a session is started; the simulator brings its own */
  startShell?: StartShell
  fake: boolean
  /** directory with the built SPA (index.html); omitted in dev */
  staticDir?: string
  /** what Claude Code in a terminal on this host can look up here */
  fleetMcp?: FleetMcp
  /** username/password sign-in; when set, every /api route but /api/auth/* needs a session cookie */
  auth?: AuthStore
  /** the live fleet (phase 2); /api/fleet exists only when set, otherwise the UI runs the simulator */
  fleet?: FleetService
  /** gateway state (routes, keys, request rows) shared with the sparkman-gateway process */
  gateway?: GatewayDb
  /** override for tests; default inspects the socket */
  isLoopback?: (c: Context) => boolean
}

type Env = { Variables: { user: string | null } }

/** An agent's sessions on this host that weren't started here, as far as its own records tell; Claude's are in `Terminals`. */
export interface AgentElsewhere {
  /** in terminals outside tmux */
  list(): TerminalSession[]
  /** those that ended */
  past(): PastSession[]
  /** why a session can't be used here right now */
  holds(id: string): string | null
  feed(id: string, agent?: string): { all(): Promise<EventEnvelope[]>; eventsAfter(after: number): EventEnvelope[]; subscribe(fn: (env: EventEnvelope) => void): () => void; model: string | null } | null
  subagents(id: string): SubagentInfo[]
  running(id: string): number
  resume(id: string): HostSession
  take(id: string, wait: boolean): Promise<void>
  cancel(id: string): void
}

/** Per-agent differences in the session API. */
interface AgentRoutes {
  isMode: (v: unknown) => v is HostMode
  /** the no-guardrails mode, only offered when SPARKMAN_ALLOW_BYPASS=1; left out by an agent that has none */
  optInMode?: HostMode
  optInLabel?: string
  canFork: boolean
  /** what a new session can start with, where that has to be picked */
  models?: () => Promise<ModelOption[]>
  /** what it can start with instead of its usual one, for a login */
  choices?: (profile?: string) => Promise<ModelOption[]>
  /** its sessions can be open in tmux and here at the same time */
  windows?: AgentWindows
  /** those of its sessions that weren't started here */
  elsewhere?: AgentElsewhere
  /** what is used of its plan; Claude's come from its logins */
  plans?: (fresh: boolean) => Promise<PlanOfLogin[]>
}

/** how long somebody waits for a session to be back in its window */
const SOON_MS = 12_000

const CLAUDE_ROUTES: AgentRoutes = { isMode: isClaudeMode, optInMode: 'bypassPermissions', optInLabel: 'Bypass mode', canFork: true }
const CODEX_ROUTES: AgentRoutes = { isMode: isCodexMode, optInMode: 'full-access', optInLabel: 'Full access', canFork: true }
const OMP_ROUTES: AgentRoutes = { isMode: isOmpMode, optInMode: 'never-ask', optInLabel: 'Never ask', canFork: true }
const ANTIGRAVITY_ROUTES: AgentRoutes = { isMode: isAntigravityMode, canFork: false }
const KIMI_ROUTES: AgentRoutes = { isMode: isKimiMode, optInMode: 'auto', optInLabel: 'Never ask', canFork: true }
const GROK_ROUTES: AgentRoutes = { isMode: isGrokMode, optInMode: 'always-approve', optInLabel: 'Never ask', canFork: true }

/** What is wrong with the name for a new session; null also when there is none. */
const nameError = (name: unknown): string | null =>
  name !== undefined && (typeof name !== 'string' || !name.trim() || name.length > MAX_TITLE || /\p{Cc}/u.test(name)) ? `A name has 1 to ${MAX_TITLE} characters` : null

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])
const LOOPBACK_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]', '::1'])

/** Hostname from a Host header or Origin URL, lower-cased, without port. */
function hostnameOf(value: string | undefined, isOrigin = false): string | null {
  if (!value) return null
  try {
    return new URL(isOrigin ? value : `http://${value}`).hostname.toLowerCase()
  } catch {
    return null
  }
}

function socketIsLoopback(c: Context): boolean {
  try {
    const addr = getConnInfo(c).remote.address
    return addr !== undefined && LOOPBACK.has(addr)
  } catch {
    return false
  }
}

const HEARTBEAT_MS = 15_000
// the API's 5 MB image limit applies to the base64 payload
/** a message with everything that comes with it, as base64 */
const MAX_MESSAGE_BYTES = 64 * 1024 * 1024
/** characters typed into a terminal for one message, and for an answer to a question there */
const MAX_TYPED = 20_000
const TOO_LONG = `That is too long to type into a terminal: ${MAX_TYPED.toLocaleString('en-US')} characters at most. Attach it as a file instead.`
const MAX_ANSWER = 2000
const MAX_FILE_BASE64 = Math.ceil((MAX_FILE_BYTES * 4) / 3) + 4
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])

const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isImage = (v: unknown): v is ImageAttachment =>
  isPlainObject(v) && IMAGE_TYPES.has(v.mediaType as string) && typeof v.data === 'string' && v.data.length > 0 && v.data.length <= MAX_IMAGE_BASE64 && /^[A-Za-z0-9+/]+=*$/.test(v.data)
const isFile = (v: unknown): v is FileAttachment =>
  isPlainObject(v) && typeof v.name === 'string' && v.name.trim() !== '' && v.name.length <= 500 && typeof v.data === 'string' && v.data.length <= MAX_FILE_BASE64 && /^[A-Za-z0-9+/]*=*$/.test(v.data)

function isDirectory(p: string): boolean {
  try {
    return statSync(p).isDirectory()
  } catch {
    return false
  }
}

function validateOptions(o: CreateSessionBody['options']): string | null {
  if (o === undefined) return null
  if (!isPlainObject(o)) return 'options must be an object'
  if (o.effort !== undefined && !EFFORTS.includes(o.effort as Effort)) return 'Unknown effort level'
  if (o.maxBudgetUsd !== undefined && !(typeof o.maxBudgetUsd === 'number' && o.maxBudgetUsd > 0 && o.maxBudgetUsd <= 1000)) return 'Budget must be between $0 and $1000'
  if (o.tokenBudget !== undefined && !(Number.isInteger(o.tokenBudget) && (o.tokenBudget as number) >= MIN_TOKEN_BUDGET && (o.tokenBudget as number) <= 100_000_000)) return `A token budget is at least ${MIN_TOKEN_BUDGET.toLocaleString('en-US')}`
  if (o.fallbackModel !== undefined && !FALLBACK_MODELS.some((m) => m === o.fallbackModel)) return 'Unknown fallback model'
  if (o.sandbox !== undefined && typeof o.sandbox !== 'boolean') return 'sandbox must be a boolean'
  if (o.lookup !== undefined && typeof o.lookup !== 'boolean') return 'lookup must be a boolean'
  if (o.lookupOnly !== undefined && typeof o.lookupOnly !== 'boolean') return 'lookupOnly must be a boolean'
  if (o.additionalDirectories !== undefined) {
    if (!Array.isArray(o.additionalDirectories) || o.additionalDirectories.length > 20) return 'additionalDirectories must be a list'
    for (const d of o.additionalDirectories) {
      if (typeof d !== 'string' || !path.isAbsolute(d)) return 'Additional directories must be absolute paths'
      if (!isDirectory(d)) return `No such directory: ${d}`
    }
  }
  return null
}

export function createApp(cfg: AppConfig): Hono<Env> {
  const app = new Hono<Env>()
  const restarts = cfg.restarts ?? new Restarts()
  const isLoopback = cfg.isLoopback ?? socketIsLoopback

  const extraHosts = new Set((cfg.allowedHosts ?? []).map((h) => h.toLowerCase()))
  const hostAllowed = (h: string | null) => h !== null && (LOOPBACK_HOSTNAMES.has(h) || h.endsWith('.ts.net') || extraHosts.has(h))

  // text shrinks to a fraction on its way to the browser; streams, pictures and small answers go out as they are
  app.use(compress())

  // Auth, in order:
  // 1. Every request must arrive on a loopback socket (the server binds 127.0.0.1; tailscale serve
  //    connects from loopback), so a forged identity header from the network is never honoured.
  // 2. Host (and Origin, when sent) must be a loopback name, a *.ts.net tailnet name, or configured:
  //    this defeats DNS rebinding, where a hostile page re-points its own hostname at 127.0.0.1.
  // 3. State-changing requests must be JSON, which browsers cannot send cross-origin without a
  //    CORS preflight (and this server answers no preflights).
  // 4. `tailscale serve` stamps Tailscale-User-Login; it must be on the allow-list. Header-less
  //    requests are accepted only when not proxied (no X-Forwarded-For) — i.e. on the host itself.
  app.use('/api/*', async (c, next) => {
    if (!isLoopback(c)) return c.json({ error: 'Forbidden: connect through tailscale serve.' }, 403)
    // node-server builds c.req.url from the Host header
    if (!hostAllowed(new URL(c.req.url).hostname.toLowerCase())) return c.json({ error: 'Forbidden host. Add it to SPARKMAN_ALLOWED_HOSTS if this is your tailnet name.' }, 403)
    const origin = c.req.header('origin')
    if (origin && !hostAllowed(hostnameOf(origin, true))) return c.json({ error: 'Forbidden origin.' }, 403)
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD' && !c.req.header('content-type')?.toLowerCase().startsWith('application/json')) {
      return c.json({ error: 'Content-Type must be application/json.' }, 415)
    }
    const login = c.req.header('tailscale-user-login')?.trim().toLowerCase()
    if (login) {
      // with sign-in on, an empty allow-list admits any tailnet login (the password is the gate)
      const listed = cfg.allowedUsers.includes(login) || (cfg.auth !== undefined && cfg.allowedUsers.length === 0)
      if (!listed) {
        return c.json({ error: cfg.allowedUsers.length === 0 ? 'Tailnet access is disabled: set SPARKMAN_ALLOWED_USERS on the host.' : `${login} is not allowed to use this SparkMan host.` }, 403)
      }
      c.set('user', login)
    } else {
      if (c.req.header('x-forwarded-for')) return c.json({ error: 'Forbidden: connect through tailscale serve as an allowed user.' }, 403)
      c.set('user', null)
    }
    // 5. Username/password session (when configured), except for the sign-in endpoints themselves.
    if (cfg.auth && !c.req.path.startsWith('/api/auth/')) {
      const user = cfg.auth.check(getCookie(c, SESSION_COOKIE))
      if (!user) return c.json({ error: 'Sign in to SparkMan.' }, 401)
      c.set('user', user)
    }
    await next()
  })

  if (cfg.push) app.use('/api/*', noteSeen(cfg.push))

  if (cfg.auth) {
    const auth = cfg.auth
    const secure = (c: Context) => new URL(c.req.url).hostname.endsWith('.ts.net') || c.req.header('x-forwarded-proto') === 'https'
    app.get('/api/auth/session', (c) => {
      const user = auth.check(getCookie(c, SESSION_COOKIE))
      return c.json({ authEnabled: true, user })
    })
    app.post('/api/auth/login', async (c) => {
      if (auth.throttled()) return c.json({ error: 'Too many attempts. Wait a minute and try again.' }, 429)
      const body = (await c.req.json().catch(() => ({}))) as { username?: unknown; password?: unknown }
      if (typeof body.username !== 'string' || typeof body.password !== 'string' || !body.username || body.password.length > 1024) {
        return c.json({ error: 'Username and password are required.' }, 400)
      }
      const token = auth.login(body.username.trim(), body.password)
      if (!token) return c.json({ error: 'Wrong username or password.' }, 401)
      setCookie(c, SESSION_COOKIE, token, { httpOnly: true, sameSite: 'Strict', path: '/', secure: secure(c), maxAge: SESSION_MAX_AGE_S })
      return c.json({ user: body.username.trim() })
    })
    app.post('/api/auth/logout', (c) => {
      auth.logout(getCookie(c, SESSION_COOKIE))
      deleteCookie(c, SESSION_COOKIE, { path: '/', secure: secure(c) })
      return c.json({ ok: true })
    })
  } else {
    app.get('/api/auth/session', (c) => c.json({ authEnabled: false, user: c.get('user') }))
  }

  /** The session API for one host agent, mounted under `base`. */
  /** Before a stream ends here: the browser asks for the rest right away, from the last number it has. */
  const comeBack = (stream: SSEStreamingApi) => stream.writeSSE({ event: 'ping', data: '', retry: 500 })

  /** Sends what a conversation says from `after` on, and then whatever it says next, until the page goes away. */
  const follow = (
    c: Context<Env>,
    source: { eventsAfter(after: number): EventEnvelope[]; subscribe(fn: (env: EventEnvelope) => void, ended?: () => void): () => void },
    after: number,
    /** tells what else changes: it goes along as `terminals` */
    watch?: (fn: (sessions: TerminalSession[]) => void) => () => void,
  ) =>
    streamSSE(c, async (stream) => {
      const backlog: EventEnvelope[] = source.eventsAfter(after)
      let wake: (() => void) | null = null
      let closed = false
      let ended = false
      let changed: TerminalSession[] | null = null
      const unwatch = watch?.((sessions) => {
        changed = sessions
        wake?.()
      })
      const unsubscribe = source.subscribe(
        (env) => {
          backlog.push(env)
          wake?.()
        },
        () => {
          ended = true
          wake?.()
        },
      )
      stream.onAbort(() => {
        closed = true
        wake?.()
      })
      try {
        while (!closed) {
          while (backlog.length > 0 && !closed) {
            const env = backlog.shift()!
            await stream.writeSSE({ id: String(env.seq), data: JSON.stringify(env) })
          }
          if (changed && !closed) {
            const data = JSON.stringify(changed)
            changed = null
            await stream.writeSSE({ event: 'terminals', data })
          }
          // more came in while that was on its way
          if (!ended && (backlog.length > 0 || changed)) continue
          if (ended && !closed) await comeBack(stream)
          if (closed || ended) break
          const woke = await new Promise<boolean>((resolve) => {
            const timer = setTimeout(() => resolve(false), HEARTBEAT_MS)
            wake = () => {
              clearTimeout(timer)
              resolve(true)
            }
          })
          wake = null
          if (!woke && !closed) await stream.writeSSE({ event: 'ping', data: '' })
        }
      } finally {
        unsubscribe()
        unwatch?.()
      }
    })

  /** What somebody saves on the host, to have it on every device. */
  function mountSaved<T extends { id: string }, B>(at: string, saved: { list(): T[]; save(body: B, id?: string): T[] | null; remove(id: string): T[] }, wrongWith: (body: unknown) => string | null, gone: string): void {
    const answer = (c: Context<Env>, fn: () => T[] | null) => {
      try {
        const all = fn()
        return all ? c.json(all) : c.json({ error: gone }, 404)
      } catch (err) {
        return c.json({ error: err instanceof Error ? err.message : String(err) }, err instanceof RangeError ? 409 : 500)
      }
    }
    const save = async (c: Context<Env>, id?: string) => {
      const body: unknown = await c.req.json().catch(() => null)
      const wrong = wrongWith(body)
      return wrong ? c.json({ error: wrong }, 400) : answer(c, () => saved.save(body as B, id))
    }
    app.get(at, (c) => answer(c, () => saved.list()))
    app.post(at, (c) => save(c))
    app.put(`${at}/:id`, (c) => save(c, c.req.param('id')))
    app.delete(`${at}/:id`, (c) => answer(c, () => saved.remove(c.req.param('id'))))
  }

  /** the simulator's sessions run in folders that never were */
  const hasFolder = (dir: string) => isDirectory(dir) || (cfg.fake && dir.startsWith('/srv/'))
  function mountAgent(base: string, store: SessionStore, agent: AgentRoutes, profiles?: ClaudeProfiles, terminals?: Terminals): void {
    const { models, windows, plans, elsewhere } = agent
    const reason = (err: unknown) => (err instanceof Error ? err.message : String(err))
    const sandbox = async (): Promise<SandboxState> => (base === '/api/claude' && (await cfg.sandbox?.())) || {}
    const lookups = () => base === '/api/claude' && cfg.lookups?.() === true
    app.get(`${base}/health`, async (c) => {
      const { off, note } = await sandbox()
      return c.json<HealthResponse>({ ok: true, user: c.get('user'), fake: cfg.fake, defaultCwd: cfg.defaultCwd, allowBypass: cfg.allowBypass === true, ...(lookups() ? { lookups: true } : {}), ...(windows ? { windows: true } : {}), sandboxOff: off, sandboxNote: note, ...(cfg.host ? { host: cfg.host } : {}) })
    })

    const modeAllowed = (mode: unknown) => agent.isMode(mode) && (mode !== agent.optInMode || cfg.allowBypass === true)
    const BYPASS_OFF = `${agent.optInLabel} is disabled on this host (set SPARKMAN_ALLOW_BYPASS=1 to enable it).`

    /** What the list shows of a session beside itself: a line about it, and how it is marked. */
    const listed = (id: string, line: Line | null, state: 'asks' | 'working' | 'idle', at: number, empty = false): Listed => {
      const now = line?.now(state)
      return { ...(now ? { line: now } : {}), ...store.marks.of(id, { saidAt: line?.saidAt, wroteAt: line?.wroteAt, at, empty }) }
    }
    /** what sessions that are starting in tmux are told as soon as they are up */
    const firsts = new Map<string, { text: string; failed?: string }>()
    const agentName = base.slice('/api/'.length) as AgentName
    /** a session whose window runs an older version of the agent than there is by now */
    const updateOf = (id: string, runs: string | null | undefined): Pick<SessionSummary, 'update' | 'restartFailed'> => {
      const [newer, restart, failed] = [cfg.installed?.newer(agentName, runs), restarts.of(id), restarts.failed(id)]
      const said = failed ? { restartFailed: failed } : {}
      return newer && (restart || !store.marks.skips(id, newer.to)) ? { update: { ...newer, ...(restart ? { restart } : {}) }, ...said } : said
    }
    const inTerminal = (t: TerminalSession): TerminalSession => ({ ...t, ...updateOf(t.id, t.tmux && t.version), ...(firsts.has(t.id) ? { first: firsts.get(t.id)!.text, firstFailed: firsts.get(t.id)!.failed } : {}), ...listed(t.id, cfg.terminalLine?.(t.id) ?? null, t.state === 'waiting' ? 'asks' : t.state === 'working' ? 'working' : 'idle', t.since) })

    const choices = models ?? agent.choices
    /** What is wrong with the model for a new session; null when it can be used. */
    const modelError = async (model: unknown, profile?: string) => (model === undefined || (await choices?.(profile).catch(() => []))?.some((m) => m.value === model) ? null : 'This model can’t be used right now.')
    if (choices) app.get(`${base}/models`, (c) => choices(c.req.query('profile')).then((all) => c.json<ModelOption[]>(all), (err: unknown) => c.json({ error: reason(err) }, 500)))
    if (plans) app.get(`${base}/plans`, (c) => plans(c.req.query('fresh') === '1').then((all) => c.json<PlanOfLogin[]>(all), (err: unknown) => c.json({ error: reason(err) }, 500)))

    app.post(`${base}/marks/:id`, async (c) => {
      const body: unknown = await c.req.json().catch(() => null)
      const wrong = marksError(body)
      if (wrong || !/^[\w-]{1,80}$/.test(c.req.param('id'))) return c.json({ error: wrong ?? 'No such session' }, 400)
      store.marks.set(c.req.param('id'), body as MarksBody)
      return c.json({ ok: true })
    })

    app.post(`${base}/names/:id`, async (c) => {
      const id = c.req.param('id')
      const { title } = (await c.req.json().catch(() => ({}))) as { title?: unknown }
      const name = typeof title === 'string' ? title.replace(/\s+/g, ' ').trim() : ''
      if (!name || name.length > MAX_TITLE) return c.json({ error: `A name has 1 to ${MAX_TITLE} characters` }, 400)
      if (elsewhere?.holds(id)) return c.json({ error: 'A session in a terminal outside tmux can’t be renamed from here.' }, 409)
      // one that ended gets its name here, and is kept here for it
      if (!store.has(id) && elsewhere?.past().some((s) => s.id === id)) elsewhere.resume(id)
      if (!store.has(id) && !terminals?.knows(id) && terminals?.startedAt(id) == null) return c.json({ error: 'No such session' }, 404)
      try {
        // first: a window that can't take it keeps its name, and then so does the list
        await terminals?.rename(id, name)
      } catch (err) {
        return c.json({ error: err instanceof Error ? err.message : String(err) }, err instanceof BusyError ? 409 : 500)
      }
      store.rename(id, name)
      if (store.has(id)) store.get(id)?.renamed?.()
      return c.json({ ok: true })
    })

    app.get(`${base}/sessions`, async (c) => {
      await windows?.look()
      const open = new Set((terminals ?? elsewhere)?.list().map((t) => t.id))
      if (terminals) store.yieldTo(terminals.open())
      return c.json(await Promise.all(
        store
          .list()
          .filter((x) => !open.has(x.id) || x.state === 'running')
          .map(async (x): Promise<SessionSummary> => {
            const { asks, since } = store.activity(x.id)
            const subagents = elsewhere ? elsewhere.running(x.id) : since === null ? 0 : (terminals?.subagents(x.id, since).filter((a) => a.state === 'running').length ?? 0)
            const line = store.lineOf(x.id)
            const working = x.state === 'running'
            const key = windows?.keyOf(x)
            const window = windows?.of(key)
            const pid = window && key !== undefined ? windows!.pidOf(key) : null
            return {
              ...x,
              ...(window ? { window } : {}),
              ...updateOf(x.id, pid === null ? null : await cfg.runningVersion?.(pid, agentName)),
              ...(asks ? { asks } : {}),
              ...(subagents ? { subagents } : {}),
              ...(working && line.wroteAt ? { since: line.wroteAt } : {}),
              ...listed(x.id, line, asks ? 'asks' : working ? 'working' : 'idle', x.updatedAt, !line.saidAt && !line.wroteAt),
            }
          }),
      ))
    })

    /** What is wrong with where and how a new session should run; null when nothing is. */
    const cannotStart = ({ mode, cwd, profile, options }: CreateSessionBody): string | null => {
      if (mode !== undefined && !agent.isMode(mode)) return 'Unknown permission mode'
      if (mode !== undefined && !modeAllowed(mode)) return BYPASS_OFF
      if (cwd !== undefined) {
        if (typeof cwd !== 'string' || !path.isAbsolute(cwd.trim())) return 'Working directory must be an absolute path'
        if (!hasFolder(cwd.trim())) return `No such directory: ${cwd.trim()}`
      }
      if (profile !== undefined && !profiles?.list().some((p) => p.name === profile)) return 'No such profile on this host'
      return validateOptions(options)
    }

    app.post(`${base}/sessions`, async (c) => {
      const body = (await c.req.json().catch(() => ({}))) as CreateSessionBody
      const wrong = cannotStart(body)
      if (wrong) return c.json({ error: wrong }, 400)
      const badModel = await modelError(body.model, body.profile)
      if (badModel) return c.json({ error: badModel }, 400)
      const noSandbox = body.options?.sandbox ? (await sandbox()).off : undefined
      if (noSandbox) return c.json({ error: `The sandbox isn’t available: ${noSandbox}` }, 400)
      if (body.options?.lookupOnly && !lookups()) return c.json({ error: 'Nothing can be looked up in SparkMan here.' }, 400)
      const { tmux, ...rest } = body
      const badName = tmux === undefined ? null : windows ? nameError(tmux?.name) : 'Sessions can’t be opened in tmux from here.'
      if (badName) return c.json({ error: badName }, 400)
      if (!tmux || !windows) return c.json(store.create(rest).summary, 201)
      try {
        await windows.check()
      } catch (err) {
        return c.json({ error: err instanceof Error ? err.message : String(err) }, 409)
      }
      const session = store.create(rest)
      const name = tmux.name?.trim() || path.basename(session.summary.cwd) || windows.otherwise
      store.rename(session.id, name)
      try {
        const window = await openWindow(session, name)
        return c.json({ ...session.summary, window }, 201)
      } catch (err) {
        // nothing was said in it, and nobody has seen it
        store.marks.set(session.id, { hidden: true })
        return c.json({ error: err instanceof Error ? err.message : String(err) }, err instanceof BusyError ? 409 : 500)
      }
    })

    /** Opens a session in tmux as well; it stays open here. */
    const openWindow = async (session: HostSession, name: string): Promise<TmuxWindow> => {
      if (!windows || !session.share) throw new UnsupportedError('Opening a session in tmux')
      const { cwd } = session.summary
      if (!hasFolder(cwd)) throw new BusyError(`Its folder is gone: ${cwd}`)
      return windows.open(await session.share(), name, cwd)
    }

    /**
     * The session as it is now: with what was said in a terminal meanwhile, and refused while a terminal has it.
     * Nothing may be awaited between this and the use of what it returns.
     */
    const current = async (id: string) => {
      if (terminals && store.has(id)) {
        await terminals.settle(id)
        const feed = store.get(id)?.summary.state === 'running' ? null : terminals.feed(id)
        // one that can't be read now is read the next time
        const events = (await feed?.all().catch(() => undefined)) ?? []
        const held = terminals.holds(id)
        // a second process would write the same conversation
        if (held) throw new BusyError(held)
        store.catchUp(id, events, feed?.terminal)
      }
      const there = store.has(id) ? elsewhere?.holds(id) : null
      if (there) throw new BusyError(there)
      return store.get(id)
    }

    app.get(`${base}/sessions/:id`, async (c) => {
      const id = c.req.param('id')
      try {
        // one that is at work here can always be looked at
        const session = store.get(id)?.summary.state === 'running' ? store.get(id) : await current(id)
        return session ? c.json<SessionDetail>({ session: session.summary, events: session.allEvents() }) : c.json({ error: 'Session not found' }, 404)
      } catch (err) {
        return c.json({ error: err instanceof Error ? err.message : String(err) }, err instanceof BusyError ? 409 : 500)
      }
    })

    app.get(`${base}/sessions/:id/stream`, async (c) => {
      const id = c.req.param('id')
      if (!store.has(id)) return c.json({ error: 'Session not found' }, 404)
      const after = Math.max(Number(c.req.query('after') ?? 0) || 0, Number(c.req.header('last-event-id') ?? 0) || 0)
      if (terminals?.holds(id) && store.get(id)?.summary.state !== 'running') {
        // a page that was left open: nothing to say until the session is back
        return streamSSE(c, async (stream) => {
          let closed = false
          stream.onAbort(() => {
            closed = true
          })
          for (let s = 1; !closed && terminals.holds(id); s++) {
            await stream.sleep(1000)
            if (s % (HEARTBEAT_MS / 1000) === 0) await stream.writeSSE({ event: 'ping', data: '' })
            await terminals.settle(id)
          }
          if (!closed) await comeBack(stream)
        })
      }
      const session = (await current(id).catch(() => null)) ?? store.get(id)
      return session ? follow(c, shells.along(id, blocked?.along(id, session, after) ?? session, after), after) : c.json({ error: 'Session not found' }, 404)
    })

    type Ctx = Context<Env>
    type Session = NonNullable<ReturnType<SessionStore['get']>>
    const fail = (c: Ctx, err: unknown, status: 400 | 500 = 500) => c.json({ error: err instanceof Error ? err.message : String(err) }, status)
    const readBody = async <T,>(c: Ctx) => (await c.req.json().catch(() => ({}))) as Partial<T>
    /** Look up the session, run `fn`, and map thrown errors to a JSON 500. `asItIs`: also while a terminal has it. */
    const withSession = (fn: (c: Ctx, s: Session) => Promise<Response> | Response, asItIs = false) => async (c: Ctx) => {
      const id = c.req.param('id') ?? ''
      if (!store.has(id)) return c.json({ error: 'Session not found' }, 404)
      try {
        // first all of the message: the session can move while a large one arrives
        if (c.req.method === 'POST') await c.req.text()
        if (c.req.method === 'POST' && restarts.of(id) === 'now') throw new BusyError('It is starting anew in its window. Try again in a moment.')
        const session = asItIs ? store.get(id) : await current(id)
        if (!session) return c.json({ error: 'Session not found' }, 404)
        return await fn(c, session)
      } catch (err) {
        if (err instanceof UnsupportedError) return c.json({ error: err.message }, 501)
        if (err instanceof BusyError) return c.json({ error: err.message }, 409)
        return fail(c, err)
      }
    }

    /** How a session closes and opens again in its window; null when it has none. */
    const restartOf = (id: string): Restart | null => {
      if (terminals) return terminals.done(id) === null ? null : { done: () => terminals.done(id), run: () => terminals.reopen(id) }
      const windowOf = () => {
        const summary = store.list().find((s) => s.id === id)
        return summary && windows?.of(windows.keyOf(summary)) ? summary : null
      }
      if (!windows || !windowOf()) return null
      return {
        done: () => {
          const { tasks, asks } = store.activity(id)
          return windowOf() && store.get(id)?.summary.state !== 'running' && tasks === 0 && !asks
        },
        run: () => reopenIn(windows, store.get(id)!, (session) => openWindow(session, session.summary.title)),
      }
    }
    app.post(`${base}/restart/:id`, async (c) => {
      const id = c.req.param('id')
      const { when } = await readBody<RestartBody>(c)
      if (when !== 'now' && when !== 'done' && when !== 'never') return c.json({ error: 'when must be now, done or never' }, 400)
      if (when === 'never') {
        restarts.cancel(id)
        return c.json({ ok: true })
      }
      await windows?.look(true)
      const its = restartOf(id)
      if (!its) return c.json({ error: 'That session isn’t open in tmux any more.' }, 409)
      if (!restarts.ask(id, when === 'done', its)) return c.json({ error: 'It is at work, or something in it waits for an answer.' }, 409)
      // it takes a few seconds, unless it asks something on the way up
      for (const until = Date.now() + SOON_MS; when === 'now' && restarts.of(id) === 'now' && Date.now() < until; ) await new Promise((r) => setTimeout(r, 50))
      const failed = when === 'now' ? restarts.failed(id) : undefined
      return failed ? c.json({ error: failed }, 409) : c.json({ ok: true })
    })

    /** commands that people run in the sessions here */
    const shells = new ShellRuns(cfg.startShell)
    /** what auto mode refused: only Claude Code has that, and writes it down */
    const blocked = terminals ? new BlockedCalls((id) => terminals.logs(id)) : null
    /** The command in a message that is meant as one; what else is wrong with it. */
    const commandOf = (m: Pick<SendMessageBody, 'text' | 'images' | 'files'>, shell: unknown): { command?: string; wrong?: string } => {
      if (shell !== true) return {}
      const command = commandIn(m.text)
      if (command === null) return { wrong: 'A command begins with !' }
      if ((m.images?.length ?? 0) + (m.files?.length ?? 0) > 0) return { wrong: 'Files can’t go along with a command.' }
      return command.length > MAX_TYPED ? { wrong: TOO_LONG } : { command }
    }

    const messageLimit = bodyLimit({ maxSize: MAX_MESSAGE_BYTES, onError: (c) => c.json({ error: 'That is too much for one message: about 48 MB of files at most.' }, 413) })
    /** A message with what is attached to it, or what is wrong with it. */
    const checkMessage = ({ text, images = [], files = [] }: Partial<SendMessageBody>): string | Required<Omit<SendMessageBody, 'shell'>> => {
      if (typeof text !== 'string') return 'Message text is required'
      if (!Array.isArray(images) || !Array.isArray(files) || images.length + files.length > MAX_ATTACHMENTS) return `Attach at most ${MAX_ATTACHMENTS} files`
      if (!images.every(isImage)) return 'Images must be PNG, JPEG, GIF or WebP, about 3.7 MB at most'
      if (!files.every(isFile)) return `Files must have a name and be ${MAX_FILE_BYTES / 1024 / 1024} MB at most`
      return text.trim() || images.length + files.length > 0 ? { text, images, files } : 'Message text is required'
    }
    const readMessage = async (c: Ctx) => checkMessage(await readBody<SendMessageBody>(c))

    app.post(
      `${base}/sessions/:id/messages`,
      messageLimit,
      withSession(async (c, session) => {
        const m = await readMessage(c)
        if (typeof m === 'string') return c.json({ error: m }, 400)
        const { command, wrong } = commandOf(m, (await readBody<SendMessageBody>(c)).shell)
        if (wrong) return c.json({ error: wrong }, 400)
        const { id } = session
        if (command !== undefined) {
          const { cwd, options } = session.summary
          if (options.lookupOnly) throw new BusyError('This session only looks things up: it has no commands.')
          if (!hasFolder(cwd)) throw new BusyError(`Its folder is gone: ${cwd}`)
          shells.run(id, command, cwd, async (text) => {
            const now = await current(id)
            if (!now) throw new BusyError('The session is gone.')
            now.send(text)
          })
          return c.json({ ok: true }, 202)
        }
        shells.forget(id)
        session.send(m.text, m.images, saveAttachments(store.filesDir(session.id), m.images, m.files))
        return c.json({ ok: true }, 202)
      }),
    )

    app.post(`${base}/shell/:id/stop`, async (c) => {
      try {
        return (await shells.stop(c.req.param('id'))) ? c.json({ ok: true }) : c.json({ error: 'It has ended already.' }, 409)
      } catch (err) {
        return c.json({ error: reason(err) }, err instanceof BusyError ? 409 : 500)
      }
    })

    if (blocked && terminals)
      app.post(`${base}/blocked/:id/:call/retry`, async (c) => {
        const { id } = c.req.param()
        try {
          const call = await blocked.find(id, c.req.param('call'))
          if (!call) return c.json({ error: 'It isn’t blocked any more.' }, 409)
          if (terminals.startedAt(id) !== null) {
            // not on Claude Code's own list: somebody's word for it, as it would be typed there
            if (!(await terminals.retry(id, call.command))) await terminals.send(id, allowText(call), [])
          } else {
            const session = await current(id)
            if (!session) return c.json({ error: 'Session not found' }, 404)
            session.send(allowText(call))
          }
          blocked.allowed(id, call)
          return c.json({ ok: true })
        } catch (err) {
          return c.json({ error: reason(err) }, err instanceof BusyError ? 409 : 500)
        }
      })

    // the pictures and files that came with messages, and the pictures Claude looked at; only pictures are ever shown, the rest is handed over as a download
    app.get(`${base}/sessions/:id/files/:name`, async (c) => {
      const { id, name } = c.req.param()
      if (!(store.has(id) || (terminals && (terminals.startedAt(id) !== null || terminals.knows(id)))) || name !== path.basename(name) || name.startsWith('.')) return c.json({ error: 'File not found' }, 404)
      let data: Buffer | undefined
      try {
        data = readFileSync(path.join(store.filesDir(id), name))
      } catch {
        if (isPictureName(name)) data = (await terminals?.picture(id, name, c.req.query('agent')))?.data
      }
      if (!data) return c.json({ error: 'File not found' }, 404)
      const type = pictureType(name)
      return c.body(new Uint8Array(data), 200, {
        'content-type': type ?? 'application/octet-stream',
        'content-disposition': type ? 'inline' : `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
        'x-content-type-options': 'nosniff',
        'content-security-policy': "default-src 'none'; sandbox",
        'cache-control': 'private, max-age=86400',
      })
    })

    mountFiles(app, base, {
      own: cfg.ownPlaces ?? [],
      filesDir: (id) => store.filesDir(id),
      conversation: async (id, agent) => {
        const own = agent === undefined && (terminals?.startedAt(id) ?? null) === null && !elsewhere?.holds(id) ? store.get(id) : null
        if (own) return { events: own.allEvents(), cwd: own.summary.cwd }
        const events = await (terminals ?? elsewhere)?.feed(id, agent)?.all()
        if (!events) return null
        const known = [(terminals ?? elsewhere)?.list(), store.list(), terminals ? cfg.past?.list(() => false) : elsewhere?.past()].flatMap((list) => list?.find((s) => s.id === id) ?? [])
        return { events, cwd: known[0]?.cwd ?? cfg.defaultCwd }
      },
    })

    if (windows) {
      app.post(
        `${base}/sessions/:id/window`,
        withSession(async (c, session) => c.json<TmuxWindow>(await openWindow(session, session.summary.title))),
      )
    }

    app.post(
      `${base}/sessions/:id/permissions/:requestId`,
      withSession(async (c, session) => {
        const body = await readBody<PermissionDecisionBody>(c)
        if (body.behavior !== 'allow' && body.behavior !== 'deny') return c.json({ error: 'behavior must be allow or deny' }, 400)
        const known = isClaudeMode(body.mode) || isKimiMode(body.mode) || isGrokMode(body.mode)
        if (body.mode !== undefined && !(known && modeAllowed(body.mode))) return c.json({ error: known && agent.isMode(body.mode) ? BYPASS_OFF : 'Unknown permission mode' }, 400)
        if (body.updatedInput !== undefined && !isPlainObject(body.updatedInput)) return c.json({ error: 'updatedInput must be an object' }, 400)
        const ok = session.decide(c.req.param('requestId') ?? '', {
          behavior: body.behavior,
          ...(typeof body.message === 'string' ? { message: body.message } : {}),
          ...(body.updatedInput ? { updatedInput: body.updatedInput } : {}),
          ...(body.mode ? { mode: body.mode } : {}),
          ...(typeof body.choice === 'string' && body.choice ? { choice: body.choice } : {}),
          ...(body.forSession === true ? { forSession: true } : {}),
          ...(body.always === true ? { always: true } : {}),
        })
        return ok ? c.json({ ok: true }) : c.json({ error: 'That permission request is no longer pending' }, 409)
      }, true),
    )

    app.post(
      `${base}/sessions/:id/mode`,
      withSession(async (c, session) => {
        const body = await readBody<SetModeBody>(c)
        if (!agent.isMode(body.mode)) return c.json({ error: 'Unknown permission mode' }, 400)
        if (!modeAllowed(body.mode)) return c.json({ error: BYPASS_OFF }, 400)
        await session.setMode(body.mode)
        return c.json(session.summary)
      }),
    )

    app.post(
      `${base}/sessions/:id/model`,
      withSession(async (c, session) => {
        const body = await readBody<SetModelBody>(c)
        // one served here may be called anything, and the session looks whether it is there
        if (typeof body.model !== 'string' || !(agent.models ? /^\S{1,300}$/ : /^[\w.:[\]-]{1,100}$/).test(body.model)) return c.json({ error: 'Unknown model' }, 400)
        await session.setModel(body.model)
        return c.json(session.summary)
      }),
    )

    app.post(
      `${base}/sessions/:id/effort`,
      withSession(async (c, session) => {
        const { effort } = await readBody<SetEffortBody>(c)
        if (!effort || !EFFORTS.includes(effort)) return c.json({ error: 'Unknown effort level' }, 400)
        await session.setEffort(effort)
        return c.json(session.summary)
      }),
    )

    if (elsewhere) {
      const attempt = async (c: Ctx, fn: () => Promise<Response>) => {
        try {
          return await fn()
        } catch (err) {
          return err instanceof BusyError ? c.json({ error: err.message }, 409) : fail(c, err)
        }
      }
      const marked = <T extends TerminalSession | PastSession>(s: T, at: number): T => ({ ...s, ...store.marks.of(s.id, { at, saidAt: s.line?.at }) })
      const inTerminals = () => elsewhere.list().map((t) => marked(t, t.since))
      app.get(`${base}/terminals`, async (c) => {
        await windows?.look()
        return c.json<TerminalSession[]>(inTerminals())
      })
      app.post(`${base}/terminals/:id/take`, (c) =>
        attempt(c, async () => {
          const body = await readBody<TakeOverBody>(c)
          if (typeof body.wait !== 'boolean') return c.json({ error: 'wait must be a boolean' }, 400)
          await elsewhere.take(c.req.param('id'), body.wait)
          return c.json({ ok: true })
        }),
      )
      app.post(`${base}/terminals/:id/cancel`, (c) => {
        elsewhere.cancel(c.req.param('id'))
        return c.json({ ok: true })
      })
      app.get(`${base}/terminals/:id/subagents`, (c) => c.json<SubagentInfo[]>(elsewhere.subagents(c.req.param('id')).slice(0, 200)))
      for (const route of [`${base}/transcripts/:id`, `${base}/transcripts/:id/agents/:agent`]) {
        app.get(route, (c) =>
          attempt(c, async () => {
            const feed = elsewhere.feed(c.req.param('id') ?? '', c.req.param('agent'))
            return feed ? c.json<TranscriptDetail>({ events: await feed.all() }) : c.json({ error: 'No such conversation on this host' }, 404)
          }),
        )
        app.get(`${route}/stream`, (c) =>
          attempt(c, async () => {
            const feed = elsewhere.feed(c.req.param('id') ?? '', c.req.param('agent'))
            if (!feed) return c.json({ error: 'No such conversation on this host' }, 404)
            await feed.all()
            return follow(c, feed, Math.max(Number(c.req.query('after') ?? 0) || 0, Number(c.req.header('last-event-id') ?? 0) || 0))
          }),
        )
      }
      app.get(`${base}/past`, async (c) => {
        await windows?.look()
        return c.json<PastSession[]>(elsewhere.past().map((s) => marked(s, s.updatedAt)))
      })
      const resume = (id: string) => {
        const cwd = elsewhere.past().find((s) => s.id === id)?.cwd
        if (cwd && !isDirectory(cwd)) throw new BusyError(`Its folder is gone: ${cwd}`)
        return elsewhere.resume(id)
      }
      app.post(`${base}/past/:id/resume`, (c) => attempt(c, async () => c.json(resume(c.req.param('id')).summary, 201)))
      app.post(`${base}/past/:id/terminal`, (c) =>
        attempt(c, async () => {
          await windows?.check()
          const session = resume(c.req.param('id'))
          return c.json<TmuxWindow>(await openWindow(session, path.basename(session.summary.cwd)))
        }),
      )
      app.get(`${base}/terminals/:id/context-window`, async (c) => {
        const feed = elsewhere.feed(c.req.param('id'))
        await feed?.all()
        return c.json<ContextWindow>({ maxTokens: feed?.model?.startsWith('gemini-') ? 1_048_576 : null })
      })
    }

    if (terminals) {
      /** since when the session's process runs, in a terminal or here */
      const since = (id: string) => terminals.startedAt(id) ?? store.activity(id).since
      const attempt = async (c: Ctx, fn: () => Promise<Response>) => {
        try {
          return await fn()
        } catch (err) {
          return err instanceof BusyError ? c.json({ error: err.message }, 409) : fail(c, err)
        }
      }
      app.get(`${base}/terminals`, (c) => c.json<TerminalSession[]>(terminals.list().map(inTerminal)))
      /** Types the first message as soon as the window takes one; until then somebody may have to answer something there. */
      const tellFirst = async (id: string, text: string, pictures: string[], shell: boolean) => {
        let tries = 20
        while (terminals.list().some((t) => t.id === id)) {
          const { ready } = await terminals.up(id)
          if (ready)
            try {
              const command = shell ? commandIn(text) : null
              return command === null ? await terminals.send(id, text, pictures) : shells.follow(id, command, await terminals.shell(id, command))
            } catch (err) {
              // something opened in that window just now: nothing was typed yet
              if (!(err instanceof BusyError) || --tries === 0) throw err
            }
          await new Promise((r) => setTimeout(r, 500).unref())
        }
      }
      app.post(`${base}/terminals`, messageLimit, (c) =>
        attempt(c, async () => {
          const { cwd, mode, profile, options, name, model, first } = await readBody<StartInTmuxBody>(c)
          const wrong = cannotStart({ cwd, mode, profile, options })
          if (wrong) return c.json({ error: wrong }, 400)
          const badName = nameError(name)
          if (badName) return c.json({ error: badName }, 400)
          const login = profile ?? profiles?.list()[0]?.name
          if (!login) return c.json({ error: 'Nobody is signed in to Claude Code on this host.' }, 400)
          const badModel = await modelError(model, login)
          if (badModel) return c.json({ error: badModel }, 400)
          const message = first === undefined ? null : checkMessage(first)
          if (typeof message === 'string') return c.json({ error: message }, 400)
          if (message && message.text.length > MAX_TYPED) return c.json({ error: TOO_LONG }, 400)
          const asCommand = message ? commandOf(message, first?.shell) : {}
          if (asCommand.wrong) return c.json({ error: asCommand.wrong }, 400)
          const { effort, fallbackModel, additionalDirectories } = options ?? {}
          const session = await terminals.begin({ cwd: cwd?.trim() ?? cfg.defaultCwd, mode: (mode ?? 'default') as ClaudeMode, profile: login, options: { effort, fallbackModel, additionalDirectories }, ...(name ? { name: name.trim() } : {}), ...(model ? { model } : {}) })
          if (message) {
            const dir = store.filesDir(session.id)
            const saved = saveAttachments(dir, message.images, message.files)
            const text = message.text.trim()
            firsts.set(session.id, { text })
            tellFirst(session.id, withFiles(text, saved.files, true), saved.pictures.map((p) => path.join(dir, p)), asCommand.command !== undefined)
              // its transcript has it a moment later
              .then(() => setTimeout(() => firsts.delete(session.id), 3000).unref())
              // the page puts it back into the message box
              .catch((err: unknown) => firsts.set(session.id, { text, failed: reason(err) }))
          }
          return c.json<TerminalSession>(inTerminal(session), 201)
        }),
      )
      // write to one in tmux, and answer what it asks, where it runs
      app.post(`${base}/terminals/:id/messages`, messageLimit, (c) =>
        attempt(c, async () => {
          const id = c.req.param('id')
          const m = await readMessage(c)
          if (typeof m === 'string') return c.json({ error: m }, 400)
          if (m.text.length > MAX_TYPED) return c.json({ error: TOO_LONG }, 400)
          const { command, wrong } = commandOf(m, (await readBody<SendMessageBody>(c)).shell)
          if (wrong) return c.json({ error: wrong }, 400)
          if (shells.busy(id) && command !== undefined) throw new BusyError('A command is still running in this session. Stop it or wait for it first.')
          // nothing is saved for a window that can't take it
          const { ready, blocked } = await terminals.up(id)
          if (!ready) throw new BusyError(blocked ?? 'Something is open in that window. Answer or close it first, then send your message.')
          const dir = store.filesDir(id)
          const saved = saveAttachments(dir, m.images, m.files)
          if (firsts.get(id)?.failed) firsts.delete(id)
          shells.forget(id)
          if (command !== undefined) {
            shells.follow(id, command, await terminals.shell(id, command))
            return c.json({ ok: true }, 202)
          }
          await terminals.send(id, withFiles(m.text.trim(), saved.files, true), saved.pictures.map((p) => path.join(dir, p)))
          return c.json({ ok: true }, 202)
        }),
      )
      app.post(`${base}/terminals/:id/take-back`, (c) => attempt(c, async () => c.json<TakenBack>(await terminals.takeBack(c.req.param('id')))))
      app.get(`${base}/terminals/:id/screen`, (c) => attempt(c, async () => c.json<TerminalScreen>(await terminals.screen(c.req.param('id')))))
      app.post(`${base}/terminals/:id/answer`, (c) =>
        attempt(c, async () => {
          const { screen, key, words } = await readBody<TerminalAnswerBody>(c)
          if (typeof screen !== 'string' || typeof key !== 'string') return c.json({ error: 'screen and key are required' }, 400)
          if (words !== undefined && (typeof words !== 'string' || !words.trim() || words.length > MAX_ANSWER)) return c.json({ error: `An answer in your own words has 1 to ${MAX_ANSWER} characters` }, 400)
          return c.json<TerminalScreen>(await terminals.answer(c.req.param('id'), screen, key, words))
        }),
      )
      app.post(`${base}/terminals/:id/stop`, (c) =>
        attempt(c, async () => {
          const id = c.req.param('id')
          // what runs there may be somebody's command: that goes back into the box, which has to be empty afterwards
          if (!(await shells.stop(id))) await terminals.stop(id)
          return c.json({ ok: true })
        }),
      )
      app.post(`${base}/terminals/:id/take`, (c) =>
        attempt(c, async () => {
          const body = await readBody<TakeOverBody>(c)
          if (typeof body.wait !== 'boolean') return c.json({ error: 'wait must be a boolean' }, 400)
          await terminals.take(c.req.param('id'), body.wait)
          return c.json({ ok: true })
        }),
      )
      app.post(`${base}/terminals/:id/cancel`, (c) => {
        terminals.cancel(c.req.param('id'))
        return c.json({ ok: true })
      })
      app.get(`${base}/terminals/:id/subagents`, (c) => c.json<SubagentInfo[]>(terminals.subagents(c.req.param('id'), since(c.req.param('id'))).slice(0, 200)))

      // what a session or one of its subagents says, from Claude Code's own transcript
      for (const route of [`${base}/transcripts/:id`, `${base}/transcripts/:id/agents/:agent`]) {
        app.get(route, (c) =>
          attempt(c, async () => {
            const [id = '', agent] = [c.req.param('id'), c.req.param('agent')]
            const feed = terminals.feed(id, agent)
            return feed ? c.json<TranscriptDetail>({ events: await feed.all() }) : c.json({ error: 'No such conversation on this host' }, 404)
          }),
        )
        app.get(`${route}/stream`, (c) =>
          attempt(c, async () => {
            const agent = c.req.param('agent')
            const feed = terminals.feed(c.req.param('id') ?? '', agent)
            if (!feed) return c.json({ error: 'No such conversation on this host' }, 404)
            await feed.all()
            // what was said comes before the news that it is done
            const watch = (fn: (sessions: TerminalSession[]) => void) => terminals.watch((sessions) => void feed.all().catch(() => undefined).then(() => fn(sessions.map(inTerminal))))
            const after = Math.max(Number(c.req.query('after') ?? 0) || 0, Number(c.req.header('last-event-id') ?? 0) || 0)
            const id = c.req.param('id') ?? ''
            return agent === undefined ? follow(c, shells.along(id, blocked?.along(id, feed, after) ?? feed, after), after, watch) : follow(c, feed, after)
          }),
        )
      }

      if (cfg.past) {
        const past = cfg.past
        const ended = () => {
          const open = terminals.open()
          return past.list((id) => store.has(id) || open.has(id))
        }
        /** one that can go on: its folder is there, and nothing else runs it */
        const toResume = (id: string): PastSession => {
          const held = terminals.holds(id)
          if (held) throw new BusyError(held)
          const session = ended().find((s) => s.id === id)
          if (!session) throw new BusyError('This session isn’t among the earlier ones any more.')
          if (!isDirectory(session.cwd)) throw new BusyError(`Its folder is gone: ${session.cwd}. Claude Code can only go on in there.`)
          return session
        }
        app.get(`${base}/past`, (c) => c.json<PastSession[]>(ended().map((s) => ({ ...s, ...updateOf(s.id, null), ...store.marks.of(s.id, { at: s.updatedAt }) }))))
        app.post(`${base}/past/:id/resume`, (c) =>
          attempt(c, async () => {
            const id = c.req.param('id')
            const events = (await terminals.feed(id)?.all()) ?? []
            // from here on nothing is awaited: it could start somewhere else meanwhile
            const { title, cwd, profile } = toResume(id)
            return c.json(store.adopt({ id, title, cwd, profile, past: true, events }).summary, 201)
          }),
        )
        app.post(`${base}/past/:id/terminal`, (c) =>
          attempt(c, async () => {
            const { id, title, cwd, profile } = toResume(c.req.param('id'))
            const mode = (await terminals.feed(id)?.all())?.findLast((e) => e.event.kind === 'mode')?.event
            const wanted = mode?.kind === 'mode' && isClaudeMode(mode.mode) && modeAllowed(mode.mode) ? mode.mode : 'default'
            return c.json<TmuxWindow>(await terminals.start({ id, title, profile, cwd, mode: wanted }, async () => undefined, () => undefined))
          }),
        )
      }

      app.get(`${base}/plans`, async (c) =>
        c.json<PlanOfLogin[]>(await Promise.all((profiles?.list() ?? []).map(async ({ name, plan }) => ({ profile: name, ...(plan ? { plan } : {}), usage: (await cfg.claudeModels?.usage(name, c.req.query('fresh') === '1')) ?? null })))),
      )

      app.get(`${base}/terminals/:id/context-window`, async (c) => {
        const id = c.req.param('id')
        const feed = terminals.feed(id)
        // the model is in there
        await feed?.all()
        const model = feed?.model
        const profile = terminals.list().find((t) => t.id === id)?.profile
        return c.json<ContextWindow>({ maxTokens: model && profile && cfg.claudeModels ? await cfg.claudeModels.window(model, profile) : null })
      })

      app.get(`${base}/terminals/:id/models`, async (c) => {
        const profile = terminals.list().find((t) => t.id === c.req.param('id'))?.profile
        return c.json<ModelOption[]>(profile && cfg.claudeModels ? await cfg.claudeModels.list(profile) : [])
      })
      // what its window offers after a `/`
      app.get(`${base}/terminals/:id/commands`, async (c) => {
        const session = terminals.list().find((t) => t.id === c.req.param('id'))
        return c.json<SlashCommandInfo[]>(session?.tmux && cfg.claudeModels ? await cfg.claudeModels.commands(session.profile, session.cwd) : [])
      })
      app.post(`${base}/terminals/:id/model`, (c) =>
        attempt(c, async () => {
          const { model, effort } = await readBody<PickModelBody>(c)
          if (model === undefined && effort === undefined) return c.json({ error: 'model or effort is required' }, 400)
          if (model !== undefined && (typeof model !== 'string' || !model || model.length > 100)) return c.json({ error: 'Unknown model' }, 400)
          if (effort !== undefined && !EFFORTS.includes(effort)) return c.json({ error: 'Unknown effort level' }, 400)
          await terminals.pick(c.req.param('id'), { ...(model ? { model } : {}), ...(effort ? { effort } : {}) })
          return c.json({ ok: true })
        }),
      )

      app.post(`${base}/terminals/:id/mode`, (c) =>
        attempt(c, async () => {
          const { mode } = await readBody<SetModeBody>(c)
          if (!TERMINAL_MODES.some((m) => m === mode)) return c.json({ error: 'That mode can’t be set from here' }, 400)
          return c.json<TerminalScreen>(await terminals.setMode(c.req.param('id'), mode as ClaudeMode))
        }),
      )

      /** why a session can't go on in a terminal right now */
      const notYet = (session: Session): string | null => {
        const { state, forkAt } = session.summary
        if (forkAt || !session.allEvents().some((e) => e.event.kind === 'assistant_text')) return 'Nothing has been said here yet: there is nothing to go on with in a terminal.'
        if (state === 'running') return 'Claude is working. Stop it or wait for the answer first.'
        return session.activity.tasks > 0 ? 'A background task of this session is still running. Stop it or wait for it first.' : null
      }

      // how to go on with a session in a terminal, and doing that in tmux
      app.get(
        `${base}/sessions/:id/terminal`,
        withSession((c, session) => {
          const no = notYet(session)
          if (no) return c.json({ error: no }, 409)
          const { cwd, profile } = session.summary
          return c.json({ command: `cd '${cwd.replaceAll("'", `'\\''`)}' && ${terminals.command(profile ?? profiles?.list()[0]?.name ?? 'claude')} --resume ${session.id}` })
        }),
      )
      app.post(
        `${base}/sessions/:id/terminal`,
        withSession(async (c, session) => {
          const no = notYet(session)
          if (no) return c.json({ error: no }, 409)
          const { id, title, cwd, mode, tmux, profile = profiles?.list()[0]?.name ?? 'claude' } = session.summary
          return c.json(
            await terminals.start(
              { id, title, profile, cwd, mode: isClaudeMode(mode) ? mode : 'default', ...(tmux ? { tmux } : {}) },
              () => session.release(),
              (to) => store.leave(id, to, true),
            ),
          )
        }),
      )
    }

    if (profiles) {
      app.get(`${base}/profiles`, (c) => c.json<ClaudeProfile[]>(profiles.list()))
      app.post(
        `${base}/sessions/:id/profile`,
        withSession(async (c, session) => {
          const body = await readBody<SetProfileBody>(c)
          const all = profiles.list()
          const to = all.find((p) => p.name === body.profile)
          if (!to) return c.json({ error: 'No such profile on this host' }, 400)
          // a session of a profile that is gone can go anywhere its history might be: Claude Code says so if it isn't
          const from = all.find((p) => p.name === (session.summary.profile ?? all[0].name))
          const started = session.allEvents().some((e) => e.event.kind === 'user')
          if (started && from && from.history !== to.history) return c.json({ error: `${to.name} keeps its own history, so this conversation can’t go on there. Start a new session instead.` }, 409)
          await session.setProfile(to.name)
          return c.json(session.summary)
        }),
      )
    }

    app.post(
      `${base}/sessions/:id/thinking`,
      withSession(async (c, session) => {
        const body = await readBody<SetThinkingBody>(c)
        if (typeof body.enabled !== 'boolean') return c.json({ error: 'enabled must be a boolean' }, 400)
        await session.setShowThinking(body.enabled)
        return c.json(session.summary)
      }),
    )

    app.post(
      `${base}/sessions/:id/take-back`,
      withSession(async (c, session) => {
        if (!session.takeBack) throw new UnsupportedError('Taking a message back')
        return c.json<TakenBack>(await session.takeBack())
      }, true),
    )

    app.post(
      `${base}/sessions/:id/interrupt`,
      withSession(async (c, session) => {
        await session.interrupt()
        return c.json({ ok: true })
      }, true),
    )

    app.get(`${base}/sessions/:id/capabilities`, withSession(async (c, session) => c.json<Capabilities>(await session.capabilities())))
    app.get(`${base}/sessions/:id/context`, withSession(async (c, session) => c.json<ContextUsage>(await session.context())))
    app.get(`${base}/sessions/:id/usage`, withSession(async (c, session) => c.json<PlanUsage>(await session.planUsage())))
    app.get(`${base}/sessions/:id/mcp`, withSession(async (c, session) => c.json<McpServerInfo[]>(await session.mcpServers())))

    app.post(
      `${base}/sessions/:id/mcp/:name`,
      withSession(async (c, session) => {
        const body = await readBody<McpActionBody>(c)
        if (body.action !== 'enable' && body.action !== 'disable' && body.action !== 'reconnect') return c.json({ error: 'action must be enable, disable or reconnect' }, 400)
        await session.mcpAction(c.req.param('name') ?? '', body.action)
        return c.json<McpServerInfo[]>(await session.mcpServers())
      }),
    )

    app.post(
      `${base}/sessions/:id/skills/reload`,
      withSession(async (c, session) => c.json({ skills: await session.reloadSkills() })),
    )

    app.post(
      `${base}/sessions/:id/tasks/:taskId/stop`,
      withSession(async (c, session) => {
        await session.stopTask(c.req.param('taskId') ?? '')
        return c.json({ ok: true })
      }),
    )

    app.post(
      `${base}/sessions/:id/tools/:toolUseId/background`,
      withSession(async (c, session) => {
        const ok = await session.toBackground(c.req.param('toolUseId') ?? '')
        return ok ? c.json({ ok: true }) : c.json({ error: 'It has already ended.' }, 409)
      }),
    )

    app.post(
      `${base}/sessions/:id/rewind`,
      withSession(async (c, session) => {
        const body = await readBody<RewindBody>(c)
        if (typeof body.userUuid !== 'string' || !body.userUuid) return c.json({ error: 'userUuid is required' }, 400)
        return c.json<RewindResult>(await session.rewind(body.userUuid, body.dryRun !== false))
      }),
    )

    app.get(`${base}/sessions/:id/plugins`, withSession(async (c, session) => c.json<PluginInfo[]>(await session.plugins())))

    app.post(
      `${base}/sessions/:id/plugins/:pluginId`,
      withSession(async (c, session) => {
        const body = await readBody<PluginActionBody>(c)
        if (body.action !== 'install' && body.action !== 'uninstall') return c.json({ error: 'action must be install or uninstall' }, 400)
        await session.pluginAction(c.req.param('pluginId') ?? '', body.action)
        return c.json<PluginInfo[]>(await session.plugins())
      }),
    )

    app.post(`${base}/sessions/:id/fork`, async (c) => {
      if (!agent.canFork) return c.json({ error: 'Forking isn’t available for this agent' }, 501)
      const body = await readBody<ForkBody>(c)
      if (typeof body.atUuid !== 'string' || !body.atUuid) return c.json({ error: 'atUuid is required' }, 400)
      try {
        return c.json<SessionSummary>(store.fork(c.req.param('id'), body.atUuid).summary, 201)
      } catch (err) {
        if (err instanceof ForkError) return c.json({ error: err.message }, err.status)
        return fail(c, err)
      }
    })
  }

  mountAgent('/api/claude', cfg.store, { ...CLAUDE_ROUTES, choices: async (profile = cfg.claudeProfiles?.list()[0]?.name) => (profile && (await cfg.claudeModels?.list(profile))) || [] }, cfg.claudeProfiles, cfg.terminals)
  if (cfg.codexStore) mountAgent('/api/codex', cfg.codexStore, { ...CODEX_ROUTES, windows: cfg.codexWindows, elsewhere: cfg.codexElsewhere, plans: cfg.codexPlans, choices: cfg.codexModels })
  if (cfg.omp) mountAgent('/api/omp', cfg.omp.store, { ...OMP_ROUTES, models: cfg.omp.models, windows: cfg.omp.windows, elsewhere: cfg.omp.elsewhere })
  if (cfg.antigravity) mountAgent('/api/antigravity', cfg.antigravity.store, { ...ANTIGRAVITY_ROUTES, models: cfg.antigravity.models, plans: cfg.antigravity.plans, windows: cfg.antigravity.windows, elsewhere: cfg.antigravity.elsewhere })
  if (cfg.kimi) mountAgent('/api/kimi', cfg.kimi.store, { ...KIMI_ROUTES, models: cfg.kimi.models, plans: cfg.kimi.plans, windows: cfg.kimi.windows, elsewhere: cfg.kimi.elsewhere })
  if (cfg.grok) mountAgent('/api/grok', cfg.grok.store, { ...GROK_ROUTES, models: cfg.grok.models, plans: cfg.grok.plans, windows: cfg.grok.windows, elsewhere: cfg.grok.elsewhere })
  // where a new session can run: folders that go on what was typed, and those of earlier sessions that are still there
  app.get('/api/folders', async (c) => c.json(await foldersLike((c.req.query('like') ?? '').slice(0, 4096))))
  app.post('/api/folders/there', async (c) => {
    const { folders } = (await c.req.json().catch(() => ({}))) as { folders?: unknown }
    if (!Array.isArray(folders) || folders.length > 200 || !folders.every((f) => typeof f === 'string' && path.isAbsolute(f))) return c.json({ error: 'folders must be a list of absolute paths' }, 400)
    return c.json(cfg.fake ? folders.filter(hasFolder) : await stillThere(folders as string[]))
  })
  // SparkMan on another machine asks this one who it is
  if (cfg.host) app.get('/api/host', (c) => c.json<HostInfo>(cfg.host!))
  app.get('/api/host/agents', async (c) => c.json<AgentVersions>((await cfg.agentVersions?.()) ?? {}))
  const { agentPrograms: programs } = cfg
  if (programs) {
    app.get('/api/host/agents/updates', async (c) => c.json<AgentUpdates>(await programs.list(c.req.query('fresh') === '1')))
    app.post('/api/host/agents/:agent/update', async (c) => {
      const { force } = (await c.req.json().catch(() => ({}))) as { force?: unknown }
      const agent = c.req.param('agent')
      if (!(agent in ((await cfg.agentVersions?.()) ?? {}))) return c.json({ error: 'That agent isn’t on this host.' }, 404)
      const said = await programs.update(agent as AgentName, force === true)
      return 'error' in said ? c.json(said, 409) : c.json<UpdateAnswer>(said)
    })
  }
  if (cfg.otherHosts) mountOtherHosts(app, cfg.otherHosts)
  else app.get('/api/hosts', (c) => c.json([]))
  if (cfg.prompts) mountSaved('/api/prompts', cfg.prompts, promptError, 'That prompt is gone.')
  if (cfg.views) mountSaved('/api/views', cfg.views, viewError, 'That view is gone.')
  if (cfg.notices) {
    mountNotices(app, cfg.notices)
    mountSeen(app, cfg.push)
  }
  if (cfg.push) mountPush(app, cfg.push)
  if (cfg.fleet) mountFleet(app, cfg.fleet, cfg.gateway)
  // no fleet on this host (dev, e2e): the UI asks once at startup and stays on the simulator
  else app.get('/api/fleet/health', (c) => c.json({ ok: true, live: [] }))

  app.all('/api/*', (c) => c.json({ error: 'Not found' }, 404))

  const tools = cfg.fleetMcp
  if (tools) {
    app.all(MCP_PATH, (c) => {
      // for programs on this host: not for browsers, and not through the tailnet
      const outside = ['x-forwarded-for', 'tailscale-user-login', 'origin'].some((h) => c.req.header(h) !== undefined)
      if (outside || !isLoopback(c) || !LOOPBACK_HOSTNAMES.has(new URL(c.req.url).hostname.toLowerCase())) return c.json({ error: 'Forbidden' }, 403)
      return tools.handle(c.req.raw)
    })
  }

  // opencode's org discovery: public on the tailnet (opencode sends no credentials), and holds no secrets
  const gw = cfg.gateway
  if (gw) {
    app.get('/.well-known/opencode', (c) => {
      if (!isLoopback(c) || !hostAllowed(new URL(c.req.url).hostname.toLowerCase())) return c.json({ error: 'Forbidden' }, 403)
      return c.json(opencodeManifest(publicBase(c).replace(/\/v1$/, ''), listedModels(gw.routes().models)))
    })
  }

  if (cfg.staticDir && existsSync(path.join(cfg.staticDir, 'index.html'))) {
    const root = path.relative(process.cwd(), cfg.staticDir) || '.'
    // re-read when a rebuild replaces it, so deep links don't point at deleted asset hashes
    const indexFile = path.join(cfg.staticDir, 'index.html')
    let indexHtml = { mtime: 0, html: '' }
    const index = () => {
      const mtime = statSync(indexFile).mtimeMs
      if (mtime !== indexHtml.mtime) indexHtml = { mtime, html: readFileSync(indexFile, 'utf8') }
      return indexHtml.html
    }
    // the name of a built file changes with what is in it; the page itself must be asked for each time, or a new version isn't seen
    const keep = (file: string, c: Context) => c.header('cache-control', path.relative(root, file).startsWith('assets') ? 'public, max-age=31536000, immutable' : 'no-cache')
    app.use('/*', serveStatic({ root, onFound: keep }))
    app.get('*', (c) => c.html(index(), 200, { 'cache-control': 'no-cache' })) // SPA fallback for client-side routes
  }

  return app
}
