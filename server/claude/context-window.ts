import type { ClaudeProfiles } from './profiles.ts'
import type { QueryFn } from './types.ts'

/** How many tokens fit into the context of a model under a login; null when Claude Code can't say. */
export type ContextWindows = (model: string, profile: string) => Promise<number | null>

const TIMEOUT_MS = 20_000

/** Asks Claude Code itself, once per model and login: a transcript doesn't say, and a list here would be out of date with the next model. */
export function createContextWindows(opts: { queryFn: QueryFn; profiles: ClaudeProfiles; cwd: string; executable?: () => string | undefined }): ContextWindows {
  const known = new Map<string, Promise<number | null>>()

  const ask = async (model: string, profile: string): Promise<number | null> => {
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
      options: { cwd: opts.cwd, model, env, settingSources: [], persistSession: false, ...(executable ? { pathToClaudeCodeExecutable: executable } : {}) },
    })
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error('Claude Code didn’t answer')), TIMEOUT_MS)))
      const { maxTokens } = await Promise.race([query.getContextUsage({ detail: 'summary' }), late])
      return maxTokens > 0 ? maxTokens : null
    } finally {
      clearTimeout(timer)
      done()
      query.close()
    }
  }

  return (model, profile) => {
    const key = `${profile} ${model}`
    let answer = known.get(key)
    if (!answer) {
      answer = ask(model, profile).catch(() => null)
      known.set(key, answer)
      // not kept: the next one to look asks again
      void answer.then((n) => n === null && known.delete(key))
    }
    return answer
  }
}
