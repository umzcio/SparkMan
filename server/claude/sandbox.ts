import { execFile } from 'node:child_process'

/** Runs a program; what it said when it failed, null when it went well. */
export type Try = (command: string, args: string[]) => Promise<string | null>

const run: Try = (command, args) =>
  new Promise((resolve) => execFile(command, args, { timeout: 5000 }, (err, _out, stderr) => resolve(err ? stderr.trim() || err.message : null)))

/** What Claude Code's sandbox does first with a command on Linux: a namespace of its own, inside the one `bwrap` makes. */
const NESTED = ['--unshare-user', '--bind', '/', '/', '--dev', '/dev', '--', 'unshare', '--user', '--map-root-user', '--mount', 'true']

/** Why Claude Code can't run commands in a sandbox on this host; null when it can. A Mac brings its own. */
export async function sandboxProblem(has: (program: string) => boolean, { platform = process.platform, attempt = run }: { platform?: string; attempt?: Try } = {}): Promise<string | null> {
  if (platform !== 'linux') return null
  const missing = ['bwrap', 'socat'].filter((p) => !has(p))
  if (missing.length > 0) return `${missing.join(' and ')} ${missing.length > 1 ? 'aren’t' : 'isn’t'} installed on this host.`
  return (await attempt('bwrap', NESTED)) === null ? null : 'this host doesn’t let bwrap give a command its own namespaces. On Ubuntu that is an AppArmor rule.'
}
