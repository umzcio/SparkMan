import { createContext, useContext, type ComponentType } from 'react'
import type { AgentId } from '@/host-sessions/arrange'
import { antigravityApi, claudeApi, codexApi, grokApi, hostsApi, kimiApi, ompApi, type SessionApi } from '@/host-sessions/session-api'
import { ANTIGRAVITY_MODES, CLAUDE_MODES, CODEX_MODES, GROK_MODES, KIMI_MODES, OMP_MODES, type HostMode, type ModeOption } from '@/host-sessions/protocol'
import { AntigravityMark } from '@/components/antigravity-mark'
import { GrokMark } from '@/components/grok-mark'
import { KimiMark } from '@/components/kimi-mark'
import { ClaudeMark } from '@/components/claude-mark'
import { CodexMark } from '@/components/codex-mark'
import { OmpMark } from '@/components/omp-mark'

/** Everything that differs between the host agents the chat UI drives. */
export interface AgentProvider {
  id: AgentId
  /** what is known about it is kept under this: its id, and the machine when it isn't this one */
  scope: string
  /** none: this one */
  host?: { id: string; name: string }
  name: string
  /** the program itself, by its whole name */
  program: string
  description: string
  /** `mono` inherits currentColor (on a coloured button) */
  Mark: ComponentType<{ className?: string; label?: string | null; mono?: boolean }>
  /** the button that sends, once there is something to send */
  accent: string
  api: SessionApi
  modes: ModeOption[]
  /** the no-guardrails mode, only offered when the host opts in; left out by an agent that has none */
  optInMode?: HostMode
  optInConfirm?: { title: string; body: string; action: string }
  /** mode for new sessions */
  defaultMode: HostMode
  /** the one that asks before it changes anything, for several in the same folder */
  asksMode: HostMode
  features: {
    /** dollar cost per turn (Codex on a ChatGPT plan reports tokens instead) */
    cost: boolean
    rewind: boolean
    fork: boolean
    plugins: boolean
    tasks: boolean
    /** what it runs in the background can be stopped, and a command sent there */
    manageTasks: boolean
    /** or only stopped */
    stopsTasks?: boolean
    /** its MCP servers are known */
    mcp: boolean
    /** it signs in somewhere */
    account: boolean
    /** its models are a list that can change, in groups, and one is picked at the start */
    picksModel: boolean
    /** it has commands to type after a `/` */
    commands: boolean
    /** "Always allow" on approvals for the rest of the session */
    approveForSession: boolean
    /** per-session budget and extra directories at start */
    budget: boolean
    additionalDirectories: boolean
    /** a number of tokens the model paces itself by */
    tokenBudget: boolean
    fallbackModel: boolean
    sandbox: boolean
    /** several logins on the host to choose from */
    profiles: boolean
    /** its sessions in terminals can be watched and moved, those that ended are listed, and its subagents can be read along with */
    terminals: boolean
    /** in tmux it runs there and not here, and a session moves from one to the other */
    movesToTmux: boolean
    /** the host can say how much of its plan each login has used */
    planUsage: boolean
    /** its plan has limits of their own for some models, instead of one row for each login */
    limitsByModel: boolean
  }
  /** shown when the server has no API for this agent */
  setupHint: string
  /** which sessions somebody started in a terminal can be written to from the page, for the one that can't */
  reachable: string
  /** it runs in a service of its own, which a restart of SparkMan leaves alone */
  outlivesSparkMan?: boolean
}

export const CLAUDE: AgentProvider = {
  id: 'claude',
  scope: 'claude',
  name: 'Claude',
  program: 'Claude Code',
  description: 'Claude Code running on this SparkMan host — not the Spark nodes',
  Mark: ClaudeMark,
  accent: 'bg-claude text-white hover:bg-claude/85 hover:text-white dark:hover:bg-claude/85',
  api: claudeApi,
  modes: CLAUDE_MODES,
  optInMode: 'bypassPermissions',
  optInConfirm: {
    title: 'Bypass all permission checks?',
    body: 'Claude Code will edit files and run any command on this host without asking. Only use this for work you would let it do unattended.',
    action: 'Enable bypass',
  },
  defaultMode: 'default',
  asksMode: 'default',
  features: { cost: true, rewind: true, fork: true, plugins: false, tasks: true, manageTasks: true, mcp: true, account: true, picksModel: false, commands: true, approveForSession: false, budget: true, additionalDirectories: true, tokenBudget: true, fallbackModel: true, sandbox: true, profiles: true, terminals: true, movesToTmux: true, planUsage: true, limitsByModel: false },
  setupHint: 'On the SparkMan host run pnpm server (or pnpm start), then reload.',
  reachable: 'Sessions in tmux can be written to from here.',
}

export const CODEX: AgentProvider = {
  id: 'codex',
  scope: 'codex',
  name: 'Codex',
  program: 'Codex',
  description: 'OpenAI Codex CLI running on this SparkMan host — not the Spark nodes',
  Mark: CodexMark,
  accent: 'bg-foreground text-background hover:bg-foreground/85 hover:text-background dark:hover:bg-foreground/85',
  api: codexApi,
  modes: CODEX_MODES,
  optInMode: 'full-access',
  optInConfirm: {
    title: 'Give Codex full access?',
    body: 'Codex will run without a sandbox and without asking — any command, anywhere on this host. Only use this for work you would let it do unattended.',
    action: 'Enable full access',
  },
  defaultMode: 'auto',
  asksMode: 'read-only',
  features: { cost: false, rewind: false, fork: true, plugins: true, tasks: false, manageTasks: false, mcp: true, account: true, picksModel: false, commands: true, approveForSession: true, budget: false, additionalDirectories: false, tokenBudget: false, fallbackModel: false, sandbox: false, profiles: false, terminals: true, movesToTmux: false, planUsage: true, limitsByModel: false },
  setupHint: 'Install the Codex CLI on the SparkMan host (npm i -g @openai/codex), sign in with codex login, then restart the SparkMan server.',
  reachable: 'One started without --no-daemon and -c can be written to from here.',
  outlivesSparkMan: true,
}

export const OMP: AgentProvider = {
  id: 'omp',
  scope: 'omp',
  name: 'omp',
  program: 'omp',
  description: 'omp running on this SparkMan host, with the models your own machines serve',
  Mark: OmpMark,
  accent: 'bg-foreground text-background hover:bg-foreground/85 hover:text-background dark:hover:bg-foreground/85',
  api: ompApi,
  modes: OMP_MODES,
  optInMode: 'never-ask',
  optInConfirm: {
    title: 'Never ask?',
    body: 'omp will edit files and run commands on this host without asking, except in protected folders and for commands that can do serious damage. Only use this for work you would let it do unattended.',
    action: 'Never ask',
  },
  defaultMode: 'ask',
  asksMode: 'ask',
  features: { cost: false, rewind: false, fork: true, plugins: false, tasks: true, manageTasks: false, stopsTasks: true, mcp: false, account: false, picksModel: true, commands: true, approveForSession: false, budget: false, additionalDirectories: false, tokenBudget: false, fallbackModel: false, sandbox: false, profiles: false, terminals: true, movesToTmux: false, planUsage: false, limitsByModel: false },
  setupHint: 'Install omp on the SparkMan host (omp.sh), then restart the SparkMan server. It needs no login: it uses the models the gateway serves.',
  reachable: 'After pnpm omp:share on, the ones you start can be written to from here.',
}

export const ANTIGRAVITY: AgentProvider = {
  id: 'antigravity',
  scope: 'antigravity',
  name: 'Antigravity',
  program: 'Antigravity',
  description: 'Google’s Antigravity CLI running on this SparkMan host — not the Spark nodes',
  Mark: AntigravityMark,
  accent: 'bg-foreground text-background hover:bg-foreground/85 hover:text-background dark:hover:bg-foreground/85',
  api: antigravityApi,
  modes: ANTIGRAVITY_MODES,
  defaultMode: 'default',
  asksMode: 'default',
  features: { cost: false, rewind: false, fork: false, plugins: false, tasks: true, manageTasks: false, mcp: false, account: true, picksModel: true, commands: true, approveForSession: false, budget: false, additionalDirectories: false, tokenBudget: false, fallbackModel: false, sandbox: false, profiles: false, terminals: true, movesToTmux: false, planUsage: true, limitsByModel: true },
  setupHint: 'Install the Antigravity CLI on the SparkMan host (antigravity.google), sign in with agy login, then restart the SparkMan server.',
  reachable: 'Sessions in tmux can be written to from here.',
}

export const KIMI: AgentProvider = {
  id: 'kimi',
  scope: 'kimi',
  name: 'Kimi',
  program: 'Kimi Code',
  description: 'Moonshot AI’s Kimi Code running on this SparkMan host — not the Spark nodes',
  Mark: KimiMark,
  accent: 'bg-foreground text-background hover:bg-foreground/85 hover:text-background dark:hover:bg-foreground/85',
  api: kimiApi,
  modes: KIMI_MODES,
  optInMode: 'auto',
  optInConfirm: {
    title: 'Never ask?',
    body: 'Kimi will edit files, run any command on this host and answer its own questions without asking. Only use this for work you would let it do unattended.',
    action: 'Never ask',
  },
  defaultMode: 'manual',
  asksMode: 'manual',
  features: { cost: false, rewind: false, fork: true, plugins: true, tasks: true, manageTasks: true, mcp: true, account: true, picksModel: true, commands: true, approveForSession: true, budget: false, additionalDirectories: false, tokenBudget: false, fallbackModel: false, sandbox: false, profiles: false, terminals: true, movesToTmux: false, planUsage: true, limitsByModel: false },
  setupHint: 'Install Kimi Code on the SparkMan host (code.kimi.ai), sign in with kimi login, then restart the SparkMan server.',
  reachable: 'Sessions in tmux can be written to from here.',
}

export const GROK: AgentProvider = {
  id: 'grok',
  scope: 'grok',
  name: 'Grok',
  program: 'Grok Build',
  description: 'xAI’s Grok Build running on this SparkMan host — not the Spark nodes',
  Mark: GrokMark,
  accent: 'bg-foreground text-background hover:bg-foreground/85 hover:text-background dark:hover:bg-foreground/85',
  api: grokApi,
  modes: GROK_MODES,
  optInMode: 'always-approve',
  optInConfirm: {
    title: 'Never ask?',
    body: 'Grok will edit files and run any command on this host without asking. Only use this for work you would let it do unattended.',
    action: 'Never ask',
  },
  defaultMode: 'default',
  asksMode: 'default',
  features: { cost: false, rewind: false, fork: true, plugins: false, tasks: true, manageTasks: true, mcp: true, account: false, picksModel: true, commands: true, approveForSession: false, budget: false, additionalDirectories: false, tokenBudget: false, fallbackModel: false, sandbox: false, profiles: false, terminals: true, movesToTmux: false, planUsage: true, limitsByModel: false },
  setupHint: 'Install Grok Build on the SparkMan host (x.ai/cli), sign in with grok login, then restart the SparkMan server.',
  reachable: 'Sessions in tmux can be written to from here.',
}

/** In this order everywhere. */
export const PROVIDERS = [CLAUDE, CODEX, OMP, ANTIGRAVITY, KIMI, GROK]
export const providerOf = (id: AgentId): AgentProvider => PROVIDERS.find((p) => p.id === id)!

export const scopeOf = (id: AgentId, host?: string): string => (host === undefined ? id : `${id}@${host}`)

const elsewhere = new Map<string, AgentProvider>()

/** The same agent on another machine. It is the very same object each time, so that nothing starts over. */
export function providerOn(host: { id: string; name: string } | undefined, id: AgentId): AgentProvider {
  const here = providerOf(id)
  if (!host) return here
  const scope = scopeOf(id, host.id)
  const known = elsewhere.get(scope)
  if (known?.host?.name === host.name) return known
  const made: AgentProvider = {
    ...here,
    scope,
    host: { id: host.id, name: host.name },
    api: known?.api ?? hostsApi.agent(host.id, id),
    setupHint: here.setupHint.replace('the SparkMan host', host.name).replace('the SparkMan server', 'the SparkCode helper there'),
  }
  elsewhere.set(scope, made)
  return made
}

const ProviderContext = createContext<AgentProvider>(CLAUDE)

export const ProviderProvider = ProviderContext.Provider

export const useProvider = () => useContext(ProviderContext)
