/** A title as the gateway's name for the model: "Atlas 70B (new)" → "Atlas-70B-new". '' when nothing is left of it. */
export const publicId = (title: string): string => title.trim().replace(/[^A-Za-z0-9._]+/g, '-').replace(/^[-.]+|[-.]+$/g, '')

/** What a library folder, a repository or a model's name says about who made it: a Hugging Face organization. */
const MAKERS: [RegExp, string][] = [
  [/deepseek/i, 'deepseek-ai'],
  [/mistral|devstral|magistral|ministral/i, 'mistralai'],
  [/qwen|qwq/i, 'Qwen'],
  [/\bglm|z\.?ai(-org)?\b/i, 'zai-org'],
  [/gpt-?oss|openai/i, 'openai'],
  [/nemotron|nvidia/i, 'nvidia'],
  [/gemma|google/i, 'google'],
  [/llama/i, 'meta-llama'],
  [/kimi|moonshot/i, 'moonshotai'],
  [/minimax/i, 'MiniMaxAI'],
  [/thinking-?machines|inkling/i, 'thinkingmachines'],
  [/nous-?research|hermes/i, 'NousResearch'],
  [/\bphi-?\d|microsoft/i, 'microsoft'],
]

/** the organizations told from names, whose logos SparkMan may fetch */
export const KNOWN_MAKERS: ReadonlySet<string> = new Set(MAKERS.map(([, org]) => org))

/** The first of `texts` that names a maker decides, so the surest comes first. */
export function makerOf(...texts: (string | null | undefined)[]): string | null {
  for (const t of texts) {
    const hit = t && MAKERS.find(([re]) => re.test(t))
    if (hit) return hit[1]
  }
  return null
}
