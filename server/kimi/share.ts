import { chmodSync, existsSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { TERMINAL_SERVER, TERMINAL_TOOLS } from '../claude/fleet-tools.ts'

const HEAD = /^\s*\[\[?[^\]]+\]\]?\s*(?:#.*)?$/
const RULE = /^\s*\[\[\s*permission\s*\.\s*rules\s*\]\]/
const allowed = (name: string) => `[[permission.rules]]\ndecision = "allow"\npattern = "${name}"\n`

/** Kimi's settings with a rule for each tool, so that it runs without asking, or without them. Everything else stays as it is written. */
export function allowTools(toml: string, on: boolean): string {
  const tables: string[][] = [[]]
  for (const line of toml.split('\n')) {
    if (HEAD.test(line)) tables.push([])
    tables.at(-1)!.push(line)
  }
  const ours = (t: string[]) => RULE.test(t[0] ?? '') && t.some((l) => TERMINAL_TOOLS.includes(/^\s*pattern\s*=\s*["']([^"']+)["']/.exec(l)?.[1] ?? ''))
  const kept = tables.filter((t) => !ours(t))
  const rest = kept.length === tables.length ? toml : kept.map((t) => t.join('\n')).join('\n')
  if (!on) return kept.length === tables.length ? toml : `${rest.trimEnd()}\n`
  // rules that are written in one line can't be added to from below
  if (kept.some((t) => t.some((l) => /^\s*(?:permission\s*(?:\.\s*rules\s*)?=|rules\s*=)/.test(l) && (/^\s*permission/.test(l) || /^\s*\[\s*permission\s*\]/.test(t[0]))))) throw new Error('Its rules are written in one line in config.toml, so they were left as they are.')
  return `${rest.trimEnd()}${rest.trim() ? '\n\n' : ''}${TERMINAL_TOOLS.map(allowed).join('\n')}`
}

/** What a file says by now, or nothing at all: another program never finds half of it. */
function write(named: string, text: string): void {
  const file = existsSync(named) ? realpathSync(named) : named
  const mode = existsSync(file) ? statSync(file).mode & 0o777 : 0o600
  writeFileSync(`${file}.sparkman`, text, { mode })
  chmodSync(`${file}.sparkman`, mode)
  renameSync(`${file}.sparkman`, file)
}

/** Puts SparkMan's read-only tools into Kimi's own settings, takes them out, or says whether they are there. */
export function shareTools(want: 'on' | 'off' | 'status', { home, server }: { home: string; server: { command: string; args: string[] } | null }): boolean {
  const [mcp, config] = ['mcp.json', 'config.toml'].map((f) => path.join(home, f))
  if (!existsSync(home)) throw new Error(`There is no ${home}: start Kimi once first.`)
  const text = existsSync(mcp) ? readFileSync(mcp, 'utf8') : '{}'
  let all: { mcpServers?: Record<string, unknown> }
  try {
    all = JSON.parse(text) as typeof all
  } catch {
    throw new Error(`${mcp} isn’t valid JSON, so it was left as it is.`)
  }
  if (want === 'status') return all.mcpServers?.[TERMINAL_SERVER] !== undefined
  if (want === 'on' && !server) throw new Error('SparkMan has to be started first.')
  const was = existsSync(config) ? readFileSync(config, 'utf8') : ''
  // first, as it can refuse
  const now = allowTools(was, want === 'on')
  const { [TERMINAL_SERVER]: _, ...others } = all.mcpServers ?? {}
  const next = `${JSON.stringify({ ...all, mcpServers: want === 'on' ? { ...others, [TERMINAL_SERVER]: server } : others }, null, 2)}\n`
  if (now !== was) write(config, now)
  if (want === 'on' || _ !== undefined) write(mcp, next)
  return want === 'on'
}
