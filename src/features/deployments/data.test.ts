import { describe, expect, it } from 'vitest'
import type { Deployment, DeploymentUse, FleetNode, Launcher } from '@/api/types'
import { baseName, canStart, fleetOf, inTheWay, listed, mayStart, ordered, setupOf, setupsOf, stateOf } from './data'

const node = (id: string, over: Partial<FleetNode> = {}, memUsedGB = 5) => ({ id, status: 'online', drained: false, maintenance: false, memoryGB: 128, live: { memUsedGB }, ...over }) as FleetNode
const dep = (id: string, nodeIds: string[], over: Partial<Deployment> = {}) =>
  ({ id, model: id, displayName: id, engine: 'vLLM', replicas: [{ id: `${id}-r0`, nodeIds }], status: 'serving', createdAt: 0, ...over }) as Deployment
const launcher = (id: string, nodeIds: string[], over: Partial<Launcher> = {}) =>
  ({ id, name: id, notes: '', nodeIds, dir: '~/x', startScript: 'start.sh', state: 'idle', lastStartedAt: null, archived: false, ...over }) as Launcher

describe('names', () => {
  it('drops what follows in brackets, unless that is all there is', () => {
    expect(baseName('Nova 70B 2x (TensorFold, a + b)')).toBe('Nova 70B 2x')
    expect(baseName('Nova 70B')).toBe('Nova 70B')
    expect(baseName('(untitled)')).toBe('(untitled)')
    expect(listed(['a', 'b', 'c'])).toBe('a, b and c')
  })
})

describe('what is in the way of a launcher', () => {
  const nodes = [
    node('free'), node('model'), node('off', { status: 'offline', live: null }), node('drained', { drained: true }), node('maint', { maintenance: true, drained: true }), node('busy', {}, 38), node('ollama', {}, 30), node('both', {}, 90),
  ]
  const fleet = fleetOf(nodes, [
    dep('big', ['model', 'both'], { launcherId: 'l1', displayName: 'Big (vLLM)' }), dep('gone', ['free'], { status: 'stopped' }), dep('small', ['ollama', 'both'], { engine: 'Ollama', displayName: 'Small' }),
  ], [launcher('l1', ['model', 'both'], { name: 'Big 2x (vLLM)', state: 'serving' })])
  const on = (...ids: string[]) => launcher('l', ids)

  it('says which nodes are free, and which only SparkMan would refuse', () => {
    expect(nodes.map((n) => fleet.block(n.id)?.kind ?? 'free')).toEqual(['free', 'model', 'offline', 'drained', 'maintenance', 'busy', 'shared', 'model'])
    expect(canStart(on('free'), fleet)).toBe(true)
    expect(canStart(on('free', 'model'), fleet)).toBe(false)
    for (const soft of ['busy', 'ollama']) expect([canStart(on('free', soft), fleet), mayStart(on('free', soft), fleet)]).toEqual([false, true])
    for (const hard of ['model', 'off', 'drained', 'maint', 'not-here']) expect(mayStart(on('busy', hard), fleet)).toBe(false)
    expect(mayStart(on('free'), fleet)).toBe(false)
  })

  it('names the models on its nodes, else what the nodes are', () => {
    expect(inTheWay([on('free', 'model')], fleet)).toEqual({ by: 'Big 2x' })
    expect(inTheWay([on('model'), on('ollama')], fleet)).toEqual({ by: 'Big 2x + 1 more' })
    expect(inTheWay([on('free', 'busy')], fleet)).toEqual({ state: 'Busy' })
    expect(inTheWay([on('off', 'busy'), on('maint')], fleet)).toEqual({ state: 'Offline, In maintenance' })
    expect(inTheWay([on('not-here')], fleet)).toEqual({ state: 'Not in the fleet' })
  })
})

describe('setups', () => {
  it('puts the same script on other nodes on one line, the latest started first', () => {
    const list = [
      launcher('a', ['n1'], { name: 'Orion (vLLM, n1)', lastStartedAt: 5 }), launcher('b', ['n2'], { name: 'Orion (vLLM, n2)', lastStartedAt: 9 }), launcher('c', ['n3'], { name: 'Orion (vLLM, n3)' }),
      launcher('d', ['n1', 'n2'], { name: 'Orion (vLLM, two nodes)', lastStartedAt: 7 }),
      launcher('e', ['n1'], { name: 'Nova', dir: '~/nova', lastStartedAt: 8 }),
    ]
    const setups = setupsOf(list)
    expect(setups.map((s) => s.places.map((p) => p.id))).toEqual([['b', 'a', 'c'], ['e'], ['d']])
    // the two Orions are told apart by their full names
    expect(setups.map((s) => s.title)).toEqual(['Orion (vLLM, n2)', 'Nova', 'Orion (vLLM, two nodes)'])
    expect(setupsOf(list.slice(0, 3))[0].title).toBe('Orion')
    expect(setupOf(list[0], [...list, launcher('old', ['n4'], { name: 'Orion', archived: true })]).map((l) => l.id)).toEqual(['b', 'a', 'c'])
  })
})

describe('the order of the running models', () => {
  const use = (id: string, over: Partial<DeploymentUse>): [string, DeploymentUse] => [id, { deploymentId: id, work: [], callers: [], direct: null, requests: 0, lastUsedAt: null, speed: [], ...over }]
  it('is trouble, starting, people, jobs, nobody; then size and age', () => {
    const ids = ['idle', 'job', 'wide-job', 'people', 'direct', 'job-direct', 'starting', 'down', 'copying']
    const work = [{ kind: 'job' as const, id: 'j', name: 'j', startedAt: 0, progress: null, jobId: 'j' }]
    const direct = { requests: 1, lastAt: 1 }
    const fleet = fleetOf([], [
      dep('idle', ['1', '2', '3', '4', '5']), dep('job', ['1'], { createdAt: 5 }), dep('wide-job', ['1', '2']), dep('people', ['1']), dep('direct', ['1'], { createdAt: 3 }), dep('job-direct', ['1']),
      dep('starting', ['1'], { status: 'pending' }), dep('down', ['1'], { status: 'degraded' }), dep('copying', ['1', '2'], { status: 'loading', launcherId: 'l' }),
    ], [launcher('l', ['1', '2'], { state: 'deploying' })])
    expect(fleet.up).toHaveLength(ids.length)
    const order = ordered(fleet.up, new Map([
      use('job', { work }), use('wide-job', { work }), use('people', { callers: [{ keyId: 'k', name: 'laptop', requests: 1, lastAt: 1 }], work }), use('direct', { direct }), use('job-direct', { work, direct }),
    ]))
    expect(order.map((u) => u.d.id)).toEqual(['down', 'copying', 'starting', 'people', 'direct', 'wide-job', 'job-direct', 'job', 'idle'])
    expect(order.slice(0, 3).map(stateOf)).toEqual(['down', 'deploying', 'starting'])
  })
})
