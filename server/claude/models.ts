import type { Options } from '@anthropic-ai/claude-agent-sdk'
import type { ModelOption, SlashCommandInfo } from '../../src/host-sessions/protocol.ts'
import { toModels, toTerminalCommands } from './info.ts'
import type { ClaudeProfiles } from './profiles.ts'
import type { AgentQuery, QueryFn } from './types.ts'

export interface ModelFacts {
  /** How many tokens fit into the context of a model under a login; null when Claude Code can't say. */
  window(model: string, profile: string): Promise<number | null>
  /** The models a login can pick; none when Claude Code can't say. */
  list(profile: string): Promise<ModelOption[]>
  /** What can be typed after a `/` in a terminal, in a folder: that can have skills and commands of its own. */
  commands(profile: string, cwd: string): Promise<SlashCommandInfo[]>
}

const TIMEOUT_MS = 20_000
/** a login gets new models now and then */
const LIST_MS = 60 * 60_000
/** a skill somebody just wrote should show up soon */
const COMMANDS_MS = 60_000

/** Asks Claude Code itself, once per login: a transcript doesn't say, and a list here would be out of date with the next model. */
export function createModelFacts(opts: { queryFn: QueryFn; profiles: ClaudeProfiles; cwd: string; executable?: () => string | undefined }): ModelFacts {
  const known = new Map<string, { at: number; answer: Promise<unknown> }>()

  const ask = async <T>(profile: string, own: Options, question: (q: AgentQuery) => Promise<T>): Promise<T | null> => {
    const env = opts.profiles.env(profile)
    if (!env) return null
    const executable = opts.executable?.()
    let done = () => {}
    const open = new Promise<void>((r) => (done = r))
    const query = opts.queryFn({
      // nothing is said to the model: it only has to be there to be asked
      // eslint-disable-next-line require-yield
      prompt: (async function* () {
        await open
      })(),
      options: { cwd: opts.cwd, env, settingSources: [], persistSession: false, ...own, ...(executable ? { pathToClaudeCodeExecutable: executable } : {}) },
    })
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error('Claude Code didn’t answer')), TIMEOUT_MS)))
      return await Promise.race([question(query), late])
    } finally {
      clearTimeout(timer)
      done()
      query.close()
    }
  }

  const once = <T>(key: string, forMs: number, fn: () => Promise<T | null>): Promise<T | null> => {
    const has = known.get(key)
    if (has && Date.now() - has.at < forMs) return has.answer as Promise<T | null>
    const answer = fn().catch(() => null)
    const entry = { at: Date.now(), answer }
    known.set(key, entry)
    // not kept: the next one to look asks again
    void answer.then((n) => n === null && known.get(key) === entry && known.delete(key))
    return answer
  }

  return {
    window: (model, profile) =>
      once(`window ${profile} ${model}`, Infinity, async () => {
        const usage = await ask(profile, { model }, (q) => q.getContextUsage({ detail: 'summary' }))
        return usage && usage.maxTokens > 0 ? usage.maxTokens : null
      }),
    list: async (profile) =>
      (await once(`list ${profile}`, LIST_MS, async () => {
        const init = await ask(profile, {}, (q) => q.initializationResult())
        return init && init.models.length > 0 ? toModels(init.models) : null
      })) ?? [],
    commands: async (profile, cwd) =>
      (await once(`commands ${profile} ${cwd}`, COMMANDS_MS, async () => {
        // only to see what is there: nothing of it is run or connected
        const own: Options = { cwd, settingSources: ['user', 'project', 'local'], settings: { disableAllHooks: true }, strictMcpConfig: true, mcpServers: {} }
        const init = await ask(profile, own, (q) => q.initializationResult())
        return init && init.commands.length > 0 ? toTerminalCommands(init.commands) : null
      })) ?? [],
  }
}
