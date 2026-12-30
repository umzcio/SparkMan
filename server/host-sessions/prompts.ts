import { MAX_PROMPT_TEXT, MAX_PROMPT_TITLE, MAX_PROMPTS, type Prompt, type PromptBody } from '../../src/host-sessions/protocol.ts'
import { SavedList } from './saved-list.ts'

const isPrompt = (v: unknown): v is Prompt => {
  const p = v as Partial<Prompt> | null
  return typeof p === 'object' && p !== null && typeof p.id === 'string' && typeof p.title === 'string' && typeof p.text === 'string'
}

/** What is wrong with a prompt somebody wants to save; null when nothing is. */
export function promptError(body: unknown): string | null {
  const b = body as Partial<Record<keyof PromptBody, unknown>> | null
  if (typeof b !== 'object' || b === null) return 'A prompt needs a title and a text'
  if (typeof b.title !== 'string' || !b.title.trim() || b.title.trim().length > MAX_PROMPT_TITLE) return `A title has 1 to ${MAX_PROMPT_TITLE} characters`
  if (typeof b.text !== 'string' || !b.text.trim() || b.text.length > MAX_PROMPT_TEXT) return `A prompt has 1 to ${MAX_PROMPT_TEXT.toLocaleString('en-US')} characters`
  if (b.at !== undefined && !(Number.isInteger(b.at) && (b.at as number) >= 0)) return 'at must be a place in the list'
  return null
}

/** The saved prompts: the same ones on every device, for Claude and for Codex. */
export class PromptStore extends SavedList<Prompt> {
  constructor(file: string) {
    super(file, isPrompt, 'prompts', MAX_PROMPTS)
  }

  save(body: PromptBody, id?: string): Prompt[] | null {
    return this.put({ title: body.title.trim(), text: body.text.trim() }, id, body.at)
  }
}
