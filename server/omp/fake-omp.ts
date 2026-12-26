import { FakeOmpFile } from './fake-records.ts'
import { COMMANDS as KNOWN, type OmpHost } from './session.ts'
import type { OmpModel } from './models.ts'
import type { OmpBlock, OmpFrame, OmpMessage } from './types.ts'

export const FAKE_MODELS: OmpModel[] = [
  { ref: 'sparkman/gpt-oss-120b', provider: 'sparkman', id: 'gpt-oss-120b', name: 'gpt-oss-120b', context: 131_072, maxOutput: 32_768, images: false, thinking: true },
  { ref: 'sparkman/qwen3-vl-32b', provider: 'sparkman', id: 'qwen3-vl-32b', name: 'Qwen3-VL-32B', context: 262_144, maxOutput: 32_768, images: true, thinking: false },
  { ref: 'ollama/gemma3:27b', provider: 'ollama', id: 'gemma3:27b', name: 'gemma3:27b', context: 32_768, maxOutput: 16_384, images: true, thinking: false },
  ...['granite4:32b', 'llama3.3:70b', 'mistral-small:24b', 'phi4:14b', 'qwen3:8b', 'qwen3:32b'].map((id) => ({ ref: `ollama/${id}`, provider: 'ollama' as const, id, name: id, context: 32_768, maxOutput: 16_384, images: false, thinking: id.startsWith('qwen') })),
]

const COMMANDS = [
  { name: 'compact', description: 'Compact the conversation', input: { hint: '[focus]' }, source: 'builtin' },
  { name: 'context', description: 'Show context usage', source: 'builtin' },
  { name: 'share', description: 'Share this session', source: 'builtin' },
  { name: 'init', description: 'Generate AGENTS.md for current codebase', source: 'file' },
]

type Tool = Extract<OmpBlock, { type: 'toolCall' }>

/**
 * Scripted stand-in for `omp --mode rpc`, so that tests and the e2e suite need neither omp nor a model.
 * A default turn thinks, runs `df -h /` (which it asks about) and says how full the disk is. Words script other
 * paths: "ask me" a question · "edit" a change to a file · "secret" a file in a protected folder · "plan" a to-do
 * list · "helper" a subagent that is done later, much later with "slow" · "lookup" SparkMan's own tools · "long" an answer that takes a while · "offline" a server that is gone.
 */
export function createFakeOmp(opts: { delayMs?: number; /** where it keeps its sessions; nowhere without it */ home?: string; models?: OmpModel[]; seen?: (f: OmpFrame) => void } = {}): OmpHost {
  const delay = opts.delayMs ?? 0
  const models = opts.models ?? FAKE_MODELS
  const sleep = (n = 1) => new Promise<void>((r) => (delay > 0 ? setTimeout(r, delay * n) : setImmediate(r)))

  const start: OmpHost['start'] = (from) => {
    const { home } = opts
    let log = !home ? null : from.fork ? FakeOmpFile.open(from.fork).copy(home) : from.resume ? FakeOmpFile.open(from.resume) : FakeOmpFile.begin(home, from.cwd, from.id ? { id: from.id } : {})
    const onFrame: ((f: OmpFrame) => void)[] = []
    const onEnd: ((reason: string) => void)[] = []
    const waiting = new Map<string, (f: OmpFrame) => void>()
    let steering: string[] = []
    let closed = false
    let [messages, asked, calls] = [0, 0, 0]
    /** the run that is on, if any */
    let run: { aborted: boolean } | null = null
    /** a helper is at work */
    let helping = false
    let stopHelper = () => undefined as void

    const out = (f: OmpFrame) => queueMicrotask(() => closed || onFrame.forEach((fn) => fn(f)))
    const write = (m: Parameters<FakeOmpFile['say']>[0]) => void (!closed && log?.say(m))
    /** a message that is complete, which omp writes down before it tells */
    const complete = (messageId: string, message: OmpMessage) => {
      // omp has what it thinks and what it does next in one
      if (typeof message.content === 'string' || message.content.some((b) => b.type !== 'thinking') || message.stopReason !== 'stop') write(message)
      out({ type: 'message_end', messageId, message })
    }
    const end = (reason: string) => {
      if (closed) return
      stopHelper()
      closed = true
      onEnd.forEach((fn) => fn(reason))
    }
    const request = (f: OmpFrame) =>
      new Promise<OmpFrame>((resolve) => {
        const id = `ui-${++asked}`
        waiting.set(id, resolve)
        out({ ...f, id })
      })

    async function say(r: { aborted: boolean }, thinking: string | null, text: string, tool?: Tool, error?: string) {
      const messageId = `msg-${++messages}`
      const content: OmpBlock[] = []
      const update = (assistantMessageEvent: Record<string, unknown>) => out({ type: 'message_update', messageId, assistantMessageEvent })
      if (thinking) {
        await sleep()
        update({ type: 'thinking_end', contentIndex: 0, content: thinking })
        content.push({ type: 'thinking', thinking })
      }
      let said = ''
      for (const delta of text.match(/.{1,12}/gs) ?? []) {
        await sleep()
        if (r.aborted) break
        said += delta
        update({ type: 'text_delta', contentIndex: content.length, delta })
      }
      if (said) content.push({ type: 'text', text: said })
      if (said && !r.aborted) update({ type: 'text_end', contentIndex: content.length - 1, content: said })
      if (tool && !r.aborted) content.push(tool)
      const usage = { input: 200, output: 40, cacheRead: 1000, cacheWrite: 0, totalTokens: error || r.aborted ? 0 : 1240 }
      complete(messageId, { role: 'assistant', content, usage, stopReason: error ? 'error' : r.aborted ? 'aborted' : tool ? 'toolUse' : 'stop', ...(error ? { errorMessage: error } : {}) })
    }

    /** Calls a tool, asks about it when there is something to ask, and gives back whether it ran. */
    async function call(r: { aborted: boolean }, text: string, name: string, args: Record<string, unknown>, result: string, ask?: { title: string; always?: boolean }, details: unknown = {}) {
      const tool: Tool = { type: 'toolCall', id: `call-${++calls}`, name, arguments: args }
      await say(r, null, text, tool)
      if (r.aborted) return false
      const { id: toolCallId } = tool
      out({ type: 'tool_execution_start', toolCallId, toolName: name, args })
      let ok = true
      if (ask) {
        const a = await request({ type: 'extension_ui_request', method: 'select', approval: true, toolCallId, title: `Allow tool: ${name}\n${ask.title}`, options: ['Approve', ...(ask.always === false ? [] : [`Approve ${name} for this session`]), 'Deny'] })
        ok = String(a.value ?? '').startsWith('Approve')
      }
      await sleep(2)
      const content: OmpBlock[] = [{ type: 'text', text: ok ? result : 'The user denied this.' }]
      write({ role: 'toolResult', toolCallId, toolName: name, content, isError: !ok, ...(name === 'todo' ? { details } : {}) })
      out({ type: 'tool_execution_end', toolCallId, toolName: name, result: { content, details: ok ? details : {} }, isError: !ok })
      return ok
    }

    async function script(r: { aborted: boolean }, text: string): Promise<string | null> {
      const lower = text.toLowerCase()
      if (lower.includes('offline')) {
        const error = "Couldn't connect to 127.0.0.1:4200 (connection refused). Check that the server is running and reachable."
        await say(r, null, '', undefined, error)
        out({ type: 'auto_retry_start', attempt: 1, maxAttempts: 3, delayMs: 500, errorMessage: error })
        await sleep(2)
        await say(r, null, '', undefined, error)
        return error
      }
      if (lower.includes('ask me')) {
        const toolCallId = `call-${++calls}`
        out({ type: 'tool_execution_start', toolCallId, toolName: 'ask_user', args: {} })
        const a = await request({ type: 'host_tool_call', toolCallId, toolName: 'ask_user', arguments: { questions: [{ question: 'Which disk should I check?', header: 'Disk', options: [{ label: 'Root', description: 'The / filesystem' }, { label: 'Data', description: '/srv/data' }] }] } })
        const said = ((a.result as { content?: { text?: string }[] } | undefined)?.content?.[0]?.text ?? '').split('\n').slice(1).join(' ')
        await say(r, null, said ? `You picked ${said}.` : 'Okay, I’ll pick for you.')
      } else if (lower.includes('lookup')) {
        const tool: Tool = { type: 'toolCall', id: `call-${++calls}`, name: 'sparkman_temperatures', arguments: {} }
        await say(r, null, '', tool)
        out({ type: 'tool_execution_start', toolCallId: tool.id, toolName: tool.name, args: {} })
        const a = await request({ type: 'host_tool_call', toolCallId: tool.id, toolName: tool.name, arguments: {} })
        const { content } = a.result as { content: OmpBlock[] }
        write({ role: 'toolResult', toolCallId: tool.id, toolName: tool.name, content, isError: a.isError === true })
        out({ type: 'tool_execution_end', toolCallId: tool.id, toolName: tool.name, result: { content, details: {} }, isError: a.isError === true })
        await say(r, null, `SparkMan says: ${content.map((b) => (b.type === 'text' ? b.text : '')).join('')}`)
      } else if (lower.includes('secret')) {
        const ok = await call(r, 'Let me look. ', 'read', { path: '/etc/keys/token' }, 'x', { title: 'Reason: Restricted folder: /etc/keys\nPath: /etc/keys/token', always: false })
        await say(r, null, ok ? 'I read it.' : 'Then I leave it alone.')
      } else if (lower.includes('edit')) {
        const ok = await call(r, 'I’ll change the number of replicas. ', 'edit', { input: '@@:open notes.md\n@@:find\nreplicas: 2\n@@:rep\nreplicas: 3\n', i: 'Raise the replicas' }, '[notes.md]\n1:replicas: 3', { title: 'File: notes.md' })
        await say(r, null, ok ? 'Done: there are three replicas now.' : 'Okay, I won’t edit it.')
      } else if (lower.includes('plan')) {
        const phases = (a: string, b: string) => ({ phases: [{ name: 'Work', tasks: [{ content: 'Check disk usage', status: a }, { content: 'Report findings', status: b }] }] })
        await call(r, '', 'todo', { op: 'init' }, 'ok', undefined, phases('in_progress', 'pending'))
        await call(r, '', 'todo', { op: 'done' }, 'ok', undefined, phases('completed', 'in_progress'))
        await say(r, null, 'The plan is underway.')
      } else if (lower.includes('helper')) {
        await call(r, 'I’ll have somebody look. ', 'task', { context: 'c', tasks: [{ task: 'Read the notes', name: 'Reader' }] }, 'Spawned agent `Reader`.', { title: 'Name: Reader' })
        const parentToolCallId = `call-${calls}`
        const its = log?.helper('Reader', 'Read the notes', parentToolCallId)
        out({ type: 'subagent_lifecycle', payload: { id: 'Reader', status: 'started', parentToolCallId } })
        helping = true
        let over = false
        stopHelper = () => {
          if (over || !helping) return
          over = true
          helping = false
          its?.say({ role: 'assistant', content: [], stopReason: 'aborted' })
          out({ type: 'subagent_lifecycle', payload: { id: 'Reader', status: 'aborted', parentToolCallId } })
          out({ type: 'session_settled' })
        }
        await say(r, null, 'Reader is on it.')
        void sleep(lower.includes('slow') ? 500 : 20).then(async () => {
          if (over) return
          its?.say({ role: 'assistant', content: [{ type: 'text', text: 'Two lines about replicas.' }], stopReason: 'stop' })
          out({ type: 'subagent_lifecycle', payload: { id: 'Reader', status: 'completed', description: 'Two lines about replicas', parentToolCallId } })
          helping = false
          run = { aborted: false }
          out({ type: 'agent_start' })
          await say(run, null, 'Reader says: the notes are about replicas.')
          finish(null, null)
        })
      } else if (lower.includes('long')) {
        await say(r, null, Array.from({ length: 60 }, (_, i) => `word${i}`).join(' '))
      } else {
        const ok = await call(r, '', 'bash', { command: 'df -h /', i: 'Check disk usage' }, 'Filesystem  Size  Used Avail Use% Mounted on\n/dev/nvme0n1p2  916G  385G  485G  42% /', { title: 'Command: df -h /' })
        await say(r, null, ok ? 'The root filesystem is **42% full**: 385 GB of 916 GB used.' : 'Okay, I didn’t run it.')
      }
      return null
    }

    function finish(id: string | null, error: string | null) {
      const r = run
      run = null
      out({ type: 'agent_end', messages: [], isTerminal: true, yielded: true })
      if (id) out({ type: 'prompt_result', id, agentInvoked: true, status: r?.aborted ? 'aborted' : error ? 'error' : 'completed', sessionSettled: !helping, ...(error ? { error: { message: error } } : {}) })
      if (!helping) out({ type: 'session_settled' })
    }

    async function begin(id: string | null, text: string) {
      const r = (run = { aborted: false })
      out({ type: 'agent_start' })
      const heard = (said: string, steered: boolean) => complete(`msg-${++messages}`, { role: 'user', attribution: 'user', content: [{ type: 'text', text: said }], ...(steered ? { steering: true } : {}) })
      heard(text, id === null)
      if (/long|offline/.test(text) === false) await say(r, 'Checking the disk with df is the quickest way.', '')
      let error = await script(r, text)
      while (steering.length > 0 && !r.aborted) {
        const next = steering.shift()!
        heard(next, true)
        error = await script(r, next)
      }
      if (run === r) finish(id, error)
    }

    const reply = (f: OmpFrame, data?: unknown) => out({ type: 'response', id: f.id, command: f.type, success: true, ...(data === undefined ? {} : { data }) })

    setImmediate(() => {
      out({ type: 'ready', protocolVersion: 1 })
      out({ type: 'available_commands_update', commands: COMMANDS })
    })

    return {
      onFrame: (fn) => void onFrame.push(fn),
      onEnd: (fn) => void onEnd.push(fn),
      close: () => end('exit 0'),
      send: (f) => {
        opts.seen?.(f)
        if (closed) return
        if (f.type === 'extension_ui_response' || f.type === 'host_tool_result') {
          waiting.get(f.id!)?.(f)
          waiting.delete(f.id!)
        } else if (f.type === 'prompt') {
          const text = String(f.message)
          if (text === 'crash') return end('out of memory')
          if (text === '/context') {
            out({ type: 'command_output', text: 'Context window: 131072 tokens (1% used)' })
            return reply(f, { agentInvoked: false })
          }
          reply(f)
          void begin(f.id!, text)
        } else if (f.type === 'steer') {
          reply(f)
          if (run) steering.push(String(f.message))
          else void begin(null, String(f.message))
        } else if (f.type === 'remove_queued_message') {
          const at = steering.indexOf(String(f.message))
          if (at >= 0) steering.splice(at, 1)
          reply(f, { removed: at >= 0 })
        } else if (f.type === 'abort_and_restore_queue') {
          const withdrawn = steering
          steering = []
          if (run) run.aborted = true
          for (const done of waiting.values()) done({ type: 'cancelled' })
          waiting.clear()
          void sleep(2).then(() => reply(f, { steering: withdrawn, followUp: [] }))
        } else if (f.type === 'cancel_subagent') {
          const cancelled = helping
          if (cancelled) stopHelper()
          reply(f, { cancelled })
        } else if (f.type === 'fork' && log && home) {
          log = log.copy(home, String(f.entryId))
          reply(f, { cancelled: false })
        } else if (f.type === 'new_session' && log && home) {
          log = FakeOmpFile.begin(home, log.cwd)
          reply(f, { cancelled: false })
        } else reply(f, f.type === 'get_state' ? { sessionFile: log?.file ?? '/srv/omp/fake-session.jsonl' } : {})
      },
    }
  }

  const lookups: NonNullable<OmpHost['lookups']> = () => ({
    tools: [{ name: 'sparkman_temperatures', label: 'SparkMan: temperatures', description: 'How warm the Sparks are', parameters: { type: 'object', properties: {} } }],
    call: async () => ({ text: 'spark-01 is at 61 °C.', isError: false }),
  })
  return { version: '19.8.14-fake', start, lookups, commands: KNOWN, models: async () => models, prepare: async () => models }
}
