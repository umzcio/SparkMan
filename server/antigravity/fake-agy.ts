import type { ModelOption, PlanOfLogin } from '../../src/host-sessions/protocol.ts'
import { COMMANDS, readModels, SIGN_IN, type AntigravityHost } from './host.ts'
import type { AcpFrame, AcpTransport } from './rpc.ts'
import type { AcpCall, AcpContent, AcpOption } from './types.ts'

export const FAKE_MODELS: ModelOption[] = readModels(
  [
    ...['high', 'xhigh', 'medium', 'low'].map((l) => `gemini-4-neon-${l}\tGemini Neon (${l})`),
    ...['medium', 'high', 'low'].map((l) => `gemini-4-carbon-${l}\tGemini Carbon (${l})`),
    'gemini-pro-orchestrator\tOrchestrator (Carbon)',
    ...['low', 'medium', 'high'].map((l) => `claude-sonnet-5-5-${l}\tClaude Sonnet 5.5 (${l})`),
  ].join('\n'),
)

interface Run {
  id: number | string
  stopped: boolean
  over?: boolean
  more: string[]
}

const plans = (): PlanOfLogin[] => {
  const windows = (five: number, week: number, started = true) => [
    { key: 'five_hour', label: '5 hours', utilization: five, resetsAt: started ? Date.now() + 2.5 * 3_600_000 : null },
    { key: 'seven_day', label: 'Weekly', utilization: week, resetsAt: started ? Date.now() + 4 * 86_400_000 : null },
  ]
  return [
    { profile: 'Gemini', plan: 'Google AI Ultra', usage: { available: true, subscriptionType: null, windows: windows(18, 32) } },
    { profile: 'Claude and GPT', plan: 'Google AI Ultra', usage: { available: true, subscriptionType: null, windows: windows(0, 4, false) } },
  ]
}

const SPEAKS = [...COMMANDS, { name: 'tidy-notes', description: 'A skill of the user' }]

/**
 * Scripted stand-in for `agy acp`, so that tests and the e2e suite need neither Antigravity nor a login. A default turn
 * thinks, runs `df -h /` (which it asks about) and says how full the disk is. Words script other paths: "ask me" two
 * questions · "edit" a change to a file · "plan" goes ahead by itself in another mode · "helper" a subagent · "long" an
 * answer that takes a while · "later" something it does by itself afterwards · "limit" an error · "crash" its end.
 */
export function createFakeAgy(opts: { delayMs?: number; seen?: (f: AcpFrame) => void; signedOut?: boolean; /** the conversations it knows */ kept?: Set<string> } = {}): AntigravityHost {
  const delay = opts.delayMs ?? 0
  const kept = opts.kept ?? new Set<string>()
  const sleep = (n = 1) => new Promise<void>((r) => (delay > 0 ? setTimeout(r, delay * n) : setImmediate(r)))

  const start = (): AcpTransport => {
    const onFrame: ((f: AcpFrame) => void)[] = []
    const onEnd: ((reason: string) => void)[] = []
    const waiting = new Map<number | string, (result: Record<string, unknown>) => void>()
    const settings = { model: 'gemini-4-neon', thought_level: 'high', mode: 'default' }
    let closed = false
    let [steps, calls, asked] = [0, 0, 100]
    let sessionId = ''
    let used = 12_000
    /** the prompt that gets the answer: a later one takes over */
    let run: Run | null = null

    const out = (f: AcpFrame) => queueMicrotask(() => closed || onFrame.forEach((fn) => fn(f)))
    const update = (u: Record<string, unknown>) => out({ method: 'session/update', params: { sessionId, update: u } })
    const reply = (id: number | string, result: unknown) => out({ id, result })
    const fail = (id: number | string, code: number, message: string) => out({ id, error: { code, message } })
    const ask = (method: string, params: Record<string, unknown>) =>
      new Promise<Record<string, unknown>>((resolve) => {
        const id = ++asked
        waiting.set(id, resolve)
        out({ id, method, params: { sessionId, ...params } })
      })
    const configOptions = (): AcpOption[] => {
      const levels = FAKE_MODELS.find((m) => m.value === settings.model)?.supportedEffortLevels
      return [
        { id: 'model', currentValue: settings.model, options: FAKE_MODELS.map((m) => ({ value: m.value, name: m.displayName })) },
        ...(levels ? [{ id: 'thought_level', currentValue: settings.thought_level, options: levels.map((l) => ({ value: l, name: l })) }] : []),
        { id: 'mode', currentValue: settings.mode },
      ]
    }
    const stopped = () => !run || run.stopped || run.over === true

    async function say(text: string, always = false): Promise<void> {
      const messageId = `step-${++steps}`
      for (const piece of text.match(/.{1,12}/gs) ?? []) {
        await sleep()
        if (stopped() && !always) return
        update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: piece }, messageId })
      }
    }

    /** Calls a tool, asks about it when it has to, and gives back whether it ran. */
    async function call(tool: Pick<AcpCall, 'name' | 'kind' | 'title'> & { rawInput: Record<string, unknown> }, done: { content?: AcpContent[]; rawOutput?: unknown }, asks: boolean, by = ''): Promise<boolean> {
      const base = { toolCallId: `${by}call_${++calls}`, ...tool }
      update({ sessionUpdate: 'tool_call', ...base, status: 'in_progress' })
      if (asks) {
        update({ sessionUpdate: 'tool_call_update', ...base, status: 'pending' })
        const { outcome } = (await ask('session/request_permission', {
          toolCall: { ...base, status: 'pending' },
          options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'deny', name: 'Deny', kind: 'reject_once' }],
        })) as { outcome: { outcome: string; optionId?: string } }
        if (outcome.outcome !== 'selected') return false
        if (outcome.optionId !== 'allow') {
          // as the real one does: a no is the end of the turn
          if (run) run.over = true
          update({ sessionUpdate: 'tool_call_update', ...base, status: 'failed', rawOutput: { output: '' }, content: [{ type: 'content', content: { type: 'text', text: '' } }] })
          return false
        }
      }
      await sleep(2)
      update({ sessionUpdate: 'tool_call_update', ...base, status: 'completed', ...done })
      return true
    }

    const shell = (command: string, output: string, asks: boolean, by?: string) =>
      call(
        { name: 'run_command', kind: 'execute', title: command, rawInput: { CommandLine: command, WaitMsBeforeAsync: 5000, toolSummary: 'Check disk usage' } },
        { content: [{ type: 'content', content: { type: 'text', text: `Command exited with code 0.\n\nCommand output:\n${output.replaceAll('\n', '\r\n')}\r\n` } }], rawOutput: { exit_code: 0 } },
        asks,
        by,
      )

    async function script(text: string): Promise<void> {
      const lower = text.toLowerCase()
      if (lower.startsWith('/compact')) return void (await sleep(4))
      if (lower.includes('sparks')) {
        const said = '4 Sparks, 4 online.\nspark-1: online; GPU 96%, 78 °C, 61 W; memory 118 of 128 GB; serves Qwen3 (serving)'
        const ok = await call({ name: 'call_mcp_tool', kind: 'execute', title: 'MCP Tool sparks', rawInput: { ServerName: 'sparkman', ToolName: 'sparks', Arguments: {} } }, { content: [{ type: 'content', content: { type: 'text', text: said } }], rawOutput: said }, true)
        return ok ? say('All 4 Sparks are online.') : undefined
      }
      if (lower.startsWith('/usage')) return say('Gemini models: 82% of the 5-hour limit is left.')
      if (lower.includes('ask me')) {
        const questions = [{ question: 'Which disk should I check?', options: ['Root', 'Data'] }, { question: 'What should I look at?', options: ['Space', 'Speed', 'Health'], is_multi_select: true }]
        const base = { toolCallId: `call_${++calls}`, name: 'ask_question', kind: 'other', title: 'Run ask_question', rawInput: { questions } }
        update({ sessionUpdate: 'tool_call', ...base, status: 'in_progress' })
        const properties = Object.fromEntries(
          questions.flatMap((q, i) => {
            const choices = q.options.map((title, n) => ({ const: String(n + 1), title }))
            return [
              [`q${i + 1}`, { title: q.question, ...(q.is_multi_select ? { type: 'array', items: { anyOf: choices } } : { type: 'string', oneOf: choices }) }],
              [`q${i + 1}_other`, { type: 'string', title: 'Other' }],
            ]
          }),
        )
        const a = (await ask('elicitation/create', { toolCallId: base.toolCallId, mode: 'form', message: 'The agent has a question.', requestedSchema: { type: 'object', properties } })) as { action: string; content?: Record<string, unknown> }
        update({ sessionUpdate: 'tool_call_update', ...base, status: 'completed' })
        return say(a.action === 'accept' ? `You picked ${JSON.stringify(a.content)}.` : 'Okay, I’ll pick for you.')
      }
      if (lower.includes('edit')) {
        await call(
          { name: 'edit_file', kind: 'edit', title: 'File notes.md', rawInput: { Path: 'notes.md', Target: 'replicas: 2', Replacement: 'replicas: 3' } },
          { content: [{ type: 'diff', path: 'notes.md', oldText: 'replicas: 2\n', newText: 'replicas: 3\n' }], rawOutput: {} },
          settings.mode !== 'accept-edits',
        )
        return say('Done: there are three replicas now, in [notes.md](file:///srv/notes.md).')
      }
      if (lower.includes('plan')) {
        await say('The plan is written. I go ahead with it.')
        settings.mode = 'default'
        return update({ sessionUpdate: 'current_mode_update', currentModeId: 'default' })
      }
      if (lower.includes('helper')) {
        await call({ name: 'invoke_subagent', kind: 'other', title: 'Run invoke_subagent', rawInput: { Prompt: 'Look at the disk', Role: 'Disk reader', TypeName: 'self' } }, {}, false)
        await shell('df -h /srv', '/dev/sdb1  4.0T  1.1T', true, 'helper-1:')
        return say('The helper says: the data disk has room.')
      }
      if (lower.includes('long')) return say(Array.from({ length: 60 }, (_, i) => `word${i}`).join(' '))
      if (lower.includes('later')) {
        await call({ name: 'schedule', kind: 'other', title: 'Run schedule', rawInput: { DurationSeconds: '5', Prompt: 'Look again' } }, {}, false)
        void sleep(20).then(async () => {
          while (run) await sleep()
          await say('I looked again: nothing has changed.', true)
        })
        return say('I’ll look again later.')
      }
      update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Checking the disk with df is the quickest way.' }, messageId: `step-${steps + 1}` })
      await shell('df -h /', 'Filesystem  Size  Used Avail Use% Mounted on\n/dev/nvme0n1p2  916G  385G  485G  42% /', true)
      return say('The root filesystem is **42% full**: 385 GB of 916 GB used.')
    }

    async function prompt(id: number | string, text: string): Promise<void> {
      if (run) {
        // the one before it is answered at once, and both together under this one
        reply(run.id, { stopReason: 'end_turn', usage: { totalTokens: 0 } })
        run.id = id
        run.more.push(text)
        return
      }
      const mine: Run = { id, stopped: false, more: [text] }
      run = mine
      while (mine.more.length > 0 && !mine.stopped) await script(mine.more.shift()!)
      run = null
      used += 1240
      update({ sessionUpdate: 'usage_update', used, size: 1_048_576 })
      reply(mine.id, { stopReason: mine.stopped ? 'cancelled' : 'end_turn', usage: { totalTokens: 1240 } })
    }

    const end = (reason: string) => {
      if (closed) return
      closed = true
      onEnd.forEach((fn) => fn(reason))
    }

    return {
      onFrame: (fn) => void onFrame.push(fn),
      onEnd: (fn) => void onEnd.push(fn),
      close: () => end('exit 0'),
      send: (f) => {
        opts.seen?.(f)
        if (closed) return
        const { id, method } = f
        const p = (f.params ?? {}) as Record<string, unknown>
        if (method === undefined) {
          waiting.get(id!)?.(f.result as Record<string, unknown>)
          waiting.delete(id!)
        } else if (method === 'session/cancel') {
          if (run) run.stopped = true
          for (const done of waiting.values()) done({ outcome: { outcome: 'cancelled' }, action: 'cancel' })
          waiting.clear()
        } else if (method === 'session/new' || method === 'session/resume') {
          if (opts.signedOut) return fail(id!, -32000, 'Authentication required')
          if (method === 'session/resume' && !kept.has(String(p.sessionId))) return fail(id!, -32603, `Failed to read session ${String(p.sessionId)}; retry, or load it with session/load`)
          sessionId = method === 'session/resume' ? String(p.sessionId) : crypto.randomUUID()
          kept.add(sessionId)
          reply(id!, { sessionId, configOptions: configOptions(), _meta: { antigravity: { tier: { name: 'Google AI Ultra' } } } })
          update({ sessionUpdate: 'available_commands_update', availableCommands: SPEAKS })
        } else if (method === 'session/set_config_option') {
          Object.assign(settings, { [String(p.configId)]: p.value })
          reply(id!, { configOptions: configOptions() })
        } else if (method === 'session/set_mode') {
          settings.mode = String(p.modeId)
          update({ sessionUpdate: 'current_mode_update', currentModeId: settings.mode })
          reply(id!, {})
        } else if (method === 'session/prompt') {
          const text = (p.prompt as { type: string; text?: string }[]).find((b) => b.type === 'text')?.text ?? ''
          if (waiting.size > 0) return fail(id!, -32603, `Can't add this prompt to session ${sessionId}: the running prompt is waiting for a permission or question answer; answer it or send session/cancel, then send this prompt again`)
          if (text === 'crash') return end('out of memory')
          if (text.includes('limit')) return fail(id!, -32603, 'You have reached your 5-hour limit for Gemini models.')
          void prompt(id!, text)
        } else reply(id!, {})
      },
    }
  }

  const signedIn = <T>(value: T): Promise<T> => (opts.signedOut ? Promise.reject(new Error(SIGN_IN)) : Promise.resolve(value))
  return {
    version: '1.6.4-fake',
    start,
    models: () => signedIn(FAKE_MODELS),
    plans: () => signedIn(plans()),
    account: async () => (opts.signedOut ? null : { email: 'you@example.com', subscriptionType: 'Google AI Ultra' }),
    tier: null,
    commands: COMMANDS,
  }
}
