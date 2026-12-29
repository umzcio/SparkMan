import { readFileSync } from 'node:fs'
import { createFakeTmux, type FakeProgram } from '../host-sessions/fake-tmux.ts'
import sparkman from './bridge.ts'
import { FakeOmpFile } from './fake-records.ts'
import { idIn } from './records.ts'
import type { OmpStart, OmpTransport } from './rpc.ts'
import { ASK_TOOL } from './tools.ts'
import type { HostTool, OmpFrame, OmpMessage } from './types.ts'

type Handler = Parameters<Parameters<typeof sparkman>[0]['on']>[1]

/** What somebody at the window of the simulator can do. */
export interface FakeOmpWindow {
  type: (text: string) => void
  approve: (how?: 'once' | 'deny') => void
  model: (ref: string) => void
  /** another conversation, `/new` */
  switch: () => void
  quit: () => void
  /** somebody has begun to write */
  draft: (text: string) => void
  /** what omp calls the conversation on its screen, once something was said in it */
  session: () => string | undefined
}

/** The scripted omp in a window: the real bridge.ts runs in it, and hears what the script does as omp's own events. */
/** `env`: what tells the bridge where to be. */
export function createFakeOmpWindow(env: Record<string, string>, start: (s: OmpStart) => OmpTransport, from: OmpStart, ended: () => void = () => undefined): FakeOmpWindow & { enter: () => void; end: () => void } {
  const omp = start(from)
  const handlers = new Map<string, Handler[]>()
  const timers: NodeJS.Timeout[] = []
  const asks = new Map<string, OmpFrame>()
  const calls = new Map<string, (f: OmpFrame) => void>()
  const tools = new Map<string, { execute: (id: string, args: Record<string, unknown>, signal?: AbortSignal) => Promise<{ content: unknown[] }> }>()
  let file = ''
  const branch = () => {
    try {
      return FakeOmpFile.open(file).branch()
    } catch {
      return []
    }
  }
  let model = from.model
  let thinking: string = from.effort ?? 'low'
  let draft = ''
  let said = ''
  let busy = false
  let n = 0
  const request = (type: string, more: object = {}) =>
    new Promise<OmpFrame>((resolve) => {
      const id = `w${++n}`
      calls.set(id, resolve)
      omp.send({ type, id, ...more })
    })
  const approval = (id: string, by: string, how: string): boolean => {
    const f = asks.get(id)
    if (!f) return false
    asks.delete(id)
    omp.send({ type: 'extension_ui_response', id, value: how === 'deny' ? 'Deny' : 'Approve' })
    tell('tool_approval_resolved', { approvalId: id, by, approved: how !== 'deny' })
    return true
  }
  const ctx = {
    agent: { kind: 'main', id: 'main', name: 'main' },
    hasUI: true,
    ui: {
      askDialog: (_: unknown, { signal }: { signal: AbortSignal }) => new Promise((resolve) => signal.addEventListener('abort', () => resolve(undefined))),
      getEditorText: () => draft,
      setEditorText: (t: string) => (draft = t),
      setStatus: () => undefined,
    },
    get model() {
      const [provider, ...id] = model.split('/')
      return { provider, id: id.join('/') }
    },
    modelRegistry: { refresh: async () => undefined },
    models: { resolve: (ref: string) => (ref.includes('/') ? { provider: ref.split('/')[0], id: ref.split('/').slice(1).join('/') } : undefined) },
    sessionManager: { getSessionFile: () => file, getSessionId: () => idIn(file) ?? 'fake', getCwd: () => from.cwd, getBranch: branch },
    isIdle: () => !busy,
    hasPendingMessages: () => false,
    abort: () => void request('abort_and_restore_queue'),
    compact: async () => {
      tell('session_before_compact')
      tell('session_compact')
    },
    resolveToolApproval: (id: string, how: string) => approval(id, 'extension', how),
    setInterval: (fn: () => void, ms: number) => void timers.push(setInterval(fn, Math.min(ms, 100)).unref()),
  }
  const tell = (type: string, e: Record<string, unknown> = {}) => (handlers.get(type) ?? []).forEach((h) => h({ type, ...e }, ctx as unknown as Parameters<Handler>[1]))
  const write = (text: string) => {
    said = text
    void request(busy ? 'steer' : 'prompt', { message: text })
  }
  sparkman(
    {
      on: (event: string, h: Handler) => void handlers.set(event, [...(handlers.get(event) ?? []), h]),
      registerTool: (t) => void tools.set(String(t.name), t as { execute: (id: string, args: Record<string, unknown>) => Promise<{ content: unknown[] }> }),
      sendUserMessage: async (content: string | { type: string; text?: string }[]) => write(typeof content === 'string' ? content : (content.find((b) => b.type === 'text')?.text ?? '')),
      setModel: async (m: { provider: string; id: string }) => ((model = `${m.provider}/${m.id}`), true),
      setThinkingLevel: (l: string) => (thinking = l),
      getThinkingLevel: () => thinking,
      getCommands: () => [{ name: 'skill:greet', description: 'Say hello', source: 'skill' }],
    },
    { SPARKMAN_OMP_ASK: JSON.stringify(ASK_TOOL), ...env },
    true,
  )
  const over = () => {
    timers.forEach(clearInterval)
    omp.close()
    ended()
  }
  const quit = () => {
    tell('session_shutdown')
    over()
  }

  let writing: string | null = null
  omp.onFrame((f) => {
    if (f.type === 'response') {
      calls.get(f.id!)?.(f)
      calls.delete(f.id!)
    } else if (f.type === 'agent_start') {
      busy = true
      tell('agent_start')
    } else if (f.type === 'agent_end') busy = false
    else if (f.type === 'prompt_result') {
      tell('agent_end', f.sessionSettled === false ? { willContinue: true, awaitingAsyncWork: true } : {})
      if (said.includes('then you')) setTimeout(() => write('And now from tmux: check the disk'), 50)
      if (said.includes('then quit')) setTimeout(quit, 50)
    } else if (f.type === 'message_update') {
      if (writing !== f.messageId) tell('message_start', { message: { role: 'assistant' } })
      writing = f.messageId as string
      tell('message_update', { assistantMessageEvent: f.assistantMessageEvent })
    } else if (f.type === 'message_end') {
      if ((f.message as OmpMessage).role === 'assistant' && writing !== f.messageId) tell('message_start', { message: { role: 'assistant' } })
      writing = null
      tell('message_end', { message: f.message })
    } else if (f.type === 'host_tool_call') {
      void tools.get(String(f.toolName))!.execute(String(f.toolCallId), f.arguments as Record<string, unknown>).then((result) => omp.send({ type: 'host_tool_result', id: f.id, result }))
    } else if (f.type === 'extension_ui_request' && f.approval) {
      asks.set(f.id!, f)
      const options = f.options as string[]
      const session = options.find((o) => o.includes('for this session'))
      tell('tool_approval_requested', { approvalId: f.id, toolCallId: f.toolCallId, toolName: /tool: (\w+)/.exec(String(f.title))![1], prompt: { full: f.title, ...(session ? { session } : {}) }, answerable: session !== undefined })
      if (said.includes('approve in tmux')) setTimeout(() => approval(f.id!, 'local', 'once'), 900)
    } else tell(f.type, f)
  })
  const settle = async (event: string) => {
    file = ((await request('get_state')).data as { sessionFile: string }).sessionFile
    tell(event)
  }
  void settle('session_start')
  return {
    type: write,
    approve: (how = 'once') => [...asks.keys()].forEach((id) => approval(id, 'local', how)),
    model: (ref) => (model = ref),
    switch: () => {
      void request('new_session').then(() => settle('session_switch'))
    },
    quit,
    end: quit,
    draft: (text) => void (draft = text),
    session: () => (branch().some((e) => e.type === 'message') ? idIn(file) : undefined),
    enter: () => {
      const text = draft
      draft = ''
      if (text) write(text)
    },
  }
}

/** tmux for the simulator, with the scripted omp in its windows. `hand`: one that somebody started there themselves. */
export function createFakeOmpTmux(start: (s: OmpStart) => OmpTransport, opened: (id: string, w: FakeOmpWindow) => void = () => undefined, hand?: { session: string; cwd: string; folder: string; lookups: HostTool[] }): ReturnType<typeof createFakeTmux> & { found: (pid: number) => string | undefined } {
  const windows = new Map<number, FakeOmpWindow>()
  const open = (id: string, pid: number, env: Record<string, string>, from: OmpStart, ended: () => void): FakeProgram => {
    const w = createFakeOmpWindow(env, start, from, () => {
      windows.delete(pid)
      ended()
    })
    windows.set(pid, w)
    opened(id, w)
    return w
  }
  const model = 'sparkman/gpt-oss-120b'
  const all = createFakeTmux(
    'omp',
    (typed, ended, pid) => {
      const [, dir, id] = /^sh '?(.+)\/([\w-]+)\.sh'?$/.exec(typed) ?? []
      if (!id) return null
      const script = readFileSync(`${dir}/${id}.sh`, 'utf8')
      const said = (what: string) => new RegExp(`${what} '?([^\\s']+)`).exec(script)?.[1]
      const resume = said('--resume')
      return open(id, pid, { SPARKMAN_OMP_WINDOW: `${dir}/${id}.sock`, SPARKMAN_OMP_LOOKUPS: /SPARKMAN_OMP_LOOKUPS='(.*)' \\/.exec(script)?.[1] ?? '[]' }, { cwd: said('cd') ?? '/', model: said('--model') ?? model, ...(resume ? { resume } : { id }) }, ended)
    },
    hand ? [{ session: hand.session, cwd: hand.cwd, runs: (ended, pid) => open(hand.session, pid, { SPARKMAN_OMP_WINDOWS: hand.folder, SPARKMAN_OMP_LOOKUPS: JSON.stringify(hand.lookups) }, { cwd: hand.cwd, model }, ended) }] : [],
  )
  return { ...all, found: (pid) => windows.get(pid)?.session() }
}
