import { randomUUID } from 'node:crypto'
import type { FakeConversation, FakeRecords } from './fake-records.ts'

export const FAKE_MODELS = [
  { modelId: 'grok-5', name: 'Grok 5', _meta: { totalContextTokens: 256_000, supportsReasoningEffort: true, reasoningEffort: 'high', reasoningEfforts: ['low', 'medium', 'high', 'xhigh'] } },
  { modelId: 'grok-5-fast', name: 'Grok 5 Fast', _meta: { totalContextTokens: 256_000, supportsReasoningEffort: true, reasoningEffort: 'medium', reasoningEfforts: ['low', 'medium', 'high'] } },
  { modelId: 'composer-3', name: 'Composer 3', _meta: { totalContextTokens: 200_000 } },
  { modelId: 'claude-opus-5-6', name: 'Claude Opus 5.6', _meta: { totalContextTokens: 200_000 } },
  { modelId: 'gpt-6.3-astra', name: 'GPT-6.3 Astra', _meta: { totalContextTokens: 200_000 } },
]

/** A call by its two names: what Grok says, and what it writes down. */
export interface FakeCall {
  id: string
  said: { name: string; args: Record<string, unknown> }
  kept: { name: string; args: Record<string, unknown> }
  /** what "don't ask again" would be about */
  about: 'command' | 'edit' | 'tool' | 'helper'
}

export interface FakeQuestion {
  question: string
  options: string[]
  several: boolean
}

export type Allowed = 'yes' | 'always' | 'no'

/** Where it is open: in a program that SparkMan started, or in a window. */
export interface FakeFront {
  permit: (call: FakeCall, by?: string) => Promise<Allowed>
  /** what was picked or written for each; null: nobody wants to */
  answer: (id: string, questions: FakeQuestion[]) => Promise<string[][] | null>
  /** in a window it is asked about once the turn is over */
  plan: ((id: string, text: string) => Promise<true | string>) | null
  said: (kind: 'text' | 'thinking', piece: string) => void
  call: (call: FakeCall, status: 'in_progress' | 'completed' | 'failed', output?: string) => void
  /** something in the background */
  task: (e: { began?: boolean; call: FakeCall; child?: string }) => void
  retry: (reason: string) => void
}

class Stopped extends Error {}

const QUESTIONS: FakeQuestion[] = [
  { question: 'Which disk should I check?', options: ['Root', 'Data'], several: false },
  { question: 'What should I look at?', options: ['Space', 'Speed', 'Health'], several: true },
]
export const PLAN = '# Check the disk\n\n1. Look at `df -h /`\n2. Say how full it is'

/**
 * What a Grok says that nobody has to sign in to. A default turn thinks, runs `df -h /`, which it asks about, and says how
 * full the disk is. Words script other paths: "ask me" two questions · "edit" a change to a file · "plan" one to go ahead
 * with · "helper" a subagent · "later" a command in the background · "sparks" one of SparkMan's lookups · "long" an answer
 * that takes a while · "wait" a command that does · "limit" an error.
 */
export class FakeTalk {
  readonly c: FakeConversation
  agent = 'default'
  auto = false
  never = false
  busy = false
  /** its last plan, which nobody said yes to yet */
  plan: { id: string; text: string } | null = null
  /** a command that goes on in the background from here */
  behind = false
  readonly tasks = new Map<string, FakeCall>()
  private readonly records: FakeRecords
  private readonly front: FakeFront
  private readonly delay: number
  private readonly allowed = new Set<string>()
  private readonly steered: string[] = []
  private run_ = 0

  constructor(c: FakeConversation, records: FakeRecords, front: FakeFront, delay: number) {
    this.c = c
    this.records = records
    this.front = front
    this.delay = delay
  }

  steer(text: string): void {
    this.steered.push(text)
  }

  cancel(): void {
    this.run_++
  }

  private async nap(n = 1): Promise<void> {
    const mine = this.run_
    await new Promise<void>((r) => (this.delay > 0 ? setTimeout(r, this.delay * n) : setImmediate(r)))
    if (mine !== this.run_) throw new Stopped()
  }

  private async held<T>(p: Promise<T>): Promise<T> {
    const mine = this.run_
    const v = await p
    if (mine !== this.run_) throw new Stopped()
    return v
  }

  private async say(text: string, kind: 'text' | 'thinking' = 'text'): Promise<void> {
    let so = ''
    try {
      for (const piece of text.match(/.{1,12}/gs) ?? []) {
        await this.nap()
        so += piece
        this.front.said(kind, piece)
      }
    } finally {
      if (so) this.c.step({ kind, text: so })
    }
  }

  private call(said: FakeCall['said'], kept: FakeCall['kept'], about: FakeCall['about']): FakeCall {
    return { id: `call_${randomUUID().slice(0, 8)}`, said, kept, about }
  }

  private done(call: FakeCall, output: string, failed = false, kept = output): void {
    this.c.step({ kind: 'call', id: call.id, name: call.kept.name, args: call.kept.args, result: kept, failed })
    this.front.call(call, failed ? 'failed' : 'completed', output)
  }

  /** Asks about it when it has to; a no is the end of the turn. */
  private async may(call: FakeCall, asks = true): Promise<void> {
    this.c.calls({ id: call.id, ...call.kept })
    this.front.call(call, 'in_progress')
    const what = call.about === 'edit' ? 'edit' : call.about === 'command' ? String(call.said.args.command) : call.said.name
    if (!asks || this.never || this.auto || this.allowed.has(what)) return this.nap()
    const ok = await this.held(this.front.permit(call))
    if (ok === 'always') this.allowed.add(what)
    if (ok !== 'no') return this.nap()
    this.done(call, 'The user rejected this.', true, 'Rejected: User rejected this command')
    throw new Stopped('no')
  }

  private shell(command: string, description = 'Check the disk'): FakeCall {
    return this.call({ name: 'run_terminal_command', args: { command, description } }, { name: 'Shell', args: { command, description } }, 'command')
  }

  private background(call: FakeCall, n: number, then: string): void {
    this.tasks.set(call.id, call)
    this.front.task({ began: true, call })
    void (async () => {
      for (let i = 0; i < n && this.tasks.has(call.id); i++) await new Promise((r) => setTimeout(r, this.delay || 1))
      while (this.busy) await new Promise((r) => setTimeout(r, 1))
      if (!this.tasks.delete(call.id)) return
      this.front.task({ call })
      await this.run('', { own: true, tasks: [{ call: call.id, description: String(call.kept.args.description) }] }, () => this.say(then))
    })()
  }

  private async script(text: string): Promise<void> {
    const lower = text.toLowerCase()
    if (lower.includes('limit')) {
      this.front.retry('You have reached your usage limit')
      await this.nap(8)
      throw new Error('You have reached your usage limit')
    }
    if (lower.includes('sparks')) {
      const args = { server: 'sparkman-fleet', toolName: 'sparks', arguments: {} }
      const call = this.call({ name: 'use_tool', args: { tool_name: 'sparkman-fleet__sparks', tool_input: {} } }, { name: 'CallMcpTool', args }, 'tool')
      await this.may(call)
      this.done(call, '4 Sparks, 4 online.\nspark-1: online; GPU 96%, 78 °C, 61 W; memory 118 of 128 GB; serves Qwen3 (serving)')
      return this.say('All 4 Sparks are online.')
    }
    if (lower.includes('ask me')) {
      const call = this.call(
        { name: 'ask_user_question', args: { questions: QUESTIONS.map((q) => ({ question: q.question, multiSelect: q.several, options: q.options.map((label) => ({ label })) })) } },
        { name: 'AskQuestion', args: { questions: QUESTIONS.map((q, i) => ({ id: `q${i}`, prompt: q.question, allow_multiple: q.several, options: q.options.map((label) => ({ id: label, label })) })) } },
        'tool',
      )
      this.c.calls({ id: call.id, ...call.kept })
      this.front.call(call, 'in_progress')
      const answers = await this.held(this.front.answer(call.id, QUESTIONS))
      this.done(call, answers ? `User has answered your questions: ${JSON.stringify(answers)}` : 'The user skipped these.')
      return this.say(answers ? `You picked ${answers.map((a) => a.join(' and ')).join(', then ')}.` : 'Okay, I’ll pick for you.')
    }
    if (this.agent === 'plan' || lower.includes('plan')) return this.planned()
    if (lower.includes('edit')) {
      const file = `${this.c.cwd}/notes.md`
      const args = { old_string: 'replicas: 2', new_string: 'replicas: 3' }
      const call = this.call({ name: 'search_replace', args: { file_path: file, ...args } }, { name: 'StrReplace', args: { path: file, ...args } }, 'edit')
      await this.may(call)
      this.done(call, 'The file has been updated.')
      return this.say('Done: there are three replicas now.')
    }
    if (lower.includes('helper')) {
      const args = { description: 'Read the disk', prompt: 'Look at the data disk.', subagent_type: 'explore' }
      const call = this.call({ name: 'spawn_subagent', args }, { name: 'Task', args }, 'helper')
      await this.may(call)
      const child = this.records.create(this.c.cwd, args.description)
      child.begin({ id: `subagent-task-${call.id}`, text: args.prompt })
      this.tasks.set(call.id, call)
      this.front.task({ began: true, call, child: child.id })
      await this.nap(lower.includes('slow') ? 400 : 6)
      child.step({ kind: 'text', text: 'The data disk has room.' })
      child.end()
      this.tasks.delete(call.id)
      this.front.task({ call, child: child.id })
      this.done(call, 'The data disk has room.\n\n<subagent_meta>id=1</subagent_meta>', false, 'This is the output of the subagent:\n\nresponse:\n<response>\nThe data disk has room.\n</response>\n\nAgent ID: 1')
      return this.say('The helper says: the data disk has room.')
    }
    if (lower.includes('later')) {
      const call = this.shell('sleep 600 && df -h /', 'Look again')
      await this.may(call)
      this.background(call, 60, 'I looked again: nothing has changed.')
      this.done(call, 'Background task 41 started', false, 'Command is running in the background.')
      return this.say('I’ll look again later.')
    }
    if (lower.includes('wait')) {
      const call = this.shell('sleep 60', 'Wait')
      await this.may(call, false)
      this.behind = false
      for (let i = 0; i < 150 && !this.behind; i++) await this.nap()
      if (this.behind) this.background(call, 60, 'The wait is over.')
      this.done(call, this.behind ? 'User moved command "sleep 60" to background. Process is still running.' : '')
      return this.say(this.behind ? 'It goes on without me.' : 'That took a minute.')
    }
    if (lower.includes('long')) return this.say(Array.from({ length: 60 }, (_, i) => `word${i}`).join(' '))
    await this.say('Checking the disk with df is the quickest way.', 'thinking')
    const call = this.shell('df -h /')
    if (this.agent === 'ask') return this.say('I would look with `df -h /`.')
    await this.may(call)
    const output = 'Filesystem      Size  Used Avail Use% Mounted on\n/dev/nvme0n1p2  916G  385G  485G  42% /\n'
    this.done(call, output, false, `exit: 0\n${output}`)
    return this.say('The root filesystem is **42% full**: 385 GB of 916 GB used.')
  }

  private async planned(): Promise<void> {
    const args = { name: 'Check the disk', plan: PLAN, todos: [] }
    const call = this.call({ name: 'exit_plan_mode', args: {} }, { name: 'CreatePlan', args }, 'tool')
    this.c.calls({ id: call.id, ...call.kept })
    if (!this.front.plan) {
      this.plan = { id: call.id, text: PLAN }
      return this.done(call, '', false, 'Plan file created.')
    }
    this.front.call(call, 'in_progress')
    const ok = await this.held(this.front.plan(call.id, PLAN))
    this.done(call, PLAN, ok !== true)
    if (ok !== true) {
      await this.say(`Changed: ${ok}`)
      return this.planned()
    }
    this.agent = 'default'
    return this.say('Here we go: the disk is 42% full.')
  }

  /** How it ended: null for well, or why it didn't. */
  async run(text: string, more: { id?: string; own?: boolean; tasks?: { call: string; description: string }[]; images?: number } = {}, what: () => Promise<void> = () => this.script(text)): Promise<{ id: string; stopped: boolean; error: string | null }> {
    const turn = this.c.begin({ text, ...more })
    this.busy = true
    let [stopped, error]: [boolean, string | null] = [false, null]
    try {
      await what()
      for (let next = this.steered.shift(); next !== undefined; next = this.steered.shift()) {
        const said = next
        await this.nap()
        this.c.turns.at(-1)!.over = { at: Date.now(), cancelled: false }
        this.c.begin({ text: `The user sent a message while you were working:\n<user_query>\n${said}\n</user_query>\nAddress it first.`, request: turn.request })
        await this.say(`I’ll mind that: ${said}`)
      }
    } catch (err) {
      if (err instanceof Stopped) stopped = true
      else error = err instanceof Error ? err.message : String(err)
    }
    this.busy = false
    this.c.used = (this.c.used || 12_000) + 1240
    // one that failed has no end
    if (error) {
      this.c.open = []
      this.c.save()
    } else this.c.end(stopped)
    return { id: turn.id, stopped, error }
  }

  /** Those that it hadn't read when it was stopped. */
  left(): string | undefined {
    return this.steered.splice(0).join('\n') || undefined
  }

  async compact(): Promise<void> {
    this.busy = true
    await this.nap(4).catch(() => undefined)
    this.c.used = 4000
    this.c.summarized()
    this.busy = false
  }
}
