// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { makerOf, publicId } from '../../src/lib/model-names.ts'
import type { LauncherInput } from '../../src/api/types.ts'
import { createGatewayApp } from '../gateway/proxy.ts'
import { GatewayDb } from '../gateway/store.ts'
import { FleetDb } from './db.ts'
import { DeploymentManager } from './deployments.ts'

const json = (v: unknown) => new Response(JSON.stringify(v), { headers: { 'content-type': 'application/json' } })
const launcher = (name: string, node: string, more: Partial<LauncherInput> = {}): LauncherInput => ({
  name, nodeIds: [node], dir: '~/x', startScript: 'up.sh', stopScript: null, port: 8901, sudo: false, caps: ['tools'], maxOutput: null, notes: '', ...more,
})

/** launchers that serve, each on a node of its own and under the engine's name given for that node */
async function serving(...all: [model: string, more: Partial<LauncherInput>][]) {
  let t = 1_000_000
  const nodes = all.map((_, i) => ({ id: `n${i + 1}`, ip: `10.0.0.${i + 1}`, status: 'online', drained: false, memoryGB: 128, memUsedGB: 4 }))
  const sent: { url: string; model: string }[] = []
  const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
    const i = nodes.findIndex((n) => url.startsWith(`http://${n.ip}:8901/`))
    if (i >= 0 && url.endsWith('/v1/models')) return json({ data: [{ id: all[i][0] }] })
    if (i >= 0 && url.endsWith('/chat/completions')) {
      sent.push({ url, model: (JSON.parse(String(init?.body)) as { model: string }).model })
      return json({ choices: [], usage: {} })
    }
    throw new Error('ECONNREFUSED')
  }) as unknown as typeof fetch
  const gw = new GatewayDb(':memory:')
  const sh = async (_: string, command: string, o?: { input?: string }) => ({ code: 0, stdout: (o?.input ?? command).includes('kill -0') ? '1 p \n' : 'started\n' })
  const m = new DeploymentManager({ nodes: () => nodes, groups: () => [], sh, activity: vi.fn(), changed: vi.fn() }, new FleetDb(':memory:'), gw, { fetch: fetchFn, now: () => t })
  const ids: string[] = []
  for (const [i, [, more]] of all.entries()) {
    const l = m.launchers.create(launcher(`build ${i + 1}`, `n${i + 1}`, more))
    ids.push(l.id)
    await m.startLauncher(l.id)
    t += 60_000
  }
  await m.refresh()
  gw.setRoutes({ ...gw.routes(), updatedAt: Date.now() })
  const app = createGatewayApp(gw, { fetch: fetchFn })
  const list = async (models: string[] | null = null) => {
    const { secret } = gw.createKey('k', 0, models)
    const r = await app.request('/v1/models', { headers: { authorization: `Bearer ${secret}` } })
    return ((await r.json()) as { data: { id: string; name?: string; build?: string; root?: string }[] }).data
  }
  const ask = async (model: string) => {
    const { secret } = gw.createKey('k', 0)
    return (await app.request('/v1/chat/completions', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${secret}` }, body: JSON.stringify({ model, messages: [] }) })).status
  }
  return { m, gw, ids, list, ask, sent }
}

describe('a launcher with a title', () => {
  it('is listed under it, and answers to the engine’s own name as well', async () => {
    const { m, ids, list, ask, sent } = await serving(['Atlas-70B-own-exl3', { title: 'Atlas 70B', build: 'own EXL3, 2 nodes' }], ['eval-only', {}])
    expect((await list()).map(({ id, name, build, root }) => ({ id, name, build, root }))).toEqual([
      { id: 'Atlas-70B', name: 'Atlas 70B', build: 'own EXL3, 2 nodes', root: 'Atlas-70B-own-exl3' },
      { id: 'eval-only', name: 'build 2', build: undefined, root: undefined },
    ])
    expect(await ask('Atlas-70B')).toBe(200)
    expect(await ask('Atlas-70B-own-exl3')).toBe(200)
    // the engine only knows its own name
    expect(sent.map((s) => s.model)).toEqual(['Atlas-70B-own-exl3', 'Atlas-70B-own-exl3'])
    expect(m.list().find((d) => d.id === ids[0])).toMatchObject({ title: 'Atlas 70B', build: 'own EXL3, 2 nodes', model: 'Atlas-70B-own-exl3', gatewayName: 'Atlas-70B' })
    // a key limited to the exact name goes on seeing it
    expect((await list(['Atlas-70B-own-exl3'])).map((x) => x.id)).toEqual(['Atlas-70B-own-exl3'])
  })

  it('never shares its name with another build: the first to start has it', async () => {
    const { gw, ids, list } = await serving(['atlas-a', { title: 'Atlas 70B' }], ['atlas-b', { title: 'Atlas 70B' }])
    expect((await list()).map((x) => x.id)).toEqual(['Atlas-70B', 'atlas-b'])
    expect(gw.routes().models['Atlas-70B'].map((t) => t.deploymentId)).toEqual([ids[0]])
  })

  it('shares it with a second copy of the same build', async () => {
    const { gw, list } = await serving(['atlas-a', { title: 'Atlas 70B' }], ['atlas-a', { title: 'Atlas 70B' }])
    expect((await list()).map((x) => x.id)).toEqual(['Atlas-70B'])
    expect(gw.routes().models['Atlas-70B']).toHaveLength(2)
  })

  it('leaves a name that is another server’s own model alone', async () => {
    const { gw, ids, list } = await serving(['atlas-a', { title: 'Atlas 70B' }], ['Atlas-70B', {}])
    expect((await list()).map((x) => x.id)).toEqual(['Atlas-70B', 'atlas-a'])
    expect(gw.routes().models['Atlas-70B'].map((t) => t.deploymentId)).toEqual([ids[1]])
  })

  it('can get one while it runs, and keeps it when a client that doesn’t know titles saves it', async () => {
    const { m, ids } = await serving(['atlas-a', {}])
    const { title: _, build: _b, version: _v, maker: _m, ...old } = launcher('build 1', 'n1')
    m.launchers.update(ids[0], { ...old, title: ' Atlas  70B ', build: '4-bit', version: ' v1.7.2', maker: 'atlas-ai' })
    expect(m.list().find((d) => d.id === ids[0])).toMatchObject({ version: 'v1.7.2' })
    expect(m.launchers.update(ids[0], old)).toMatchObject({ title: 'Atlas 70B', build: '4-bit', version: 'v1.7.2', maker: 'atlas-ai' })
    expect(m.launchers.update(ids[0], { ...old, title: '' }).title).toBe('')
    expect(() => m.launchers.update(ids[0], { ...old, title: '!!' })).toThrow(/letters or digits/)
    expect(() => m.launchers.update(ids[0], { ...old, maker: '../x' })).toThrow(/Hugging Face/)
  })
})

describe('names', () => {
  it('makes a gateway name of a title', () => {
    expect(publicId('DeepSeek V4.1 Flash 1214')).toBe('DeepSeek-V4.1-Flash-1214')
    expect(publicId(' Atlas 70B (new) ')).toBe('Atlas-70B-new')
    expect(publicId('…')).toBe('')
  })

  it('tells the maker from the surest text first', () => {
    expect(makerOf('Mistral', 'Something made with Qwen')).toBe('mistralai')
    expect(makerOf(undefined, null, 'GLM-5.3-Flash')).toBe('zai-org')
    expect(makerOf('Example', 'Nova 70B')).toBeNull()
  })
})
