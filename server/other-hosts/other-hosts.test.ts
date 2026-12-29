// @vitest-environment node
import type { spawn } from 'node:child_process'
import { mkdtempSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import type { Server } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { Hono } from 'hono'
import { streamSSE } from 'hono/streaming'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { Build } from '../../src/host-sessions/protocol.ts'
import type { Notice } from '../../src/notices/protocol.ts'
import { Notices } from '../notices/notices.ts'
import { NoticeStore } from '../notices/store.ts'
import { checkHosts, HELPER_SOCKET, readHosts } from './config.ts'
import { OtherHosts } from './hosts.ts'
import { Link } from './link.ts'
import { createInstall, type Install } from './install.ts'
import { listenOn } from './listen.ts'
import { eventReader } from './notices.ts'
import { mountOtherHosts, passedHeaders } from './routes.ts'

let dir: string
beforeEach(() => void (dir = mkdtempSync(path.join(os.tmpdir(), 'other-hosts-'))))
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('the hosts file', () => {
  test('says where the helpers are', () => {
    const file = path.join(dir, 'hosts.json')
    expect(readHosts(file)).toEqual([])
    writeFileSync(file, JSON.stringify([{ id: 'garage', ssh: 'me@garage' }, { id: 'here-too', name: 'Second', socket: '/tmp/x.sock' }]))
    expect(readHosts(file)).toEqual([{ id: 'garage', ssh: 'me@garage', socket: HELPER_SOCKET }, { id: 'here-too', name: 'Second', socket: '/tmp/x.sock' }])
  })

  test.each([
    ['no list', {}],
    ['no id', [{ ssh: 'a' }]],
    ['an id that has the sign between host and session', [{ id: 'a~b' }]],
    ['the same id twice', [{ id: 'a' }, { id: 'a' }]],
    ['an option for ssh', [{ id: 'a', ssh: '-oProxyCommand=x' }]],
    ['more than a host for ssh', [{ id: 'a', ssh: 'host command' }]],
    ['a socket that isn’t a path', [{ id: 'a', socket: 'x.sock' }]],
  ])('refuses %s', (_, hosts) => {
    expect(() => checkHosts(hosts)).toThrow()
  })
})

test('events come out whole, however they were cut', () => {
  const got: unknown[] = []
  const read = eventReader((event, data, id) => got.push([event, data, id]))
  for (const part of ['event: hel', 'lo\nid: 4\ndata: {}\n', '\nevent: notice\ndata: a\ndata: b\n\nevent: ping\ndata: \n\n']) read(part)
  expect(got).toEqual([['hello', '{}', '4'], ['notice', 'a\nb', null], ['ping', '', null]])
})

describe('what comes along with an answer', () => {
  test('no cookies, and never a guess at the type', () => {
    expect(passedHeaders({ 'content-type': 'image/png', 'set-cookie': ['a=b'], 'access-control-allow-origin': '*', 'content-length': '3' })).toEqual({ 'content-type': 'image/png', 'content-length': '3', 'x-content-type-options': 'nosniff' })
  })
  test.each([['text/html', undefined], ['image/svg+xml', undefined], ['text/html', 'sandbox allow-scripts allow-same-origin']])('a %s with the policy %s can’t do anything here', (type, policy) => {
    expect(passedHeaders({ 'content-type': type, 'content-security-policy': policy })['content-security-policy']).toMatch(/^default-src 'none';.*sandbox$/)
  })
  test('one without a type is only for saving', () => {
    expect(passedHeaders({})).toEqual({ 'content-type': 'application/octet-stream', 'x-content-type-options': 'nosniff' })
  })
  test('a sandbox it already has stays', () => {
    expect(passedHeaders({ 'content-type': 'text/html', 'content-security-policy': "default-src 'none'; sandbox allow-scripts" })['content-security-policy']).toBe("default-src 'none'; sandbox allow-scripts")
  })
})

/** A helper on a socket, and SparkMan in front of it. */
describe('through a socket', () => {
  let server: Server
  let hosts: OtherHosts
  let notices: Notices
  let app: Hono
  const asked: { method: string; url: string; headers: Record<string, string>; body: string }[] = []
  let tell: (n: Partial<Notice>) => void
  let build: Build | undefined
  let state = 'idle'
  const install = vi.fn<Install>(async () => undefined)
  const socket = () => path.join(dir, 'helper', 'helper.sock')

  const helper = () => {
    const h = new Hono()
    h.get('/api/host', (c) => c.json({ name: 'garage-box', os: 'debian', ...(build ? { build } : {}) }))
    h.get('/api/claude/sessions', (c) => c.json([{ title: 'Find the big logs', state }, { title: 'Done', state: 'idle' }]))
    h.get('/api/notices/stream', (c) =>
      streamSSE(c, async (stream) => {
        tell = (n) => void stream.writeSSE({ event: 'notice', id: '7', data: JSON.stringify(n) })
        await stream.writeSSE({ event: 'hello', id: '6', data: '{}' })
        await new Promise<void>((done) => stream.onAbort(done))
      }),
    )
    h.get('/api/claude/sessions/s1/stream', (c) => streamSSE(c, async (stream) => void (await stream.writeSSE({ event: 'message', data: c.req.header('last-event-id') ?? 'none' }))))
    h.all('*', async (c) => {
      asked.push({ method: c.req.method, url: c.req.url, headers: c.req.header(), body: await c.req.text() })
      return c.json({ ok: true }, 201, { 'set-cookie': 'x=y' })
    })
    return h
  }

  beforeEach(async () => {
    asked.length = 0
    build = undefined
    state = 'idle'
    install.mockClear()
    server = listenOn(socket(), helper().fetch)
    await new Promise((done) => server.once('listening', done))
    notices = new Notices(new NoticeStore(path.join(dir, 'notices.json')))
    writeFileSync(path.join(dir, 'hosts.json'), JSON.stringify([{ id: 'garage', socket: socket() }]))
    hosts = new OtherHosts(path.join(dir, 'hosts.json'), { notices, lookMs: 200, code: 'abc', install })
    hosts.start()
    app = new Hono()
    mountOtherHosts(app, hosts)
    await vi.waitFor(() => expect(hosts.list()[0].online).toBe(true), 3000)
  })
  afterEach(async () => {
    hosts.stop()
    server.closeAllConnections()
    await new Promise((done) => server.close(done))
  })

  test('only its own account can open it', () => {
    expect(statSync(socket()).mode & 0o777).toBe(0o600)
  })

  test('it says who it is', async () => {
    expect(await (await app.request('/api/hosts')).json()).toEqual([{ id: 'garage', name: 'garage-box', os: 'debian', online: true, outdated: true }])
  })

  test('a request goes there without cookies and names', async () => {
    const res = await app.request('/api/hosts/garage/claude/sessions?x=1', { method: 'POST', body: '{"cwd":"/srv"}', headers: { cookie: 'secret=1', 'tailscale-user-login': 'me@example.com', 'x-forwarded-for': '10.0.0.1', authorization: 'Bearer x', 'content-type': 'application/json' } })
    expect(res.status).toBe(201)
    expect(res.headers.get('set-cookie')).toBeNull()
    expect(await res.json()).toEqual({ ok: true })
    expect(asked).toHaveLength(1)
    expect(asked[0]).toMatchObject({ method: 'POST', url: 'http://localhost/api/claude/sessions?x=1', body: '{"cwd":"/srv"}' })
    for (const h of ['cookie', 'tailscale-user-login', 'x-forwarded-for', 'authorization']) expect(asked[0].headers).not.toHaveProperty(h)
  })

  test('a stream goes on where it broke off', async () => {
    const res = await app.request('/api/hosts/garage/claude/sessions/s1/stream', { headers: { 'last-event-id': '41' } })
    expect(res.headers.get('content-type')).toContain('text/event-stream')
    expect(await res.text()).toContain('data: 41')
  })

  test.each(['/api/hosts/garage/notices/stream', '/api/hosts/garage/host', '/api/hosts/garage/fleet/health', '/api/hosts/garage/claude/../fleet/health', '/api/hosts/garage/claude/%2e%2e/fleet/health', '/api/hosts/garage/folders/other', '/api/hosts/other/claude/sessions'])('%s isn’t passed on', async (at) => {
    expect((await app.request(at)).status).toBe(404)
    expect(asked).toEqual([])
  })

  test('what it has to tell is told here, with its name', async () => {
    const heard: Notice[] = []
    notices.subscribe((e) => void (e.type === 'notice' && heard.push(e.notice)))
    await vi.waitFor(() => expect(tell).toBeDefined())
    tell({ kind: 'incident', title: 'Not from there', body: '', path: '/logs', about: 'incident:1' })
    tell({ kind: 'answer', title: 'Backup answered', body: 'Done.', path: 'https://example.com', about: 'session:s1' })
    await vi.waitFor(() => expect(heard).toHaveLength(1))
    expect(heard[0]).toMatchObject({ kind: 'answer', title: 'Backup answered (garage-box)', body: 'Done.', path: '/sparkcode?session=garage~s1', about: 'session:garage~s1' })
  })

  test('a machine comes and goes with the file', async () => {
    const file = path.join(dir, 'hosts.json')
    const kept = hosts.link('garage')
    writeFileSync(file, JSON.stringify([{ id: 'garage', socket: socket() }, { id: 'attic', name: 'Attic', socket: '/nowhere.sock' }]))
    await vi.waitFor(() => expect(hosts.list().map((h) => [h.id, h.online])).toEqual([['garage', true], ['attic', false]]), 5000)
    expect(hosts.link('garage')).toBe(kept)
    await vi.waitFor(() => expect(hosts.list()[1].why).toContain('helper doesn’t answer'), 5000)
    writeFileSync(file, '[{"broken"')
    utimesSync(file, 1, 1)
    writeFileSync(file + '.good', '[]')
    await new Promise((done) => setTimeout(done, 600))
    expect(hosts.list()).toHaveLength(2)
    renameSync(file + '.good', file)
    await vi.waitFor(() => expect(hosts.list()).toEqual([]), 5000)
  })

  test('a stream waits for one that starts anew', async () => {
    server.closeAllConnections()
    await new Promise((done) => server.close(done))
    const res = app.request('/api/hosts/garage/claude/sessions/s1/stream')
    await new Promise((done) => setTimeout(done, 300))
    server = listenOn(socket(), helper().fetch)
    expect((await res).status).toBe(200)
    expect(await (await res).text()).toContain('data: none')
  })

  describe('an update', () => {
    const status = () => hosts.list()[0]
    const update = (body = {}) => app.request('/api/hosts/garage/update', { method: 'POST', body: JSON.stringify(body) })
    // it is on this machine; ssh only counts for whether it can be updated
    const reached = () => void (hosts['all'][0].cfg = { ...hosts['all'][0].cfg, ssh: 'garage' })

    test('is needed when the helper runs something else, or doesn’t say', async () => {
      expect(status().outdated).toBe(true)
      build = { code: 'abc', commit: '1234567' }
      await vi.waitFor(() => expect(status()).toEqual({ id: 'garage', name: 'garage-box', os: 'debian', online: true, build }))
      build = { code: 'abd' }
      await vi.waitFor(() => expect(status().outdated).toBe(true))
    })

    test('asks first when it would cut something off', async () => {
      reached()
      state = 'running'
      expect(await (await update()).json()).toEqual({ busy: ['Find the big logs'] })
      expect(install).not.toHaveBeenCalled()
      let done = () => {}
      install.mockImplementationOnce(() => new Promise<void>((resolve) => (done = resolve)))
      expect(await (await update({ force: true })).json()).toEqual({ ok: true })
      expect(status().updating).toBe(true)
      // a second click doesn't start another
      await update({ force: true })
      expect(install).toHaveBeenCalledTimes(1)
      build = { code: 'abc' }
      done()
      await vi.waitFor(() => expect(status()).toEqual({ id: 'garage', name: 'garage-box', os: 'debian', online: true, build }))
    })

    test('says why it didn’t work, until the next one', async () => {
      reached()
      install.mockRejectedValueOnce(new Error('sudo there asks for a password'))
      await update()
      await vi.waitFor(() => expect(status()).toMatchObject({ updateFailed: 'sudo there asks for a password' }))
      expect(status().updating).toBeUndefined()
      await update()
      await vi.waitFor(() => expect(status().updating).toBeUndefined())
      expect(status().updateFailed).toBeUndefined()
    })

    test('isn’t possible for one without ssh, or that isn’t there', async () => {
      expect((await update()).status).toBe(409)
      expect((await app.request('/api/hosts/attic/update', { method: 'POST', body: '{}' })).status).toBe(404)
      expect(install).not.toHaveBeenCalled()
    })
  })

  test('one that is gone says so', async () => {
    server.closeAllConnections()
    await new Promise((done) => server.close(done))
    const res = await app.request('/api/hosts/garage/claude/sessions')
    expect(res.status).toBe(502)
    expect(await res.json()).toEqual({ error: 'garage-box can’t be reached right now.' })
  })
})

test('the installer’s last words are the reason', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  const child = () => Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() })
  const started = [child(), child()]
  const run = vi.fn((..._: unknown[]) => started[run.mock.calls.length - 1])
  const go = createInstall('/x/helper.sh', '/x/hosts.json', run as unknown as typeof spawn)
  const cfg = { id: 'garage', ssh: 'me@garage', socket: HELPER_SOCKET }
  const bad = go(cfg)
  started[0].stderr.write('\u001b[1;31m!!\u001b[0m Node.js 22+ is needed there\n')
  setTimeout(() => started[0].emit('close', 1, null), 10)
  await expect(bad).rejects.toThrow(/^Node\.js 22\+ is needed there$/)
  const good = go(cfg)
  started[1].emit('close', 0, null)
  await good
  expect(run.mock.calls[0]).toEqual(['bash', ['/x/helper.sh', 'me@garage', '--id', 'garage'], expect.objectContaining({ env: expect.objectContaining({ SPARKMAN_HOSTS_FILE: '/x/hosts.json' }) })])
})

test('ssh only forwards the socket, and comes back after it broke off', async () => {
  vi.useFakeTimers()
  const calls: string[][] = []
  const ends: ((code: number) => void)[] = []
  const run = ((_: string, args: string[]) => {
    calls.push(args)
    return { stderr: { on: (_e: string, f: (d: Buffer) => void) => f(Buffer.from('Connection refused\n')) }, on: (e: string, f: (code: number) => void) => void (e === 'exit' && ends.push(f)), kill: () => undefined }
  }) as never
  const link = new Link({ id: 'garage', ssh: 'me@garage', socket: '/run/x.sock' }, dir, run)
  link.start()
  expect(calls[0]).toEqual(expect.arrayContaining(['-N', 'BatchMode=yes', `${dir}/garage.sock:/run/x.sock`]))
  expect(calls[0].slice(-2)).toEqual(['--', 'me@garage'])
  expect(link.problem).toBeNull()
  ends[0](255)
  expect(link.problem).toBe('Connection refused')
  await vi.advanceTimersByTimeAsync(1000)
  expect(calls).toHaveLength(2)
  link.stop()
  ends[1](0)
  await vi.advanceTimersByTimeAsync(60_000)
  expect(calls).toHaveLength(2)
  vi.useRealTimers()
})
