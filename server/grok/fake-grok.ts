import { mkdtempSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { PlanOfLogin } from '../../src/host-sessions/protocol.ts'
import type { AcpFrame, AcpTransport } from '../host-sessions/acp.ts'
import { FakeRecords } from './fake-records.ts'
import { FAKE_MODELS, FakeTalk, type Allowed, type FakeCall } from './fake-talk.ts'
import { COMMANDS, SIGN_IN, toModel, toUsage, type GrokHost } from './host.ts'
import { GrokRecords } from './records.ts'
import type { AcpCommand, AcpOption } from './types.ts'

const SPEAKS: AcpCommand[] = [...COMMANDS, { name: 'always-approve', description: 'Never ask' }, { name: 'context' }, { name: 'builtin:loop', description: 'Do it again and again', _meta: { scope: 'bundled' } }, { name: 'tidy-notes', description: 'A skill of the user', _meta: { scope: 'user' } }]
const plan = (): PlanOfLogin[] => [{ profile: 'Grok', plan: 'Ultra', usage: toUsage({ period: 'weekly', usedPercent: 37, resetsAtMs: Date.now() + 3 * 86_400_000 }) }]

/** Scripted stand-in for `grok agent stdio`, so that tests and the simulator need neither Grok nor a login. What it answers is in `FakeTalk`; "crash" is its end. */
export function createFakeGrok(opts: { home?: string; delayMs?: number; seen?: (f: AcpFrame) => void; signedOut?: boolean; records?: FakeRecords } = {}): { host: GrokHost; records: FakeRecords } {
  const delay = opts.delayMs ?? 0
  const records = opts.records ?? new FakeRecords(opts.home ?? mkdtempSync(path.join(os.tmpdir(), 'sparkman-fake-grok-')))

  const start = (cwd: string): AcpTransport => {
    const onFrame: ((f: AcpFrame) => void)[] = []
    const onEnd: ((reason: string) => void)[] = []
    const waiting = new Map<number | string, (result: Record<string, unknown>) => void>()
    const me = {}
    let closed = false
    let asked = 0
    let talk: FakeTalk | null = null
    let prompt = ''
    const mcp = [{ name: 'issues', source: 'local', session: { enabled: true, status: 'ready', tools: [{ name: 'list_issues', description: 'Lists issues' }] } }, { name: 'calendar', source: 'local', session: { enabled: true, status: 'unavailable', error: 'It didn’t answer in time' } }]

    const out = (f: AcpFrame) => queueMicrotask(() => closed || onFrame.forEach((fn) => fn(f)))
    const mine = () => ({ sessionId: talk?.c.id })
    const update = (u: Record<string, unknown>, sessionId = talk?.c.id) => out({ method: 'session/update', params: { sessionId, update: u, _meta: { promptId: prompt } } })
    const news = (u: Record<string, unknown>) => out({ method: '_x.ai/session_notification', params: { ...mine(), update: u } })
    const reply = (id: number | string, result: unknown) => out({ id, result })
    const fail = (id: number | string, code: number, message: string, data?: unknown) => out({ id, error: { code, message, ...(data === undefined ? {} : { data }) } } as AcpFrame)
    const ask = (method: string, params: Record<string, unknown>) =>
      new Promise<Record<string, unknown>>((resolve) => {
        const id = `ask-${++asked}`
        waiting.set(id, resolve)
        out({ id, method, params: { ...mine(), ...params } })
      })
    const configOptions = (): AcpOption[] => {
      const levels = FAKE_MODELS.find((m) => m.modelId === talk!.c.model)?._meta.reasoningEfforts
      return [
        { id: 'model', currentValue: talk!.c.model, options: FAKE_MODELS.map((m) => ({ value: m.modelId, name: m.name })) },
        ...(levels ? [{ id: 'reasoning_effort', currentValue: talk!.c.effort, options: levels.map((l) => ({ value: l, name: l })) }] : []),
      ]
    }
    const card = (call: FakeCall) => ({ toolCallId: call.id, title: call.said.name, rawInput: call.said.args, _meta: { 'x.ai/tool': { name: call.said.name } } })

    const front = {
      said: (kind: 'text' | 'thinking', text: string) => update({ sessionUpdate: kind === 'text' ? 'agent_message_chunk' : 'agent_thought_chunk', content: { type: 'text', text } }),
      call: (call: FakeCall, status: string, output?: string) => update({ sessionUpdate: status === 'in_progress' ? 'tool_call' : 'tool_call_update', ...card(call), status, ...(output === undefined ? {} : { content: [{ type: 'content', content: { type: 'text', text: output } }] }) }),
      permit: async (call: FakeCall): Promise<Allowed> => {
        const forGood = { command: { optionId: 'always-allow', name: 'Yes, and don’t ask again for bash commands' }, tool: { optionId: 'always-allow', name: 'Yes, always' }, edit: { optionId: 'allow-edits-session', name: 'Yes, allow edits in notes/ and memory for this session' }, helper: null }[call.about]
        const { outcome } = (await ask('session/request_permission', {
          toolCall: { ...card(call), status: 'pending' },
          options: [...(forGood ? [{ ...forGood, kind: 'allow_always' }] : []), { optionId: 'allow-once', name: 'Yes', kind: 'allow_once' }, { optionId: 'reject-once', name: 'No', kind: 'reject_once' }, { optionId: 'reject-always', name: 'Never', kind: 'reject_always' }],
          ...(call.about === 'helper' ? { _meta: { subagentInput: call.said.args } } : {}),
        })) as { outcome: { optionId?: string } }
        return outcome.optionId === 'allow-once' ? 'yes' : outcome.optionId?.startsWith('allow') || outcome.optionId === 'always-allow' ? 'always' : 'no'
      },
      answer: async (id: string, questions: { question: string; options: string[]; several: boolean }[]) => {
        const a = (await ask('_x.ai/ask_user_question', { toolCallId: id, questions: questions.map((q) => ({ question: q.question, multiSelect: q.several, options: q.options.map((label) => ({ label })) })) })) as { outcome: string; answers?: Record<string, string | string[]> }
        return a.outcome === 'accepted' ? questions.map((q) => [a.answers?.[q.question] ?? []].flat()) : null
      },
      plan: async (id: string, planContent: string) => {
        const a = (await ask('_x.ai/exit_plan_mode', { toolCallId: id, planContent })) as { outcome: string; feedback?: string }
        if (a.outcome !== 'approved') return a.feedback ?? ''
        update({ sessionUpdate: 'current_mode_update', currentModeId: 'default' })
        return true as const
      },
      task: ({ began, call, child }: { began?: boolean; call: FakeCall; child?: string }) => {
        if (child && began) update({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'Look' }, _meta: { taskCallId: call.id } }, child)
        else if (child) news({ sessionUpdate: 'subagent_finished', subagent_id: child, status: 'completed' })
        else if (began) out({ method: '_x.ai/task_backgrounded', params: { ...mine(), update: { sessionUpdate: 'task_backgrounded', tool_call_id: call.id, task_id: call.id, command: call.said.args.command, description: call.said.args.description } } })
        else out({ method: '_x.ai/task_completed', params: { ...mine(), update: { sessionUpdate: 'task_completed', task_snapshot: { task_id: call.id, exit_code: 0 } } } })
      },
      retry: (reason: string) => news({ sessionUpdate: 'retry_state', type: 'retrying', attempt: 1, reason }),
    }

    /** One that it began itself: it says so when that is over. */
    const watched = (t: FakeTalk): FakeTalk => {
      const run = t.run.bind(t)
      t.run = async (text, more = {}, what) => {
        prompt = more.id ?? `plan-build-${Date.now()}`
        const end = await run(text, { ...more, id: prompt }, what)
        news({ sessionUpdate: 'turn_completed', prompt_id: end.id, stop_reason: end.stopped ? 'cancelled' : 'end_turn' })
        out({ method: '_x.ai/session/prompt_complete', params: { ...mine(), promptId: end.id, stopReason: end.stopped ? 'cancelled' : 'end_turn' } })
        const left = t.left()
        if (left !== undefined) {
          const id = `remote-turn-${Date.now()}`
          out({ method: '_x.ai/queue/changed', params: { ...mine(), entries: [], runningPromptId: id } })
          void t.run(left, { id }, () => t['say'](`One more thing done: ${left}`))
        }
        return end
      }
      return t
    }

    const end = (reason: string) => {
      if (closed) return
      closed = true
      talk?.cancel()
      talk?.tasks.clear()
      records.letGo(me)
      onEnd.forEach((fn) => fn(reason))
    }

    const requests: Record<string, (p: Record<string, unknown>, id: number | string) => unknown> = {
      initialize: () => ({ protocolVersion: 1, _meta: { agentVersion: '2.0.25', defaultAuthMethodId: opts.signedOut ? null : 'subscription', availableCommands: SPEAKS, modelState: { currentModelId: 'grok-5', availableModels: opts.signedOut ? [{ modelId: 'default', name: 'Auto' }] : FAKE_MODELS } } }),
      'session/new': (p, id) => {
        if (opts.signedOut) return fail(id, -32000, 'Authentication required')
        const c = p.sessionId ? records.of(String(p.sessionId)) : records.create(String(p.cwd ?? cwd))
        if (!c) return fail(id, -32603, 'Path not found.', { code: 'FS_NOT_FOUND' })
        if (!records.hold(c.id, me)) return fail(id, -32600, 'Invalid request', { code: 'held_by_other_process' })
        talk = watched(new FakeTalk(c, records, front, delay))
        const { autoMode, yoloMode } = (p._meta ?? {}) as { autoMode?: boolean; yoloMode?: boolean }
        Object.assign(talk, { auto: autoMode === true, never: yoloMode === true })
        reply(id, { sessionId: c.id, modes: { currentModeId: 'default' }, configOptions: configOptions() })
        return update({ sessionUpdate: 'available_commands_update', availableCommands: SPEAKS })
      },
      'session/set_config_option': (p) => {
        if (p.configId === 'model') Object.assign(talk!.c, { model: p.value, effort: FAKE_MODELS.find((m) => m.modelId === p.value)?._meta.reasoningEffort ?? '' })
        else talk!.c.effort = String(p.value)
        talk!.c.save()
        return { configOptions: configOptions() }
      },
      'session/set_mode': (p) => {
        talk!.agent = String(p.modeId)
        update({ sessionUpdate: 'current_mode_update', currentModeId: p.modeId })
        return {}
      },
      'session/prompt': (p, id) => {
        const blocks = p.prompt as { type: string; text?: string }[]
        const text = blocks.find((b) => b.type === 'text')?.text ?? ''
        if (text === 'crash') return end('out of memory')
        if (/^\/compact/.test(text)) {
          news({ sessionUpdate: 'auto_compact_started' })
          void talk!.compact().then(() => {
            news({ sessionUpdate: 'auto_compact_completed', tokens_after: 4000 })
            reply(id, { stopReason: 'end_turn', _meta: { promptId: 'compact' } })
          })
          return undefined
        }
        const promptId = crypto.randomUUID()
        void talk!.run(text, { id: promptId, images: blocks.filter((b) => b.type === 'image').length }).then(({ stopped, error }) => {
          if (error) fail(id, -32003, 'Rate limited', error)
          else reply(id, { stopReason: stopped ? 'cancelled' : 'end_turn', _meta: { promptId, totalTokens: talk!.c.used, usage: { totalTokens: 1240 } } })
        })
        return undefined
      },
      '_x.ai/interject': (p) => {
        talk!.steer(String(p.text))
        return { result: { status: 'queued' } }
      },
      '_x.ai/terminal/background': () => {
        talk!.behind = true
        return {}
      },
      '_x.ai/task/kill': (p) => ({ killed: talk!.tasks.delete(String(p.taskId)) }),
      '_x.ai/subagent/cancel': () => {
        talk!.cancel()
        return {}
      },
      '_x.ai/session/info': () => ({ result: { context: { used: talk!.c.used, total: 256_000, usageCategories: [{ label: 'System prompt', tokens: 6200 }, { label: 'Tools', tokens: 4100 }, { label: 'Skills', tokens: 0 }, { label: 'Conversation', tokens: Math.max(0, talk!.c.used - 10_300) }] } } }),
      '_x.ai/mcp/list': () => ({ result: { servers: mcp } }),
      '_x.ai/mcp/toggle': (p) => {
        const its = mcp.find((s) => s.name === p.server_name)!.session
        its.enabled = p.enabled === true
        return {}
      },
      '_x.ai/session/fork': (p) => {
        const from = records.of(String(p.sourceSessionId))!
        const c = records.create(String(p.newCwd), from.title)
        let n = -1
        c.turns = from.turns.filter((t) => t.own || ++n >= 0).slice(0, from.turns.findIndex((t) => t === from.turns.filter((x) => !x.own)[Number(p.targetPromptIndex)]) + 1)
        c.used = from.used
        c.save()
        return { newSessionId: c.id }
      },
    }
    requests['session/resume'] = requests['session/new']

    return {
      onFrame: (fn) => void onFrame.push(fn),
      onEnd: (fn) => void onEnd.push(fn),
      close: () => end('exit 0'),
      send: (f) => {
        opts.seen?.(f)
        if (closed) return
        const p = (f.params ?? {}) as Record<string, unknown>
        if (f.method === undefined) {
          waiting.get(f.id!)?.(f.result as Record<string, unknown>)
          waiting.delete(f.id!)
        } else if (f.method === 'session/cancel') {
          talk?.cancel()
          for (const done of waiting.values()) done({ outcome: { outcome: 'cancelled' } })
          waiting.clear()
        } else if (f.method === '_x.ai/yolo_mode_changed') Object.assign(talk!, { never: p.yolo_mode === true, auto: p.auto_mode === true })
        else if (f.id !== undefined) {
          const its = requests[f.method]?.(p, f.id)
          if (its !== undefined) reply(f.id, its)
          else if (!requests[f.method]) fail(f.id, -32601, 'Method not found')
        }
      },
    }
  }

  const signedIn = <T>(value: T): Promise<T> => (opts.signedOut ? Promise.reject(new Error(SIGN_IN)) : Promise.resolve(value))
  const host: GrokHost = {
    version: '2.0.25-fake',
    start,
    records: new GrokRecords(records.home, 60),
    models: () => {
      host.commands = SPEAKS
      return signedIn(FAKE_MODELS.map((m) => toModel(m, 'grok-5')))
    },
    contextOf: async (model) => FAKE_MODELS.find((m) => m.modelId === model)?._meta.totalContextTokens ?? 0,
    plans: async () => (opts.signedOut ? [] : plan()),
    commands: COMMANDS,
  }
  return { host, records }
}
