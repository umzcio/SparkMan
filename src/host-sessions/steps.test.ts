import { describe, expect, it } from 'vitest'
import type { AgentEvent, SessionSummary } from './protocol'
import { initialView, reduceEvent } from './reduce-events'
import { commandLabel, labelOf, shortTime, sumUp, timeOf, toBlocks, type Block, type Step } from './steps'

const summary: SessionSummary = { id: 's', title: 't', cwd: '/srv', model: null, mode: 'default', state: 'running', createdAt: 0, updatedAt: 0, costUsd: 0, showThinking: true, options: {} }
/** events, one second apart */
const items = (...events: AgentEvent[]) => events.reduce((v, event, i) => reduceEvent(v, { seq: i + 1, ts: 1_000_000 + i * 1000, event }), initialView(summary)).items
const blocks = (...events: AgentEvent[]) => toBlocks(items(...events), { showThinking: true })
const call = (id: string, name = 'Bash', input: Record<string, unknown> = { command: 'ls' }): AgentEvent => ({ kind: 'tool_use', toolUseId: id, name, input })
const got = (id: string, isError = false): AgentEvent => ({ kind: 'tool_result', toolUseId: id, content: 'ok', isError })
const say = (text: string): AgentEvent => ({ kind: 'assistant_text', messageId: text, text })
const think: AgentEvent = { kind: 'thinking', messageId: 'm', text: 'hmm' }
const shape = (all: Block[]) => all.map((b) => (b.type === 'item' ? b.item.type : `${b.steps.length} steps, ${b.open.size} open`))
const stepsOf = (...events: AgentEvent[]): Step[] => blocks(...events).flatMap((b) => (b.type === 'steps' ? b.steps : []))

describe('toBlocks', () => {
  it('puts what an agent did between two things it said together', () => {
    const all = blocks({ kind: 'user', text: 'go' }, say('First'), think, call('a'), got('a'), call('b'), got('b'), say('Then'), call('c'))
    expect(shape(all)).toEqual(['user', 'assistant', '3 steps, 0 open', 'assistant', '1 steps, 1 open'])
    // the place of the first one among all items
    expect(all.map((b) => b.at)).toEqual([0, 1, 2, 5, 6])
    expect(shape(toBlocks(items(say('First'), think, say('Then')), { showThinking: false }))).toEqual(['assistant', 'assistant'])
  })

  it('only waits for a result that can still come', () => {
    // cut off, and then it went on
    expect(shape(blocks(call('a'), say('Again'), call('b'), call('c'), got('c')))).toEqual(['1 steps, 0 open', 'assistant', '2 steps, 1 open'])
    // a message meanwhile changes nothing
    expect(shape(blocks(call('a'), { kind: 'user', text: 'faster' }))).toEqual(['1 steps, 1 open', 'user'])
  })

  it('shows a step that needs permission once it has an answer', () => {
    const asks: AgentEvent = { kind: 'permission_request', requestId: 'r', toolUseId: 'a', toolName: 'Bash', input: {} }
    expect(shape(blocks(say('Look'), call('a'), asks))).toEqual(['assistant', 'permission'])
    expect(shape(blocks(say('Look'), call('a'), asks, { kind: 'permission_resolved', requestId: 'r', behavior: 'allow' }))).toEqual(['assistant', '1 steps, 1 open', 'permission'])
  })

  it('leaves to-do lists and questions by themselves', () => {
    const ask = call('q', 'AskUserQuestion', { questions: [{ question: 'Which disk?' }] })
    expect(shape(blocks(call('a'), got('a'), call('t', 'TodoWrite', { todos: [] }), got('t'), call('b'), got('b')))).toEqual(['1 steps, 0 open', 'tool', '1 steps, 0 open'])
    expect(shape(blocks(call('a'), got('a'), ask, got('q'), call('b'), got('b')))).toEqual(['1 steps, 0 open', '1 steps, 0 open', '1 steps, 0 open'])
    // a card asks already
    expect(shape(blocks(ask, { kind: 'permission_request', requestId: 'r', toolUseId: 'q', toolName: 'AskUserQuestion', input: {} }))).toEqual(['permission'])
  })
})

describe('what steps come to', () => {
  it('counts files, not edits', () => {
    const edit = (id: string, file: string) => call(id, 'Edit', { file_path: file })
    expect(sumUp(stepsOf(call('a'), edit('b', '/a.ts'), edit('c', '/a.ts'), edit('d', '/b.ts'), call('e')))).toBe('Edited 2 files, ran 2 commands')
    expect(sumUp(stepsOf(call('a', 'Read', { file_path: '/a' }), call('b', 'Grep', { pattern: 'x' }), call('c', 'mcp__github__get_file', {})))).toBe('Read 1 file, searched the files, used 1 other tool')
    expect(sumUp(stepsOf(call('a', 'ToolSearch', {}), call('b', 'mcp__github__get_file', {})))).toBe('Used 2 tools')
    expect(sumUp(stepsOf(call('a', 'mcp__sparkman__sparks', {}), call('b')))).toBe('Ran 1 command, looked in SparkMan')
    expect(sumUp(stepsOf(call('a', 'mcp__sparkman-fleet__sparks', {}), call('b')))).toBe('Ran 1 command, looked in SparkMan')
    expect(sumUp(stepsOf(think))).toBe('Thought about it')
  })

  it('adds up how long they ran, at the same time only once', () => {
    expect(timeOf(stepsOf(call('a'), got('a'), think, call('b'), got('b')))).toBe(2000)
    expect(timeOf(stepsOf(call('a'), call('b'), got('b'), got('a')))).toBe(3000)
    expect(timeOf(stepsOf(call('a')))).toBeUndefined()
    expect([undefined, 0, 310, 980, 24_400, 74_000, 7_500_000].map(shortTime)).toEqual(['', '', '0.3s', '1s', '24s', '1m 14s', '2h 5m'])
  })
})

describe('labelOf', () => {
  it('says what was looked up in SparkMan', () => {
    const label = (tool: string, input: Record<string, unknown> = {}) => labelOf({ name: `mcp__sparkman__${tool}`, input }).text
    expect(label('sparks')).toBe('Look at the Sparks')
    expect(label('sparks', { spark: 'spark-1' })).toBe('Look at spark-1')
    expect(label('models', { show: 'launchers' })).toBe('Look at the launchers')
    expect(label('jobs', { id: 'job-1' })).toBe('Read the job job-1')
    expect(label('temperatures')).toBe('Look at the temperatures')
    expect(label('logs', { query: 'level:error' })).toBe('Search the logs for level:error')
    expect(label('logs', { show: 'incidents' })).toBe('Look at the incidents')
    // in a terminal they have another name
    expect(labelOf({ name: 'mcp__sparkman-fleet__sparks', input: { spark: 'spark-1' } }).text).toBe('Look at spark-1')
    // another server's tools, and one this page doesn't know yet
    expect(label('restart')).toBe('Restart (sparkman)')
  })

  it('says what a step does', () => {
    const label = (name: string, input: Record<string, unknown>) => labelOf({ name, input }).text
    expect(label('Bash', { command: 'pnpm test', description: 'Run the tests' })).toBe('Run the tests')
    expect(label('Read', { file_path: '/srv/a/pane.ts' })).toBe('Read pane.ts')
    expect(label('Grep', { pattern: 'TODO', path: '/srv/a/' })).toBe('Search for “TODO” in a')
    expect(label('WebFetch', { url: 'https://www.example.com/docs/' })).toBe('Read example.com/docs')
    expect(label('ApplyPatch', { changes: [{ path: 'a/x.ts' }, { path: 'b/y.ts' }, { path: 'c/z.ts' }] })).toBe('Edit x.ts, y.ts and 1 more')
    expect(label('mcp__claude_ai_Google_Drive__search_files', {})).toBe('Search files (Google Drive)')
    expect(label('Brand New', {})).toBe('Brand New')
  })

  it('makes a command nobody described readable', () => {
    const label = (command: string) => {
      const { code, text } = commandLabel(command)
      return [code, text].filter(Boolean).join(' ')
    }
    expect(label('cd /srv/a && git status -sb')).toBe('git status -sb')
    expect(label('S=/srv/tmp/some/long/folder/name; cd $S/sm && sed -n 1,40p server/claude/pane.ts | head -20; grep -n "a; b | c" src/fake-pane.ts')).toBe('sed, grep in pane.ts, fake-pane.ts')
    expect(label("cd /srv/a && python3 - <<'EOF'\nimport os; rm = 'x.py'\nEOF\nnice -n 10 pnpm -s exec playwright test --workers=12 e2e/claude.spec.ts 2>&1 | tail -5")).toBe('python3, playwright in claude.spec.ts')
    expect(label('sleep 118; timeout 20 ssh -o BatchMode=yes node-3 "docker logs --since 30m server 2>&1 | grep -c error"')).toBe('ssh node-3')
    expect(label('for i in $(seq 1 11); do grep -qE "ready" /srv/logs/ab-r1.log && break; sleep 10; done; echo "nothing came of it"')).toBe('grep in ab-r1.log')
    // a filter in quotes, in a command in quotes: its words aren't programs
    expect(label(`for h in node-1 node-2; do echo "$h: $(ssh $h 'docker ps --format "{{.Names}}" | paste -sd " "')"; done; echo "node-9: $(ssh node-9 'docker ps --format "{{.Names}}" | grep -vE "^(web|mail|notes)" | paste -sd " "')"`)).toBe('ssh, ssh node-9')
    expect(label(`echo "$(date): \\"done (all)\\" $(sort "a (1).txt" | wc -l) of $(cat list.txt)" ${'x'.repeat(40)}; rm list.txt`)).toBe('rm, cat in list.txt')
    // nothing in it to go by: its first line
    expect(label(`echo ${'x'.repeat(80)}\necho two`)).toBe(`echo ${'x'.repeat(80)}`)
    expect(label('"')).toBe('"')
  })
})
