import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { ModelOption } from '../../src/host-sessions/protocol.ts'
import { isListed, type RouteTable } from '../gateway/store.ts'

/** A model omp can use here: one the gateway serves, or one of an Ollama server. */
export interface OmpModel {
  /** `sparkman/<id>` or `ollama/<id>`, as omp and the pages call it */
  ref: string
  provider: 'sparkman' | 'ollama'
  id: string
  name: string
  context: number
  maxOutput: number
  images: boolean
  thinking: boolean
  build?: string
  /** another name of one that is in the list: a conversation that began with it goes on, nobody is offered it */
  unlisted?: boolean
}

export interface OmpSources {
  /** what the gateway serves right now, and how it is reached; null without one */
  gateway: { routes: () => RouteTable; url: string; key: () => string } | null
  /** address of an Ollama server, such as http://127.0.0.1:11434 */
  ollama: string | null
  fetch?: typeof fetch
  now?: () => number
}

/** a context window to plan with when an engine reports none */
const FALLBACK_CONTEXT = 131_072
const FALLBACK_OUTPUT = 32_768
const OLLAMA_MS = 60_000
const TIMEOUT_MS = 5000
/** how hard to think: what gpt-oss, Qwen and the others that can choose have in common */
export const LEVELS = ['low', 'medium', 'high'] as const
/** what omp does when nobody picked one */
const USUAL = 'high'

/** as the lists to choose from show it */
export const toOption = (m: OmpModel): ModelOption => ({
  value: m.ref,
  displayName: m.name,
  from: m.provider,
  ...(m.provider === 'sparkman' && m.id !== m.name ? { id: m.id } : {}),
  description: [...(m.build ? [m.build] : []), `${formatContext(m.context)} context`, ...(m.images ? ['sees pictures'] : [])].join(' · '),
  ...(m.thinking ? { supportedEffortLevels: [...LEVELS], defaultEffort: USUAL } : {}),
})

/** 131072 → "128K": these come in powers of two */
const formatContext = (n: number) => (n % 1024 === 0 ? `${n >= 1024 * 1024 ? `${n / 1024 / 1024}M` : `${n / 1024}K`}` : `${Math.round(n / 1000)}K`)

/** without what a launcher's name says about where and how it runs: "Coder 30B (TP2, spark-1+spark-2)" */
const shortName = (label: string) => label.replace(/\s*\([^()]*\)\s*$/, '') || label

const output = (context: number, max?: number | null) => Math.min(max || FALLBACK_OUTPUT, Math.max(1024, Math.floor(context / 2)))

function gatewayModels(table: RouteTable): OmpModel[] {
  return Object.entries(table.models)
    .filter(([id, targets]) => targets.length > 0 && !targets.some((t) => t.embedding) && !/embed/i.test(id))
    // an agent can do nothing with a model that can't call tools; one that doesn't say may well
    .filter(([, targets]) => targets[0].caps?.includes('tools') ?? true)
    .map(([id, targets]) => {
      const context = Math.max(0, ...targets.map((t) => t.contextLength ?? 0)) || FALLBACK_CONTEXT
      const caps = targets[0].caps ?? []
      return { ref: `sparkman/${id}`, provider: 'sparkman' as const, id, name: shortName(targets[0].label ?? id), context, maxOutput: output(context, targets.find((t) => t.maxOutput)?.maxOutput), images: caps.includes('images'), thinking: caps.includes('thinking'), ...(targets[0].build ? { build: targets[0].build } : {}), ...(isListed(id, targets) ? {} : { unlisted: true }) }
    })
    .sort((a, b) => a.name.localeCompare(b.name))
}

/** The models omp can choose from, asked for anew every time: they come and go with what the Sparks serve. */
export class OmpModels {
  private readonly src: OmpSources
  private ollama: { at: number; models: Promise<OmpModel[]> } | null = null
  /** what Ollama said about a model, by its digest */
  private readonly shown = new Map<string, OmpModel | null>()

  constructor(src: OmpSources) {
    this.src = src
  }

  async list(): Promise<OmpModel[]> {
    return [...(this.src.gateway ? gatewayModels(this.src.gateway.routes()) : []), ...(await this.fromOllama())]
  }

  private fromOllama(): Promise<OmpModel[]> {
    if (!this.src.ollama) return Promise.resolve([])
    const now = (this.src.now ?? Date.now)()
    if (this.ollama && now - this.ollama.at < OLLAMA_MS) return this.ollama.models
    // one that is off or out of reach has no models; the ones on the Sparks are there all the same
    const models = this.askOllama().catch(() => [] as OmpModel[])
    this.ollama = { at: now, models }
    return models
  }

  private async ask<T>(where: string, body?: unknown): Promise<T> {
    const r = await (this.src.fetch ?? fetch)(`${this.src.ollama!.replace(/\/+$/, '')}${where}`, { signal: AbortSignal.timeout(TIMEOUT_MS), ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}) })
    if (!r.ok) throw new Error(`Ollama answered ${r.status}`)
    return (await r.json()) as T
  }

  private async askOllama(): Promise<OmpModel[]> {
    const { models } = await this.ask<{ models: { name: string; digest: string }[] }>('/api/tags')
    const all = await Promise.all(
      models.map(async ({ name, digest }) => {
        const key = `${name}@${digest}`
        if (!this.shown.has(key)) {
          const m = await this.ask<{ capabilities?: string[]; serving_context_length?: number; model_info?: Record<string, unknown> }>('/api/show', { model: name }).catch(() => null)
          if (!m) return null
          const caps = m.capabilities ?? []
          const own = Object.entries(m.model_info ?? {}).find(([k]) => k.endsWith('.context_length'))?.[1]
          // what it serves can be less than what the model was made for, and Ollama cuts off the rest without a word
          const context = m.serving_context_length || (typeof own === 'number' ? own : 0) || FALLBACK_CONTEXT
          this.shown.set(key, caps.includes('completion') && caps.includes('tools') ? { ref: `ollama/${name}`, provider: 'ollama', id: name, name: name.replace(/:latest$/, ''), context, maxOutput: output(context), images: caps.includes('vision'), thinking: caps.includes('thinking') } : null)
        }
        return this.shown.get(key) ?? null
      }),
    )
    return all.filter((m) => m !== null).sort((a, b) => a.name.localeCompare(b.name))
  }
}

const quote = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`

function save(file: string, text: string): void {
  if (existsSync(file) && readFileSync(file, 'utf8') === text) return
  writeFileSync(`${file}.new`, text, { mode: 0o600 })
  chmodSync(`${file}.new`, 0o600)
  renameSync(`${file}.new`, file)
}

/**
 * omp's own folder for the sessions here, with what it may use and nothing else: the models above, no cloud provider
 * even when a key for one lies around, no update checks, no web lookups. JSON is YAML too, which is what omp reads.
 */
export function writeConfig(dir: string, src: OmpSources, models: OmpModel[], opts: { restricted: string[]; tools: string[] }): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const keyFile = path.join(dir, 'gateway.key')
  if (src.gateway) save(keyFile, src.gateway.key())
  const of = (provider: OmpModel['provider']) =>
    models
      .filter((m) => m.provider === provider)
      .map((m) => ({ id: m.id, name: m.name, contextWindow: m.context, maxTokens: m.maxOutput, input: m.images ? ['text', 'image'] : ['text'], reasoning: m.thinking, ...(m.thinking ? { thinking: { mode: 'effort', efforts: LEVELS } } : {}) }))
  const providers = {
    // the key is read when it is needed, so that no command omp runs finds it in its environment
    ...(src.gateway && of('sparkman').length ? { sparkman: { baseUrl: src.gateway.url, api: 'openai-completions', apiKey: `!cat ${quote(keyFile)}`, authHeader: true, models: of('sparkman') } } : {}),
    ...(src.ollama && of('ollama').length ? { ollama: { baseUrl: `${src.ollama.replace(/\/+$/, '')}/v1`, api: 'openai-completions', auth: 'none', models: of('ollama') } } : {}),
  }
  save(path.join(dir, 'models.yml'), `${JSON.stringify({ providers }, null, 2)}\n`)
  const same = '@default'
  const config = {
    enabledModels: ['sparkman/*', 'ollama/*'],
    defaultThinkingLevel: USUAL,
    // helpers, summaries and the like use the model of the session, not one that has to be loaded first
    modelRoles: { smol: same, slow: same, vision: same, plan: same, commit: same, tiny: same, memory: same, task: same, advisor: same },
    models: { offline: true },
    providers: { webKeyless: false, fetch: 'local' },
    web_search: { enabled: false },
    startup: { checkUpdate: false },
    update: { auto: false },
    marketplace: { autoUpdate: 'off' },
    dev: { autoqa: false },
    collab: { autoStart: 'off' },
    retry: { modelFallback: false, maxRetries: 3 },
    // it asks about everything but reading; what is let through without somebody's OK is decided in session.ts
    tools: { approvalMode: 'always-ask', approval: Object.fromEntries(opts.tools.map((t) => [t, 'allow'])), restrictedFolders: opts.restricted },
  }
  save(path.join(dir, 'config.yml'), `${JSON.stringify(config, null, 2)}\n`)
}
