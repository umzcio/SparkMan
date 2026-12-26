import { createFakeTmux } from '../host-sessions/fake-tmux.ts'
import type { Tmux } from '../host-sessions/tmux.ts'
import { RpcClient, type CodexTransport, type RpcMessage } from './rpc.ts'

interface FakeThread {
  id: string
  name: string | null
  cwd: string
  /** the thread it is a subagent of */
  parent: string | null
  /** somebody started it in a window */
  byHand?: boolean
  /** open in the service */
  loaded: boolean
  at: number
  settings: { model: string; approvalPolicy: string; sandboxPolicy: { type: string }; effort: string | null }
  turns: { id: string; status: string; error: null; durationMs: number | null; completedAt: number | null }[]
  items: { turnId: string; item: Record<string, unknown> & { id: string }; startedAtMs: number; completedAtMs: number | null }[]
  /** what waits for an answer: anyone's counts */
  asked: { id: string; method: string; params: unknown; answer: (r: Record<string, unknown>) => void } | null
  active: boolean
  followers: Set<Client>
  tokens: number
  goal: { objective: string; status: string; tokensUsed: number; timeUsedSeconds: number } | null
}

interface Client {
  out(m: RpcMessage): void
}

/** A new program on the server each time it is called. */
export interface FakeAppServer {
  (): CodexTransport
  /** What somebody did in terminals before: one that ended, with a subagent, and one that is open without the service. */
  some(cwd: string): { pid: number; threadId: string }[]
  /** `codex`, started by hand: what is typed at its prompt goes to a thread of its own */
  byHand(cwd: string): { threadId: string; type(text: string): void }
}

/** Where the window of the one started by hand listens. */
export const FAKE_WINDOW_PORT = 41_234

const DAY = 24 * 3600_000

const POLICY: Record<string, string> = { 'read-only': 'readOnly', 'workspace-write': 'workspaceWrite', 'danger-full-access': 'dangerFullAccess' }

/**
 * Scripted stand-in for `codex app-server` so tests and the e2e suite never call OpenAI.
 * A default turn streams a sentence, runs `df -h /` (asking first in "Ask every time" or read-only)
 * and reports token usage. Keywords script other paths: "ask me" request_user_input ·
 * "edit" a file change · "plan" plan updates. A goal takes two turns; one with "stuck" in it isn't reached.
 * Every transport is one more program on the same server, like a window in a terminal.
 */
export function createFakeAppServer(opts: { delayMs?: number } = {}): FakeAppServer {
  const delay = opts.delayMs ?? 0
  const sleep = (n = 1) => (delay > 0 ? new Promise((r) => setTimeout(r, delay * n)) : Promise.resolve())
  // plugin install state survives app-server restarts, like the real ~/.codex
  const interrupted = new Set<string>()
  const installed = new Set(['documents@openai-primary-runtime', 'linear@openai-curated'])

  const threads = new Map<string, FakeThread>()
  const blank = (id: string, cwd: string): FakeThread => ({ id, name: null, cwd, parent: null, loaded: true, at: Date.now(), settings: { model: 'gpt-6.1-sol', approvalPolicy: 'on-request', sandboxPolicy: { type: 'workspaceWrite' }, effort: null }, turns: [], items: [], asked: null, active: false, followers: new Set(), tokens: 0, goal: null })
  const preview = (t: FakeThread) => (t.items.find((i) => i.item.type === 'userMessage')?.item.content as { text?: string }[] | undefined)?.map((c) => c.text ?? '').join(' ') ?? ''
  const listed = (t: FakeThread) => ({
    id: t.id, name: t.name, preview: preview(t), cwd: t.cwd, model: t.settings.model, ephemeral: false, parentThreadId: t.parent, agentNickname: t.parent ? 'Ada' : null, agentRole: null,
    source: t.parent ? { subAgent: { thread_spawn: { parent_thread_id: t.parent } } } : 'cli', status: t.loaded ? statusOf(t) : { type: 'notLoaded' }, createdAt: t.at / 1000 - 60, updatedAt: t.at / 1000,
  })
  const clients = new Set<Client>()
  let threadSeq = 0
  const newId = () => `thr_fake_${++threadSeq}_${Math.random().toString(36).slice(2, 8)}`
  let turnSeq = 0
  let reqSeq = 0

  const notify = (method: string, params: Record<string, unknown>) => {
    const t = threads.get(String(params.threadId))
    if (t && (method === 'item/started' || method === 'item/completed')) {
      const item = params.item as FakeThread['items'][number]['item']
      const known = t.items.find((i) => i.item.id === item.id)
      const at = Date.now()
      if (known) Object.assign(known, { item, completedAtMs: method === 'item/completed' ? at : null })
      else t.items.push({ turnId: String(params.turnId), item, startedAtMs: at, completedAtMs: method === 'item/completed' ? at : null })
    }
    for (const c of method === 'thread/status/changed' ? clients : (t?.followers ?? [])) c.out({ method, params })
  }
  const statusOf = (t: FakeThread) => ({ type: t.active ? 'active' : 'idle', ...(t.active ? { activeFlags: t.asked ? ['waitingOnApproval'] : [] } : {}) })
  const settle = (t: FakeThread, next: Partial<FakeThread['settings']>) => {
    const before = JSON.stringify(t.settings)
    for (const [k, v] of Object.entries(next)) if (v !== undefined && v !== null) Object.assign(t.settings, { [k]: v })
    if (JSON.stringify(t.settings) !== before) notify('thread/settings/updated', { threadId: t.id, threadSettings: t.settings })
  }

  async function say(threadId: string, turnId: string, itemId: string, text: string) {
    notify('item/started', { threadId, turnId, item: { type: 'agentMessage', id: itemId, text: '' } })
    for (const piece of text.match(/.{1,12}/g) ?? []) {
      await sleep()
      notify('item/agentMessage/delta', { threadId, turnId, itemId, delta: piece })
    }
    notify('item/completed', { threadId, turnId, item: { type: 'agentMessage', id: itemId, text } })
  }

  /** One where everything was said before. */
  const written = (id: string, cwd: string, at: number, items: Record<string, unknown>[], parent: string | null = null) => {
    const turnId = `${id}-t`
    threads.set(id, {
      ...blank(id, cwd), parent, at, loaded: false,
      turns: [{ id: turnId, status: 'completed', error: null, durationMs: 4000, completedAt: at / 1000 }],
      items: items.map((item, i) => ({ turnId, item: { id: `${id}-${i}`, ...item }, startedAtMs: at - (items.length - i) * 1000, completedAtMs: at - (items.length - i) * 1000 })),
    })
  }
  const words = (text: string) => ({ type: 'userMessage', clientId: null, content: [{ type: 'text', text }] })
  const answer = (text: string) => ({ type: 'agentMessage', text })

  const ask = (method: string, params: Record<string, unknown>) =>
    new Promise<Record<string, unknown>>((resolve) => {
      const t = threads.get(String(params.threadId))!
      const id = `srv-${++reqSeq}`
      t.asked = {
        id, method, params,
        answer: (r) => {
          t.asked = null
          notify('serverRequest/resolved', { threadId: t.id, requestId: id })
          resolve(r)
        },
      }
      notify('thread/status/changed', { threadId: t.id, status: statusOf(t) })
      for (const c of t.followers) c.out({ id, method, params })
    })

  async function runTurn(threadId: string, turnId: string, text: string, params: Record<string, unknown>) {
    const approval = params.approvalPolicy as string
    const sandbox = (params.sandboxPolicy as { type: string } | undefined)?.type
    const lower = text.toLowerCase()
    notify('turn/started', { threadId, turn: { id: turnId, status: 'inProgress', error: null, durationMs: null, items: [] } })
    await sleep()
    if (params.summary !== 'none') {
      notify('item/completed', { threadId, turnId, item: { type: 'reasoning', id: `${turnId}-r`, summary: ['Checking disk usage with df is the quickest way.'], content: [] } })
    }
    if (lower.includes('ask me')) {
      const answer = await ask('item/tool/requestUserInput', {
        threadId, turnId, itemId: `${turnId}-q`, isBlocking: true, autoResolutionMs: null,
        questions: [{ id: 'disk', header: 'Disk', question: 'Which disk should I check?', isOther: true, isSecret: false, options: [{ label: 'Root', description: 'The / filesystem' }, { label: 'Data', description: 'The /data volume' }] }],
      })
      const picked = (answer.answers as Record<string, { answers: string[] }> | undefined)?.disk?.answers[0]
      await say(threadId, turnId, `${turnId}-a`, picked ? `You picked ${picked}.` : 'Okay — I’ll pick for you.')
    } else if (lower.includes('plan')) {
      notify('turn/plan/updated', { threadId, turnId, explanation: null, plan: [{ step: 'Check disk usage', status: 'inProgress' }, { step: 'Report findings', status: 'pending' }] })
      await sleep()
      notify('turn/plan/updated', { threadId, turnId, explanation: null, plan: [{ step: 'Check disk usage', status: 'completed' }, { step: 'Report findings', status: 'inProgress' }] })
      await say(threadId, turnId, `${turnId}-a`, 'Plan is underway.')
    } else if (lower.includes('edit')) {
      const item = { type: 'fileChange', id: `${turnId}-f`, status: 'inProgress', changes: [{ path: '/srv/sparkman/notes.md', kind: { type: 'update', move_path: null }, diff: '@@ -1,2 +1,2 @@\n-replicas: 2\n+replicas: 3\n port: 8000\n' }] }
      notify('item/started', { threadId, turnId, item })
      let ok = true
      if (approval === 'untrusted' || sandbox === 'readOnly') {
        const r = await ask('item/fileChange/requestApproval', { threadId, turnId, itemId: item.id, startedAtMs: Date.now(), reason: 'Edit notes.md' })
        ok = r.decision === 'accept' || r.decision === 'acceptForSession'
      }
      notify('item/completed', { threadId, turnId, item: { ...item, status: ok ? 'completed' : 'declined' } })
      await say(threadId, turnId, `${turnId}-a`, ok ? 'Replicas are now 3.' : 'Okay — I won’t edit it.')
    } else {
      await say(threadId, turnId, `${turnId}-a`, 'I’ll check that for you.')
      const cmd = { type: 'commandExecution', id: `${turnId}-c`, command: 'df -h /', cwd: '/srv', status: 'inProgress', aggregatedOutput: null, exitCode: null }
      notify('item/started', { threadId, turnId, item: cmd })
      let ok = true
      if (approval === 'untrusted' || sandbox === 'readOnly') {
        const r = await ask('item/commandExecution/requestApproval', { threadId, turnId, itemId: cmd.id, startedAtMs: Date.now(), command: 'df -h /', cwd: '/srv', reason: 'Check root filesystem usage' })
        ok = r.decision === 'accept' || r.decision === 'acceptForSession'
      }
      if (interrupted.has(turnId)) return finish(threadId, turnId, 'interrupted')
      await sleep()
      notify('item/completed', {
        threadId, turnId,
        item: ok
          ? { ...cmd, status: 'completed', exitCode: 0, aggregatedOutput: 'Filesystem      Size  Used Avail Use% Mounted on\n/dev/nvme0n1p2  3.6T  1.5T  2.1T  42% /' }
          : { ...cmd, status: 'declined' },
      })
      await say(threadId, turnId, `${turnId}-b`, ok ? 'Root filesystem is 42% full (2.1 TB free).' : 'Okay — I won’t run that.')
    }
    finish(threadId, turnId, interrupted.has(turnId) ? 'interrupted' : 'completed')
  }

  /** One that Codex begins by itself. */
  function begin(t: FakeThread): string {
    const turnId = `turn_fake_${++turnSeq}`
    t.active = true
    t.turns.push({ id: turnId, status: 'inProgress', error: null, durationMs: null, completedAt: null })
    notify('thread/status/changed', { threadId: t.id, status: statusOf(t) })
    return turnId
  }

  async function compact(t: FakeThread, turnId: string) {
    notify('turn/started', { threadId: t.id, turn: { id: turnId, status: 'inProgress', error: null, durationMs: null, items: [] } })
    const item = { type: 'contextCompaction', id: `${turnId}-k` }
    notify('item/started', { threadId: t.id, turnId, item })
    await sleep(6)
    notify('item/completed', { threadId: t.id, turnId, item })
    t.tokens = 0
    finish(t.id, turnId, interrupted.has(turnId) ? 'interrupted' : 'completed')
  }

  /** The turn that is told about, and can be stopped, has another name than the one it all belongs to. */
  async function review(t: FakeThread, turnId: string, instructions: string | undefined) {
    const threadId = t.id
    const inner = `${turnId}-inner`
    notify('item/completed', { threadId, turnId, item: { type: 'enteredReviewMode', id: `${turnId}-e`, review: instructions ?? 'current changes' } })
    notify('turn/started', { threadId, turn: { id: inner, rootTurnId: turnId, status: 'inProgress', error: null, durationMs: null, items: [] } })
    await sleep()
    notify('item/completed', { threadId, turnId, item: { type: 'userMessage', id: `${turnId}-u`, clientId: null, content: [{ type: 'text', text: instructions ?? 'Review the current code changes (staged, unstaged, and untracked files) and provide prioritized findings.' }] } })
    const cmd = { type: 'commandExecution', id: `${turnId}-c`, command: 'git diff', cwd: '/srv', status: 'inProgress', aggregatedOutput: null, exitCode: null }
    notify('item/started', { threadId, turnId, item: cmd })
    await sleep(3)
    notify('item/completed', { threadId, turnId, item: { ...cmd, status: 'completed', exitCode: 0, aggregatedOutput: '-replicas: 2\n+replicas: 0' } })
    const stopped = interrupted.has(inner)
    const text = stopped ? 'Review was interrupted. Please re-run /review and wait for it to complete.' : 'The change stops the service.\n\nReview comment:\n\n- [P1] Keep at least one replica — /srv/sparkman/notes.md:1-1\n  With no replica left, every request fails until somebody changes it back.'
    notify('item/completed', { threadId, turnId, item: { type: 'exitedReviewMode', id: `${turnId}-x`, review: text } })
    notify('item/completed', { threadId, turnId, item: { type: 'agentMessage', id: `${turnId}-a`, text } })
    finish(threadId, turnId, stopped ? 'interrupted' : 'completed')
  }

  const tellGoal = (t: FakeThread) => notify('thread/goal/updated', { threadId: t.id, turnId: null, goal: { ...t.goal } })

  async function pursue(t: FakeThread) {
    for (let round = 1; t.goal?.status === 'active' && !t.active; round++) {
      const turnId = begin(t)
      notify('turn/started', { threadId: t.id, turn: { id: turnId, status: 'inProgress', error: null, durationMs: null, items: [] } })
      await say(t.id, turnId, `${turnId}-a`, round === 1 ? 'I’ll take the first step toward it.' : 'That was the last step.')
      await sleep(3)
      if (t.goal?.status === 'active') {
        t.goal = { ...t.goal, tokensUsed: t.goal.tokensUsed + 2400, timeUsedSeconds: t.goal.timeUsedSeconds + 65, status: round < 2 ? 'active' : t.goal.objective.includes('stuck') ? 'blocked' : 'complete' }
        tellGoal(t)
      }
      const stopped = interrupted.has(turnId)
      finish(t.id, turnId, stopped ? 'interrupted' : 'completed')
      if (stopped && t.goal?.status !== 'active') return
      await sleep()
    }
  }

  function finish(threadId: string, turnId: string, status: string) {
    const t = threads.get(threadId)!
    t.tokens += 2400
    t.active = false
    Object.assign(t.turns.find((x) => x.id === turnId)!, { status, durationMs: 1234, completedAt: Date.now() / 1000 })
    const total = t.tokens
    const last = { totalTokens: 2400, inputTokens: 2100, cachedInputTokens: 1500, cacheWriteInputTokens: 0, outputTokens: 300, reasoningOutputTokens: 80 }
    notify('thread/tokenUsage/updated', { threadId, turnId, tokenUsage: { total: { ...last, totalTokens: total }, last, modelContextWindow: 272_000 } })
    notify('turn/completed', { threadId, turn: { id: turnId, status, error: null, durationMs: 1234, items: [] } })
    notify('thread/status/changed', { threadId, status: statusOf(t) })
  }

  const markets = () => [
    {
      name: 'openai-primary-runtime', path: '/home/codex/.cache/plugins/marketplace.json',
      plugins: [{ id: 'documents@openai-primary-runtime', name: 'documents', interface: { displayName: 'Documents', shortDescription: 'Read and write Office documents' }, version: null, localVersion: '26.9.1' }],
    },
    {
      name: 'openai-curated', path: null,
      plugins: [
        { id: 'github@openai-curated', name: 'github', interface: { displayName: 'GitHub', shortDescription: 'Issues, PRs and code search' }, version: '1.2.0', localVersion: null },
        { id: 'linear@openai-curated', name: 'linear', interface: { displayName: 'Linear', shortDescription: 'Plan and track work' }, version: '0.9.0', localVersion: null },
      ],
    },
  ].map((m) => ({ ...m, plugins: m.plugins.map((p) => ({ ...p, installed: installed.has(p.id), enabled: installed.has(p.id) })) }))

  function handle(msg: RpcMessage, client: Client): unknown {
    const p = (msg.params ?? {}) as Record<string, unknown>
    switch (msg.method) {
      case 'initialize':
        return { userAgent: 'sparkman/0.0.0-fake (fake)', codexHome: '/home/codex/.codex', platformFamily: 'unix', platformOs: 'linux' }
      case 'model/list':
        return {
          data: [
            { id: 'gpt-6.1-sol', model: 'gpt-6.1-sol', displayName: 'GPT-6.1-Sol', description: 'Workhorse model for coding', hidden: false, isDefault: true, supportedReasoningEfforts: [{ reasoningEffort: 'low', description: '' }, { reasoningEffort: 'medium', description: '' }, { reasoningEffort: 'high', description: '' }] },
            { id: 'gpt-6.1-mini', model: 'gpt-6.1-mini', displayName: 'GPT-6.1-Mini', description: 'Fast and cheap', hidden: false, isDefault: false, supportedReasoningEfforts: [{ reasoningEffort: 'low', description: '' }] },
          ],
          nextCursor: null,
        }
      case 'account/read':
        return { account: { type: 'chatgpt', email: 'ops@example.com', planType: 'edu' }, requiresOpenaiAuth: true }
      case 'account/rateLimits/read':
        return { rateLimits: { primary: { usedPercent: 21, windowDurationMins: 300, resetsAt: 1_791_605_306 }, secondary: { usedPercent: 8, windowDurationMins: 10_080, resetsAt: 1_792_192_106 }, planType: 'edu' } }
      case 'skills/list':
        return { data: [{ cwd: (p.cwds as string[] | undefined)?.[0] ?? '/', skills: [{ name: 'deploy-check', description: 'Check a Spark node is ready to deploy', path: '/home/codex/.codex/skills/deploy-check/SKILL.md', enabled: true }], errors: [] }] }
      case 'mcpServerStatus/list':
        return { data: [...(threads.get(String(p.threadId))?.byHand ? [{ name: 'codex_tui', runtimeStatus: 'connected', serverInfo: null, httpOrigin: `http://127.0.0.1:${FAKE_WINDOW_PORT}`, tools: {}, toolsError: null }] : []), { name: 'github', runtimeStatus: 'connected', serverInfo: { version: '1.4.0' }, tools: { create_issue: { name: 'create_issue', description: 'Create an issue' } }, toolsError: null, authStatus: 'oAuth' }], nextCursor: null }
      case 'config/mcpServer/reload':
        return {}
      case 'plugin/list':
        return { marketplaces: markets(), marketplaceLoadErrors: [], featuredPluginIds: [] }
      case 'plugin/install': {
        const id = markets().flatMap((m) => m.plugins).find((x) => x.name === p.pluginName)?.id
        if (!id) throw new Error(`Unknown plugin ${String(p.pluginName)}`)
        installed.add(id)
        return {}
      }
      case 'plugin/uninstall':
        installed.delete(String(p.pluginId))
        return {}
      case 'thread/start': {
        const id = newId()
        const settings = { model: (p.model as string) ?? 'gpt-6.1-sol', approvalPolicy: String(p.approvalPolicy ?? 'on-request'), sandboxPolicy: { type: POLICY[String(p.sandbox)] ?? 'workspaceWrite' }, effort: null }
        threads.set(id, { ...blank(id, String(p.cwd ?? '/')), settings, followers: new Set([client]) })
        return { thread: { id, model: settings.model }, model: settings.model, cwd: p.cwd ?? '/' }
      }
      case 'thread/resume': {
        const id = String(p.threadId)
        // the simulator can be restarted: what it said before is gone, the session isn't
        const t: FakeThread = threads.get(id) ?? { ...blank(id, String(p.cwd ?? '/')), name: 'before' }
        if (t.items.length === 0 && t.name === null && p.name === undefined) throw new Error(`no rollout found for thread id ${id}`)
        threads.set(id, t)
        t.loaded = true
        t.followers.add(client)
        settle(t, { approvalPolicy: p.approvalPolicy as string, model: p.model as string, ...(p.sandbox ? { sandboxPolicy: { type: POLICY[String(p.sandbox)] } } : {}) })
        const { asked } = t
        // it is asked again, after the answer to this
        if (asked) queueMicrotask(() => client.out({ id: asked.id, method: asked.method, params: asked.params }))
        return { thread: { id, model: t.settings.model, status: statusOf(t) }, model: t.settings.model, cwd: p.cwd ?? '/', approvalPolicy: t.settings.approvalPolicy, sandbox: t.settings.sandboxPolicy, reasoningEffort: t.settings.effort }
      }
      case 'thread/fork': {
        const from = threads.get(String(p.threadId))
        const end = from?.turns.findIndex((t) => t.id === p.lastTurnId) ?? -1
        if (!from || end < 0) throw new Error(`no turn ${String(p.lastTurnId)}`)
        const turns = from.turns.slice(0, end + 1).map((t) => ({ ...t }))
        const t = { ...blank(newId(), from.cwd), settings: { ...from.settings }, turns, items: from.items.filter((i) => turns.some((x) => x.id === i.turnId)).map((i) => ({ ...i })), followers: new Set([client]) }
        threads.set(t.id, t)
        return { thread: { id: t.id, model: t.settings.model }, model: t.settings.model, cwd: t.cwd }
      }
      case 'thread/list': {
        const agents = Array.isArray(p.sourceKinds)
        return { data: [...threads.values()].filter((t) => (t.parent !== null) === agents).sort((a, b) => b.at - a.at).map(listed), nextCursor: null }
      }
      case 'thread/read': {
        const t = threads.get(String(p.threadId))
        if (!t) throw new Error('no such thread')
        return { thread: listed(t) }
      }
      case 'thread/unsubscribe':
        threads.get(String(p.threadId))?.followers.delete(client)
        return {}
      case 'thread/name/set': {
        const t = threads.get(String(p.threadId))!
        t.name = String(p.name)
        notify('thread/name/updated', { threadId: t.id, threadName: t.name })
        return {}
      }
      case 'thread/settings/update': {
        const { threadId, ...next } = p
        settle(threads.get(String(threadId))!, next as Partial<FakeThread['settings']>)
        return {}
      }
      case 'thread/loaded/list':
        return { data: [...threads.values()].filter((t) => t.loaded).map((t) => t.id), nextCursor: null }
      case 'thread/items/list':
        return { data: [...(threads.get(String(p.threadId))?.items ?? [])].reverse(), nextCursor: null }
      case 'thread/turns/list':
        return { data: [...(threads.get(String(p.threadId))?.turns ?? [])].reverse().map((t) => ({ ...t, items: threads.get(String(p.threadId))!.items.filter((i) => i.turnId === t.id).map((i) => ({ ...i.item, completedAtMs: i.completedAtMs })) })), nextCursor: null }
      case 'turn/start': {
        const turnId = `turn_fake_${++turnSeq}`
        const t = threads.get(String(p.threadId))!
        const input = (p.input as { type: string; text?: string }[]) ?? []
        const text = input.map((i) => i.text ?? '').join(' ')
        settle(t, { model: p.model as string, effort: p.effort as string, approvalPolicy: p.approvalPolicy as string, sandboxPolicy: p.sandboxPolicy as { type: string } })
        t.active = true
        t.at = Date.now()
        t.turns.push({ id: turnId, status: 'inProgress', error: null, durationMs: null, completedAt: null })
        notify('thread/status/changed', { threadId: t.id, status: statusOf(t) })
        const message = { type: 'userMessage', id: `${turnId}-u`, clientId: p.clientUserMessageId ?? null, content: input }
        setTimeout(() => {
          notify('item/completed', { threadId: t.id, turnId, item: message })
          void runTurn(t.id, turnId, text, { ...p, approvalPolicy: t.settings.approvalPolicy, sandboxPolicy: t.settings.sandboxPolicy })
        }, 0)
        return { turn: { id: turnId, status: 'inProgress', error: null, durationMs: null, items: [] } }
      }
      case 'thread/compact/start': {
        const t = threads.get(String(p.threadId))!
        const turnId = begin(t)
        setTimeout(() => void compact(t, turnId), 0)
        return {}
      }
      case 'review/start': {
        const t = threads.get(String(p.threadId))!
        const turnId = begin(t)
        setTimeout(() => void review(t, turnId, (p.target as { instructions?: string }).instructions), 0)
        return { turn: { id: turnId, status: 'inProgress', error: null, durationMs: null, items: [] }, reviewThreadId: t.id }
      }
      case 'thread/goal/get':
        return { goal: threads.get(String(p.threadId))?.goal ?? null }
      case 'thread/goal/set': {
        const t = threads.get(String(p.threadId))!
        t.goal = p.objective ? { objective: String(p.objective), status: 'active', tokensUsed: 0, timeUsedSeconds: 0 } : { ...t.goal!, status: String(p.status) }
        queueMicrotask(() => tellGoal(t))
        setTimeout(() => void pursue(t), 0)
        return { goal: t.goal }
      }
      case 'thread/goal/clear': {
        const t = threads.get(String(p.threadId))!
        const cleared = t.goal !== null
        t.goal = null
        if (cleared) queueMicrotask(() => notify('thread/goal/cleared', { threadId: t.id }))
        return { cleared }
      }
      case 'turn/interrupt': {
        interrupted.add(String(p.turnId))
        // a pending approval is cancelled when the turn is interrupted
        threads.get(String(p.threadId))?.asked?.answer({ decision: 'cancel' })
        return {}
      }
      default:
        throw new Error(`fake app-server: ${msg.method} not implemented`)
    }
  }

  const connect = (): CodexTransport => {
    const onMsg: ((m: RpcMessage) => void)[] = []
    const onEnd: ((r: string) => void)[] = []
    let closed = false
    const client: Client = {
      // deliver asynchronously, like a pipe
      out: (m) => queueMicrotask(() => closed || onMsg.forEach((fn) => fn(m))),
    }
    clients.add(client)
    return {
      send(msg) {
        if (closed) return
        if (msg.method && msg.id !== undefined) {
          try {
            client.out({ id: msg.id, result: handle(msg, client) })
          } catch (err) {
            client.out({ id: msg.id, error: { code: -32603, message: err instanceof Error ? err.message : String(err) } })
          }
        } else if (msg.id !== undefined) {
          const asked = [...threads.values()].find((t) => t.asked?.id === msg.id)?.asked
          asked?.answer((msg.result ?? {}) as Record<string, unknown>)
        }
      },
      onMessage: (fn) => onMsg.push(fn),
      onClose: (fn) => onEnd.push(fn),
      close() {
        if (closed) return
        closed = true
        clients.delete(client)
        for (const t of threads.values()) t.followers.delete(client)
        onEnd.forEach((fn) => fn('closed'))
      },
    }
  }

  return Object.assign(connect, {
    some(cwd: string) {
      written('thr_past_1', cwd, Date.now() - DAY, [
        words('Did the backup run last night? Let a helper read the log.'),
        { type: 'collabAgentToolCall', tool: 'spawnAgent', status: 'completed', prompt: 'Read the backup log and say how it ended.', receiverThreadIds: ['thr_past_helper_00001'] },
        answer('It ran: the log says it ended **without errors** at 2:14 AM.'),
      ])
      written('thr_past_helper_00001', cwd, Date.now() - DAY, [words('Read the backup log and say how it ended.'), answer('It ended without errors at 2:14 AM.')], 'thr_past_1')
      written('thr_open_1', cwd, Date.now() - 600_000, [words('Which page had the most errors today?'), answer('The search page: 12 of 19 errors.')])
      return [{ pid: 1, threadId: 'thr_open_1' }]
    },
    byHand(cwd: string) {
      const codex = new RpcClient(connect())
      const threadId = newId()
      threads.set(threadId, { ...blank(threadId, cwd), byHand: true })
      const up = codex.request('thread/resume', { threadId, sandbox: 'workspace-write', name: 'x' }).catch(() => undefined)
      return { threadId, type: (text: string) => void up.then(() => codex.request('turn/start', { threadId, input: [{ type: 'text', text }] })) }
    },
  })
}

/**
 * tmux with nothing but Codex windows in it, and somebody at the keyboard: approves what is asked when the message says
 * "approve in tmux", and after one that says "then you" writes something there.
 */
export function createFakeCodexTmux(connect: () => CodexTransport, open: { session: string; cwd: string }[] = []): Tmux {
  return createFakeTmux('codex', (typed, ended) => {
    const thread = /resume (\S+)/.exec(typed)?.[1]
    if (!thread) return null
    const codex = new RpcClient(connect())
    let said = ''
    codex.onNotification((method, params) => {
      const { item } = params as { item?: { type: string; content?: { text?: string }[] } }
      if (method === 'item/completed' && item?.type === 'userMessage') said = item.content?.[0]?.text ?? ''
      if (method === 'turn/completed' && said.includes('then you')) void codex.request('turn/start', { threadId: thread, input: [{ type: 'text', text: 'And now from tmux: check the disk' }] })
    })
    codex.onServerRequest(() => new Promise((resolve) => said.includes('approve in tmux') && setTimeout(() => resolve({ decision: 'accept' }), 900)))
    codex.request('thread/resume', { threadId: thread }).catch(ended)
    return {}
  }, open)
}
