// @vitest-environment node
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MAX_PROMPTS, type Prompt } from '../../src/host-sessions/protocol.ts'
import { createApp } from '../app.ts'
import { createFakeQuery } from '../claude/fake-query.ts'
import { PromptStore } from './prompts.ts'
import { SessionStore } from './store.ts'

let dir: string
let file: string
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'prompts-'))
  file = path.join(dir, 'data', 'prompts.json')
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const titles = (all: Prompt[] | null) => all?.map((p) => p.title).join()

describe('PromptStore', () => {
  it('keeps prompts in a file only its owner can read, in the order they were put', () => {
    const store = new PromptStore(file)
    expect(store.list()).toEqual([])
    for (const title of ['a', 'b', 'c']) store.save({ title, text: ` ${title} text\n` })
    const [a, , c] = store.list()
    expect(a).toEqual({ id: a.id, title: 'a', text: 'a text' })
    expect(titles(store.save({ title: 'C', text: 'c', at: 0 }, c.id))).toBe('C,a,b')
    // without a place it stays where it is
    expect(titles(store.save({ title: 'A', text: 'a' }, a.id))).toBe('C,A,b')
    expect(titles(store.save({ title: 'A', text: 'a', at: 99 }, a.id))).toBe('C,b,A')
    expect(titles(new PromptStore(file).list())).toBe('C,b,A')
    expect(statSync(file).mode & 0o777).toBe(0o600)
    expect(titles(store.remove(c.id))).toBe('b,A')
    expect(store.save({ title: 'x', text: 'x' }, c.id)).toBeNull()
  })

  it('doesn’t write over a file it can’t read', () => {
    new PromptStore(file).save({ title: 'a', text: 'a' })
    for (const broken of ['[{"id": 1}]', '{', '{}']) {
      writeFileSync(file, broken)
      expect(() => new PromptStore(file).save({ title: 'b', text: 'b' })).toThrow()
      expect(readFileSync(file, 'utf8')).toBe(broken)
    }
  })
})

it('is there over HTTP, for whoever may use the page', async () => {
  const store = new SessionStore({ dir, queryFn: createFakeQuery(), defaultCwd: '/' })
  const app = createApp({ store, prompts: new PromptStore(file), allowedUsers: [], defaultCwd: '/', fake: true, isLoopback: () => true })
  const call = async (url: string, method = 'GET', body?: unknown) => {
    const r = await app.request(`/api/prompts${url}`, { method, headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
    return { status: r.status, body: (await r.json()) as Prompt[] }
  }
  expect(await call('')).toEqual({ status: 200, body: [] })
  const { body: [p] } = await call('', 'POST', { title: 'Status', text: 'What runs right now?' })
  expect((await call(`/${p.id}`, 'PUT', { title: 'Now', text: p.text })).body).toEqual([{ ...p, title: 'Now' }])
  expect((await call('/gone', 'PUT', { title: 'x', text: 'x' })).status).toBe(404)
  for (const wrong of [null, {}, { title: '', text: 'x' }, { title: 'x', text: ' ' }, { title: 'x'.repeat(81), text: 'x' }, { title: 'x', text: 'x'.repeat(20_001) }, { title: 'x', text: 'x', at: -1 }, { title: 'x', text: 'x', at: '1' }]) expect((await call('', 'POST', wrong)).status).toBe(400)
  writeFileSync(file, JSON.stringify(Array.from({ length: MAX_PROMPTS }, (_, i) => ({ id: String(i), title: 't', text: 't' }))))
  expect((await call('', 'POST', { title: 'x', text: 'x' })).status).toBe(409)
  expect((await call('/0', 'DELETE')).body).toHaveLength(MAX_PROMPTS - 1)
  expect(existsSync(`${file}.next`)).toBe(false)
  const plain = await app.request('/api/prompts', { method: 'POST', body: '{"title":"x","text":"x"}' })
  expect(plain.status).toBe(415)
})
