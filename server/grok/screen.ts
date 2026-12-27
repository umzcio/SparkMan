import { createHash } from 'node:crypto'
import type { GrokMode } from '../../src/host-sessions/protocol.ts'

export interface ScreenOption {
  /** what picks it; none for one that no key picks */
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
  /** the keys go somewhere else until Tab is pressed */
  away: boolean
  /** one of its own questions: the how manieth it is, and whether it waits for words of one's own */
  question?: { at: number; of: number; writing: boolean }
  /** it wants to know whether to go ahead with its plan */
  plan?: boolean
  /** what is written about that plan so far */
  draft?: string
}

export type GrokScreen = (
  | ScreenAsk
  | {
      /** its message box is there, and gets what is typed */
      kind: 'box'
      draft: string
      working: boolean
      /** messages that wait below the conversation */
      queued: number
      /** the keys go to those */
      picking?: boolean
      /** or up into the conversation */
      away?: boolean
      /** the last thing that stands there is why it gave up */
      failed?: string
    }
  /** a panel, a list, an editor: something that has to be closed first */
  | { kind: 'other'; id: string; text: string; working: boolean }
) & {
  /** as the line below the box says it */
  settings?: { mode: GrokMode; /** how much it asks about once it is done planning or answering */ behind: GrokMode; model: string }
}

const TOP = /^\s*╭[─ ]*(?:.*?─)?╮\s*$/
const BOTTOM = /^\s*╰─+(?: (.+?) ─+)?╯\s*$/
const SIDE = /^\s*│ ?(.*?)\s*│?\s*$/
const BAR = /^\s*┃ ?(.*?)\s*$/
const WORKING = /\[stop\]\s*$/
const OPTION = /^\s*([\dz])? *(?:\(([○●])\)|\[([ x])\]) (\S.*)$/
const PLACEHOLDER = 'Build anything'
const HINT = /^(?:←\/→ widen|Permission mode:)/
// eslint-disable-next-line no-control-regex
const COLOR = /\u001b(?:\[[\d;:]*[A-Za-z]|\][^\u0007\u001b]*(?:\u0007|\u001b\\))/g
const MODES: Record<string, GrokMode> = { plan: 'plan', ask: 'ask', 'auto-review': 'auto-review', 'always-approve': 'always-approve' }

const idOf = (text: string) => createHash('sha1').update(text).digest('hex').slice(0, 16)

/** `Fake One (low) · plan · auto-review` */
function settingsOf(words: string): NonNullable<GrokScreen['settings']> {
  const [model, ...marks] = words.split(' · ')
  const modes = marks.flatMap((m) => MODES[m.replace(/ approval$/, '')] ?? [])
  // while it plans or only answers, the other one is what comes back afterwards
  const [mode = 'default', behind = mode === 'plan' || mode === 'ask' ? 'default' : mode] = modes
  return { model: model.trim(), mode, behind }
}

/** What a window of Grok Build shows, from its screen with the colors. */
export function readGrokScreen(ansi: string): GrokScreen {
  const lines = ansi.replace(COLOR, '').split('\n').map((l) => l.trimEnd())
  while (lines.length > 0 && !lines.at(-1)) lines.pop()
  const working = (upTo: number) => lines.slice(0, Math.max(upTo, 0)).filter(Boolean).slice(-14).some((l) => WORKING.test(l))
  const bottom = lines.findLastIndex((l) => BOTTOM.test(l))
  const top = lines.slice(0, Math.max(bottom, 0)).findLastIndex((l) => TOP.test(l))
  const bar = lines.findLastIndex((l) => BAR.test(l))
  const foot = lines.slice(Math.max(bottom, bar) + 1).join(' ')
  // what it asks stands where the box would be
  if (bar > bottom) {
    let from = bar
    while (from > 0 && BAR.test(lines[from - 1])) from--
    const block = lines.slice(from, bar + 1).map((l) => BAR.exec(l)![1])
    const first = block.findIndex((l) => OPTION.test(l))
    if (first >= 0) {
      const nav = block.find((l) => /navigate · /.test(l))
      const options = block.slice(first).flatMap((l): ScreenOption[] => {
        const m = OPTION.exec(l)
        return m ? [{ key: m[1] ?? '', label: m[4].trim(), ...(m[3] === undefined ? {} : { checked: m[3] === 'x' }) }] : []
      })
      const text = block.slice(0, first).map((l) => l.replace(/^\s*[›│┆] ?/, '').replace(/·$/, '').trim()).filter((l) => l && !HINT.test(l)).join('\n')
      const [, at, of] = /\[(\d+)\/(\d+)\]/.exec(nav ?? '') ?? [null, '1', '1']
      return {
        kind: 'ask',
        id: idOf([text, ...options.filter((o) => o.checked === undefined).map((o) => o.label)].join('\n')),
        text,
        options,
        away: /\bTab:(?:question|permission)\b/.test(foot),
        ...(nav === undefined ? {} : { question: { at: Number(at), of: Number(of), writing: /\bEnter:submit\b.*\bEsc:back\b/.test(foot) } }),
      }
    }
  }
  if (top >= 0) {
    const inside = lines.slice(top + 1, bottom).map((l) => SIDE.exec(l)?.[1] ?? l)
    const words = BOTTOM.exec(lines[bottom])?.[1]
    const settings = words ? { settings: settingsOf(words) } : {}
    if (words && /(?:^| · )plan approval(?: · |$)/.test(words)) {
      const over = lines.slice(0, top).findLastIndex((l) => /^\s*╭─.*\bplan\.md\b.*╮\s*$/.test(l))
      const plan = lines.slice(over + 1, top - 1).map((l) => SIDE.exec(l)?.[1] ?? '').join('\n').replace(/─{10,}[^]*$/, '').replace(/\n\s*Plan revision sent\s*$/, '').trim()
      const written = inside.map((l) => l.replace(/^❯? ?/, '')).join('\n').trim()
      return { kind: 'ask', id: idOf(plan), text: plan, options: [], away: /\bTab:plan\b/.test(foot), plan: true, ...(written && written !== PLACEHOLDER ? { draft: written } : {}), ...settings }
    }
    // a panel on top of the conversation gets the keys
    const panel = lines.slice(0, top).findLastIndex((l) => /\[✗\]\s*─?┐/.test(l))
    if (panel >= 0) {
      const text = lines.slice(panel, top).flatMap((l) => /│ ?(.*?)\s*│[^│]*$/.exec(l)?.[1].trim() || []).join('\n')
      return { kind: 'other', id: idOf(text.split('\n')[0] ?? ''), text, working: working(panel), ...settings }
    }
    if (/^❯(?: |$)/.test(inside[0] ?? '')) {
      const text = inside.map((l) => l.slice(2)).join('\n').trim()
      // behind a command stands what can follow it; what it proposes to write isn't written
      const draft = text === PLACEHOLDER || /accept suggestion/.test(foot) ? '' : text.replace(/^(\/[\w:.-]+(?: \S+)*?)\s+[<[][^]*$/, '$1')
      const queued = lines.slice(0, top).flatMap((l) => /^\s*[▾▸] Queued (\d+)\b/.exec(l)?.[1] ?? []).map(Number).at(-1) ?? 0
      const above = lines.slice(0, top).filter(Boolean)
      const failed = BAR.exec(above.at(-1) ?? '')?.[1].trim()
      return { kind: 'box', draft, working: working(top), queued, ...(/\bx:delete row\b/.test(foot) ? { picking: true } : {}), ...(/\bSpace:prompt\b/.test(foot) ? { away: true } : {}), ...(failed ? { failed } : {}), ...settings }
    }
  }
  const text = lines.filter(Boolean).slice(-20).map((l) => l.trim()).join('\n')
  return { kind: 'other', id: idOf(text), text, working: working(lines.length) }
}
