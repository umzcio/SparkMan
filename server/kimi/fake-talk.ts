import { randomUUID } from 'node:crypto'
import type { FakeRecords } from './fake-records.ts'
import type { KapFrame, KapInteraction, KapModel, KimiPermission, WireDisplay, WireLine, WireOrigin, WireQuestion } from './types.ts'

export const FAKE_MODELS: KapModel[] = [
  { provider: 'managed:kimi-code', model: 'kimi-code/k3-swift', display_name: 'K3 Swift', max_context_size: 262_144, support_efforts: ['low', 'medium', 'high'], default_effort: 'medium' },
  { provider: 'managed:kimi-code', model: 'kimi-code/k3', display_name: 'K3', max_context_size: 262_144, support_efforts: ['low', 'high', 'max'], default_effort: 'high' },
  { provider: 'managed:kimi-code', model: 'kimi-code/k2-quick', display_name: 'K2 Quick', max_context_size: 131_072 },
]
export const nameOf = (model: string) => FAKE_MODELS.find((m) => m.model === model)?.display_name ?? model

/** Something it waits for an answer to. */
export interface FakeAsk {
  id: string
  callId: string
  agent: string
  request: { toolName: string; display: WireDisplay } | { questions: (WireQuestion & { multiSelect: boolean })[] }
  /** as Kimi writes the answer down */
  answer: (response: { decision?: string; scope?: string; feedback?: string; selectedLabel?: string; answers?: Record<string, string> } | null) => void
}

export interface FakeMessage {
  text: string
  id: string
  images?: number
}

type Loose = { type: KapFrame['type'] } & Record<string, unknown>

/**
 * A conversation with a scripted Kimi. It writes the same record as the real one, whichever program it is open in. A
 * default turn thinks, runs `df -h /` (which it asks about) and says how full the disk is. Words script other paths:
 * "ask me" two questions · "edit" a change to a file · "plan" shows its plan · "helper" a subagent that asks something ·
 * "long" an answer that takes a while · "later" a command in the background · "limit" an error.
 */
export class FakeTalk {
  readonly id: string
  model: string
  effort = 'medium'
  permission: KimiPermission = 'manual'
  planning = false
  goal: string | null = null
  asks: FakeAsk[] = []
  waiting: FakeMessage[] = []
  /** what the window shows of it */
  shown: string[] = []
  working = false
  private readonly records: FakeRecords
  private readonly delay: number
  private readonly frame: (f: KapFrame) => void
  private turn: number
  private calls = 0
  private run = 0
  private steered: FakeMessage[] = []
  private always = false
  private tasks = new Map<string, { stop: () => void; command: string; detached: boolean; call: string }>()

  constructor(id: string, records: FakeRecords, delay: number, frame: (f: KapFrame) => void = () => undefined) {
    this.id = id
    this.records = records
    this.delay = delay
    this.frame = frame
    this.model = FAKE_MODELS[0].model
    const lines = records.lines(id)
    this.turn = lines.filter((l) => l.type === 'turn.prompt').length
    for (const l of lines) {
      if (l.type === 'permission.set_mode') this.permission = l.mode
      else if (l.type === 'plan_mode.enter' || l.type === 'plan_mode.exit') this.planning = l.type === 'plan_mode.enter'
      else if (l.type === 'config.update' || l.type === 'profile.bind') Object.assign(this, { model: l.modelAlias ?? this.model, effort: l.thinkingEffort ?? this.effort })
      else if (l.type === 'turn.prompt') this.shown.push(`❯ ${l.input.flatMap((p) => (p.type === 'text' ? p.text : [])).join('\n')}`)
      else if (l.type === 'context.append_loop_event' && l.event.type === 'content.part' && l.event.part.type === 'text') this.shown.push(`● ${l.event.part.text}`)
    }
  }

  private write(line: WireLine, agent?: string): void {
    this.records.write(this.id, line, agent)
  }

  private tell(f: Loose, agent = 'main'): void {
    queueMicrotask(() => this.frame({ session_id: this.id, agent_id: agent, event_created_at: new Date().toISOString(), ...f } as unknown as KapFrame))
  }

  private nap(n = 1): Promise<void> {
    return new Promise((r) => (this.delay > 0 ? setTimeout(r, this.delay * n) : setImmediate(r)))
  }

  set(config: { model?: string; thinking?: string; permission_mode?: KimiPermission; plan_mode?: boolean; goal_objective?: string; goal_control?: string }): void {
    if (config.model || config.thinking) {
      this.model = config.model ?? this.model
      this.effort = config.thinking ?? this.effort
      this.write({ type: 'config.update', modelAlias: this.model, thinkingEffort: this.effort })
    }
    if (config.permission_mode && config.permission_mode !== this.permission) this.write({ type: 'permission.set_mode', mode: (this.permission = config.permission_mode) })
    if (config.plan_mode !== undefined && config.plan_mode !== this.planning) this.write({ type: (this.planning = config.plan_mode) ? 'plan_mode.enter' : 'plan_mode.exit' })
    if (config.goal_objective) this.write({ type: 'goal.create', objective: (this.goal = config.goal_objective) })
    if (config.goal_control === 'cancel' && this.goal) {
      this.goal = null
      this.write({ type: 'goal.clear' })
    } else if (config.goal_control === 'pause' && this.goal) this.write({ type: 'goal.update', status: 'paused' })
    this.tell({ type: 'agent', status: this.working ? 'running' : 'idle' })
  }

  /** Somebody wrote something. */
  say(m: FakeMessage, steer = false): void {
    if (!this.working) void this.begin(m)
    else if (steer) this.steered.push(m)
    else this.waiting.push(m)
  }

  /** Stops what it does, but not what runs in the background. */
  stop(): void {
    if (!this.working) return
    this.run++
    for (const a of this.asks.splice(0)) this.write({ type: 'interaction.resolved', id: a.id, response: { cancelled: true } }, a.agent)
    for (const [id, t] of this.tasks) if (!t.detached) this.tasks.delete(id)
    this.over('cancelled')
  }

  /** Its program is gone in the middle of it: nothing more is written down. */
  halt(): void {
    this.run++
    this.asks = []
    this.working = false
  }

  background(taskId: string): void {
    const t = this.tasks.get(taskId)
    if (!t || t.detached) return
    t.detached = true
    this.write({ type: 'task.started', info: { taskId, kind: 'process', description: t.command, command: t.command, parentToolCallId: t.call } })
    this.tell({ type: 'task', task_id: taskId, kind: 'process', status: 'running', detached: true, parent_tool_call_id: t.call })
  }

  end(taskId: string, status = 'killed'): void {
    const t = this.tasks.get(taskId)
    if (!t) return
    this.tasks.delete(taskId)
    this.write({ type: 'task.terminated', info: { taskId, status } })
    t.stop()
  }

  async compact(): Promise<void> {
    this.write({ type: 'full_compaction.begin' })
    this.tell({ type: 'agent', status: 'compacting' })
    await this.nap(4)
    this.write({ type: 'full_compaction.complete' })
    this.tell({ type: 'agent', status: 'idle' })
  }

  private over(reason: 'completed' | 'cancelled' | 'failed', error?: string): void {
    const next = this.steered.shift()
    this.write({ type: 'turn.ended', turnId: this.turn++, reason, durationMs: 1200, continuation: next ? 'turn' : 'none', ...(error ? { error: { message: error } } : {}) })
    this.working = false
    this.tell({ type: 'turn.ended' })
    if (reason === 'cancelled') this.shown.push('Interrupted by user')
    const m = next ?? this.waiting.shift()
    if (m) void this.begin(m)
  }

  private async begin(m: FakeMessage, origin: WireOrigin = { kind: 'user' }): Promise<void> {
    this.working = true
    const run = ++this.run
    this.records.state(this.id, { lastPrompt: m.text, ...(this.records.state(this.id).title ? {} : { title: m.text.split('\n')[0] }) })
    const skill = /^\/tidy-notes\s*(.*)$/s.exec(m.text)
    this.write({ type: 'turn.prompt', input: [{ type: 'text', text: skill ? 'All of the skill' : m.text }, ...Array.from({ length: m.images ?? 0 }, () => ({ type: 'image_url' as const }))], origin: skill ? { kind: 'skill_activation', skillName: 'tidy-notes', skillArgs: skill[1] } : origin, promptId: m.id, turnId: this.turn })
    this.shown.push(`❯ ${m.text}`)
    this.tell({ type: 'turn.started' })
    const going = () => this.run === run
    const error = await this.script(m.text.toLowerCase(), going)
    if (going()) this.over(error ? 'failed' : 'completed', error)
  }

  private step(): string {
    const uuid = randomUUID()
    this.write({ type: 'context.append_loop_event', event: { type: 'step.begin', uuid } })
    return uuid
  }

  private done(uuid: string): void {
    const usage = { inputOther: 1000, inputCacheRead: 11_000 + this.turn * 1240, output: 240 }
    this.write({ type: 'usage.record', usage })
    this.write({ type: 'context.append_loop_event', event: { type: 'step.end', uuid, usage } })
  }

  private async words(text: string, going: () => boolean, think?: string): Promise<void> {
    const stepUuid = this.step()
    if (think) this.write({ type: 'context.append_loop_event', event: { type: 'content.part', stepUuid, block: 0, part: { type: 'think', think } } })
    const block = think ? 1 : 0
    const item = { type: 'assistant_message', item_id: `${stepUuid}:${block}` }
    let out = ''
    for (const piece of text.match(/.{1,12}/gs) ?? []) {
      await this.nap()
      if (!going()) break
      this.tell(out ? { type: 'item.delta', item_id: item.item_id, field: 'text', delta: piece } : { type: 'item.started', item: { ...item, text: piece } })
      out += piece
    }
    if (!out) return
    this.write({ type: 'context.append_loop_event', event: { type: 'content.part', stepUuid, block, part: { type: 'text', text: out } } })
    this.shown.push(`● ${out}`)
    this.tell({ type: 'item.ended', item: { ...item, text: out } })
    this.done(stepUuid)
  }

  /** Calls a tool, asks about it when it has to, and gives back whether it ran. */
  private async tool(name: string, args: Record<string, unknown>, display: WireDisplay, output: string, asks: boolean, going: () => boolean, agent = 'main'): Promise<{ yes: boolean; label?: string }> {
    const callId = `call_${this.turn}_${++this.calls}`
    const uuid = this.step()
    let yes = true
    let label: string | undefined
    if (asks) {
      const r = await new Promise<Parameters<FakeAsk['answer']>[0]>((resolve) => {
        const ask: FakeAsk = { id: `approval_${randomUUID()}`, callId, agent, request: { toolName: name, display }, answer: resolve }
        this.asked(ask, { type: 'interaction.request', id: ask.id, toolCallId: callId, kind: 'approval', request: { toolName: name, action: String(display.kind), display } })
      })
      if (!going()) return { yes: false }
      yes = r?.decision === 'approved'
      label = r?.selectedLabel
      this.always ||= r?.scope === 'session'
      if (!yes) output = `Tool "${name}" was not run because the user rejected the approval request.${r?.feedback ? ` Reason: ${r.feedback}` : ''}`
    }
    this.write({ type: 'context.append_loop_event', event: { type: 'tool.call', toolCallId: callId, name, args, display } }, agent)
    this.tell({ type: 'item.updated', item_id: callId, set: { stage: 'executing' } }, agent)
    await this.nap(2)
    if (!going()) return { yes: false }
    this.write({ type: 'context.append_loop_event', event: { type: 'tool.result', toolCallId: callId, result: { output, ...(yes ? {} : { isError: true }) } } }, agent)
    this.done(uuid)
    this.tell({ type: 'item.ended', item: { type: 'tool_call', item_id: callId } }, agent)
    return { yes, ...(label ? { label } : {}) }
  }

  private asked(ask: FakeAsk, line: WireLine): void {
    const { answer } = ask
    this.asks.push(ask)
    ask.answer = (response) => {
      this.asks = this.asks.filter((a) => a !== ask)
      this.write({ type: 'interaction.resolved', id: ask.id, response }, ask.agent)
      answer(response)
    }
    this.write(line, ask.agent)
    this.tell({ type: 'interaction', interaction_id: ask.id, status: 'pending' }, ask.agent)
  }

  private shell(command: string, output: string, asks: boolean, going: () => boolean, agent?: string) {
    return this.tool('Bash', { command, description: 'Check disk usage' }, { kind: 'command', command, description: 'Check disk usage' }, output, asks && this.permission === 'manual' && !this.always, going, agent)
  }

  private async script(text: string, going: () => boolean): Promise<string | undefined> {
    if (text.startsWith('/')) return void (await this.words('The notes are tidy.', going))
    if (text.includes('limit')) return 'You have reached your 5-hour limit.'
    if (text.includes('ask me')) {
      const questions = [
        { question: 'Which disk should I check?', header: 'Disk', multiSelect: false, options: [{ label: 'Root', description: 'the system' }, { label: 'Data', description: 'the rest' }] },
        { question: 'What should I look at?', header: 'Look', multiSelect: true, options: [{ label: 'Space' }, { label: 'Speed' }, { label: 'Health' }] },
      ]
      const callId = `call_${this.turn}_${++this.calls}`
      const r = await new Promise<Parameters<FakeAsk['answer']>[0]>((resolve) => {
        const ask: FakeAsk = { id: `question_${randomUUID()}`, callId, agent: 'main', request: { questions }, answer: resolve }
        this.asked(ask, { type: 'interaction.request', id: ask.id, toolCallId: callId, kind: 'question', request: { questions } })
      })
      if (!going()) return
      this.write({ type: 'context.append_loop_event', event: { type: 'tool.result', toolCallId: callId, result: { output: r?.answers ? JSON.stringify({ answers: r.answers }) : 'User dismissed the question without answering.' } } })
      return void (await this.words(r?.answers ? `You picked ${Object.values(r.answers).join(' and ')}.` : 'Okay, I’ll pick for you.', going))
    }
    if (text.includes('edit')) {
      const { yes } = await this.tool('Edit', { path: 'notes.md', old_string: 'replicas: 2', new_string: 'replicas: 3' }, { kind: 'diff', path: 'notes.md', before: 'replicas: 2', after: 'replicas: 3' }, 'Edited notes.md', this.permission === 'manual' && !this.always, going)
      return going() ? void (await this.words(yes ? 'Done: there are three replicas now.' : 'Okay, I left the file as it was.', going)) : undefined
    }
    if (this.planning || text.includes('plan')) {
      const plan = '# Free up the root disk\n\n1. Find the largest folders\n2. Clear the package cache\n3. Check again'
      const options = [{ label: 'Clear the cache only', description: 'safe, and frees about 12 GB' }, { label: 'Clear the cache and old logs', description: 'frees about 30 GB' }]
      const { yes, label } = await this.tool('ExitPlanMode', {}, { kind: 'plan_review', plan, path: 'plans/disk.md', ...(text.includes('two ways') ? { options } : {}) }, 'Exited plan mode.', true, going)
      if (!going()) return
      if (yes) this.set({ plan_mode: false })
      return void (await this.words(yes ? `I go ahead${label && label !== 'Approve' ? ` with “${label}”` : ''}.` : 'I’ll work on the plan some more.', going))
    }
    if (text.includes('helper')) {
      const [agent, call] = [`agent-${this.turn}`, `call_${this.turn}_${++this.calls}`]
      const task = `agent-task-${this.turn}`
      const prompt = 'Look at the data disk'
      this.write({ type: 'context.append_loop_event', event: { type: 'tool.call', toolCallId: call, name: 'Agent', args: { description: 'Disk reader', prompt, subagent_type: 'explore' } } })
      this.write({ type: 'subagent.spawned', subagentId: agent, subagentName: 'explore', parentToolCallId: call, description: 'Disk reader', model: this.model, taskId: task })
      this.write({ type: 'turn.prompt', input: [{ type: 'text', text: prompt }], origin: { kind: 'system_trigger', name: 'subagent' }, turnId: 0 }, agent)
      await this.shell('df -h /srv', '/dev/sdb1  4.0T  1.1T  2.9T  28% /srv', true, going, agent)
      if (!going()) return
      this.write({ type: 'context.append_loop_event', event: { type: 'content.part', stepUuid: randomUUID(), block: 0, part: { type: 'text', text: 'The data disk is 28% full.' } } }, agent)
      this.write({ type: 'turn.ended', turnId: 0, reason: 'completed' }, agent)
      this.write({ type: 'subagent.completed', subagentId: agent })
      this.write({ type: 'context.append_loop_event', event: { type: 'tool.result', toolCallId: call, result: { output: '[summary]\nThe data disk is 28% full.' } } })
      return void (await this.words('The helper says: the data disk has room.', going))
    }
    if (text.includes('later')) {
      const [taskId, call, command] = [`bash-${this.turn}`, `call_${this.turn}_${++this.calls}`, 'rsync -a /srv/photos /srv/backup']
      const uuid = this.step()
      this.write({ type: 'context.append_loop_event', event: { type: 'tool.call', toolCallId: call, name: 'Bash', args: { command, description: 'Copy the photos' } } })
      const moved = await new Promise<boolean>((resolve) => {
        this.tasks.set(taskId, { command: 'Copy the photos', call, detached: false, stop: () => undefined })
        this.tell({ type: 'task', task_id: taskId, kind: 'process', status: 'running', detached: false, parent_tool_call_id: call })
        void (async () => {
          for (let i = 0; i < 400 && going() && this.tasks.has(taskId); i++) {
            if (this.tasks.get(taskId)?.detached) return resolve(true)
            await this.nap()
          }
          resolve(false)
        })()
      })
      if (!going()) return
      if (!moved) this.tasks.delete(taskId)
      this.write({ type: 'context.append_loop_event', event: { type: 'tool.result', toolCallId: call, result: { output: moved ? 'The user moved this task to the background.' : 'sent 12 files' } } })
      this.done(uuid)
      return void (await this.words(moved ? 'The copy goes on in the background.' : 'The photos are copied.', going))
    }
    if (text.includes('long')) return void (await this.words(Array.from({ length: text.includes('very long') ? 400 : 60 }, (_, i) => `word${i}`).join(' '), going))
    await this.shell('df -h /', 'Filesystem  Size  Used Avail Use% Mounted on\n/dev/nvme0n1p2  916G  385G  485G  42% /', true, going)
    if (going()) await this.words('The root filesystem is **42% full**: 385 GB of 916 GB used.', going, 'Checking the disk with df is the quickest way.')
  }

  /** What the server says about what it waits for. */
  interactions(): KapInteraction[] {
    return this.asks.map((a) => ({
      interaction_id: a.id,
      agent_id: a.agent,
      ...('questions' in a.request
        ? { kind: 'question' as const, request: { questions: a.request.questions.map((q, i) => ({ id: `q_${i}`, question: q.question, multi_select: q.multiSelect, options: q.options.map((o, n) => ({ id: `opt_${i}_${n}`, label: o.label })) })) } }
        : { kind: 'approval' as const, request: { tool_name: a.request.toolName, action: '' } }),
    }))
  }
}
