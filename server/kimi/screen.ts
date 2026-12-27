import { createHash } from 'node:crypto'
import { isEffort } from './reader.ts'
import type { KimiMode } from '../../src/host-sessions/protocol.ts'

export interface ScreenOption {
  /** the digit that picks it */
  key: string
  label: string
  /** where several can be picked: whether this one is */
  checked?: boolean
}

/** What it asks on its screen. */
export interface ScreenAsk {
  kind: 'ask'
  id: string
  /** all of it but the answers */
  text: string
  options: ScreenOption[]
  /** one of its own questions: how many there are, and which of them have an answer */
  question?: { done: boolean[]; /** all of them are answered: it only wants to know whether to send that */ review: boolean; /** it waits for words of one's own */ writing: boolean }
}

export type KimiScreen = (
  | ScreenAsk
  | {
      /** its message box is there, and gets what is typed */
      kind: 'box'
      draft: string
      working: boolean
      /** messages that wait below the conversation */
      queued: number
    }
  /** its list of models, with the one that Enter picks */
  | { kind: 'models'; id: string; text: string; working: boolean; at: string | null; levels: string[]; level: string | null }
  /** its list of permission modes */
  | { kind: 'modes'; id: string; text: string; working: boolean; at: string | null }
  /** a list, a panel, an editor: something that has to be closed first */
  | { kind: 'other'; id: string; text: string; working: boolean }
) & {
  /** as the line below the box says it */
  settings?: { mode: KimiMode; asksBy: Exclude<KimiMode, 'plan'> }
}

const RULE = /^\s*─{10,}\s*$/
const TOP = /^\s*╭[^╮]*╮\s*$/
const BOTTOM = /^\s*╰─+╯\s*$/
const SIDE = /^\s*│ ?(.*?)\s*│?\s*$/
const SPINNER = /^\s*[\u2801-\u28ff] \S/
const OPTION = /^\s*(?:[▶→❯] )?\s*(?:(\d)\. |\[(\d)\] |\[(.)\] )(\S.*)$/
const FOOT = /↑\/?↓ (?:select|navigate)|type answer|Type feedback|to confirm|↵ confirm/
// eslint-disable-next-line no-control-regex
const COLOR = /\u001b(?:\[[\d;:]*[A-Za-z]|\][^\u0007\u001b]*(?:\u0007|\u001b\\))/g
const MODES: [RegExp, Exclude<KimiMode, 'plan'>][] = [
  [/^Never Ask\b/, 'auto'],
  [/^Ask When Needed\b/, 'yolo'],
]
export const MODE_NAMES: Record<Exclude<KimiMode, 'plan'>, string> = { manual: 'Always Ask', yolo: 'Ask When Needed', auto: 'Never Ask' }

const idOf = (text: string) => createHash('sha1').update(text).digest('hex').slice(0, 16)

/** ` Ask When Needed plan  <model> thinking: high  …/work     <a tip>` */
function settingsOf(line: string): KimiScreen['settings'] {
  const words = line.trim()
  const asksBy = MODES.find(([re]) => re.test(words))?.[1] ?? 'manual'
  const rest = asksBy === 'manual' ? words : words.slice(MODE_NAMES[asksBy].length).trim()
  return { asksBy, mode: /^plan(?:\s|$)/.test(rest) ? 'plan' : asksBy }
}

/** What a window of Kimi Code shows, from its screen with the colors. */
export function readKimiScreen(ansi: string): KimiScreen {
  const lines = ansi.replace(COLOR, '').split('\n').map((l) => l.trimEnd())
  while (lines.length > 0 && !lines.at(-1)) lines.pop()
  const bottom = lines.findLastIndex((l) => BOTTOM.test(l))
  const top = lines.slice(0, Math.max(bottom, 0)).findLastIndex((l) => TOP.test(l))
  const rules = lines.flatMap((l, i) => (RULE.test(l) ? [i] : []))
  const last = rules.at(-1) ?? -1
  const working = (upTo: number) => lines.slice(0, Math.max(upTo, 0)).filter(Boolean).slice(-14).some((l) => SPINNER.test(l))
  // a box higher up is part of the conversation: a panel stands below it, between two lines
  if (top >= 0 && last < bottom) {
    const inside = lines.slice(top + 1, bottom).map((l) => SIDE.exec(l)?.[1] ?? l)
    if (/^[>!](?: |$)/.test(inside[0] ?? '')) {
      // behind a command stands what can follow it
      const draft = inside.map((l, i) => (i === 0 && l.startsWith('!') ? l : l.slice(2))).join('\n').trim().replace(/^(\/[\w:.-]+)\s{2,}[<[].*$/, '$1')
      const waits = last >= 0 && lines.slice(last + 1, top).some((l) => /ctrl-s to steer/.test(l)) ? lines.slice(last + 1, top).filter((l) => /^\s*❯ /.test(l)).length : 0
      // the list behind a command stands in between
      const status = lines.slice(bottom + 1).find((l) => l.trim() && !SIDE.test(l.trim().replace(/^[^│].*$/, '')) && !l.trim().startsWith('│'))
      return { kind: 'box', draft, working: working(waits > 0 ? last : top), queued: waits, ...(status ? { settings: settingsOf(status) } : {}) }
    }
  }
  const from = rules.at(-2) ?? -1
  const panel = last > from ? lines.slice(from + 1, last) : lines
  const text = panel.filter(Boolean).map((l) => l.trim()).join('\n')
  const busy = working(from)
  if (/^Select a model\b/m.test(text)) {
    const at = panel.map((l) => /^\s*❯ (\S.*?)\s*$/.exec(l)?.[1]).find(Boolean) ?? null
    const head = panel.findIndex((l) => /^\s*Thinking\b/.test(l))
    const thinking = head < 0 ? '' : (panel.slice(head + 1).find(Boolean) ?? '')
    const levels = thinking.replace(/[[\]]/g, ' ').trim().split(/\s{2,}/).filter(Boolean)
    return { kind: 'models', id: idOf(text), text, working: busy, at, levels, level: /\[ (.+?) \]/.exec(thinking)?.[1] ?? null }
  }
  if (/^Select permission mode\b/m.test(text)) return { kind: 'modes', id: idOf(text), text, working: busy, at: panel.map((l) => /^\s*❯ (\S.*?)(?: ← current)?\s*$/.exec(l)?.[1]).find(Boolean) ?? null }
  const listed = panel.flatMap((l, i) => {
    const m = OPTION.exec(l)
    return m ? [{ i, digit: m[1] ?? m[2], check: m[3], label: m[4].trim() }] : []
  })
  if (from >= 0 && listed.length > 0 && panel.slice(listed.at(-1)!.i + 1).some((l) => FOOT.test(l))) {
    const first = listed.findLastIndex((o) => o.digit === '1' || (o.check !== undefined && o === listed.find((x) => x.check !== undefined)))
    const mine = listed.slice(Math.max(first, 0))
    const options = mine.map((o, n): ScreenOption => ({ key: o.digit ?? String(n + 1), label: o.label, ...(o.check === undefined ? {} : { checked: o.check.trim() !== '' }) }))
    const said = panel.slice(0, mine[0].i).filter(Boolean).map((l) => l.trim())
    const tabs = said.find((l) => /\bSubmit$/.test(l) && /\([✓○]\)|^\S/.test(l))
    const question = /^question$/i.test(said[0] ?? '') && tabs !== undefined
    const done = question ? [...tabs!.replace(/\s*Submit$/, '').matchAll(/(?:\((.)\)\s*)?(\S+(?: \S+)*)/g)].map((m) => m[1] === '✓') : []
    return {
      kind: 'ask',
      id: idOf([...said, ...options.map((o) => o.label)].join('\n')),
      text: said.join('\n').replace(/^▶ /gm, ''),
      options,
      ...(question ? { question: { done, review: said.some((l) => l.startsWith('Ready to submit')), writing: panel.some((l) => /Type your answer|type answer/.test(l)) } } : {}),
    }
  }
  return { kind: 'other', id: idOf(text), text, working: busy }
}

export const levelOf = (label: string | null) => (label && isEffort(label.toLowerCase()) ? label.toLowerCase() : null)
