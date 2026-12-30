// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { MAX_VIEWS, type SavedView } from '../../src/host-sessions/protocol.ts'
import { createApp } from '../app.ts'
import { createFakeQuery } from '../claude/fake-query.ts'
import { SessionStore } from './store.ts'
import { ViewStore } from './views.ts'

let dir: string
let file: string
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'views-'))
  file = path.join(dir, 'views.json')
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

it('keeps the views of the page, in the order of their tabs', async () => {
  const app = createApp({ store: new SessionStore({ dir, queryFn: createFakeQuery(), defaultCwd: '/' }), views: new ViewStore(file), allowedUsers: [], defaultCwd: '/', fake: true, isLoopback: () => true })
  const call = async (url: string, method = 'GET', body?: unknown) => {
    const r = await app.request(`/api/views${url}`, { method, headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
    return { status: r.status, body: (await r.json()) as SavedView[] }
  }
  expect(await call('')).toEqual({ status: 200, body: [] })
  const two = { name: ' Docs ', open: { session: 'a', beside: 'far~b', layout: 'r2.600.0.400.1', more: 1 }, tmux: { a: 'docs' } }
  const { body: [docs] } = await call('', 'POST', two)
  expect(docs).toEqual({ id: docs.id, name: 'Docs', open: { session: 'a', beside: 'far~b', layout: 'r2.600.0.400.1' }, tmux: { a: 'docs' } })
  expect((await call('', 'POST', { name: 'Logs', open: { session: 'c' }, tmux: {}, at: 0 })).body.map((v) => v.name)).toEqual(['Logs', 'Docs'])
  // it keeps its place, unless it gets another one
  expect((await call(`/${docs.id}`, 'PUT', { name: 'Docs 2', open: { session: 'c' } })).body.at(1)).toEqual({ id: docs.id, name: 'Docs 2', open: { session: 'c' } })
  expect((await call(`/${docs.id}`, 'PUT', { name: 'Docs', open: { session: 'c' }, at: 0 })).body.map((v) => v.name)).toEqual(['Docs', 'Logs'])
  expect((await call('/gone', 'PUT', two)).status).toBe(404)
  const long = 'x'.repeat(2000)
  for (const wrong of [null, {}, { ...two, name: ' ' }, { ...two, name: 'x'.repeat(41) }, { ...two, open: {} }, { ...two, open: { session: 1 } }, { ...two, open: { session: 'a', beside: long } }, { ...two, tmux: ['a'] }, { ...two, tmux: { a: 1 } }, { ...two, at: -1 }]) expect((await call('', 'POST', wrong)).status).toBe(400)
  expect((await call(`/${docs.id}`, 'DELETE')).body.map((v) => v.name)).toEqual(['Logs'])
  writeFileSync(file, JSON.stringify(Array.from({ length: MAX_VIEWS }, (_, i) => ({ id: String(i), name: 'n', open: { session: 's' } }))))
  expect((await call('', 'POST', two)).status).toBe(409)
  writeFileSync(file, '[{"id":"1","name":"n"}]')
  expect((await call('')).status).toBe(500)
})
