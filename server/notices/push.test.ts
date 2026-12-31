// @vitest-environment node
import { createDecipheriv, createECDH, createPublicKey, hkdfSync, verify, type ECDH } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Notice } from '../../src/notices/protocol.ts'
import { Notices } from './notices.ts'
import { encrypt, Push, pushError } from './push.ts'
import { mountPush, mountSeen, noteSeen } from './push-routes.ts'
import { NoticeStore } from './store.ts'

const WAIT = 5000
let dir: string
const b64 = (b: Buffer) => b.toString('base64url')
const from64 = (s: string) => Buffer.from(s, 'base64url')

/** A phone: it can read what is sent to it, and nobody else can. */
function phone(name: string) {
  const own = createECDH('prime256v1')
  const p256dh = b64(own.generateKeys())
  const auth = b64(Buffer.alloc(16, name))
  return { own, auth, to: { endpoint: `https://web.push.apple.com/${name}`, keys: { p256dh, auth } } }
}
function read(own: ECDH, auth: string, body: Buffer): string {
  const [salt, theirs, rest] = [body.subarray(0, 16), body.subarray(21, 86), body.subarray(86)]
  const ikm = Buffer.from(hkdfSync('sha256', own.computeSecret(theirs), from64(auth), Buffer.concat([Buffer.from('WebPush: info\0'), own.getPublicKey(), theirs]), 32))
  const key = (info: string, n: number) => Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from(`Content-Encoding: ${info}\0`), n))
  const d = createDecipheriv('aes-128-gcm', key('aes128gcm', 16), key('nonce', 12))
  d.setAuthTag(rest.subarray(-16))
  const text = Buffer.concat([d.update(rest.subarray(0, -16)), d.final()])
  expect(text.at(-1)).toBe(2)
  return text.subarray(0, -1).toString()
}

type Sent = { url: string; headers: Record<string, string>; body: Buffer }
function make(answer: (url: string) => number | Error = () => 201) {
  const sent: Sent[] = []
  const send = async (url: string, headers: Record<string, string>, body: Buffer) => {
    sent.push({ url, headers, body })
    const said = answer(url)
    if (said instanceof Error) throw said
    return { status: said, reason: '' }
  }
  const notices = new Notices(new NoticeStore(path.join(dir, 'notices.json')))
  const push = new Push(path.join(dir, 'push.json'), notices, { send, waitMs: WAIT })
  return { notices, push, sent }
}
const answer = (session: string, body = 'Done.'): Omit<Notice, 'id' | 'at'> => ({ kind: 'answer', title: `${session} answered`, body, path: `/sparkcode?session=${session}`, about: `session:${session}` })

beforeEach(() => {
  vi.useFakeTimers()
  dir = mkdtempSync(path.join(os.tmpdir(), 'push-'))
})
afterEach(() => {
  vi.useRealTimers()
  rmSync(dir, { recursive: true, force: true })
})

describe('what is sent', () => {
  it('is encrypted as RFC 8291 says', () => {
    // the example in its appendix A
    const as = createECDH('prime256v1')
    as.setPrivateKey(from64('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw'))
    const keys = { p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg' }
    expect(b64(encrypt('When I grow up, I want to be a watermelon', keys, { as, salt: from64('DGv6ra1nlYgDCS1FRnbzlw') }))).toBe(
      'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
    )
  })

  it('can only be read on the phone, and is signed with a key that stays the same', async () => {
    const { notices, push, sent } = make()
    const p = phone('a')
    push.add(p.to)
    notices.tell(answer('s1'))
    await vi.advanceTimersByTimeAsync(WAIT)
    expect(sent).toHaveLength(1)
    const [{ url, headers, body }] = sent
    expect(url).toBe(p.to.endpoint)
    expect(JSON.parse(read(p.own, p.auth, body))).toEqual({ title: 's1 answered', body: 'Done.', path: '/sparkcode?session=s1', about: 'session:s1' })
    expect(headers).toMatchObject({ 'content-encoding': 'aes128gcm', urgency: 'high' })
    expect(headers.topic).toMatch(/^[\w-]{32}$/)

    const [, token, key] = /^vapid t=(\S+), k=(\S+)$/.exec(headers.authorization)!
    const [head, claims, signature] = token.split('.')
    const raw = from64(key)
    const jwk = { kty: 'EC', crv: 'P-256', x: b64(raw.subarray(1, 33)), y: b64(raw.subarray(33)) }
    expect(verify('sha256', Buffer.from(`${head}.${claims}`), { key: createPublicKey({ key: jwk, format: 'jwk' }), dsaEncoding: 'ieee-p1363' }, from64(signature))).toBe(true)
    const said = JSON.parse(from64(claims).toString()) as { aud: string; exp: number }
    expect(said.aud).toBe('https://web.push.apple.com')
    expect(said.exp - Date.now() / 1000).toBeLessThan(24 * 3600)

    expect(key).toBe(push.key)
    // after a restart it is the same key, in a file only its owner reads
    expect(make().push.key).toBe(key)
    expect(statSync(path.join(dir, 'push.json')).mode & 0o777).toBe(0o600)
  })
})

describe('when a phone rings', () => {
  it('not for what somebody has read or answered meanwhile, and once for what changes', async () => {
    const { notices, push, sent } = make()
    const p = phone('a')
    push.add(p.to)
    notices.tell(answer('read'))
    notices.tell(answer('answered'))
    notices.tell(answer('twice', 'One.'))
    await vi.advanceTimersByTimeAsync(WAIT / 2)
    expect(sent).toHaveLength(0)
    push.seen('session:read')
    notices.forget('session:answered')
    notices.tell(answer('twice', 'Two.'))
    await vi.advanceTimersByTimeAsync(WAIT * 2)
    expect(sent.map((s) => (JSON.parse(read(p.own, p.auth, s.body)) as Notice).body)).toEqual(['Two.'])
  })

  it('at once for a test', async () => {
    const { notices, push, sent } = make()
    push.add(phone('a').to)
    notices.test()
    await vi.advanceTimersByTimeAsync(0)
    expect(sent).toHaveLength(1)
  })

  it('no longer once it is gone or switched off, and the others still do', async () => {
    const { notices, push, sent } = make((url) => (url.endsWith('gone') ? 410 : 201))
    for (const name of ['gone', 'off', 'here']) push.add(phone(name).to)
    push.add(phone('here').to) // the same one again
    push.remove(phone('off').to.endpoint)
    notices.test()
    await vi.advanceTimersByTimeAsync(0)
    expect(sent.map((s) => s.url.split('/').at(-1)).sort()).toEqual(['gone', 'here'])
    // also after a restart
    const again = make()
    again.notices.test()
    await vi.advanceTimersByTimeAsync(0)
    expect(again.sent.map((s) => s.url.split('/').at(-1))).toEqual(['here'])
  })

  it('a little later when the service can’t be reached, and not forever', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    let n = 0
    const { notices, push, sent } = make(() => (n++ === 0 ? new Error('no network') : n === 2 ? 503 : 201))
    push.add(phone('a').to)
    notices.test()
    await vi.advanceTimersByTimeAsync(300_000)
    expect(sent).toHaveLength(3)

    const never = make(() => 500)
    never.notices.test()
    await vi.advanceTimersByTimeAsync(3_600_000)
    expect(never.sent).toHaveLength(3)
    // what it says about that never has the address, which is all it takes to call the phone
    expect(warn.mock.calls.flat().join()).not.toContain('apple.com/a')
    warn.mockRestore()
  })

  it('not when it was taken off the list, until it is switched on there again', async () => {
    const { notices, push, sent } = make()
    const [a, b] = [phone('a').to, phone('b').to]
    expect(push.add(a, { name: ' iPhone\u0000 ' })).toBe(true)
    push.add(b)
    expect(push.list()).toEqual([{ id: expect.any(String) as string, name: 'iPhone', added: Date.now() }, { id: expect.any(String) as string, name: 'Phone', added: Date.now() }])
    expect(JSON.stringify(push.list())).not.toContain('apple')
    const [{ id }] = push.list()
    await vi.advanceTimersByTimeAsync(1000)
    // it says again that it is there: still the same one, from then
    expect(push.add(a, { name: 'iPhone', again: true })).toBe(true)
    expect(push.list().map((p) => [p.id === id, p.added! < Date.now()])).toEqual([[true, true], [false, true]])

    push.forget(id)
    notices.test()
    await vi.advanceTimersByTimeAsync(0)
    expect(sent.map((s) => s.url)).toEqual([b.endpoint])
    // also after a restart
    const again = make()
    expect(again.push.add(a, { again: true })).toBe(false)
    expect(again.push.list()).toHaveLength(1)
    expect(again.push.add(a)).toBe(true)
    expect(again.push.add(a, { again: true })).toBe(true)
    expect(again.push.list()).toHaveLength(2)
    // one that was switched off on the phone itself wasn't taken off the list
    again.push.remove(a.endpoint)
    expect(again.push.add(a, { again: true })).toBe(true)
  })

  it('a file that can’t be read starts anew', () => {
    writeFileSync(path.join(dir, 'push.json'), '{"key":')
    expect(make().push.key).toHaveLength(87)
  })
})

describe('the way in', () => {
  it('takes only the services of phones and browsers', () => {
    const { keys } = phone('a').to
    for (const endpoint of ['https://web.push.apple.com/x', 'https://fcm.googleapis.com/fcm/send/x', 'https://updates.push.services.mozilla.com/wpush/v2/x']) expect(pushError({ endpoint, keys })).toBeNull()
    for (const endpoint of ['http://web.push.apple.com/x', 'https://127.0.0.1/x', 'https://push.apple.com.example.com/x', 'https://web.push.apple.com:8443/x', 'https://a@web.push.apple.com/x', 'nonsense', 5]) expect(pushError({ endpoint, keys })).not.toBeNull()
    expect(pushError({ endpoint: 'https://web.push.apple.com/x', keys: { ...keys, p256dh: b64(Buffer.alloc(65, 4)) } })).not.toBeNull()
    expect(pushError({ endpoint: 'https://web.push.apple.com/x', keys: { ...keys, auth: 'short' } })).not.toBeNull()
    expect(pushError(null)).not.toBeNull()
  })

  it('adds and removes a phone, and hears what somebody has seen, here and on another machine', async () => {
    const { notices, push, sent } = make()
    const app = new Hono()
    app.use('/api/*', noteSeen(push))
    app.post('/api/claude/marks/:id', async (c) => c.json(await c.req.json()))
    app.post('/api/hosts/:host/claude/marks/:id', async (c) => c.json(await c.req.json()))
    mountPush(app, push)
    mountSeen(app, push)
    const call = (method: string, at: string, body?: unknown) => app.request(at, { method, headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })

    expect(await (await call('GET', '/api/notices/push')).json()).toEqual({ key: push.key, phones: [] })
    expect((await call('POST', '/api/notices/push', { endpoint: 'https://example.com/' })).status).toBe(400)
    const { to } = phone('a')
    expect((await call('POST', '/api/notices/push', { ...to, expirationTime: null })).status).toBe(200)

    for (const s of ['a', 'garage~b', 'answered', 'pinned']) notices.tell(answer(s))
    expect(await (await call('POST', '/api/claude/marks/a', { seen: true })).json()).toEqual({ seen: true })
    await call('POST', '/api/hosts/garage/claude/marks/b', { seen: true })
    expect((await call('POST', '/api/notices/seen', { about: 'session:answered' })).status).toBe(200)
    expect((await call('POST', '/api/notices/seen', {})).status).toBe(400)
    await call('POST', '/api/claude/marks/pinned', { pinned: true })
    await vi.advanceTimersByTimeAsync(WAIT)
    expect(sent).toHaveLength(1)

    const { phones } = (await (await call('GET', '/api/notices/push')).json()) as { phones: Array<{ id: string }> }
    expect((await call('DELETE', '/api/notices/push', {})).status).toBe(400)
    expect((await call('DELETE', '/api/notices/push', { id: phones[0].id })).status).toBe(200)
    expect(await (await call('POST', '/api/notices/push', { ...to, again: true })).json()).toEqual({ ok: false })
    expect(await (await call('POST', '/api/notices/push', to)).json()).toEqual({ ok: true })
    expect((await call('DELETE', '/api/notices/push', { endpoint: to.endpoint })).status).toBe(200)
    notices.test()
    await vi.advanceTimersByTimeAsync(0)
    expect(sent).toHaveLength(1)
    expect(readFileSync(path.join(dir, 'push.json'), 'utf8')).not.toContain(to.endpoint)
  })
})
