import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { accessSync, constants, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { serve } from '@hono/node-server'
import { query } from '@anthropic-ai/claude-agent-sdk'
import { isClaudeMode } from '../src/host-sessions/protocol.ts'
import { createModelFacts } from './claude/models.ts'
import { createFakeQuery } from './claude/fake-query.ts'
import { PastSessions } from './claude/past.ts'
import { FleetMcp } from './claude/fleet-mcp.ts'
import { FLEET_SERVER, FLEET_TOOLS, TERMINAL_SERVER, fleetServer, fleetView } from './claude/fleet-tools.ts'
import { checkSandbox, type SandboxState } from './claude/sandbox.ts'
import { kept } from './host-sessions/kept.ts'
import { fakeShell } from './host-sessions/fake-shell.ts'
import { PromptStore } from './host-sessions/prompts.ts'
import { ViewStore } from './host-sessions/views.ts'
import { IncidentNotices } from './notices/incidents.ts'
import { Notices } from './notices/notices.ts'
import { Push } from './notices/push.ts'
import { ownSessions, watchTerminals } from './notices/sessions.ts'
import { NoticeStore } from './notices/store.ts'
import { createFakeProfiles, createProfiles } from './claude/profiles.ts'
import { FakeTerminals } from './claude/fake-terminals.ts'
import { keepApart, Terminals, type TakenOver } from './claude/terminals.ts'
import { SessionStore } from './host-sessions/store.ts'
import { AgentPrograms, createUpdaters } from './host-sessions/agent-updates.ts'
import { createAgentVersions } from './host-sessions/agent-versions.ts'
import { createFakePrograms } from './host-sessions/fake-programs.ts'
import { createRunningVersion, Installed, Restarts } from './host-sessions/restarts.ts'
import { thisBuild } from './host-sessions/build.ts'
import { thisHost } from './host-sessions/this-host.ts'
import { OtherHosts } from './other-hosts/hosts.ts'
import { createInstall } from './other-hosts/install.ts'
import { listenOn } from './other-hosts/listen.ts'
import type { QueryFn } from './claude/types.ts'
import { createApp } from './app.ts'
import { AuthStore } from './auth.ts'
import { loadFleetConfig } from './fleet/config.ts'
import { libraryConfig } from './models/library.ts'
import { FleetDb } from './fleet/db.ts'
import { LogStore } from './fleet/logs.ts'
import { GatewayDb } from './gateway/store.ts'
import { FleetService } from './fleet/service.ts'
import { createSshRunner } from './fleet/ssh.ts'
import { createFakeAppServer, createFakeCodexTmux, FAKE_WINDOW_PORT } from './codex/fake-app-server.ts'
import { CodexElsewhere } from './codex/elsewhere.ts'
import { CodexHost } from './codex/host.ts'
import { toModels as toCodexModels, toPlans } from './codex/info.ts'
import type { Model } from './codex/types.ts'
import { codexHome, codexProcesses } from './codex/processes.ts'
import { CodexScreens } from './codex/screens.ts'
import { connectAppServer, spawnAppServer } from './codex/rpc.ts'
import { CodexSession } from './codex/session.ts'
import type { RateLimitSnapshot } from './codex/types.ts'
import { CodexWindows } from './codex/windows.ts'
import { createFakeAgy } from './antigravity/fake-agy.ts'
import { createAntigravityHost } from './antigravity/host.ts'
import { AntigravitySession } from './antigravity/session.ts'
import { createFakeAgyWindows } from './antigravity/fake-window.ts'
import { AntigravityWindows } from './antigravity/windows.ts'
import { AgyElsewhere } from './antigravity/elsewhere.ts'
import { writeSome } from './antigravity/fake-records.ts'
import { GrokElsewhere } from './grok/elsewhere.ts'
import { createFakeGrok } from './grok/fake-grok.ts'
import { writeSome as writeSomeGrok } from './grok/fake-records.ts'
import { createFakeGrokWindows } from './grok/fake-window.ts'
import { openGrok } from './grok/host.ts'
import { GrokRecords } from './grok/records.ts'
import { GrokSession } from './grok/session.ts'
import { GrokWindows } from './grok/windows.ts'
import { KimiElsewhere } from './kimi/elsewhere.ts'
import { createFakeKimi } from './kimi/fake-kimi.ts'
import { writeSome as writeSomeKimi } from './kimi/fake-records.ts'
import { createFakeKimiWindows } from './kimi/fake-window.ts'
import { openKimi } from './kimi/host.ts'
import { KimiRecords } from './kimi/records.ts'
import { KimiSession } from './kimi/session.ts'
import { KimiWindows } from './kimi/windows.ts'
import { createFakeOmp } from './omp/fake-omp.ts'
import { writeSome as writeSomeOmp } from './omp/fake-records.ts'
import { createOmpHost, gatewayKey, ompEnv } from './omp/host.ts'
import { createFakeOmpTmux } from './omp/fake-window.ts'
import { OmpWindows } from './omp/windows.ts'
import { OmpElsewhere } from './omp/elsewhere.ts'
import { createLookups } from './omp/lookups.ts'
import { toOption } from './omp/models.ts'
import { OmpRecords } from './omp/records.ts'
import { writeShare } from './omp/share.ts'
import { OmpSession } from './omp/session.ts'

const env = process.env
const fake = env.SPARKMAN_FAKE === '1'
/** This is the helper of a SparkMan on another machine: no page and no fleet, only the agents here, on a socket that nobody else can open. */
const helperSocket = env.SPARKMAN_HELPER_SOCKET || null
const port = Number(env.SPARKMAN_PORT ?? 4100)
const hostname = env.SPARKMAN_HOST ?? '127.0.0.1'
const defaultCwd = env.SPARKMAN_SESSION_CWD ?? os.homedir()
// settings that had another name before the Claude page moved to /claude; the old names are not read
const RENAMED = { SPARKMAN_AGENT_CWD: 'SPARKMAN_SESSION_CWD', SPARKMAN_AGENT_MODE: 'SPARKMAN_CLAUDE_MODE', SPARKMAN_AGENT_MODEL: 'SPARKMAN_CLAUDE_MODEL', SPARKMAN_AGENT_FAKE: 'SPARKMAN_FAKE' }
for (const [old, now] of Object.entries(RENAMED)) if (env[old] !== undefined) console.warn(`  ${old} is now called ${now}, and the old name has no effect: rename it in the settings file.`)
const allowedUsers = (env.SPARKMAN_ALLOWED_USERS ?? '')
  .split(',')
  .map((u) => u.trim().toLowerCase())
  .filter(Boolean)
// fake mode gets a throwaway data dir so test runs start clean
const dataDir = fake ? mkdtempSync(path.join(os.tmpdir(), 'sparkman-fake-')) : (env.SPARKMAN_DATA_DIR ?? path.join(os.homedir(), '.sparkman', 'host-sessions'))
const allowBypass = env.SPARKMAN_ALLOW_BYPASS === '1'
const allowedHosts = (env.SPARKMAN_ALLOWED_HOSTS ?? '')
  .split(',')
  .map((h) => h.trim().toLowerCase())
  .filter(Boolean)
const requestedMode = isClaudeMode(env.SPARKMAN_CLAUDE_MODE) ? env.SPARKMAN_CLAUDE_MODE : 'default'
const defaultMode = requestedMode === 'bypassPermissions' && !allowBypass ? 'default' : requestedMode

// The auth model trusts only loopback connections (tailscale serve connects from loopback).
if (!['127.0.0.1', '::1', 'localhost'].includes(hostname)) {
  console.error(`Refusing to listen on ${hostname}: SparkMan's agent API must bind to loopback. Publish it with "tailscale serve" instead.`)
  process.exit(1)
}

// the simulated agent gets a home folder of its own, with sessions in terminals and their transcripts
const fakeHome = fake ? path.join(dataDir, 'home') : null
const claudeProfiles = fakeHome ? createFakeProfiles(fakeHome) : createProfiles()
const moves = { onTaking: (session: Omit<TakenOver, 'events'>) => store.expect(session), onTaken: (session: TakenOver) => void store.adopt(session), onStarted: (id: string) => store.started(id) }
const fakeTerminals = fakeHome ? new FakeTerminals(fakeHome, { profiles: claudeProfiles, ...moves }) : null
const terminals = fakeTerminals ?? new Terminals({ profiles: claudeProfiles, ...moves })
const queryFn: QueryFn = fakeTerminals ? createFakeQuery({ delayMs: Number(env.SPARKMAN_FAKE_DELAY_MS ?? 120), agents: fakeTerminals, files: path.join(dataDir, 'report') }) : (query as unknown as QueryFn)

/** First executable named `bin` on PATH (or `bin` itself when it's a path). */
function findBinary(bin: string): string | null {
  const candidates = bin.includes('/') ? [bin] : (env.PATH ?? '').split(path.delimiter).map((d) => path.join(d, bin))
  for (const c of candidates) {
    try {
      accessSync(c, constants.X_OK)
      return c
    } catch {
      // keep looking
    }
  }
  return null
}

/**
 * The Claude Code people use in their terminals, which keeps itself up to date: the one inside the SDK is as old as this
 * install, and doesn't know newer models. The link is followed at every start, because an update moves it.
 */
const claudeBin = () => {
  const found = fake ? null : findBinary(env.SPARKMAN_CLAUDE_BIN ?? 'claude')
  return found ? realpathSync(found) : undefined
}

/** the version of the one inside the SDK, for a machine without a Claude Code of its own */
const insideSdk = () => (JSON.parse(readFileSync(path.resolve('node_modules/@anthropic-ai/claude-agent-sdk/package.json'), 'utf8')) as { claudeCodeVersion?: string }).claudeCodeVersion ?? null

// what Claude can look up here: the fleet as SparkMan's pages show it, read-only
const claudeTools = () => (fleet && env.SPARKMAN_CLAUDE_TOOLS !== '0' ? { server: FLEET_SERVER, make: () => fleetServer(fleetView(fleet)), allowed: FLEET_TOOLS } : null)
const notices = new Notices(new NoticeStore(path.join(dataDir, 'notices.json')))
// a helper tells SparkMan, which calls the phones; the simulator calls none
const push = helperSocket ? undefined : new Push(path.join(dataDir, 'push.json'), notices, fake ? { send: async () => ({ status: 201, reason: '' }) } : {})
const store: SessionStore = new SessionStore({ dir: dataDir, onEvent: ownSessions(notices, (id) => store.activity(id).tasks), queryFn, executable: claudeBin, tools: claudeTools, terminalTools: TERMINAL_SERVER, defaultCwd, defaultMode, allowBypass, profiles: claudeProfiles, model: env.SPARKMAN_CLAUDE_MODEL || undefined })
const stopWatching = keepApart(store, terminals)
const terminalNotices = watchTerminals(terminals, notices)
const claudeModels = createModelFacts({ queryFn, profiles: claudeProfiles, cwd: defaultCwd, executable: claudeBin })

// Codex on the host: one shared `codex app-server`, sessions stored next to Claude's
const codexBin = env.SPARKMAN_CODEX === '0' ? null : fake ? 'fake' : findBinary(env.SPARKMAN_CODEX_BIN ?? 'codex')
// a service of its own (deploy/sparkman-codex.service) goes on without SparkMan, and windows in tmux use it too
const codexSocket = codexBin && !fake ? env.SPARKMAN_CODEX_SOCKET || null : null
const fakeCodex = fake ? createFakeAppServer({ delayMs: Number(env.SPARKMAN_FAKE_DELAY_MS ?? 120) }) : null
/** SparkMan's own tools for a Codex that runs inside of it; the service gets them in its unit file. */
const codexLookups = () => {
  const b = fleetMcp?.bridge('sparkman')
  return b ? ['-c', `mcp_servers.sparkman.command=${JSON.stringify(b.command)}`, '-c', `mcp_servers.sparkman.args=${JSON.stringify(b.args)}`] : []
}
const codexHost = codexBin ? new CodexHost(fakeCodex ?? (codexSocket ? () => connectAppServer(codexSocket) : () => spawnAppServer(codexBin, codexLookups())), { shared: fake || codexSocket !== null }) : null
const codexWindows = fakeCodex
  ? new CodexWindows({ socket: '/run/sparkman-codex/codex.sock', ...createFakeCodexTmux(fakeCodex, [{ session: 'by-hand', cwd: defaultCwd }]), screens: new CodexScreens(codexHost!, (pid) => (pid === 100 ? [FAKE_WINDOW_PORT] : [])), stayMs: 300, freshMs: 200 })
  : codexSocket
    ? new CodexWindows({ socket: codexSocket, bin: env.SPARKMAN_CODEX_BIN, screens: new CodexScreens(codexHost!) })
    : undefined
const codexStore = codexHost
  ? new SessionStore({
      dir: path.join(dataDir, 'codex'),
      onEvent: ownSessions(notices, () => 0),
      defaultCwd,
      defaultMode: 'auto',
      allowBypass,
      factory: (summary, events, hooks) =>
        new CodexSession(summary, events, { ...hooks, host: codexHost, allowBypass, model: env.SPARKMAN_CODEX_MODEL || undefined, window: () => codexWindows?.of(summary.threadId)?.session }),
    })
  : null
// those in terminals, those that ended, and subagents
fakeCodex?.byHand(defaultCwd).type('Look at the disk of this host')
const fakeCodexOpen = fakeCodex ? fakeCodex.some(defaultCwd) : null
const codexElsewhere = codexHost && codexStore
  ? new CodexElsewhere({ host: codexHost, store: codexStore, ...(fakeCodexOpen ? { processes: () => fakeCodexOpen, end: () => void fakeCodexOpen.pop(), alive: () => fakeCodexOpen.length > 0, tickMs: 300 } : { processes: () => codexProcesses(codexHome(env, os.homedir())) }) })
  : undefined
const stopCodexElsewhere = codexElsewhere?.watch()
const codexUsage = codexHost ? kept(async () => toPlans((await codexHost.request<{ rateLimits: RateLimitSnapshot }>('account/rateLimits/read', {})).rateLimits)) : undefined
const codexModels = codexHost
  ? async () => {
      const [{ data }, usual] = await Promise.all([
        codexHost.request<{ data: Model[] }>('model/list', {}),
        // its config names the one it starts with; without that it is the one Codex goes by
        codexHost.request<{ config: { model?: string | null } }>('config/read', { includeLayers: false }).then((r) => r.config.model, () => null),
      ])
      return toCodexModels(data, usual ?? data.find((m) => m.isDefault)?.model)
    }
  : undefined
if (codexHost?.shared && codexElsewhere) {
  // one that is at work in a terminal, or was when SparkMan ended, goes on here as well
  codexHost.onThread = (threadId) => void codexElsewhere.found(threadId).catch((err: unknown) => console.warn(`  codex: ${err instanceof Error ? err.message : String(err)}`))
  codexHost.rpc().catch((err: unknown) => console.warn(`  codex: ${err instanceof Error ? err.message : String(err)}`))
}
// Live fleet (phase 2): only with a site config (/etc/sparkman/fleet.json); fake/e2e runs keep the simulator.
const fleetCfg = fake || helperSocket || env.SPARKMAN_FLEET === '0' ? null : loadFleetConfig()
const fleetDir = env.SPARKMAN_FLEET_DB_DIR ?? path.join(os.homedir(), '.sparkman')
const gatewayDb = fleetCfg && env.SPARKMAN_GATEWAY !== '0' ? new GatewayDb(path.join(fleetDir, 'gateway.db')) : null
const fleet = fleetCfg
  ? new FleetService(fleetCfg, new FleetDb(path.join(fleetDir, 'fleet.db')), createSshRunner(fleetCfg.sshUser, fleetCfg.sshKeyPath), {
      ...(env.SPARKMAN_LOGS === '0' ? {} : { logs: new LogStore(path.join(fleetDir, 'logs.db')) }),
      logArchiveDir: env.SPARKMAN_LOG_ARCHIVE || undefined,
      rolloutApply: env.SPARKMAN_ROLLOUT_APPLY === '1',
      cooling: env.SPARKMAN_FAN !== '0',
      library: libraryConfig(),
      // the leaderboard's site data lives beside the databases: bench/seed.json, bench/site-hosts.json, logo-cache/
      ...(env.SPARKMAN_LEADERBOARD === '0' ? {} : { leaderboard: { dir: path.join(fleetDir, 'bench'), logoDir: path.join(fleetDir, 'logo-cache') } }),
      // Run full suite: Tier 2 needs the evals folder and its account; the load step needs aiperf; each part is skipped
      // with its reason when its tool is missing
      suite: {
        evalsDir: env.SPARKMAN_EVALS_DIR || undefined,
        evalUser: env.SPARKMAN_EVAL_USER || undefined,
        aiperfBin: env.SPARKMAN_AIPERF_BIN || undefined,
        aiperfUser: env.SPARKMAN_AIPERF_USER || env.SPARKMAN_TOOL_EVAL_USER || undefined,
        haystackFile: env.SPARKMAN_NEEDLE_HAYSTACK || path.join(fleetDir, 'bench', 'wikitext2-test.txt'),
        workDir: path.join(fleetDir, 'suite'),
      },
      ...(gatewayDb ? { gateway: gatewayDb } : {}),
      ...(env.SPARKMAN_TOOL_EVAL_BIN && existsSync(env.SPARKMAN_TOOL_EVAL_BIN)
        ? { toolEval: { bin: env.SPARKMAN_TOOL_EVAL_BIN, user: env.SPARKMAN_TOOL_EVAL_USER || undefined, workDir: path.join(fleetDir, 'tool-eval') } }
        : {}),
    })
  : null
const incidentNotices = new IncidentNotices(notices)
if (fleet) fleet.alerts.opened = (incident) => incidentNotices.opened(incident)
fleet?.start()

// Username/password sign-in: on whenever the users file exists (pnpm user:set creates it); off in fake/e2e runs.
const usersFile = env.SPARKMAN_USERS_FILE ?? '/etc/sparkman/users.json'
const auth = !fake && !helperSocket && env.SPARKMAN_AUTH !== '0' && existsSync(usersFile)
  ? new AuthStore({ usersFile, sessionsFile: path.join(dataDir, '..', 'sessions.json') })
  : null
if (auth && !auth.hasUsers()) console.warn(`  ${usersFile} has no users: add one with "pnpm user:set <name>"`)

// in dev the UI comes from Vite; only serve the build in production or fake (e2e) mode
const serveBuild = !helperSocket && (env.NODE_ENV === 'production' || fake)
/** Looked at again after a while: somebody may have changed it. */
let sandbox: { at: number; state: Promise<SandboxState> } | null = null
const sandboxState = () => {
  if (!sandbox || Date.now() - sandbox.at > 60_000) sandbox = { at: Date.now(), state: fake ? Promise.resolve({}) : checkSandbox(findBinary) }
  return sandbox.state
}

// the same for Claude Code in the terminals of this host, once `pnpm claude:tools on` told it where
const fleetMcp = fleet && !fake ? new FleetMcp({ dir: dataDir, port, make: () => (claudeTools() ? fleetServer(fleetView(fleet), { terminal: true }) : null) }) : undefined
// omp on the host, for the models served here: what the gateway routes to, and an Ollama server's
const ompDir = path.join(dataDir, 'omp')
const ompBin = fake || env.SPARKMAN_OMP === '0' ? null : findBinary(env.SPARKMAN_OMP_BIN ?? 'omp')
const ompAgentDir = path.join(ompDir, 'agent')
if (ompBin) mkdirSync(ompAgentDir, { recursive: true, mode: 0o700 })
const ompHost = fake
  ? createFakeOmp({ delayMs: Number(env.SPARKMAN_FAKE_DELAY_MS ?? 120), home: ompAgentDir })
  : ompBin
    ? await createOmpHost({
        bin: ompBin,
        dir: ompAgentDir,
        sources: {
          gateway: gatewayDb ? { routes: () => gatewayDb.routes(), url: `http://127.0.0.1:${env.SPARKMAN_GATEWAY_PORT ?? 4200}/v1`, key: gatewayKey(gatewayDb, path.join(ompAgentDir, 'gateway-key.json')) } : null,
          ollama: env.SPARKMAN_OMP_OLLAMA || null,
        },
        restricted: [fleetDir, path.dirname(usersFile)].map((p) => path.resolve(p)),
      }).catch((err: unknown) => {
        console.warn(`  omp can’t be used: ${err instanceof Error ? err.message : String(err)}`)
        return null
      })
    : null
const ompLookups = fleet && !fake ? await createLookups(fleetServer(fleetView(fleet))) : null
if (ompHost && ompLookups) ompHost.lookups = () => (claudeTools() ? ompLookups : null)
// omp in tmux windows, which SparkMan takes part in; in the simulator, somebody has started one of them
const ompWindowsDir = path.join(ompDir, 'windows')
const ompWindows = ompHost
  ? new OmpWindows({
      dir: ompWindowsDir, bin: ompBin ?? 'omp', env: ompEnv(ompAgentDir, env), bridge: path.resolve(import.meta.dirname, 'omp', 'bridge.ts'), lookups: () => ompHost.lookups?.()?.tools ?? [],
      ...(fake ? { ...createFakeOmpTmux(ompHost.start, (id, w) => void (id === 'by-hand' && setTimeout(() => w.type('Make a plan for the log rotation'), 500)), { session: 'by-hand', cwd: defaultCwd, folder: ompWindowsDir, lookups: ompHost.lookups!()!.tools }), freshMs: 200 } : {}),
    })
  : undefined
if (ompHost && ompWindows) ompHost.windows = ompWindows
const ompStore: SessionStore | null = ompHost
  ? new SessionStore({
      dir: ompDir,
      onEvent: ownSessions(notices, (id) => ompStore?.activity(id).tasks ?? 0),
      defaultCwd,
      defaultMode: 'ask',
      allowBypass,
      factory: (summary, events, hooks) => new OmpSession(summary, events, { ...hooks, host: ompHost, allowBypass, filesDir: path.join(ompDir, 'files', summary.id) }),
    })
  : null
// those nobody started here: omp keeps them in its own folder, and those of the page in the one it has for them
const fakeOmpOpen = fake && [{ pid: 1, file: writeSomeOmp(ompAgentDir, defaultCwd).open }]
const ompElsewhere = ompWindows && ompStore
  ? new OmpElsewhere({
      store: ompStore, windows: ompWindows,
      records: new OmpRecords(fake ? [ompAgentDir] : [ompAgentDir, path.join(os.homedir(), '.omp', 'agent')].map((d) => (existsSync(d) ? realpathSync(d) : d))),
      ...(fakeOmpOpen ? { processes: () => [...fakeOmpOpen], end: () => void fakeOmpOpen.pop(), alive: () => fakeOmpOpen.length > 0 } : {}),
    })
  : undefined
if (ompWindows && ompElsewhere) ompWindows.follow = (id) => ompElsewhere.follow(id)
const stopOmpElsewhere = ompElsewhere?.watch()
const stopOmpWindows = ompWindows?.watch()
// how an omp in a terminal finds SparkMan, once `pnpm omp:share on` told it to look
if (ompBin && ompHost) writeShare(ompDir, { windows: ompWindowsDir, bridge: path.resolve(import.meta.dirname, 'omp', 'bridge.ts'), lookups: ompHost.lookups?.()?.tools ?? [] })
const omp = ompHost && ompStore ? { store: ompStore, ...(ompWindows ? { windows: ompWindows } : {}), ...(ompElsewhere ? { elsewhere: ompElsewhere } : {}), models: async () => (await ompHost.models()).map(toOption) } : undefined

// Google's Antigravity CLI on the host, with the login it has there
const agyDir = path.join(dataDir, 'antigravity')
const agyBin = fake || env.SPARKMAN_ANTIGRAVITY === '0' ? null : findBinary(env.SPARKMAN_ANTIGRAVITY_BIN ?? 'agy')
const agyHost = fake
  ? createFakeAgy({ delayMs: Number(env.SPARKMAN_FAKE_DELAY_MS ?? 120) })
  : agyBin
    ? await createAntigravityHost({ bin: agyBin, cwd: defaultCwd }).catch((err: unknown) => {
        console.warn(`  Antigravity can’t be used: ${err instanceof Error ? err.message : String(err)}`)
        return null
      })
    : null
// its sessions in tmux windows, where SparkMan reads along and types
const fakeAgyWindows = fake ? createFakeAgyWindows({ delayMs: Number(env.SPARKMAN_FAKE_DELAY_MS ?? 120) }) : null
const agyWindows = fakeAgyWindows
  ? fakeAgyWindows.windows
  : agyHost
    ? new AntigravityWindows({ home: path.join(os.homedir(), '.gemini', 'antigravity-cli'), bin: env.SPARKMAN_ANTIGRAVITY_BIN, startsDir: path.join(agyDir, 'starts') })
    : undefined
if (agyHost && agyWindows) agyHost.windows = agyWindows
if (agyHost && fleetMcp) agyHost.lookups = () => (claudeTools() ? { server: fleetMcp.bridge(FLEET_SERVER), tools: FLEET_TOOLS } : null)
if (agyHost && fake) agyHost.lookups = () => ({ server: { name: FLEET_SERVER }, tools: FLEET_TOOLS })
const agyStore: SessionStore | null = agyHost
  ? new SessionStore({
      dir: agyDir,
      onEvent: ownSessions(notices, (id) => agyStore?.activity(id).tasks ?? 0),
      defaultCwd,
      defaultMode: 'default',
      factory: (summary, events, hooks) => new AntigravitySession(summary, events, { ...hooks, host: agyHost, filesDir: path.join(agyDir, 'files', summary.id) }),
    })
  : null
// one in a terminal, one that ended, and one somebody started in tmux
const fakeAgyOpen = fakeAgyWindows && [{ pid: 1, conversation: writeSome(fakeAgyWindows.records, defaultCwd).open }]
fakeAgyWindows?.byHand('by-hand', defaultCwd).type('How full is the root disk?')
const agyElsewhere = agyWindows && agyStore ? new AgyElsewhere({ store: agyStore, records: agyWindows.records, windows: agyWindows, ...(fakeAgyOpen ? { processes: () => fakeAgyOpen, end: () => void fakeAgyOpen.pop(), alive: () => fakeAgyOpen.length > 0 } : {}) }) : undefined
if (agyWindows && agyStore && agyElsewhere) {
  agyWindows.before = () => agyStore.list().flatMap((s) => (s.threadId && (s.transcriptSeq !== undefined || agyWindows.records.writtenAt(s.threadId) > s.updatedAt + 1000) ? [s.threadId] : []))
  agyWindows.follow = (conversation) => agyElsewhere.follow(conversation)
  agyWindows.looked = () => agyElsewhere.look()
}
const stopAgyWindows = agyWindows?.watch()
const antigravity = agyHost && agyStore ? { store: agyStore, models: agyHost.models, plans: agyHost.plans, ...(agyWindows ? { windows: agyWindows } : {}), ...(agyElsewhere ? { elsewhere: agyElsewhere } : {}) } : undefined

// Kimi Code on the host, with the login it has there
const kimiDir = path.join(dataDir, 'kimi')
const kimiBin = fake || env.SPARKMAN_KIMI === '0' ? null : (findBinary(env.SPARKMAN_KIMI_BIN ?? 'kimi') ?? findBinary(path.join(os.homedir(), '.kimi-code', 'bin', 'kimi')))
const fakeKimi = fake ? createFakeKimi({ delayMs: Number(env.SPARKMAN_FAKE_DELAY_MS ?? 120) }) : null
const kimiHost = fakeKimi
  ? fakeKimi.host
  : kimiBin
    ? await openKimi({ bin: kimiBin, cwd: defaultCwd, records: new KimiRecords(env.KIMI_CODE_HOME ?? path.join(os.homedir(), '.kimi-code')) }).catch((err: unknown) => {
        console.warn(`  Kimi can’t be used: ${err instanceof Error ? err.message : String(err)}`)
        return null
      })
    : null
// its sessions in tmux windows, where SparkMan reads along and types
const fakeKimiWindows = fakeKimi && createFakeKimiWindows(fakeKimi.records, { delayMs: Number(env.SPARKMAN_FAKE_DELAY_MS ?? 120) })
const kimiWindows = fakeKimiWindows?.windows ?? (kimiHost && kimiBin ? new KimiWindows({ records: kimiHost.records, bin: kimiBin }) : undefined)
if (kimiHost && kimiWindows) kimiHost.windows = kimiWindows
const kimiStore: SessionStore | null = kimiHost
  ? new SessionStore({
      dir: kimiDir,
      onEvent: ownSessions(notices, (id) => kimiStore?.activity(id).tasks ?? 0),
      defaultCwd,
      defaultMode: 'manual',
      allowBypass,
      factory: (summary, events, hooks) => new KimiSession(summary, events, { ...hooks, host: kimiHost, filesDir: path.join(kimiDir, 'files', summary.id) }),
    })
  : null
// one in a terminal, one that ended, and one somebody started in tmux
const fakeKimiOpen = fakeKimi && [{ pid: 1, conversation: writeSomeKimi(fakeKimi.records, defaultCwd).open }]
fakeKimiWindows?.byHand('photos', defaultCwd).type('How full is the disk with the photos?')
const kimiElsewhere = kimiHost && kimiWindows && kimiStore ? new KimiElsewhere({ store: kimiStore, records: kimiHost.records, windows: kimiWindows, ...(fakeKimiOpen ? { processes: () => fakeKimiOpen, end: () => void fakeKimiOpen.pop(), alive: () => fakeKimiOpen.length > 0 } : {}) }) : undefined
if (kimiHost && kimiWindows && kimiStore && kimiElsewhere) {
  kimiWindows.before = () => kimiStore.list().flatMap((s) => (s.threadId && kimiHost.written(s.threadId) > (s.transcriptSeq ?? 0) ? [s.threadId] : []))
  kimiWindows.follow = (conversation) => kimiElsewhere.follow(conversation)
  kimiWindows.looked = () => kimiElsewhere.look()
}
const stopKimiWindows = kimiWindows?.watch()
const kimi = kimiHost && kimiStore ? { store: kimiStore, models: kimiHost.models, plans: kimiHost.plans, ...(kimiWindows ? { windows: kimiWindows } : {}), ...(kimiElsewhere ? { elsewhere: kimiElsewhere } : {}) } : undefined

// Grok Build on the host, with the login it has there
const grokDir = path.join(dataDir, 'grok')
const grokBin = fake || env.SPARKMAN_GROK === '0' ? null : (findBinary(env.SPARKMAN_GROK_BIN ?? 'grok') ?? findBinary(path.join(os.homedir(), '.grok', 'bin', 'grok')))
const fakeGrok = fake ? createFakeGrok({ delayMs: Number(env.SPARKMAN_FAKE_DELAY_MS ?? 120) }) : null
const grokHost = fakeGrok
  ? fakeGrok.host
  : grokBin
    ? await openGrok({ bin: grokBin, cwd: defaultCwd, records: new GrokRecords(env.GROK_HOME ?? path.join(os.homedir(), '.grok')) }).catch((err: unknown) => {
        console.warn(`  Grok can’t be used: ${err instanceof Error ? err.message : String(err)}`)
        return null
      })
    : null
// its sessions in tmux windows, where SparkMan reads along and types
const fakeGrokWindows = fakeGrok && createFakeGrokWindows(fakeGrok.records, { delayMs: Number(env.SPARKMAN_FAKE_DELAY_MS ?? 120) })
const grokWindows = fakeGrokWindows?.windows ?? (grokHost && grokBin ? new GrokWindows({ records: grokHost.records, bin: grokBin }) : undefined)
if (grokHost && grokWindows) grokHost.windows = grokWindows
if (grokHost && fleetMcp) grokHost.lookups = () => (claudeTools() ? { server: fleetMcp.bridge(FLEET_SERVER), tools: FLEET_TOOLS } : null)
if (grokHost && fake) grokHost.lookups = () => ({ server: { name: FLEET_SERVER }, tools: FLEET_TOOLS })
const grokStore: SessionStore | null = grokHost
  ? new SessionStore({
      dir: grokDir,
      onEvent: ownSessions(notices, (id) => grokStore?.activity(id).tasks ?? 0),
      defaultCwd,
      defaultMode: 'default',
      allowBypass,
      factory: (summary, events, hooks) => new GrokSession(summary, events, { ...hooks, host: grokHost, filesDir: path.join(grokDir, 'files', summary.id) }),
    })
  : null
// one in a terminal, one that ended, and one somebody started in tmux
const fakeGrokOpen = fakeGrok && [{ pid: 1, conversation: writeSomeGrok(fakeGrok.records, defaultCwd).open }]
fakeGrokWindows?.byHand('scripts', defaultCwd).type('How full is the disk with the scripts?')
const grokElsewhere = grokHost && grokWindows && grokStore ? new GrokElsewhere({ store: grokStore, records: grokHost.records, windows: grokWindows, ...(fakeGrokOpen ? { processes: () => fakeGrokOpen, end: () => void fakeGrokOpen.pop(), alive: () => fakeGrokOpen.length > 0 } : {}) }) : undefined
if (grokHost && grokWindows && grokStore && grokElsewhere) {
  grokWindows.before = () => grokStore.list().flatMap((s) => (s.threadId && (s.transcriptSeq !== undefined || grokHost.records.writtenAt(s.threadId) > s.updatedAt + 1000) ? [s.threadId] : []))
  grokWindows.follow = (conversation) => grokElsewhere.follow(conversation)
  grokWindows.looked = () => grokElsewhere.look()
}
const stopGrokWindows = grokWindows?.watch()
const grok = grokHost && grokStore ? { store: grokStore, models: grokHost.models, plans: grokHost.plans, ...(grokWindows ? { windows: grokWindows } : {}), ...(grokElsewhere ? { elsewhere: grokElsewhere } : {}) } : undefined
const ownPlaces = fake ? [] : [dataDir, path.join(dataDir, '..', 'sessions.json'), fleetDir, path.dirname(usersFile)].map((p) => path.resolve(p))
// other machines whose agents SparkCode shows; in the simulator only when a test names a file
const hostsFile = env.SPARKMAN_HOSTS_FILE ?? (fake || helperSocket ? null : '/etc/sparkman/hosts.json')
// (the simulator's has made-up letters, and an installer that a test brings along)
const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }
const build = fake ? { code: env.SPARKMAN_FAKE_CODE ?? 'simulated', commit: env.SPARKMAN_FAKE_CODE ?? 'a1b2c3d', date: '2026-12-01T12:00:00Z' } : thisBuild(process.cwd())
const installer = fake ? env.SPARKMAN_FAKE_INSTALLER : path.resolve('deploy/helper.sh')
const otherHosts = hostsFile ? new OtherHosts(hostsFile, { notices, code: build.code, ...(installer ? { install: createInstall(installer, hostsFile) } : {}) }) : undefined
const programs = { claude: claudeBin, codex: () => codexBin, omp: () => ompBin, antigravity: () => agyBin, kimi: () => kimiBin, grok: () => grokBin }
const fakePrograms = fake ? createFakePrograms(env.SPARKMAN_FAKE_HOST !== undefined, () => installed.changed()) : null
const agentVersions = fakePrograms?.versions ?? createAgentVersions(programs, { claude: insideSdk })
// Codex's service goes on as it was until it is started anew, which ends what it is doing
const updaters = createUpdaters()
if (codexHost) {
  updaters.codex.cuts = () => (codexStore?.list() ?? []).filter((s) => s.state === 'running').map((s) => s.title)
  updaters.codex.after = async () => {
    if (codexSocket) await promisify(execFile)('systemctl', [...(process.getuid?.() === 0 ? [] : ['--user']), 'restart', 'sparkman-codex'], { timeout: 60_000 })
    else codexHost.close()
  }
}
const agentPrograms = fakePrograms?.programs ?? new AgentPrograms({ versions: agentVersions, bins: programs, updaters, changed: () => installed.changed() })
const installed = new Installed(agentVersions)
const restarts = new Restarts(fake ? 200 : undefined)
if (fakePrograms && fakeTerminals) fakeTerminals.installed = () => fakePrograms.now('claude')
otherHosts?.start()
const app = createApp({ ownPlaces, ...(otherHosts ? { otherHosts } : {}), ...(helperSocket ? { isLoopback: () => true } : {}), fleetMcp, notices, ...(push ? { push } : {}), prompts: new PromptStore(path.join(dataDir, 'prompts.json')), views: new ViewStore(path.join(dataDir, 'views.json')), past: new PastSessions(claudeProfiles), lookups: () => fake || claudeTools() !== null, sandbox: sandboxState, store, claudeProfiles, terminals, terminalLine: terminalNotices.lineOf, claudeModels, ...(codexStore ? { codexStore } : {}), ...(codexWindows ? { codexWindows } : {}), ...(codexElsewhere ? { codexElsewhere } : {}), ...(codexUsage ? { codexPlans: (fresh: boolean) => codexUsage(fresh ? 20_000 : 5 * 60_000) } : {}), ...(codexModels ? { codexModels } : {}), ...(omp ? { omp } : {}), ...(antigravity ? { antigravity } : {}), ...(kimi ? { kimi } : {}), ...(grok ? { grok } : {}), allowedUsers, allowedHosts, allowBypass, defaultCwd, agentVersions, agentPrograms, installed, restarts, runningVersion: fakePrograms?.running ?? createRunningVersion(), host: { ...(fake ? { name: env.SPARKMAN_FAKE_HOST ?? 'home-server', os: env.SPARKMAN_FAKE_HOST ? 'debian' : 'ubuntu' } : thisHost()), build, version, since: Date.now() }, fake, ...(fake ? { startShell: fakeShell } : {}), ...(fleet ? { fleet } : {}), ...(gatewayDb ? { gateway: gatewayDb } : {}), ...(auth ? { auth } : {}), staticDir: serveBuild ? path.resolve('dist') : undefined })

const server = helperSocket ? listenOn(helperSocket, app.fetch, env.SPARKMAN_HELPER_OWNER) : serve({ fetch: app.fetch, port, hostname }, (info) => started(`http://${hostname}:${info.port}`))
if (helperSocket) server.once('listening', () => started(helperSocket))

function started(at: string) {
  console.log(`SparkMan host agent listening on ${at}${fake ? ' (FAKE agent)' : ''}`)
  console.log(`  data: ${dataDir}   default cwd: ${defaultCwd}   bypass mode: ${allowBypass ? 'ENABLED' : 'disabled'}`)
  if (build.commit) console.log(`  version: ${build.commit} (${build.code})`)
  console.log(`  claude profiles: ${claudeProfiles.list().map((p) => p.name).join(', ')}`)
  if (!fake) console.log(`  claude: ${claudeBin() ?? 'the one inside the SDK (no claude on PATH; set SPARKMAN_CLAUDE_BIN)'}`)
  console.log(`  codex: ${codexBin ?? 'not found (set SPARKMAN_CODEX_BIN)'}${codexSocket ? `, as a service at ${codexSocket}` : ''}`)
  console.log(`  omp: ${ompHost ? `${ompHost.version} (${ompBin ?? 'fake'})` : ompBin ? 'can’t be used' : 'not found (set SPARKMAN_OMP_BIN)'}`)
  console.log(`  antigravity: ${agyHost ? `${agyHost.version} (${agyBin ?? 'fake'})` : agyBin ? 'can’t be used' : 'not found (set SPARKMAN_ANTIGRAVITY_BIN)'}`)
  console.log(`  kimi: ${kimiHost ? `${kimiHost.version} (${kimiBin ?? 'fake'})` : kimiBin ? 'can’t be used' : 'not found (set SPARKMAN_KIMI_BIN)'}`)
  console.log(`  grok: ${grokHost ? `${grokHost.version} (${grokBin ?? 'fake'})` : grokBin ? 'can’t be used' : 'not found (set SPARKMAN_GROK_BIN)'}`)
  console.log(`  sign-in: ${auth ? `on (${usersFile})` : 'off (no users file)'}`)
  console.log(`  fleet: ${fleetCfg ? `${fleetCfg.hosts.length} nodes (live)` : 'simulator (no fleet config)'}`)
  if (helperSocket) return
  if (allowedUsers.length === 0) console.warn('  SPARKMAN_ALLOWED_USERS is empty: tailnet requests will be rejected (local access only).')
  else console.log(`  tailnet users: ${allowedUsers.join(', ')}  →  expose with: tailscale serve --bg ${port}`)
}

let shuttingDown = false
function shutdown() {
  // systemd signals the whole group, so pnpm's forwarded SIGTERM arrives as a second one
  if (shuttingDown) return
  shuttingDown = true
  stopWatching()
  terminalNotices.stop()
  incidentNotices.stop()
  terminals.close()
  store.closeAll()
  fleet?.stop()
  otherHosts?.stop()
  restarts.close()
  stopCodexElsewhere?.()
  codexStore?.closeAll()
  stopOmpWindows?.()
  stopOmpElsewhere?.()
  stopAgyWindows?.()
  stopKimiWindows?.()
  stopGrokWindows?.()
  ompStore?.closeAll()
  agyStore?.closeAll()
  kimiStore?.closeAll()
  grokStore?.closeAll()
  kimiHost?.server.close()
  codexHost?.close()
  server.close(() => process.exit(0))
  setTimeout(() => process.exit(0), 2000).unref()
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
