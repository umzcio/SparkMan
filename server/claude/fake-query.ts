import type { PermissionResult, PermissionUpdate, SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import type { ClaudeMode } from '../../src/host-sessions/protocol.ts'
import { writeFakeFiles } from './fake-files.ts'
import type { FakeTerminals } from './fake-terminals.ts'
import type { AgentQuery, QueryFn } from './types.ts'

type Q = AgentQuery
type Init = Awaited<ReturnType<Q['initializationResult']>>
type Commands = Awaited<ReturnType<Q['supportedCommands']>>
type Mcp = Awaited<ReturnType<Q['mcpServerStatus']>>
type Context = Awaited<ReturnType<Q['getContextUsage']>>
type Usage = Awaited<ReturnType<Q['usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET']>>

const COMMANDS = [
  { name: 'compact', description: 'Clear conversation history but keep a summary in context', argumentHint: '<optional instructions>', builtin: true },
  { name: 'cost', description: 'Show the total cost and duration of the current session', argumentHint: '', builtin: true },
  { name: 'context', description: 'Visualize current context usage', argumentHint: '', builtin: true },
  { name: 'review', description: 'Review a pull request', argumentHint: '<pr>', builtin: true },
  { name: 'exit', description: 'Exit the REPL', argumentHint: '', builtin: true },
  { name: 'deploy-check', description: 'Check a Spark node is ready to deploy (skill)', argumentHint: '<node>' },
] as unknown as Commands

const INIT = {
  commands: COMMANDS,
  agents: [
    { name: 'general-purpose', description: 'General-purpose agent for multi-step tasks' },
    { name: 'Explore', description: 'Read-only search agent', model: 'haiku' },
  ],
  output_style: 'default',
  available_output_styles: ['default', 'Explanatory'],
  models: [
    { value: 'default', displayName: 'Default (recommended)', description: 'Opus 5.5 · For complex work and everyday tasks', resolvedModel: 'claude-opus-5-5', supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'] },
    { value: 'opus', displayName: 'Opus 5.5', description: 'For complex work and everyday tasks', resolvedModel: 'claude-opus-5-5', supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'] },
    { value: 'sonnet', displayName: 'Sonnet 5.5', description: 'Most efficient for simpler tasks', resolvedModel: 'claude-sonnet-5-5', supportedEffortLevels: ['low', 'medium', 'high'] },
    { value: 'haiku', displayName: 'Haiku 4.5', description: 'Fastest for quick answers', resolvedModel: 'claude-haiku-4-5' },
    { value: 'claude-opus-4-8', displayName: 'Opus 4.8', description: 'For complex work and everyday tasks', resolvedModel: 'claude-opus-4-8', supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'] },
  ],
  account: { email: 'ops@example.com', subscriptionType: 'max', apiProvider: 'firstParty' },
} as unknown as Init

const inHours = (n: number) => new Date(Math.ceil(Date.now() / 3_600_000 + n) * 3_600_000).toISOString()

/** The simulated login: its config folder says which of the fake profiles it is. */
const accountFor = (configDir = '') => (configDir.endsWith('claude-work') ? { email: 'ops@example.com', organization: 'Example Labs', subscriptionType: 'enterprise', apiProvider: 'firstParty' } : INIT.account)

/**
 * Scripted stand-in for the Agent SDK's query(): deterministic SDK-shaped messages so tests and
 * the e2e suite never spend money. A default turn streams a sentence, calls Bash (asking permission
 * when the mode would) and reports a result with cost. Keywords in the prompt script other paths:
 * "/cmd" local command output · "ask me" AskUserQuestion · plan mode ExitPlanMode · "todo" TodoWrite ·
 * "edit" an Edit diff · "task" a background subagent task · "subagents" two at once, one of which asks ·
 * "think" a thinking block · "build" a long command that can go on in the background · "sign in" an MCP server's form ·
 * "/compact" a summary that takes a moment.
 */
export function createFakeQuery(opts: { delayMs?: number; agents?: Pick<FakeTerminals, 'subagent'>; /** a folder for files it can talk about */ files?: string } = {}): QueryFn {
  const delay = opts.delayMs ?? 0
  const sleep = (n = 1) => (delay > 0 ? new Promise((r) => setTimeout(r, delay * n)) : Promise.resolve())

  return ({ prompt, options }) => {
    let mode = (options.permissionMode ?? 'default') as ClaudeMode
    let model = options.model ?? 'claude-opus-5-5'
    let showThinking = options.thinking?.type !== 'adaptive' || options.thinking.display !== 'omitted'
    let interrupted = false
    let turn = 0
    let cost = 0
    const stopped = new Set<string>()
    const backgrounded = new Set<string>()
    const running = new Set<string>()
    /** told to be allowed for good */
    const allowed = new Set<string>()
    const mcp: Mcp = [
      { name: 'github', status: 'connected', scope: 'user', serverInfo: { name: 'github', version: '1.4.0' }, tools: [{ name: 'create_issue', description: 'Create an issue' }, { name: 'get_file', description: 'Read a file', annotations: { readOnly: true } }] },
      { name: 'linear', status: 'needs-auth', scope: 'project', tools: [] },
    ] as unknown as Mcp
    for (const name of Object.keys(options.mcpServers ?? {})) mcp.push({ name, status: 'connected', tools: [] } as unknown as Mcp[number])
    const sessionId = options.sessionId ?? options.resume ?? 'fake-session'
    const msg = (m: Record<string, unknown>) =>
      ({ session_id: sessionId, uuid: `${sessionId}-${Math.random().toString(36).slice(2)}`, parent_tool_use_id: null, ...m }) as unknown as SDKMessage
    const ask = async (tool: string, input: Record<string, unknown>, toolUseId: string, agentID?: string, suggestions?: PermissionUpdate[]): Promise<PermissionResult> => {
      const d = (await options.canUseTool!(tool, input, { signal: new AbortController().signal, toolUseID: toolUseId, requestId: `req_${toolUseId}`, ...(agentID ? { agentID } : {}), ...(suggestions ? { suggestions } : {}) })) ?? { behavior: 'deny', message: 'No decision' }
      if (d.behavior === 'allow') for (const u of d.updatedPermissions ?? []) if (u.type === 'setMode') mode = u.mode as ClaudeMode
      return d
    }
    const denial = (d: PermissionResult) => (d.behavior === 'deny' ? d.message : 'Denied')

    async function* say(id: string, text: string): AsyncGenerator<SDKMessage> {
      yield msg({ type: 'stream_event', event: { type: 'message_start', message: { id } } })
      yield msg({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } } })
      yield msg({ type: 'assistant', message: { id, role: 'assistant', content: [{ type: 'text', text }] } })
    }
    const toolUse = (id: string, toolUseId: string, name: string, input: Record<string, unknown>, text?: string) =>
      msg({ type: 'assistant', message: { id, role: 'assistant', content: [...(text ? [{ type: 'text', text }] : []), { type: 'tool_use', id: toolUseId, name, input }] } })
    const toolResult = (toolUseId: string, content: string, isError = false) =>
      msg({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseId, is_error: isError, content }] } })
    const result = (subtype = 'success', extra: Record<string, unknown> = {}) =>
      msg({ type: 'result', subtype, is_error: subtype !== 'success', total_cost_usd: Number(cost.toFixed(4)), duration_ms: 1234, num_turns: 2, stop_reason: 'end_turn', ...extra })

    async function* askQuestion(t: number): AsyncGenerator<SDKMessage> {
      const toolUseId = `toolu_ask_${t}`
      const input = { questions: [{ question: 'Which disk should I check?', header: 'Disk', multiSelect: false, options: [{ label: 'Root', description: 'The / filesystem' }, { label: 'Data', description: 'The /data volume' }] }] }
      yield toolUse(`msg_${t}a`, toolUseId, 'AskUserQuestion', input)
      const d = await ask('AskUserQuestion', input, toolUseId)
      const answers = d.behavior === 'allow' ? ((d.updatedInput as { answers?: Record<string, string> }).answers ?? {}) : {}
      const picked = Object.values(answers)[0]
      yield toolResult(toolUseId, picked ? `User answered: ${picked}` : 'User declined to answer', !picked)
      yield* say(`msg_${t}b`, picked ? `You picked ${picked}.` : "Okay — I'll pick for you.")
    }

    async function* planTurn(t: number): AsyncGenerator<SDKMessage> {
      const toolUseId = `toolu_plan_${t}`
      const input = { plan: '## Plan\n\n1. Check disk usage with `df -h`\n2. Report anything over 80%' }
      yield* say(`msg_${t}a`, "Here's my plan.")
      yield toolUse(`msg_${t}b`, toolUseId, 'ExitPlanMode', input)
      const d = await ask('ExitPlanMode', input, toolUseId)
      yield toolResult(toolUseId, d.behavior === 'allow' ? 'User approved the plan' : denial(d), d.behavior !== 'allow')
      yield* say(`msg_${t}c`, d.behavior === 'allow' ? 'Plan approved — starting now.' : "Okay — I'll keep planning.")
    }

    async function* todoTurn(t: number): AsyncGenerator<SDKMessage> {
      const toolUseId = `toolu_todo_${t}`
      const input = { todos: [
        { content: 'Check disk usage', activeForm: 'Checking disk usage', status: 'completed' },
        { content: 'Rotate old logs', activeForm: 'Rotating old logs', status: 'in_progress' },
        { content: 'Report findings', activeForm: 'Reporting findings', status: 'pending' },
      ] }
      yield toolUse(`msg_${t}a`, toolUseId, 'TodoWrite', input)
      yield toolResult(toolUseId, 'Todos have been modified successfully')
      yield* say(`msg_${t}b`, 'Tracking three steps.')
    }

    async function* editTurn(t: number): AsyncGenerator<SDKMessage> {
      const toolUseId = `toolu_edit_${t}`
      const input = { file_path: '/srv/sparkman/notes.md', old_string: 'replicas: 2\nport: 8000', new_string: 'replicas: 3\nport: 8000' }
      yield toolUse(`msg_${t}a`, toolUseId, 'Edit', input, "I'll bump the replica count.")
      const auto = mode === 'acceptEdits' || mode === 'bypassPermissions'
      const d: PermissionResult = auto ? { behavior: 'allow', updatedInput: input } : mode === 'plan' || mode === 'dontAsk' ? { behavior: 'deny', message: 'Not allowed in this mode' } : await ask('Edit', input, toolUseId, undefined, [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }])
      yield toolResult(toolUseId, d.behavior === 'allow' ? 'The file has been updated.' : denial(d), d.behavior !== 'allow')
      yield* say(`msg_${t}b`, d.behavior === 'allow' ? 'Replicas are now 3.' : "Okay — I won't edit it.")
    }

    /** what SparkMan's own tools look like */
    async function* fleetTurn(t: number): AsyncGenerator<SDKMessage> {
      yield toolUse(`msg_${t}a`, `toolu_fleet_${t}a`, 'mcp__sparkman__sparks', {})
      yield toolResult(`toolu_fleet_${t}a`, '4 Sparks, 4 online.\nspark-1: online; GPU 96%, 78 °C, 61 W; memory 118 of 128 GB; serves Qwen3 (serving)')
      yield toolUse(`msg_${t}b`, `toolu_fleet_${t}b`, 'mcp__sparkman__logs', { query: 'level:error host:spark-1' })
      yield toolResult(`toolu_fleet_${t}b`, 'No line matches in the last 1h.')
      yield* say(`msg_${t}c`, 'spark-1 is the warmest at 78 °C, and its logs show no errors.')
    }

    /** an answer worth copying: a table, a prompt for somebody else, a command and its output */
    async function* tableTurn(t: number): AsyncGenerator<SDKMessage> {
      const box = (language: string, ...lines: string[]) => ['```' + language, ...lines, '```'].join('\n')
      const parts = [
        'Two Sparks are **almost full**:',
        '| Spark | Disk | Free |\n|---|---|---:|\n| `spark-1` | **89%** | 0.4 TB |\n| spark-2 | 86% | 0.5 TB |',
        'Give this to whoever looks after them:',
        box('', 'Free some space on spark-1 and spark-2.', '', '1. List the largest folders first, and say what each of them is for before anything is moved, renamed or deleted, because some belong to runs that are still going on.', '2. Ask before you delete anything.'),
        'This lists them:',
        box('bash', 'du -xh --max-depth=2 ~/models 2>/dev/null | sort -rh | head -20 | awk \'{ printf "%-8s %s\\n", $1, $2 }\' | tee ~/largest-folders-on-this-spark.txt'),
        box('', 'SIZE     FOLDER', '1.1T     ~/models/llm', '412G     ~/models/checkpoints'),
      ]
      yield* say(`msg_${t}`, parts.join('\n\n'))
    }

    /** a report with everything that belongs to it, as files */
    async function* reportTurn(t: number, folder: string): AsyncGenerator<SDKMessage> {
      writeFakeFiles(folder)
      yield toolUse(`msg_${t}a`, `toolu_report_${t}a`, 'Read', { file_path: `${folder}/measure.py` })
      yield toolResult(`toolu_report_${t}a`, 'import time')
      yield toolUse(`msg_${t}b`, `toolu_report_${t}b`, 'Bash', { command: `cd ${folder} && python3 measure.py`, description: 'Measure both disks' })
      yield toolResult(`toolu_report_${t}b`, '6.9 GB/s\n6.4 GB/s')
      yield* say(
        `msg_${t}c`,
        [
          'The report is done: `report.md`. It is also there as a page, `report.html`, and as `report.pdf`.',
          `- The numbers come from \`measure.py:7\`, and [the chart](chart.png) shows them.\n- Everything it printed is in ${folder}/run.log.\n- The raw data is in \`runs.bin\`.`,
          'The settings stay in `.env`. I didn’t write a `summary.md`, and `pnpm build` wasn’t needed.',
        ].join('\n\n'),
      )
    }

    /** a command in the sandbox that wants a website */
    async function* websiteTurn(t: number): AsyncGenerator<SDKMessage> {
      const toolUseId = `toolu_site_${t}`
      yield toolUse(`msg_${t}a`, toolUseId, 'Bash', { command: 'curl -sI https://example.com | head -1' })
      const d = await ask('SandboxNetworkAccess', { host: 'example.com' }, `net_${t}`, undefined, [{ type: 'addRules', behavior: 'allow', destination: 'localSettings', rules: [{ toolName: 'WebFetch', ruleContent: 'domain:example.com' }] }])
      yield toolResult(toolUseId, d.behavior === 'allow' ? 'HTTP/2 200' : 'curl: (7) CONNECT tunnel failed, response 403')
      yield* say(`msg_${t}b`, d.behavior === 'allow' ? 'The site answers.' : 'The sandbox kept the command from that site.')
    }

    async function* taskTurn(t: number): AsyncGenerator<SDKMessage> {
      const toolUseId = `toolu_task_${t}`
      const taskId = `task_${t}`
      yield toolUse(`msg_${t}a`, toolUseId, 'Agent', { description: 'Survey GPU memory', subagent_type: 'Explore', prompt: 'Survey GPU memory on every node' })
      yield msg({ type: 'system', subtype: 'task_started', task_id: taskId, tool_use_id: toolUseId, description: 'Survey GPU memory', subagent_type: 'Explore' })
      for (let i = 0; i < 3 && !stopped.has(taskId); i++) {
        await sleep(3)
        yield msg({ type: 'system', subtype: 'task_progress', task_id: taskId, tool_use_id: toolUseId, description: 'Survey GPU memory', subagent_type: 'Explore', last_tool_name: 'Bash', summary: `Checked ${i + 1} of 3 nodes`, usage: { total_tokens: 100, tool_uses: i + 1, duration_ms: 10 } })
      }
      const status = stopped.has(taskId) ? 'stopped' : 'completed'
      yield msg({ type: 'system', subtype: 'task_notification', task_id: taskId, tool_use_id: toolUseId, status, output_file: '', summary: status === 'stopped' ? 'Stopped by the operator' : 'All nodes under 70% GPU memory' })
      yield toolResult(toolUseId, status === 'stopped' ? 'Task stopped' : 'All nodes under 70% GPU memory')
      yield* say(`msg_${t}b`, status === 'stopped' ? 'The survey was stopped.' : 'Every node is under 70% GPU memory.')
    }

    async function* subagentsTurn(t: number): AsyncGenerator<SDKMessage> {
      const cwd = options.cwd ?? '/'
      const logs = { id: `logs${t}`, name: 'Find the big logs', toolUseId: `toolu_logs_${t}`, prompt: 'Find log files over 1 GB that can be rotated. Don’t delete anything.' }
      const images = { id: `images${t}`, name: 'Check the old images', toolUseId: `toolu_images_${t}`, prompt: 'List container images nobody uses any more.' }
      yield* say(`msg_${t}a`, 'I’ll look at the logs and the images at the same time.')
      for (const a of [logs, images]) {
        opts.agents?.subagent(sessionId, cwd, { ...a, text: a === logs ? 'I’ll list the largest files first.' : 'Listing the images.' })
        yield toolUse(`msg_${t}b`, a.toolUseId, 'Agent', { description: a.name, subagent_type: 'general-purpose', prompt: a.prompt })
        yield msg({ type: 'system', subtype: 'task_started', task_id: a.id, tool_use_id: a.toolUseId, description: a.name, subagent_type: 'general-purpose' })
      }
      yield msg({ type: 'system', subtype: 'task_progress', task_id: images.id, tool_use_id: images.toolUseId, description: 'Running docker images', subagent_type: 'general-purpose', last_tool_name: 'Bash', usage: { total_tokens: 100, tool_uses: 1, duration_ms: 10 } })
      const end = function* (a: typeof logs, status: string, text: string) {
        opts.agents?.subagent(sessionId, cwd, { ...a, text, done: true })
        yield msg({ type: 'system', subtype: 'task_notification', task_id: a.id, tool_use_id: a.toolUseId, status, output_file: '', summary: text })
        yield toolResult(a.toolUseId, text)
      }
      const d = await ask('Bash', { command: 'du -ah /var/log | sort -h | tail -20', description: 'List the largest log files' }, `toolu_du_${t}`, logs.id)
      yield* end(logs, 'completed', d.behavior === 'allow' ? 'Three logs are over 1 GB.' : 'I wasn’t allowed to list the files.')
      for (let i = 0; i < 40 && !stopped.has(images.id) && !interrupted; i++) await sleep(1)
      yield* end(images, stopped.has(images.id) ? 'stopped' : 'completed', stopped.has(images.id) ? 'Stopped by the operator' : 'Two images are unused.')
      yield* say(`msg_${t}c`, 'That is all I found.')
    }

    async function* bashTurn(t: number): AsyncGenerator<SDKMessage> {
      const messageId = `msg_fake_${t}a`
      const toolUseId = `toolu_fake_${t}`
      const command = { command: 'df -h /', description: 'Check root filesystem usage' }
      yield msg({ type: 'stream_event', event: { type: 'message_start', message: { id: messageId } } })
      for (const piece of ["I'll ", 'check that ', 'for you.']) {
        await sleep()
        yield msg({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: piece } } })
      }
      yield toolUse(messageId, toolUseId, 'Bash', command, "I'll check that for you.")

      let decision: PermissionResult
      // acceptEdits still asks for Bash, like Claude Code
      if (mode === 'bypassPermissions') decision = { behavior: 'allow', updatedInput: command }
      else if (mode === 'dontAsk') decision = { behavior: 'deny', message: 'Not pre-approved (dontAsk mode).' }
      else if (allowed.has(command.command)) decision = { behavior: 'allow', updatedInput: command }
      else decision = (await options.canUseTool!('Bash', command, { signal: new AbortController().signal, toolUseID: toolUseId, requestId: `req_fake_${t}`, decisionReason: `Bash: ${command.command}`, suggestions: [{ type: 'addRules', behavior: 'allow', destination: 'localSettings', rules: [{ toolName: 'Bash', ruleContent: command.command }] }] })) ?? { behavior: 'deny', message: 'No decision' }
      if (interrupted) return
      const may = decision.behavior === 'allow'
      if (decision.behavior === 'allow' && decision.updatedPermissions?.some((u) => u.type === 'addRules')) allowed.add(command.command)
      if (may) yield msg({ type: 'tool_progress', tool_use_id: toolUseId, tool_name: 'Bash', elapsed_time_seconds: 1 })
      await sleep()
      yield toolResult(toolUseId, may ? 'Filesystem      Size  Used Avail Use% Mounted on\n/dev/nvme0n1p2  3.6T  1.5T  2.1T  42% /' : denial(decision), !may)
      yield* say(`msg_fake_${t}b`, may ? 'Root filesystem is 42% full (2.1 TB free).' : "Okay — I won't run that.")
    }

    async function* buildTurn(t: number): AsyncGenerator<SDKMessage> {
      const [toolUseId, taskId] = [`toolu_build_${t}`, `build${t}`]
      yield toolUse(`msg_${t}a`, toolUseId, 'Bash', { command: 'make image', description: 'Build the image' }, 'I’ll build the image.')
      const task = { task_id: taskId, tool_use_id: toolUseId, description: 'Build the image', task_type: 'local_bash' }
      yield msg({ type: 'system', subtype: 'task_started', ...task, is_backgrounded: false })
      running.add(toolUseId)
      for (let i = 0; i < 200 && !backgrounded.has(toolUseId) && !interrupted; i++) await sleep(1)
      running.delete(toolUseId)
      if (!backgrounded.has(toolUseId)) {
        yield msg({ type: 'system', subtype: 'task_notification', ...task, status: 'completed', output_file: '', summary: 'Build the image' })
        yield toolResult(toolUseId, 'built')
        return
      }
      yield msg({ type: 'system', subtype: 'task_updated', ...task, patch: { is_backgrounded: true } })
      yield toolResult(toolUseId, 'Command was manually backgrounded by user.')
      yield* say(`msg_${t}b`, 'The image builds in the background now. What else?')
      yield result()
      for (let i = 0; i < 60 && !stopped.has(taskId); i++) await sleep(1)
      yield msg({ type: 'system', subtype: 'task_notification', ...task, status: stopped.has(taskId) ? 'stopped' : 'completed', output_file: '', summary: 'Background command "Build the image" completed (exit code 0)' })
    }

    async function* formTurn(t: number): AsyncGenerator<SDKMessage> {
      const schema = { type: 'object', required: ['project', 'kind'], properties: { project: { type: 'string', title: 'Project' }, kind: { type: 'string', title: 'Kind', enum: ['bug', 'task'], enumNames: ['Bug', 'Task'] }, watch: { type: 'boolean', title: 'Watch it', description: 'Get a mail when it changes' } } }
      const r = await options.onElicitation?.({ serverName: 'github', message: 'Where should the issue go?', mode: 'form', requestedSchema: schema }, { signal: new AbortController().signal, requestId: `req_form_${t}` })
      yield* say(`msg_${t}a`, r?.action === 'accept' ? `Filed: ${JSON.stringify(r.content)}` : 'Then I won’t file it.')
    }

    async function* turnMessages(text: string): AsyncGenerator<SDKMessage> {
      turn += 1
      interrupted = false
      const t = turn
      const lower = text.toLowerCase()
      if (lower.startsWith('/compact')) {
        yield msg({ type: 'system', subtype: 'status', status: 'compacting' })
        await sleep(20)
        yield msg({ type: 'system', subtype: 'status', status: null, compact_result: 'success' })
        yield msg({ type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'manual', pre_tokens: 1000 } })
        yield result()
        return
      }
      if (lower.startsWith('/')) {
        const name = lower.slice(1).split(/\s/)[0]
        yield msg({ type: 'system', subtype: 'local_command_output', content: name === 'cost' ? `Total cost: $${cost.toFixed(4)}\nTotal duration (API): 4.2s` : `/${name} ran (fake)` })
        yield result()
        return
      }
      if (lower.includes('think') && showThinking) {
        yield msg({ type: 'assistant', message: { id: `msg_${t}t`, role: 'assistant', content: [{ type: 'thinking', thinking: 'The user wants disk usage; df is the quickest check.', signature: 'x' }] } })
      }
      if (lower.includes('ask me')) yield* askQuestion(t)
      else if (lower.includes('sign in')) yield* formTurn(t)
      else if (lower.includes('website')) yield* websiteTurn(t)
      else if (lower.includes('almost full')) yield* tableTurn(t)
      else if (lower.includes('report') && opts.files) yield* reportTurn(t, opts.files)
      else if (lower.includes('hottest') || lower.startsWith('explain: ')) yield* fleetTurn(t)
      else if (lower.includes('build')) {
        yield* buildTurn(t)
        if (backgrounded.has(`toolu_build_${t}`)) return
      }
      else if (mode === 'plan') yield* planTurn(t)
      else if (lower.includes('todo')) yield* todoTurn(t)
      else if (lower.includes('edit')) yield* editTurn(t)
      else if (lower.includes('subagents')) yield* subagentsTurn(t)
      else if (lower.includes('task')) yield* taskTurn(t)
      else yield* bashTurn(t)
      if (interrupted) {
        yield result('error_during_execution', { errors: ['Interrupted'] })
        return
      }
      cost += 0.0123
      yield result()
      yield msg({ type: 'prompt_suggestion', suggestion: 'Check /data too' })
    }

    async function* run(): AsyncGenerator<SDKMessage> {
      yield msg({ type: 'system', subtype: 'init', cwd: options.cwd ?? '/', model, permissionMode: mode, claude_code_version: 'fake', tools: [], mcp_servers: [], slash_commands: COMMANDS.map((c) => c.name), terminal_slash_commands: ['exit'], apiKeySource: 'none', output_style: 'default', skills: ['deploy-check'], plugins: [] })
      const state = (user: SDKUserMessage, to: string) => msg({ type: 'command_lifecycle', command_uuid: user.uuid, state: to })
      for (;;) {
        const user = inbox.shift()
        if (!user) {
          if (over) return
          await new Promise<void>((r) => (wake = r))
          continue
        }
        yield state(user, 'started')
        const content = user.message.content
        const text = typeof content === 'string' ? content : content.map((b) => (b.type === 'text' ? b.text : '')).join('')
        yield* turnMessages(text)
        yield state(user, 'completed')
      }
    }

    // like the real one it takes messages in while it works, and gets to them afterwards
    const inbox: SDKUserMessage[] = []
    let over = false
    let wake = () => {}
    void (async () => {
      for await (const user of prompt as AsyncIterable<SDKUserMessage>) {
        inbox.push(user)
        wake()
      }
      over = true
      wake()
    })()

    const gen = run()
    const query: AgentQuery = {
      [Symbol.asyncIterator]: () => gen,
      setPermissionMode: async (m) => {
        mode = m
      },
      setModel: async (m) => {
        model = m ?? 'claude-opus-5-5'
      },
      applyFlagSettings: async () => {},
      setMaxThinkingTokens: async (_max, display) => {
        showThinking = display !== 'omitted'
      },
      interrupt: async () => {
        interrupted = true
      },
      cancelAsyncMessage: async (uuid) => {
        const at = inbox.findIndex((u) => u.uuid === uuid)
        if (at >= 0) inbox.splice(at, 1)
        return at >= 0
      },
      close: () => {
        void gen.return(undefined)
      },
      initializationResult: async () => ({ ...INIT, account: accountFor(options.env?.CLAUDE_CONFIG_DIR) }) as Init,
      supportedCommands: async () => COMMANDS,
      mcpServerStatus: async () => mcp,
      setMcpServers: async (servers) => {
        for (const name of Object.keys(servers)) if (!mcp.some((m) => m.name === name)) mcp.push({ name, status: 'connected', tools: [] } as unknown as Mcp[number])
        return { added: Object.keys(servers), removed: [], errors: {} }
      },
      toggleMcpServer: async (name, enabled) => {
        const s = mcp.find((m) => m.name === name)
        if (!s) throw new Error(`Unknown MCP server: ${name}`)
        s.status = enabled ? 'connected' : 'disabled'
      },
      reconnectMcpServer: async (name) => {
        if (!mcp.some((m) => m.name === name)) throw new Error(`Unknown MCP server: ${name}`)
      },
      getContextUsage: async () =>
        ({
          model,
          totalTokens: 48_200 + turn * 1_500,
          maxTokens: 200_000,
          rawMaxTokens: 200_000,
          percentage: ((48_200 + turn * 1_500) / 200_000) * 100,
          categories: [
            { name: 'System prompt', tokens: 3_100, color: 'promptBorder' },
            { name: 'System tools', tokens: 14_800, color: 'inactive' },
            { name: 'MCP tools', tokens: 6_200, color: 'cyan_FOR_SUBAGENTS_ONLY' },
            { name: 'Memory files', tokens: 1_900, color: 'claude' },
            { name: 'Messages', tokens: 22_200 + turn * 1_500, color: 'purple_FOR_SUBAGENTS_ONLY' },
          ],
          memoryFiles: [{ path: '~/.claude/CLAUDE.md', type: 'User', tokens: 1_900 }],
          mcpTools: [{ name: 'create_issue', serverName: 'github', tokens: 3_100 }],
          agents: [],
          isAutoCompactEnabled: true,
          gridRows: [],
        }) as unknown as Context,
      reloadSkills: async () => ({ skills: COMMANDS.filter((c) => c.name === 'deploy-check') }),
      stopTask: async (taskId) => {
        stopped.add(taskId)
      },
      backgroundTasks: async (id) => {
        if (!id || !running.has(id)) return false
        backgrounded.add(id)
        return true
      },
      rewindFiles: async () => ({ canRewind: true, filesChanged: ['/srv/sparkman/notes.md'], insertions: 1, deletions: 1 }),
      usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: async () =>
        ({
          session: { total_cost_usd: cost },
          subscription_type: 'max',
          rate_limits_available: true,
          rate_limits: options.env?.CLAUDE_CONFIG_DIR?.endsWith('claude-work')
            ? { five_hour: null, seven_day: { utilization: 81, resets_at: inHours(50) } }
            : { five_hour: { utilization: 34, resets_at: inHours(3) }, iguana_necktie: { utilization: 0, resets_at: null }, seven_day: { utilization: 12, resets_at: inHours(120) } },
        }) as unknown as Usage,
    }
    return query
  }
}
