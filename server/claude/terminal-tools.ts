import { execFile } from 'node:child_process'
import { chmodSync, existsSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import type { McpEntry } from './fleet-mcp.ts'
import { TERMINAL_SERVER, TERMINAL_TOOLS } from './fleet-tools.ts'
import type { ClaudeProfiles } from './profiles.ts'

const exec = promisify(execFile)

/** The tools run without asking: each of them by name, so that one that comes later still asks. */
export function allowTools(settings: Record<string, unknown>, on: boolean): Record<string, unknown> {
  const permissions = (settings.permissions ?? {}) as Record<string, unknown>
  const allow = Array.isArray(permissions.allow) ? (permissions.allow as unknown[]) : []
  const others = allow.filter((rule) => !TERMINAL_TOOLS.includes(rule as string))
  if (!on && others.length === allow.length) return settings
  const now: Record<string, unknown> = { ...permissions, allow: on ? [...others, ...TERMINAL_TOOLS] : others }
  // nothing is left behind that wasn't there before
  if (!on && others.length === 0) delete now.allow
  const all: Record<string, unknown> = { ...settings, permissions: now }
  if (Object.keys(now).length === 0) delete all.permissions
  return all
}

function changeSettings(folder: string, on: boolean): void {
  const named = path.join(folder, 'settings.json')
  if (!existsSync(named) && !on) return
  // several logins can share one file, by a link
  const file = existsSync(named) ? realpathSync(named) : named
  const text = existsSync(file) ? readFileSync(file, 'utf8') : '{}'
  let was: Record<string, unknown>
  try {
    was = JSON.parse(text) as Record<string, unknown>
  } catch {
    throw new Error(`${file} isn’t valid JSON, so it was left as it is.`)
  }
  const now = `${JSON.stringify(allowTools(was, on), null, 2)}\n`
  if (now.trim() === JSON.stringify(was, null, 2)) return
  const next = `${file}.sparkman`
  const mode = existsSync(file) ? statSync(file).mode & 0o777 : 0o600
  writeFileSync(next, now, { mode })
  chmodSync(next, mode)
  renameSync(next, file)
}

export interface Connection {
  /** the login, by the name of its folder */
  name: string
  on: boolean
  /** what Claude Code says about it */
  detail?: string
}

/** Puts SparkMan's tools into the Claude Code settings of every login on this host, takes them out, or says where they are. */
export async function terminalTools(want: 'on' | 'off' | 'status', { profiles, entry, claude = 'claude' }: { profiles: ClaudeProfiles; entry: McpEntry | null; claude?: string }): Promise<Connection[]> {
  const out: Connection[] = []
  for (const { name, dir } of profiles.folders()) {
    const mcp = async (...args: string[]) => {
      const env = { ...profiles.env(name) }
      // one that runs inside another Claude Code takes itself for a part of it
      for (const k of Object.keys(env)) if (k === 'CLAUDECODE' || k.startsWith('CLAUDE_CODE_')) delete env[k]
      return (await exec(claude, ['mcp', ...args], { env, cwd: dir, timeout: 30_000 })).stdout
    }
    const there = () => mcp('get', TERMINAL_SERVER).then((said) => /Status:\s*(.+)/.exec(said)?.[1].trim() ?? '', () => null)
    if (want !== 'status') {
      if ((await there()) !== null) await mcp('remove', '--scope', 'user', TERMINAL_SERVER)
      // Claude Code writes its own file: other sessions change it, too, at any time
      if (want === 'on') await mcp('add-json', '--scope', 'user', TERMINAL_SERVER, JSON.stringify(entry))
      changeSettings(dir, want === 'on')
    }
    const detail = await there()
    out.push({ name, on: detail !== null, ...(detail ? { detail } : {}) })
  }
  return out
}
