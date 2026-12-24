// @vitest-environment node
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { TERMINAL_TOOLS } from './fleet-tools.ts'
import { createProfiles } from './profiles.ts'
import { allowTools, terminalTools } from './terminal-tools.ts'

describe('allowTools', () => {
  it('names each tool, and leaves everything else as it was', () => {
    const mine = { theme: 'dark', permissions: { allow: ['Bash(ls:*)'], defaultMode: 'auto' } }
    const on = allowTools(mine, true)
    expect(on).toEqual({ theme: 'dark', permissions: { allow: ['Bash(ls:*)', ...TERMINAL_TOOLS], defaultMode: 'auto' } })
    expect(allowTools(on, true)).toEqual(on)
    expect(JSON.stringify(allowTools(on, false))).toBe(JSON.stringify(mine))
    expect(allowTools(allowTools({}, true), false)).toEqual({})
    expect(allowTools(mine, false)).toBe(mine)
  })
})

describe('terminalTools', () => {
  let home: string
  let claude: string
  const entry = { type: 'http' as const, url: 'http://127.0.0.1:4100/mcp', headersHelper: "cat '/x/key.json'" }
  beforeEach(() => {
    home = mkdtempSync(path.join(os.tmpdir(), 'terminal-tools-'))
    claude = path.join(home, 'claude')
    // what `claude mcp` does, as far as it is needed here
    writeFileSync(claude, `#!${process.execPath}
const fs = require('fs'), path = require('path'), [, , mcp, cmd, ...rest] = process.argv
const file = process.env.CLAUDE_CONFIG_DIR ? path.join(process.env.CLAUDE_CONFIG_DIR, '.claude.json') : path.join(process.env.HOME, '.claude.json')
const d = JSON.parse(fs.readFileSync(file, 'utf8')), all = (d.mcpServers ??= {})
if (process.env.CLAUDECODE) { console.error('inside'); process.exit(3) }
if (cmd === 'get') { if (!all[rest[0]]) process.exit(1); console.log('  Scope: User config\\n  Status: ✔ Connected\\n  Type: http') }
if (cmd === 'add-json') { if (rest[0] !== '--scope' || rest[1] !== 'user' || all[rest[2]]) process.exit(1); all[rest[2]] = JSON.parse(rest[3]) }
if (cmd === 'remove') delete all[rest[2]]
if (cmd !== 'get') fs.writeFileSync(file, JSON.stringify(d))
`)
    chmodSync(claude, 0o755)
    const account = JSON.stringify({ oauthAccount: { emailAddress: 'ops@example.com' } })
    for (const d of ['.claude', '.claude-work']) mkdirSync(path.join(home, d))
    writeFileSync(path.join(home, '.claude.json'), account)
    writeFileSync(path.join(home, '.claude-work', '.claude.json'), account)
  })
  afterEach(() => rmSync(home, { recursive: true, force: true }))
  const run = (want: 'on' | 'off' | 'status') => terminalTools(want, { profiles: createProfiles({ home, env: { HOME: home, PATH: process.env.PATH, CLAUDECODE: '1' } }), entry, claude })
  const servers = (file: string) => (JSON.parse(readFileSync(path.join(home, file), 'utf8')) as { mcpServers?: unknown }).mcpServers

  it('puts them into every login’s settings, also a second time, and takes them out', async () => {
    const settings = path.join(home, '.claude', 'settings.json')
    writeFileSync(settings, '{"permissions":{"allow":["Bash(ls:*)"]}}', { mode: 0o600 })
    symlinkSync(settings, path.join(home, '.claude-work', 'settings.json'))
    const on = [{ name: 'claude', on: true, detail: '✔ Connected' }, { name: 'claude-work', on: true, detail: '✔ Connected' }]
    expect((await run('status')).map((p) => p.on)).toEqual([false, false])
    expect(await run('on')).toEqual(on)
    expect(await run('on')).toEqual(on)
    expect(servers('.claude.json')).toEqual({ 'sparkman-fleet': entry })
    expect(servers('.claude-work/.claude.json')).toEqual({ 'sparkman-fleet': entry })
    expect((JSON.parse(readFileSync(settings, 'utf8')) as { permissions: { allow: string[] } }).permissions.allow).toEqual(['Bash(ls:*)', ...TERMINAL_TOOLS])
    // the link stays one
    expect(lstatSync(path.join(home, '.claude-work', 'settings.json')).isSymbolicLink()).toBe(true)
    expect((await run('off')).map((p) => p.on)).toEqual([false, false])
    expect(servers('.claude.json')).toEqual({})
    expect(JSON.parse(readFileSync(settings, 'utf8'))).toEqual({ permissions: { allow: ['Bash(ls:*)'] } })
  })

  it('leaves settings alone that it can’t read', async () => {
    const settings = path.join(home, '.claude', 'settings.json')
    writeFileSync(settings, '{ // mine\n}')
    await expect(run('on')).rejects.toThrow('left as it is')
    expect(readFileSync(settings, 'utf8')).toBe('{ // mine\n}')
  })
})
