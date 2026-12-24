import { execFile } from 'node:child_process'
import { readFileSync } from 'node:fs'

/** Runs a program; what it said when it failed, null when it went well. */
export type Try = (command: string, args: string[]) => Promise<string | null>

const run: Try = (command, args) =>
  new Promise((resolve) => execFile(command, args, { timeout: 5000 }, (err, _out, stderr) => resolve(err ? stderr.trim() || err.message : null)))

export interface SandboxState {
  /** why Claude Code can't run commands in a sandbox on this host */
  off?: string
  /** it can, but somebody should look at this */
  note?: string
}

/** Where an administrator sets things for every Claude on the host. Only this can name another `bwrap`: Claude Code doesn't go by PATH. */
const MANAGED = '/etc/claude-code/managed-settings.json'

/** The `bwrap` an administrator picked for Claude Code; null when it takes the system's. */
export function pickedBwrap(file = MANAGED): string | null {
  try {
    const { sandbox } = JSON.parse(readFileSync(file, 'utf8')) as { sandbox?: { bwrapPath?: unknown } }
    return typeof sandbox?.bwrapPath === 'string' ? sandbox.bwrapPath : null
  } catch {
    return null
  }
}

/** What Claude Code's sandbox does first with a command on Linux, with the same rights: namespaces of its own, inside those `bwrap` makes. */
const nested = (root: boolean) => ['--unshare-user', '--unshare-pid', '--cap-drop', 'ALL', ...(root ? ['--cap-add', 'CAP_SETFCAP'] : []), '--bind', '/', '/', '--dev', '/dev', '--proc', '/proc', '--', 'unshare', '--user', '--map-root-user', '--pid', '--fork', '--mount', 'true']

const same = (a: string, b: string) => {
  try {
    return readFileSync(a).equals(readFileSync(b))
  } catch {
    return true
  }
}

interface Host {
  platform?: string
  root?: boolean
  picked?: string | null
  attempt?: Try
}

/** Whether Claude Code can run commands in a sandbox on this host. `find` says where a program is. A Mac brings its own sandbox. */
export async function checkSandbox(find: (program: string) => string | null, { platform = process.platform, root = process.getuid?.() === 0, picked = pickedBwrap(), attempt = run }: Host = {}): Promise<SandboxState> {
  if (platform !== 'linux') return {}
  if (picked && !find(picked)) return { off: `${picked}, which this host’s Claude settings name, isn’t there or can’t be run.` }
  const missing = [...(picked ? [] : ['bwrap']), 'socat'].filter((p) => !find(p))
  if (missing.length > 0) return { off: `${missing.join(' and ')} ${missing.length > 1 ? 'aren’t' : 'isn’t'} installed on this host.` }
  if ((await attempt(picked ?? 'bwrap', nested(root))) !== null) return { off: 'this host doesn’t let bwrap give a command its own namespaces. On Ubuntu that is an AppArmor rule.' }
  const system = picked && find('bwrap')
  return system && !same(picked, system) ? { note: `${picked} isn’t the same as the bwrap installed on this host. If that one was updated, copy it again.` } : {}
}
