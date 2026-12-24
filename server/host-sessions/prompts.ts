import { randomUUID } from 'node:crypto'
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { MAX_PROMPT_TEXT, MAX_PROMPT_TITLE, MAX_PROMPTS, type Prompt, type PromptBody } from '../../src/host-sessions/protocol.ts'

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

/** The saved prompts, in one file on the host: the same ones on every device, for Claude and for Codex. */
export class PromptStore {
  private readonly file: string

  constructor(file: string) {
    this.file = file
  }

  list(): Prompt[] {
    let text: string
    try {
      text = readFileSync(this.file, 'utf8')
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw err
    }
    // a file that can't be read must not be taken for an empty one, and then be written over
    const all: unknown = JSON.parse(text)
    if (!Array.isArray(all) || !all.every(isPrompt)) throw new Error(`${this.file} isn’t a list of prompts`)
    return all
  }

  /** Adds one, or changes the one named `id`; null when that is gone. */
  save(body: PromptBody, id?: string): Prompt[] | null {
    const all = this.list()
    const was = id === undefined ? all.length : all.findIndex((p) => p.id === id)
    if (was < 0) return null
    if (id === undefined && all.length >= MAX_PROMPTS) throw new RangeError(`There is room for ${MAX_PROMPTS} prompts. Delete one first.`)
    all.splice(was, 1)
    all.splice(body.at ?? was, 0, { id: id ?? randomUUID(), title: body.title.trim(), text: body.text.trim() })
    return this.write(all)
  }

  remove(id: string): Prompt[] {
    return this.write(this.list().filter((p) => p.id !== id))
  }

  private write(all: Prompt[]): Prompt[] {
    mkdirSync(path.dirname(this.file), { recursive: true })
    const next = `${this.file}.next`
    writeFileSync(next, `${JSON.stringify(all, null, 2)}\n`, { mode: 0o600 })
    chmodSync(next, 0o600)
    renameSync(next, this.file)
    return all
  }
}
