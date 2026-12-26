import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { ASK_TOOL } from './tools.ts'
import type { HostTool } from './types.ts'

/** Where SparkMan writes down how an omp in a terminal finds it. */
export const SHARE_FILE = 'share.json'
const FIRST = '// SparkMan put this here: `pnpm omp:share off` in its folder takes it out again.'

function save(file: string, text: string): void {
  if (existsSync(file) && readFileSync(file, 'utf8') === text) return
  writeFileSync(`${file}.new`, text, { mode: 0o600 })
  renameSync(`${file}.new`, file)
}

/** `dir`: SparkMan's folder for omp. No secrets are in it. */
export function writeShare(dir: string, opts: { windows: string; bridge: string; lookups: HostTool[] }): void {
  const env = { SPARKMAN_OMP_WINDOWS: opts.windows, SPARKMAN_OMP_ASK: JSON.stringify(ASK_TOOL), ...(opts.lookups.length > 0 ? { SPARKMAN_OMP_LOOKUPS: JSON.stringify(opts.lookups) } : {}) }
  save(path.join(dir, SHARE_FILE), `${JSON.stringify({ bridge: opts.bridge, env }, null, 2)}\n`)
}

/** An extension in omp's own folder, which every omp that somebody starts on this host loads. It does nothing when SparkMan is gone. */
const extension = (share: string) => `${FIRST}
// It lets SparkMan's page take part in the sessions of omp in the terminals of this host.
import { existsSync, readFileSync } from 'node:fs'

const share = ${JSON.stringify(share)}

export default async function (pi) {
  if (process.env.SPARKMAN_OMP_WINDOW || !existsSync(share)) return
  const { bridge, env } = JSON.parse(readFileSync(share, 'utf8'))
  if (existsSync(bridge)) (await import(bridge)).default(pi, env)
}
`

/** Puts the extension into omp's folder, or takes it out; says whether it is there. A file of the same name that isn't SparkMan's stays as it is. */
export function shareTerminals(want: 'on' | 'off' | 'status', opts: { home: string; share: string | null }): boolean {
  const file = path.join(opts.home, 'extensions', 'sparkman.ts')
  const there = existsSync(file) ? readFileSync(file, 'utf8') : null
  if (there !== null && !there.startsWith(FIRST)) throw new Error(`${file} is there already and isn’t SparkMan’s.`)
  if (want === 'on') {
    if (!opts.share) throw new Error(`No ${SHARE_FILE}: start SparkMan first, as this user, with omp installed.`)
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    save(file, extension(opts.share))
    return true
  }
  if (want === 'off') rmSync(file, { force: true })
  return want === 'status' && there !== null
}
