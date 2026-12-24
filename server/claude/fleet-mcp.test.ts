// @vitest-environment node
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { createApp } from '../app.ts'
import { SessionStore } from '../host-sessions/store.ts'
import { createFakeQuery } from './fake-query.ts'
import { ENTRY_FILE, FleetMcp, type McpEntry } from './fleet-mcp.ts'
import { fleetServer, type FleetView } from './fleet-tools.ts'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'fleet-mcp-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const view = { nodes: () => [], deployments: () => [], incidents: () => [], uses: async () => [], launchers: () => [], library: async () => [], redact: (t: string) => t } as unknown as FleetView
const open = (on = true) => {
  const fleetMcp = new FleetMcp({ dir, port: 4100, make: () => (on ? fleetServer(view, { terminal: true }) : null) })
  const store = new SessionStore({ dir, queryFn: createFakeQuery(), defaultCwd: '/' })
  // sign-in is for people: a program on this host has the key
  const app = createApp({ store, fleetMcp, allowedUsers: [], defaultCwd: '/', fake: true, isLoopback: () => true })
  const entry = JSON.parse(readFileSync(path.join(dir, ENTRY_FILE), 'utf8')) as McpEntry
  const key = JSON.parse(readFileSync(/'(.*)'/.exec(entry.headersHelper)![1], 'utf8')) as { Authorization: string }
  const ask = (method: string, headers: Record<string, string> = {}, params: unknown = {}, host = '127.0.0.1:4100') =>
    app.request(`http://${host}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...key, ...headers }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })
  return { app, entry, key, ask }
}

it('answers a program on this host that has the key', async () => {
  const { entry, ask } = open()
  expect(entry).toMatchObject({ type: 'http', url: 'http://127.0.0.1:4100/mcp' })
  const list = (await (await ask('tools/list')).json()) as { result: { tools: { name: string; annotations: unknown }[] } }
  expect(list.result.tools.map((t) => t.name)).toEqual(['sparks', 'models', 'jobs', 'temperatures', 'logs'])
  expect(list.result.tools.every((t) => (t.annotations as { readOnlyHint?: boolean }).readOnlyHint)).toBe(true)
  // nothing is kept between two requests, so a restart in between goes unnoticed
  const answer = (await (await open().ask('tools/call', {}, { name: 'models', arguments: {} })).json()) as { result: { content: { text: string }[]; isError?: boolean } }
  expect(answer.result.isError).toBeUndefined()
  expect(answer.result.content[0].text).toBeTruthy()
})

it('keeps the key to itself', () => {
  const { entry, key } = open()
  expect(JSON.stringify(entry)).not.toContain(key.Authorization.slice(7))
  for (const f of [ENTRY_FILE, 'claude-tools-key.json']) expect(statSync(path.join(dir, f)).mode & 0o777).toBe(0o600)
  expect(open().key).toEqual(key)
})

it('turns everybody else away', async () => {
  const { app, key, ask } = open()
  for (const Authorization of ['', 'Bearer x', `${key.Authorization}x`]) expect((await ask('tools/list', { Authorization })).status).toBe(401)
  // the tailnet, a web page, and a name that somebody else's DNS leads here
  for (const h of [{ 'x-forwarded-for': '100.64.0.2' }, { 'tailscale-user-login': 'ops@example.com' }, { origin: 'http://127.0.0.1:4100' }] as Record<string, string>[]) expect((await ask('tools/list', h)).status).toBe(403)
  expect((await ask('tools/list', {}, {}, 'sparkman.example.ts.net')).status).toBe(403)
  expect((await app.request('http://127.0.0.1:4100/mcp', { headers: { ...key } })).status).toBe(405)
  expect((await open(false).ask('tools/list')).status).toBe(404)
})
