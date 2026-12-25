import { labelOf, labelText } from '../../src/host-sessions/steps.ts'

const BODY = 240
const TITLE = 60

export const shorten = (s: string, most: number): string => {
  const one = s.replace(/\s+/g, ' ').trim()
  if (one.length <= most) return one
  const cut = one.slice(0, most - 1)
  const word = cut.lastIndexOf(' ')
  return `${(word > most * 0.6 ? cut.slice(0, word) : cut).replace(/[\p{Surrogate}\s,;:.]+$/u, '')}…`
}

/** The beginning of an answer, without the signs that only mean something to a page. */
export function plain(markdown: string): string {
  const text = markdown
    .replace(/```[\s\S]*?(?:```|$)/g, ' ')
    .replace(/^\s*\|.*$/gm, ' ')
    .replace(/^\s*(?:#{1,6}|>)\s+/gm, '')
    .replace(/^\s*(?:[-*_]\s*){3,}$/gm, ' ')
    .replace(/^\s*[-*+]\s+/gm, '• ')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__)(\S(?:.*?\S)?)\1/g, '$2')
    .replace(/(^|[\s(])[*_](\S(?:.*?\S)?)[*_](?=[\s).,:;!?]|$)/gm, '$1$2')
    .replace(/`([^`]*)`/g, '$1')
  return shorten(text, BODY)
}

export const nameOf = (title: string): string => shorten(title, TITLE)

/** What an agent asks, in the words of its own question where there is one. */
export function askText(tool: { name: string; input: Record<string, unknown> } | null): string {
  if (!tool) return 'It waits for you.'
  const { name, input } = tool
  if (name === 'AskUserQuestion') {
    const first = (Array.isArray(input.questions) ? input.questions[0] : undefined) as { question?: unknown } | undefined
    return typeof first?.question === 'string' && first.question.trim() ? shorten(first.question, BODY) : 'It has a question for you.'
  }
  if (name === 'ExitPlanMode') return 'It has a plan and waits for your OK.'
  return shorten(`Wants your OK: ${labelText(labelOf({ name, input }))}`, BODY)
}
