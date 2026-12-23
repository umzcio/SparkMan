// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Options } from '@anthropic-ai/claude-agent-sdk'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ClaudeProfile, EventEnvelope, SessionSummary } from '../../src/host-sessions/protocol.ts'
import { createApp } from '../app.ts'
import { SessionStore } from '../host-sessions/store.ts'
import { createFakeQuery } from './fake-query.ts'
import { createFakeProfiles, createProfiles } from './profiles.ts'
import type { QueryFn } from './types.ts'

let home: string
beforeEach(() => {
  home = mkdtempSync(path.join(os.tmpdir(), 'sparkman-profiles-'))
})
const stores: SessionStore[] = []
afterEach(() => {
  for (const s of stores.splice(0)) s.closeAll()
  rmSync(home, { recursive: true, force: true })
})

const signIn = (file: string, account: Record<string, unknown> | null) => writeFileSync(file, JSON.stringify({ numStartups: 3, ...(account ? { oauthAccount: account } : {}) }))

/** ~/.claude, a second login that shares its history, a third that doesn't, and a folder nobody is signed in to */
function threeLogins() {
  for (const d of ['.claude/projects', '.claude-work', '.claude-guest/projects', '.claude-empty']) mkdirSync(path.join(home, d), { recursive: true })
  symlinkSync(path.join(home, '.claude/projects'), path.join(home, '.claude-work/projects'))
  signIn(path.join(home, '.claude.json'), { emailAddress: 'ops@example.com', organizationName: "ops@example.com's Organization", organizationType: 'claude_max' })
  signIn(path.join(home, '.claude-work/.claude.json'), { emailAddress: 'ops@example.com', organizationName: 'Example Labs', organizationType: 'claude_enterprise' })
  signIn(path.join(home, '.claude-guest/.claude.json'), { emailAddress: 'guest@example.com', organizationName: 'Example Labs', organizationType: 'claude_team' })
  signIn(path.join(home, '.claude-empty/.claude.json'), null)
}

describe('finding the logins on the host', () => {
  it('lists every config folder with a login, the host’s own first', () => {
    threeLogins()
    const list = createProfiles({ home, env: {} }).list()
    expect(list.map((p) => p.name)).toEqual(['claude', 'claude-guest', 'claude-work'])
    // a personal plan's organization only repeats the address
    expect(list[0]).toEqual({ name: 'claude', email: 'ops@example.com', plan: 'Max', history: list[2].history })
    expect(list[2]).toMatchObject({ organization: 'Example Labs', plan: 'Enterprise' })
    expect(list[1].history).not.toBe(list[0].history)
  })

  it('uses the plan’s own name when the login has one, and says nothing about a plan it doesn’t know', () => {
    threeLogins()
    signIn(path.join(home, '.claude.json'), { emailAddress: 'ops@example.com', organizationType: 'claude_max', planDisplayName: 'Max 20x' })
    signIn(path.join(home, '.claude-work/.claude.json'), { emailAddress: 'ops@example.com', organizationName: 'Example Labs', organizationType: 'claude_next' })
    const list = createProfiles({ home, env: {} }).list()
    expect(list[0].plan).toBe('Max 20x')
    expect(list[2]).toEqual({ name: 'claude-work', email: 'ops@example.com', organization: 'Example Labs', history: list[0].history })
  })

  it('still has the host’s own login when nothing says who it is (an API key, or a damaged file)', () => {
    writeFileSync(path.join(home, '.claude.json'), '{ not json')
    expect(createProfiles({ home, env: {} }).list()).toEqual([{ name: 'claude', history: path.join(home, '.claude/projects') }])
  })

  it('notices a login that comes later, without a restart', () => {
    threeLogins()
    const profiles = createProfiles({ home, env: {} })
    expect(profiles.list()).toHaveLength(3)
    const file = path.join(home, '.claude-empty/.claude.json')
    signIn(file, { emailAddress: 'new@example.com', organizationType: 'claude_pro' })
    utimesSync(file, new Date(), new Date(Date.now() + 5000))
    expect(profiles.list().find((p) => p.name === 'claude-empty')).toMatchObject({ email: 'new@example.com', plan: 'Pro' })
  })
})

/** Claude Code doesn't ask whether a conversation begun as another login may go on */
const NO_DIALOG = { CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG: '1' }

describe('the environment of a profile', () => {
  it('leaves the host’s own as it is, and points the others at their folder without another login in the way', () => {
    threeLogins()
    const base = { HOME: home, PATH: '/bin', ANTHROPIC_API_KEY: 'k', CLAUDE_CODE_OAUTH_TOKEN: 't' }
    const profiles = createProfiles({ home, env: base })
    expect(profiles.env('claude')).toEqual({ ...base, ...NO_DIALOG })
    expect(profiles.env('claude-work')).toEqual({ HOME: home, PATH: '/bin', CLAUDE_CONFIG_DIR: path.join(home, '.claude-work'), ...NO_DIALOG })
    expect(profiles.env('claude-empty')).toBeNull()
    expect(profiles.env('../.claude-work')).toBeNull()
  })

  it('starts from the folder the server’s own CLAUDE_CONFIG_DIR names, and can still go to the plain one', () => {
    threeLogins()
    const profiles = createProfiles({ home, env: { CLAUDE_CONFIG_DIR: path.join(home, '.claude-work') } })
    expect(profiles.list().map((p) => p.name)).toEqual(['claude-work', 'claude', 'claude-guest'])
    expect(profiles.env('claude-work')).toEqual({ CLAUDE_CONFIG_DIR: path.join(home, '.claude-work'), ...NO_DIALOG })
    expect(profiles.env('claude')).toEqual(NO_DIALOG)
  })
})

describe('sessions and their profile', () => {
  /** a store on the fake profiles, recording the options of every Claude Code process it starts */
  function setup() {
    const calls: Options[] = []
    const inner = createFakeQuery()
    const queryFn: QueryFn = ({ prompt, options }) => {
      calls.push(options)
      return inner({ prompt, options })
    }
    const profiles = createFakeProfiles()
    const store = new SessionStore({ dir: path.join(home, 'data'), queryFn, defaultCwd: '/srv', profiles })
    stores.push(store)
    const app = createApp({ store, claudeProfiles: profiles, allowedUsers: [], defaultCwd: '/srv', fake: true, isLoopback: () => true })
    const post = (p: string, body: unknown) => app.request(`/api/claude${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    return { calls, store, app, post }
  }
  const folder = (o: Options) => path.basename(o.env?.CLAUDE_CONFIG_DIR ?? '')

  /** send a message and wait for the turn to end, approving what it asks */
  async function turn(store: SessionStore, id: string, text: string) {
    const s = store.get(id)!
    const done = new Promise<void>((resolve) => {
      const off = s.subscribe((env: EventEnvelope) => {
        if (env.event.kind === 'permission_request') s.decide(env.event.requestId, { behavior: 'allow' })
        if (env.event.kind === 'status' && env.event.state === 'idle') {
          off()
          resolve()
        }
      })
    })
    s.send(text)
    await done
  }

  it('lists the logins and starts a session as the one that was picked', async () => {
    const { calls, store, app, post } = setup()
    const list = (await (await app.request('/api/claude/profiles')).json()) as ClaudeProfile[]
    expect(list.map((p) => p.name)).toEqual(['claude', 'claude-work', 'claude-guest'])
    const res = await post('/sessions', { profile: 'claude-work' })
    expect(res.status).toBe(201)
    const s = (await res.json()) as SessionSummary
    expect(s.profile).toBe('claude-work')
    await turn(store, s.id, 'check the disk')
    expect(calls.map(folder)).toEqual(['.claude-work'])
    // nothing picked: the host's own, written down so a later change of the default doesn't move the session
    expect(((await (await post('/sessions', {})).json()) as SessionSummary).profile).toBe('claude')
    expect((await post('/sessions', { profile: 'claude-nobody' })).status).toBe(400)
  })

  it('goes on under another login: the old process ends, the next message resumes the same conversation', async () => {
    const { calls, store, post } = setup()
    const s = store.create({ profile: 'claude' })
    await turn(store, s.id, 'check the disk')
    const res = await post(`/sessions/${s.id}/profile`, { profile: 'claude-work' })
    expect(res.status).toBe(200)
    expect(((await res.json()) as SessionSummary).profile).toBe('claude-work')
    await turn(store, s.id, 'and again')
    expect(calls).toHaveLength(2)
    expect(calls[0].sessionId).toBe(s.id)
    expect(calls[1].resume).toBe(s.id)
    expect(calls.map(folder)).toEqual(['.claude', '.claude-work'])
    expect(s.allEvents().filter((e) => e.event.kind === 'profile').map((e) => e.event)).toEqual([{ kind: 'profile', profile: 'claude-work' }])
    // the same one again changes nothing
    expect((await post(`/sessions/${s.id}/profile`, { profile: 'claude-work' })).status).toBe(200)
    expect(s.allEvents().filter((e) => e.event.kind === 'profile')).toHaveLength(1)
  })

  it('refuses while Claude works, and for a login that keeps its own history once there is a conversation', async () => {
    const { store, post } = setup()
    const s = store.create({ profile: 'claude' })
    // nothing said yet: it can still go anywhere
    expect((await post(`/sessions/${s.id}/profile`, { profile: 'claude-guest' })).status).toBe(200)
    expect((await post(`/sessions/${s.id}/profile`, { profile: 'claude' })).status).toBe(200)
    s.send('check the disk')
    const busy = await post(`/sessions/${s.id}/profile`, { profile: 'claude-work' })
    expect(busy.status).toBe(409)
    expect(((await busy.json()) as { error: string }).error).toContain('Claude is working')
    await s.interrupt()
    await new Promise((r) => setTimeout(r, 50))
    const other = await post(`/sessions/${s.id}/profile`, { profile: 'claude-guest' })
    expect(other.status).toBe(409)
    expect(((await other.json()) as { error: string }).error).toContain('keeps its own history')
    expect((await post(`/sessions/${s.id}/profile`, { profile: 'nobody' })).status).toBe(400)
    expect(s.summary.profile).toBe('claude')
  })

  it('says so when the login is gone, and doesn’t leave the message there without an answer', () => {
    const { store } = setup()
    const s = store.create({ profile: 'claude' })
    s.summary.profile = 'claude-left'
    expect(() => s.send('hello')).toThrow('isn’t signed in on this host any more')
    expect(s.allEvents()).toHaveLength(0)
  })

  it('a fork stays with the login its parent has now', async () => {
    const { store } = setup()
    const s = store.create({ profile: 'claude' })
    await turn(store, s.id, 'check the disk')
    const at = s.allEvents().find((e) => e.event.kind === 'checkpoint')!.event as { assistantUuid: string }
    await s.setProfile('claude-work')
    const fork = store.fork(s.id, at.assistantUuid)
    expect(fork.summary.profile).toBe('claude-work')
    expect(fork.allEvents().some((e) => e.event.kind === 'profile')).toBe(false)
  })

  it('without profiles nothing changes: no list, no choice, and no environment of its own', async () => {
    const calls: Options[] = []
    const inner = createFakeQuery()
    const store = new SessionStore({ dir: path.join(home, 'plain'), queryFn: ({ prompt, options }) => (calls.push(options), inner({ prompt, options })), defaultCwd: '/srv' })
    stores.push(store)
    const app = createApp({ store, allowedUsers: [], defaultCwd: '/srv', fake: true, isLoopback: () => true })
    expect((await app.request('/api/claude/profiles')).status).toBe(404)
    const s = store.create({})
    await turn(store, s.id, 'check the disk')
    expect(s.summary.profile).toBeUndefined()
    expect('env' in calls[0]).toBe(false)
  })
})
