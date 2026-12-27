// @vitest-environment node
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { TERMINAL_TOOLS } from '../claude/fleet-tools.ts'
import { allowTools, shareTools } from './share.ts'

const MINE = '# mine\ndefault_model = "kimi-code/k3"\n\n[[permission.rules]]\ndecision = "deny"\npattern = "Read(secrets/**)"\n\n[models."kimi-code/k3"]\nmodel = "k3"\n'
let home: string
beforeEach(() => {
  home = mkdtempSync(path.join(os.tmpdir(), 'kimi-share-'))
})
afterEach(() => rmSync(home, { recursive: true, force: true }))

it('names each tool, and leaves everything else as it was', () => {
  const on = allowTools(MINE, true)
  expect(on.startsWith(MINE)).toBe(true)
  for (const t of TERMINAL_TOOLS) expect(on).toContain(`[[permission.rules]]\ndecision = "allow"\npattern = "${t}"\n`)
  expect(allowTools(on, true)).toBe(on)
  expect(allowTools(on, false)).toBe(MINE)
  expect(allowTools(MINE, false)).toBe(MINE)
  expect(allowTools(allowTools('', true), false).trim()).toBe('')
  expect(() => allowTools('[permission]\nrules = [{ decision = "allow", pattern = "Read" }]\n', true)).toThrow('one line')
})

it('puts them into Kimi’s files and takes them out, and keeps who can read these', () => {
  const [mcp, config] = [path.join(home, 'mcp.json'), path.join(home, 'config.toml')]
  writeFileSync(mcp, '{"mcpServers":{"files":{"command":"files-mcp"}}}')
  writeFileSync(config, MINE)
  chmodSync(config, 0o600)
  const server = { command: 'node', args: ['bridge.mjs', 'http://127.0.0.1:4100/mcp', '/x/key.json'] }
  expect(shareTools('status', { home, server })).toBe(false)
  expect(shareTools('on', { home, server })).toBe(true)
  expect(shareTools('status', { home, server: null })).toBe(true)
  expect(JSON.parse(readFileSync(mcp, 'utf8'))).toEqual({ mcpServers: { files: { command: 'files-mcp' }, 'sparkman-fleet': server } })
  expect(statSync(config).mode & 0o777).toBe(0o600)
  expect(shareTools('off', { home, server: null })).toBe(false)
  expect(JSON.parse(readFileSync(mcp, 'utf8'))).toEqual({ mcpServers: { files: { command: 'files-mcp' } } })
  expect(readFileSync(config, 'utf8')).toBe(MINE)
  writeFileSync(mcp, '{')
  expect(() => shareTools('on', { home, server })).toThrow('left as it is')
  expect(() => shareTools('on', { home: path.join(home, 'nothing'), server })).toThrow('start Kimi once')
})
