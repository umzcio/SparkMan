import { createHash } from 'node:crypto'
import { isAntigravityMode, type AntigravityMode } from '../../src/host-sessions/protocol.ts'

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
  /** what stands below them: the words that were written, and which keys do what */
  after: string
  /** one of its own questions, and which of them */
  question?: { at: number; of: number }
}

export type AgyScreen = (
  | ScreenAsk
  | {
      /** its message box is there, and gets what is typed */
      kind: 'box'
      draft: string
      working: boolean
      /** somebody stopped the last turn */
      interrupted: boolean
    }
  /** a list, a panel, an editor: something that has to be closed first */
  | { kind: 'other'; id: string; text: string; working: boolean }
) & {
  /** as the last line says it; left out when there is no room for it. The model isn't there before the first message */
  settings?: { mode: AntigravityMode; model: string | null; effort: string | null }
}

const RULE = /^─{10,}$/
const OPTION = /^\s*(?:> )?\s*(\d)\. (?:\[(.)\] )?(\S.*)$/
const SPINNER = /^\s*[\u2801-\u28ff] \S/
/** stands in the empty box in gray, and nobody wrote it */
// eslint-disable-next-line no-control-regex
const GRAY = /^((?:\u001b\[[\d;]*m)*>(?:\u001b\[[\d;]*m)*) \u001b\[90m.*$/gm
const HINT = /^(?:Plan|Accept-edits) mode: [^\n]*(?:\(shift\+tab to cycle\)|\.\.\.)$/
// eslint-disable-next-line no-control-regex
const COLOR = /\u001b\[[\d;:]*[A-Za-z]/g
const EFFORT = /^(?:none|low|medium|high|xhigh|max)$/

const idOf = (text: string) => createHash('sha1').update(text).digest('hex').slice(0, 16)

/** `esc to cancel      accept-edits · Gemini Neon · low · ⚑ 1 needs you · alt+[ agents` */
function settingsOf(line: string, wide: boolean): AgyScreen['settings'] {
  const parts = (/(?:^|\s{2,})(\S+(?: \S+)*)$/.exec(line)?.[1] ?? '').split(' · ').filter((p) => !p.startsWith('⚑') && !p.startsWith('alt+'))
  const mode = isAntigravityMode(parts[0]) ? (parts.shift() as AntigravityMode) : 'default'
  const effort = parts.length > 1 && EFFORT.test(parts.at(-1)!) ? parts.pop()! : null
  if (parts.length === 1 && /^[A-Z]/.test(parts[0])) return { mode, model: parts[0], effort }
  // nothing was said yet; a narrow window leaves it out as well
  return line.startsWith('? for shortcuts') && (parts.length === 0 || parts[0] === '? for shortcuts') && wide ? { mode, model: null, effort: null } : undefined
}

/** What a window of the Antigravity CLI shows, from its screen with the colors. */
export function readAgyScreen(ansi: string): AgyScreen {
  const lines = ansi.replace(GRAY, '$1').replace(COLOR, '').split('\n').map((l) => l.trimEnd())
  while (lines.length > 0 && !lines.at(-1)) lines.pop()
  const settings = settingsOf(lines.at(-1) ?? '', lines.some((l) => l.length >= 70 && RULE.test(l)))
  const more = settings ? { settings } : {}
  const rules = lines.flatMap((l, i) => (RULE.test(l) ? [i] : []))
  const [top, bottom] = [rules.at(-2) ?? -1, rules.at(-1) ?? -1]
  const below = lines.slice(bottom + 1).filter(Boolean)
  const working = lines.slice(0, Math.max(top, 0)).filter(Boolean).slice(-12).some((l) => SPINNER.test(l))
  // a list of commands or files stands below the box while one is typed, and takes the Enter
  if (top >= 0 && below.length <= 1 && /^>(?: |$)/.test(lines[top + 1] ?? '')) {
    const said = lines.slice(0, top).filter(Boolean)
    return { kind: 'box', draft: lines.slice(top + 1, bottom).map((l) => l.slice(2)).join('\n').trim().replace(HINT, ''), working, interrupted: /^\s*⎿\s+Interrupted\b/.test(said.at(-1) ?? ''), ...more }
  }
  const all = lines.flatMap((l, i) => {
    const m = OPTION.exec(l)
    return m && i > bottom ? [{ i, key: m[1], checked: m[2], label: m[3] }] : []
  })
  const first = all.findLastIndex((o) => o.key === '1')
  const listed = first < 0 ? [] : all.slice(first).filter((o, n) => o.key === String(n + 1))
  const shown = lines.slice(Math.max(bottom, 0)).filter((l) => l && !RULE.test(l))
  if (listed.length > 0 && lines.slice(listed.at(-1)!.i + 1).some((l) => /↑\/↓ Navigate|\benter (?:Submit|Select)\b/.test(l))) {
    const text = lines.slice(bottom + 1, listed[0].i).filter(Boolean).map((l) => l.trim()).join('\n')
    const title = lines.slice(0, bottom).findLast(Boolean)?.trim() ?? ''
    const [, at, of] = /^Question (\d+)\/(\d+): /m.exec(text) ?? []
    const options = listed.map(({ i, key, checked, label }) => {
      let whole = label
      // one that didn't fit goes on below, as far left as it gets
      for (let n = i + 1; lines[n] && !OPTION.test(lines[n]) && !/^\s*(?:Your answer:|↑\/↓ )/.test(lines[n]); n++) whole += ` ${lines[n].trim()}`
      return { key, label: whole, ...(checked === undefined ? {} : { checked: checked.trim() !== '' }) }
    })
    return { kind: 'ask', id: idOf([title, text, ...options.map((o) => o.label)].join('\n')), text, options, after: lines.slice(listed.at(-1)!.i + 1).join('\n'), ...(at ? { question: { at: Number(at), of: Number(of) } } : {}), ...more }
  }
  const text = shown.slice(0, -1).join('\n')
  return { kind: 'other', id: idOf(text), text, working, ...more }
}
