import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import type { Build } from '../../src/host-sessions/protocol.ts'

/** Where the installer of a helper says which commit it copied; SparkMan itself runs from its repository. */
const COMMIT_FILE = '.commit'
/** SparkMan's own parts, and the simulator's: a helper never runs them */
const NOT_THERE = /^server\/(?:(?:fleet|gateway|models|bench)\/|other-hosts\/(?!listen)|.*\bfake-)/
const IMPORT = /^\s*(?:import|export)\s+(?!type\b)(?:[^'"();]*?\sfrom\s+)?['"]([^'"]+)['"]|\bimport\(\s*['"]([^'"]+)['"]\s*\)/gm

/**
 * What a helper runs, in a few letters: the server's files for the agents, the versions of the packages they use, and
 * its unit file. Two machines with the same letters do the same, whatever else changed between their commits.
 */
export function codeOf(root: string): string {
  const files = new Map<string, string>()
  const packages = new Set<string>()
  const add = (file: string): void => {
    if (files.has(file) || NOT_THERE.test(file)) return
    const full = path.join(root, file)
    if (!existsSync(full)) return
    const text = readFileSync(full, 'utf8')
    files.set(file, text)
    if (!/\.[mt]s$/.test(file)) return
    for (const [, still, later] of text.matchAll(IMPORT)) {
      const what = (still ?? later)!
      if (what.startsWith('.')) add(path.posix.join(path.posix.dirname(file), what))
      else if (!what.startsWith('node:')) packages.add(what.split('/').slice(0, what.startsWith('@') ? 2 : 1).join('/'))
    }
  }
  add('server/index.ts')
  add('deploy/sparkcode-helper.service')
  const hash = createHash('sha256')
  for (const [file, text] of [...files].sort(([a], [b]) => (a < b ? -1 : 1))) hash.update(`${file}\0${text}\0`)
  for (const name of [...packages].sort()) hash.update(`${name}@${versionOf(root, name)}\0`)
  return hash.digest('hex').slice(0, 12)
}

function versionOf(root: string, name: string): string {
  try {
    return (JSON.parse(readFileSync(path.join(root, 'node_modules', name, 'package.json'), 'utf8')) as { version: string }).version
  } catch {
    return 'none'
  }
}

/** Read once, when the server starts: later the files may be newer than what runs. */
export function thisBuild(root: string): Build {
  let said = ''
  try {
    said = existsSync(path.join(root, COMMIT_FILE)) ? readFileSync(path.join(root, COMMIT_FILE), 'utf8') : execFileSync('git', ['log', '-1', '--format=%h %cI'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 })
  } catch {
    // neither a repository nor installed by the installer
  }
  const [commit, date] = said.trim().split(' ')
  return { code: codeOf(root), ...(commit ? { commit } : {}), ...(date ? { date } : {}) }
}
