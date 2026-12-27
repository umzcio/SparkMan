// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionDetail, SessionSummary } from '../src/host-sessions/protocol.ts'
import { ClaudeSession } from './claude/session.ts'
import { createFakeQuery } from './claude/fake-query.ts'
import { SessionStore } from './host-sessions/store.ts'
import { createApp } from './app.ts'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'sparkman-app-'))
})
const stores: SessionStore[] = []
afterEach(() => {
  for (const s of stores.splice(0)) s.closeAll()
  rmSync(dir, { recursive: true, force: true })
})

function makeApp(opts: { loopback?: boolean; allowedUsers?: string[]; allowBypass?: boolean; allowedHosts?: string[]; sandbox?: () => Promise<{ off?: string; note?: string }>; lookups?: () => boolean; files?: string } = {}) {
  const store = new SessionStore({ dir, queryFn: createFakeQuery({ files: opts.files }), defaultCwd: '/srv' })
  stores.push(store)
  return createApp({ store, allowedUsers: opts.allowedUsers ?? ['admin@example.com'], allowedHosts: opts.allowedHosts, allowBypass: opts.allowBypass, sandbox: opts.sandbox, lookups: opts.lookups, defaultCwd: '/srv', fake: true, isLoopback: () => opts.loopback ?? true })
}

const json = (body: unknown) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

describe('auth', () => {
  it('allows direct loopback requests without an identity header', async () => {
    const res = await makeApp().request('/api/claude/health')
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ ok: true, user: null, fake: true, defaultCwd: '/srv' })
  })

  it('allows listed tailnet users (case-insensitive) and reports who they are', async () => {
    const res = await makeApp({ loopback: true }).request('/api/claude/health', { headers: { 'Tailscale-User-Login': 'Admin@Example.com', 'X-Forwarded-For': '100.64.0.2' } })
    expect(res.status).toBe(200)
    expect(((await res.json()) as { user: string }).user).toBe('admin@example.com')
  })

  it('rejects unlisted tailnet users, proxied header-less requests and non-loopback sockets', async () => {
    expect((await makeApp().request('/api/claude/health', { headers: { 'Tailscale-User-Login': 'eve@example.com' } })).status).toBe(403)
    expect((await makeApp().request('/api/claude/health', { headers: { 'X-Forwarded-For': '100.64.0.9' } })).status).toBe(403)
    expect((await makeApp({ loopback: false }).request('/api/claude/health')).status).toBe(403)
  })

  it('fails closed when no tailnet users are configured', async () => {
    const res = await makeApp({ allowedUsers: [] }).request('/api/claude/health', { headers: { 'Tailscale-User-Login': 'admin@example.com' } })
    expect(res.status).toBe(403)
    expect(((await res.json()) as { error: string }).error).toContain('SPARKMAN_ALLOWED_USERS')
  })
})

describe('cross-site and network hardening', () => {
  it('rejects a DNS-rebound Host and foreign Origins, allows loopback, *.ts.net and configured hosts', async () => {
    const app = makeApp({ allowedHosts: ['sparkman.lan'] })
    expect((await app.request('http://evil.example:4100/api/claude/health')).status).toBe(403)
    expect((await app.request('/api/claude/sessions', { ...json({}), headers: { 'content-type': 'application/json', origin: 'http://evil.example' } })).status).toBe(403)
    expect((await app.request('http://127.0.0.1:4100/api/claude/health')).status).toBe(200)
    expect((await app.request('http://[::1]:4100/api/claude/health')).status).toBe(200)
    expect((await app.request('https://sparkman-host.tail1234.ts.net/api/claude/health', { headers: { 'Tailscale-User-Login': 'admin@example.com' } })).status).toBe(200)
    expect((await app.request('http://sparkman.lan/api/claude/health')).status).toBe(200)
    expect((await app.request('/api/claude/sessions', { ...json({}), headers: { 'content-type': 'application/json', origin: 'http://localhost:5173' } })).status).toBe(201)
  })

  it('requires JSON bodies on state-changing requests (no CORS-simple text/plain posts)', async () => {
    const res = await makeApp().request('/api/claude/sessions', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{"mode":"default"}' })
    expect(res.status).toBe(415)
  })

  it('never honours an identity header from a non-loopback socket', async () => {
    const res = await makeApp({ loopback: false }).request('/api/claude/health', { headers: { 'Tailscale-User-Login': 'admin@example.com' } })
    expect(res.status).toBe(403)
  })

  it('keeps bypass mode off unless the host opts in', async () => {
    const off = makeApp()
    expect((await (await off.request('/api/claude/health')).json()) as { allowBypass: boolean }).toMatchObject({ allowBypass: false })
    expect((await off.request('/api/claude/sessions', json({ mode: 'bypassPermissions' }))).status).toBe(400)
    const { id } = (await (await off.request('/api/claude/sessions', json({}))).json()) as SessionSummary
    expect((await off.request(`/api/claude/sessions/${id}/mode`, json({ mode: 'bypassPermissions' }))).status).toBe(400)
    const on = makeApp({ allowBypass: true })
    expect((await on.request('/api/claude/sessions', json({ mode: 'bypassPermissions' }))).status).toBe(201)
  })

  it('validates the working directory', async () => {
    const app = makeApp()
    expect((await app.request('/api/claude/sessions', json({ cwd: 'relative/dir' }))).status).toBe(400)
    expect((await app.request('/api/claude/sessions', json({ cwd: '/definitely/not/here' }))).status).toBe(400)
    expect((await app.request('/api/claude/sessions', json({ cwd: 42 }))).status).toBe(400)
    expect((await app.request('/api/claude/sessions', json({ cwd: dir }))).status).toBe(201)
  })
})

describe('routes', () => {
  it('creates, lists and fetches sessions; validates input', async () => {
    const app = makeApp()
    expect((await app.request('/api/claude/sessions', json({ mode: 'yolo' }))).status).toBe(400)
    const created = await app.request('/api/claude/sessions', json({ cwd: dir, mode: 'plan' }))
    expect(created.status).toBe(201)
    const summary = (await created.json()) as SessionSummary
    expect(summary).toMatchObject({ cwd: dir, mode: 'plan', state: 'idle' })

    const list = (await (await app.request('/api/claude/sessions')).json()) as SessionSummary[]
    expect(list.map((s) => s.id)).toEqual([summary.id])

    const detail = (await (await app.request(`/api/claude/sessions/${summary.id}`)).json()) as SessionDetail
    expect(detail.session.id).toBe(summary.id)
    expect(detail.events).toEqual([])

    expect((await app.request('/api/claude/sessions/nope')).status).toBe(404)
    expect((await app.request(`/api/claude/sessions/${summary.id}/messages`, json({ text: '  ' }))).status).toBe(400)
    expect((await app.request(`/api/claude/sessions/${summary.id}/mode`, json({ mode: 'nope' }))).status).toBe(400)
    expect((await app.request(`/api/claude/sessions/${summary.id}/permissions/req_x`, json({ behavior: 'allow' }))).status).toBe(409)
    expect((await app.request('/api/claude/unknown')).status).toBe(404)
  })

  it('hands over how long an approval counts, and nothing it does not know', async () => {
    const app = makeApp()
    const { id } = (await (await app.request('/api/claude/sessions', json({}))).json()) as SessionSummary
    const decide = vi.spyOn(ClaudeSession.prototype, 'decide').mockReturnValue(true)
    const told = async (body: object) => {
      await app.request(`/api/claude/sessions/${id}/permissions/r`, json(body))
      return decide.mock.lastCall?.[1]
    }
    expect(await told({ behavior: 'allow', forSession: true, updatedPermissions: [] })).toEqual({ behavior: 'allow', forSession: true })
    expect(await told({ behavior: 'allow', always: true })).toEqual({ behavior: 'allow', always: true })
    expect(await told({ behavior: 'allow', always: 'yes' })).toEqual({ behavior: 'allow' })
    decide.mockRestore()
  })

  it('checks the options a session starts with', async () => {
    const app = makeApp()
    const start = async (options: object) => (await app.request('/api/claude/sessions', json({ options }))).status
    expect(await start({ tokenBudget: 200_000, fallbackModel: 'sonnet', sandbox: true })).toBe(201)
    expect(await start({ tokenBudget: 1000 })).toBe(400)
    expect(await start({ fallbackModel: '--help' })).toBe(400)
    expect(await start({ sandbox: 'no' })).toBe(400)
  })

  it('starts a session that only looks things up where that works, and nowhere else', async () => {
    const start = async (app: ReturnType<typeof makeApp>, lookupOnly: unknown) => (await app.request('/api/claude/sessions', json({ options: { lookupOnly } }))).status
    const app = makeApp({ lookups: () => true })
    expect(await (await app.request('/api/claude/health')).json()).toMatchObject({ lookups: true })
    expect(await start(app, true)).toBe(201)
    expect(await start(app, 'yes')).toBe(400)
    const without = makeApp({ lookups: () => false })
    expect(await (await without.request('/api/claude/health')).json()).not.toHaveProperty('lookups')
    // it must not become one that can do everything
    expect(await start(without, true)).toBe(400)
    expect(await start(makeApp(), true)).toBe(400)
  })

  it('says why the sandbox is off, and starts nothing that needs it', async () => {
    const app = makeApp({ sandbox: async () => ({ off: 'socat isn’t installed on this host.' }) })
    expect(await (await app.request('/api/claude/health')).json()).toMatchObject({ sandboxOff: 'socat isn’t installed on this host.' })
    const no = await app.request('/api/claude/sessions', json({ options: { sandbox: true } }))
    expect(no.status).toBe(400)
    expect(await no.json()).toEqual({ error: 'The sandbox isn’t available: socat isn’t installed on this host.' })
    expect((await app.request('/api/claude/sessions', json({}))).status).toBe(201)
    // something to look at doesn't keep it from starting
    const noted = makeApp({ sandbox: async () => ({ note: 'copy it again' }) })
    expect(await (await noted.request('/api/claude/health')).json()).toMatchObject({ sandboxNote: 'copy it again' })
    expect((await noted.request('/api/claude/sessions', json({ options: { sandbox: true } }))).status).toBe(201)
  })

  it('sends a message, decides a permission and changes mode', async () => {
    const app = makeApp()
    const { id } = (await (await app.request('/api/claude/sessions', json({}))).json()) as SessionSummary
    expect((await app.request(`/api/claude/sessions/${id}/messages`, json({ text: 'check disk' }))).status).toBe(202)

    let requestId = ''
    for (let i = 0; i < 50 && !requestId; i++) {
      await new Promise((r) => setTimeout(r, 10))
      const d = (await (await app.request(`/api/claude/sessions/${id}`)).json()) as SessionDetail
      const ev = d.events.map((e) => e.event).find((e) => e.kind === 'permission_request')
      if (ev && ev.kind === 'permission_request') requestId = ev.requestId
    }
    expect(requestId).not.toBe('')
    expect((await app.request(`/api/claude/sessions/${id}/permissions/${requestId}`, json({ behavior: 'allow' }))).status).toBe(200)

    const mode = await app.request(`/api/claude/sessions/${id}/mode`, json({ mode: 'acceptEdits' }))
    expect(((await mode.json()) as SessionSummary).mode).toBe('acceptEdits')
  })
})

describe('SDK feature routes', () => {
  const create = async (app: ReturnType<typeof makeApp>, body: unknown = {}) => (await (await app.request('/api/claude/sessions', json(body))).json()) as SessionSummary

  it('validates session options and image attachments', async () => {
    const app = makeApp()
    expect((await app.request('/api/claude/sessions', json({ options: { effort: 'ludicrous' } }))).status).toBe(400)
    expect((await app.request('/api/claude/sessions', json({ options: { maxBudgetUsd: -1 } }))).status).toBe(400)
    expect((await app.request('/api/claude/sessions', json({ options: { additionalDirectories: ['relative'] } }))).status).toBe(400)
    const s = await create(app, { options: { effort: 'high', maxBudgetUsd: 2, additionalDirectories: [os.tmpdir()] } })
    expect(s.options).toEqual({ effort: 'high', maxBudgetUsd: 2, additionalDirectories: [os.tmpdir()] })
    expect(s.showThinking).toBe(true)

    const send = (body: unknown) => app.request(`/api/claude/sessions/${s.id}/messages`, json(body))
    expect((await send({ text: '', images: [{ mediaType: 'image/svg+xml', data: 'aGk=' }] })).status).toBe(400)
    expect((await send({ text: '', images: [{ mediaType: 'image/png', data: 'not base64!' }] })).status).toBe(400)
    expect((await send({ text: '', images: Array.from({ length: 8 }, () => ({ mediaType: 'image/png', data: 'aGk=' })), files: Array.from({ length: 3 }, () => ({ name: 'a', data: '' })) })).status).toBe(400)
    expect((await send({ text: '', files: [{ name: ' ', data: 'aGk=' }] })).status).toBe(400)
    expect((await send({ text: '', files: [{ name: 'a.txt', data: 'not base64!' }] })).status).toBe(400)
    expect((await send({ text: '', images: [{ mediaType: 'image/png', data: 'aGk=' }] })).status).toBe(202)
  })

  it('hands out what came with a message, pictures to look at and the rest as downloads', async () => {
    const app = makeApp()
    const { id } = await create(app)
    const files = [{ name: '../page.html', data: Buffer.from('<script>1</script>').toString('base64') }]
    expect((await app.request(`/api/claude/sessions/${id}/messages`, json({ text: '', images: [{ mediaType: 'image/png', data: 'aGk=' }], files }))).status).toBe(202)
    const { events } = (await (await app.request(`/api/claude/sessions/${id}`)).json()) as SessionDetail
    expect(events[0].event).toMatchObject({ kind: 'user', images: 1, pictures: ['picture.png'], files: [{ name: 'page.html', size: 18 }] })
    const get = (name: string) => app.request(`/api/claude/sessions/${id}/files/${name}`)
    const picture = await get('picture.png')
    expect([picture.headers.get('content-type'), picture.headers.get('content-disposition'), await picture.text()]).toEqual(['image/png', 'inline', 'hi'])
    const page = await get('page.html')
    expect([page.headers.get('content-type'), page.headers.get('x-content-type-options')]).toEqual(['application/octet-stream', 'nosniff'])
    expect(page.headers.get('content-disposition')).toMatch(/^attachment/)
    for (const name of ['..%2F..%2Fsessions.json', '%2Fetc%2Fpasswd', '..', 'nothing.png']) expect((await get(name)).status, name).toBe(404)
  })

  it('opens files that came up in a session, and no others', async () => {
    const folder = path.join(dir, 'report')
    const app = makeApp({ files: folder })
    const { id } = await create(app)
    const at = `/api/claude/sessions/${id}`
    await app.request(`${at}/messages`, json({ text: 'Write the report', files: [{ name: 'token.txt', data: 'aGk=' }] }))
    await vi.waitFor(async () => expect(((await (await app.request(at)).json()) as SessionDetail).events.some((e) => e.event.kind === 'turn_end')).toBe(true))

    const find = async (names: unknown, session = id) => app.request(`/api/claude/sessions/${session}/files/find`, json({ names }))
    // one that is there but never came up, one that is closed, one that isn't there
    writeFileSync(path.join(folder, 'other.md'), 'x')
    expect(await (await find(['report.md', 'measure.py', `${folder}/run.log`, 'other.md', '.env', 'summary.md'])).json()).toEqual({ 'report.md': `${folder}/report.md`, 'measure.py': `${folder}/measure.py`, [`${folder}/run.log`]: `${folder}/run.log` })
    expect([(await find('report.md')).status, (await find([1])).status, (await find(Array(101).fill('a.md'))).status, (await find(['report.md'], 'nobody')).status]).toEqual([400, 400, 400, 404])

    const get = (query: string, raw = '') => app.request(`${at}/file${raw}?${query}`)
    expect(await (await get('name=report.md')).json()).toMatchObject({ path: `${folder}/report.md`, name: 'report.md', kind: 'markdown', text: expect.stringContaining('# Disk speed') })
    expect(await (await get('attached=token.txt')).json()).toMatchObject({ name: 'token.txt', text: 'hi' })
    const closed = await get('name=.env')
    expect([closed.status, await closed.text()]).toEqual([403, expect.not.stringContaining('not-a-real-one')])
    for (const query of ['name=other.md', 'name=summary.md', `name=${encodeURIComponent(`${folder}/other.md`)}`, 'attached=..%2Fsessions.json', 'attached=nothing.txt']) expect((await get(query)).status, query).toBe(404)
    expect([(await get('')).status, (await get('name=a&attached=b')).status]).toEqual([400, 400])

    // a page can do nothing here, and nothing is taken for a page that isn't one
    const page = await get('name=report.html', '/raw')
    expect(page.headers.get('content-type')).toBe('text/html; charset=utf-8')
    expect(page.headers.get('content-security-policy')).toMatch(/^sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox; default-src 'none'/)
    const text = await get('name=report.md', '/raw')
    expect([text.headers.get('content-type'), text.headers.get('x-content-type-options'), (await text.text()).length]).toEqual(['text/plain; charset=utf-8', 'nosniff', Number(text.headers.get('content-length'))])
    const saved = await get('name=report.html&download=1', '/raw')
    expect([saved.headers.get('content-type'), saved.headers.get('content-disposition')]).toEqual(['application/octet-stream', "attachment; filename*=UTF-8''report.html"])
    expect((await get('name=.env&download=1', '/raw')).status).toBe(403)
  })

  it('serves capabilities, context, usage and MCP, and applies model / thinking / MCP changes', async () => {
    const app = makeApp()
    const { id } = await create(app)
    const get = async <T,>(p: string) => (await (await app.request(`/api/claude/sessions/${id}${p}`)).json()) as T
    expect((await get<{ models: unknown[] }>('/capabilities')).models).toHaveLength(5)
    expect((await get<{ maxTokens: number }>('/context')).maxTokens).toBe(200_000)
    expect((await get<{ available: boolean }>('/usage')).available).toBe(true)
    expect((await get<{ name: string }[]>('/mcp')).map((m) => m.name)).toEqual(['github', 'linear'])

    const post = (p: string, body: unknown) => app.request(`/api/claude/sessions/${id}${p}`, json(body))
    expect(((await (await post('/model', { model: 'sonnet' })).json()) as SessionSummary).model).toBe('sonnet')
    expect((await post('/model', { model: 'rm -rf /' })).status).toBe(400)
    expect(((await (await post('/effort', { effort: 'low' })).json()) as SessionSummary).options).toEqual({ effort: 'low' })
    expect((await post('/effort', { effort: 'hardest' })).status).toBe(400)
    expect(((await (await post('/thinking', { enabled: false })).json()) as SessionSummary).showThinking).toBe(false)
    expect((await post('/thinking', { enabled: 'no' })).status).toBe(400)
    const mcp = (await (await post('/mcp/github', { action: 'disable' })).json()) as { name: string; status: string }[]
    expect(mcp.find((m) => m.name === 'github')?.status).toBe('disabled')
    expect((await post('/mcp/github', { action: 'explode' })).status).toBe(400)
    expect((await post('/mcp/nope', { action: 'enable' })).status).toBe(500)
    expect(((await (await post('/skills/reload', {})).json()) as { skills: string[] }).skills).toEqual(['deploy-check'])
    expect((await post('/rewind', {})).status).toBe(400)
    expect(((await (await post('/rewind', { userUuid: 'u1', dryRun: true })).json()) as { canRewind: boolean }).canRewind).toBe(true)
  })

  it('rejects a bypass mode switch inside a permission decision when bypass is off, and bad forks', async () => {
    const app = makeApp()
    const { id } = await create(app)
    expect((await app.request(`/api/claude/sessions/${id}/permissions/x`, json({ behavior: 'allow', mode: 'bypassPermissions' }))).status).toBe(400)
    expect((await app.request(`/api/claude/sessions/${id}/fork`, json({}))).status).toBe(400)
    expect((await app.request(`/api/claude/sessions/${id}/fork`, json({ atUuid: 'nope' }))).status).toBe(400)
    expect((await app.request('/api/claude/sessions/missing/fork', json({ atUuid: 'x' }))).status).toBe(404)
  })
})

describe('what goes over the network', () => {
  const get = (app: ReturnType<typeof makeApp>, url: string) => app.request(url, { headers: { 'accept-encoding': 'gzip' } })

  it('shrinks text, keeps built files in the browser, and has the page itself asked for each time', async () => {
    const built = path.join(dir, 'dist')
    mkdirSync(path.join(built, 'assets'), { recursive: true })
    writeFileSync(path.join(built, 'index.html'), '<!doctype html>page')
    writeFileSync(path.join(built, 'assets/app-1a2b.js'), 'const a = 1\n'.repeat(500))
    const store = new SessionStore({ dir, queryFn: createFakeQuery(), defaultCwd: '/srv' })
    stores.push(store)
    const app = createApp({ store, allowedUsers: [], defaultCwd: '/srv', fake: true, isLoopback: () => true, staticDir: built })
    const file = await get(app, '/assets/app-1a2b.js')
    expect(file.headers.get('content-encoding')).toBe('gzip')
    expect(file.headers.get('cache-control')).toContain('immutable')
    expect(await new Response(file.body!.pipeThrough(new DecompressionStream('gzip'))).text()).toBe('const a = 1\n'.repeat(500))
    for (const url of ['/', '/claude']) expect((await get(app, url)).headers.get('cache-control')).toBe('no-cache')
  })

  it('leaves a stream alone: it must arrive line by line', async () => {
    const app = makeApp()
    const { id } = (await (await app.request('/api/claude/sessions', json({ cwd: dir }))).json()) as SessionSummary
    const res = await get(app, `/api/claude/sessions/${id}/stream`)
    expect(res.headers.get('content-type')).toContain('text/event-stream')
    expect(res.headers.get('content-encoding')).toBe(null)
    await res.body!.cancel()
  })
})

describe('folders for a new session', () => {
  it('goes on what was typed, and takes only a list of paths', async () => {
    mkdirSync(path.join(dir, 'garden', 'beds'), { recursive: true })
    const app = makeApp()
    const like = async (typed: string) => (await (await app.request(`/api/folders?like=${encodeURIComponent(typed)}`)).json()) as string[]
    expect(await like(path.join(dir, 'gar'))).toEqual([path.join(dir, 'garden')])
    expect(await like('garden')).toEqual([])
    const there = (folders: unknown) => app.request('/api/folders/there', json({ folders }))
    expect(await (await there([dir, '/no/such/place'])).json()).toEqual([dir])
    for (const wrong of [undefined, 'x', ['garden'], [1], Array(201).fill('/')]) expect((await there(wrong)).status).toBe(400)
  })

  it('is not for strangers', async () => {
    const res = await makeApp().request('/api/folders?like=/', { headers: { 'Tailscale-User-Login': 'eve@example.com' } })
    expect(res.status).toBe(403)
  })
})
