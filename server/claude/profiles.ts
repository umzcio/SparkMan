import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ClaudeProfile } from '../../src/host-sessions/protocol.ts'

type Env = Record<string, string | undefined>

/** The Claude Code logins on this host, and the environment that runs Claude Code as one of them. */
export interface ClaudeProfiles {
  /** the profile the host's own settings point at comes first */
  list(): ClaudeProfile[]
  /** null when there is no such profile (any more) */
  env(name: string): Env | null
  /** where each keeps its files; `plain`: the one Claude Code uses when nothing names another */
  folders(): { name: string; dir: string; plain: boolean }[]
}

/** Logins that would win over a profile's own when Claude Code finds them in its environment. */
const OTHER_LOGINS = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN']

const PLANS: Record<string, string> = { claude_pro: 'Pro', claude_max: 'Max', claude_team: 'Team', claude_enterprise: 'Enterprise' }
/** plans of one person: their "organization" only repeats the e-mail address */
const PERSONAL = new Set(['claude_pro', 'claude_max'])

const text = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined)

type Account = Pick<ClaudeProfile, 'email' | 'organization' | 'plan'>

/** Who a Claude Code state file (`.claude.json`) is signed in as; null when nobody is. */
export function readAccount(file: string): Account | null {
  let account: Record<string, unknown> | undefined
  try {
    account = (JSON.parse(readFileSync(file, 'utf8')) as { oauthAccount?: Record<string, unknown> }).oauthAccount
  } catch {
    return null
  }
  if (!account || typeof account !== 'object') return null
  const type = text(account.organizationType) ?? ''
  const email = text(account.emailAddress)
  const organization = PERSONAL.has(type) ? undefined : text(account.organizationName)
  const plan = text(account.planDisplayName) ?? PLANS[type]
  return { ...(email ? { email } : {}), ...(organization ? { organization } : {}), ...(plan ? { plan } : {}) }
}

function realpathOr(p: string): string {
  try {
    return realpathSync(p)
  } catch {
    return p
  }
}

/**
 * Claude Code keeps one login per config folder: `~/.claude`, or the one `CLAUDE_CONFIG_DIR` names. A second login on
 * the same host is a second folder beside it, by custom `~/.claude-<name>`. Those with a login in them are the profiles,
 * named after the folder. Read again on every call, so a new login shows up without a restart.
 */
export function createProfiles(opts: { home?: string; env?: Env } = {}): ClaudeProfiles {
  const home = opts.home ?? os.homedir()
  const base = opts.env ?? process.env
  const plain = path.join(home, '.claude')
  const own = base.CLAUDE_CONFIG_DIR ? path.resolve(base.CLAUDE_CONFIG_DIR) : plain
  // the state file is inside the folder `CLAUDE_CONFIG_DIR` names, but beside `~/.claude` when nothing names one
  const named = (dir: string) => dir !== plain || (own === plain && Boolean(base.CLAUDE_CONFIG_DIR))
  const stateFile = (dir: string) => path.join(named(dir) ? dir : home, '.claude.json')
  const nameOf = (dir: string) => path.basename(dir).replace(/^\./, '')

  // these files run to hundreds of kB and change all the time: parse one again only after it changed
  const seen = new Map<string, { stamp: string; account: Account | null }>()
  const accountOf = (dir: string): Account | null => {
    const file = stateFile(dir)
    try {
      const st = statSync(file)
      const stamp = `${st.mtimeMs}:${st.size}`
      const known = seen.get(file)
      if (known?.stamp === stamp) return known.account
      const account = readAccount(file)
      seen.set(file, { stamp, account })
      return account
    } catch {
      return null
    }
  }

  const dirs = (): string[] => {
    let beside: string[] = []
    try {
      beside = readdirSync(home)
        .filter((n) => n === '.claude' || n.startsWith('.claude-'))
        .sort()
        .map((n) => path.join(home, n))
    } catch {
      // an unreadable home still has the host's own login
    }
    return [own, ...beside.filter((d) => d !== own && accountOf(d) !== null)]
  }

  return {
    list: () =>
      dirs().map((dir) => {
        const projects = path.join(dir, 'projects')
        return { name: nameOf(dir), ...accountOf(dir), history: existsSync(projects) ? realpathOr(projects) : projects }
      }),
    folders: () => dirs().map((dir) => ({ name: nameOf(dir), dir, plain: dir === plain })),
    env(name) {
      const dir = dirs().find((d) => nameOf(d) === name)
      if (!dir) return null
      // Claude Code would ask whether a conversation begun as another login may go on; picking the login says so
      const env: Env = { ...base, CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG: '1' }
      if (dir === own) return env
      for (const k of OTHER_LOGINS) delete env[k]
      if (dir === plain) delete env.CLAUDE_CONFIG_DIR
      else env.CLAUDE_CONFIG_DIR = dir
      return env
    },
  }
}

/** Two logins that share their history and one that doesn't, for the simulated agent. */
export function createFakeProfiles(home = '/home/ops'): ClaudeProfiles {
  const profiles: ClaudeProfile[] = [
    { name: 'claude', email: 'ops@example.com', plan: 'Max', history: path.join(home, '.claude/projects') },
    { name: 'claude-work', email: 'ops@example.com', organization: 'Example Labs', plan: 'Enterprise', history: path.join(home, '.claude/projects') },
    { name: 'claude-guest', email: 'guest@example.com', organization: 'Example Labs', plan: 'Team', history: path.join(home, '.claude-guest/projects') },
  ]
  return {
    list: () => profiles.map((p) => ({ ...p })),
    env: (name) => (profiles.some((p) => p.name === name) ? { ...process.env, CLAUDE_CONFIG_DIR: path.join(home, `.${name}`) } : null),
    folders: () => profiles.map(({ name }) => ({ name, dir: path.join(home, `.${name}`), plain: name === 'claude' })),
  }
}
