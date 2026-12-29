import { createHash } from 'node:crypto'
import { EFFORTS, TERMINAL_WRITE, type ClaudeMode, type Effort, type TerminalKey, type TerminalOption, type TerminalScreen } from '../../src/host-sessions/protocol.ts'
import { BusyError } from '../host-sessions/host-session.ts'
import type { Tmux } from '../host-sessions/tmux.ts'

/** A permission mode that a window doesn't go through: which ones it does depends on the model, and on how wide it was at its start. */
export class NotOfferedError extends BusyError {}

interface Line {
  text: string
  /** the same without what is printed faintly: hints and suggestions, which nobody wrote */
  written: string
}

/** One line of `capture-pane -e`: its text, and which of it is faint. */
// eslint-disable-next-line no-control-regex
const ESCAPE = /\u001b(?:\[([0-9;:?]*)[ -/]*([@-~])|\][^\u0007\u001b]*(?:\u0007|\u001b\\)|.)/g

function parseLines(ansi: string): Line[] {
  let faint = false
  return ansi.split('\n').map((raw) => {
    const line: Line = { text: '', written: '' }
    const add = (s: string) => {
      line.text += s
      line.written += faint ? ' '.repeat(s.length) : s
    }
    let at = 0
    for (const m of raw.matchAll(ESCAPE)) {
      add(raw.slice(at, m.index))
      at = m.index + m[0].length
      if (m[2] !== 'm') continue
      const codes = (m[1] || '0').split(';')
      for (let i = 0; i < codes.length; i++) {
        // a color: 38;5;<n> or 38;2;<r>;<g>;<b>
        if (codes[i] === '38' || codes[i] === '48' || codes[i] === '58') i += codes[i + 1] === '5' ? 2 : codes[i + 1] === '2' ? 4 : 0
        else if (codes[i] === '2') faint = true
        else if (codes[i] === '0' || codes[i] === '22' || codes[i] === '') faint = false
      }
    }
    add(raw.slice(at))
    return line
  })
}

/**
 * Lines from the left edge: Claude Code draws them around its message box, and above what it asks. While somebody goes back
 * through earlier messages with the arrow keys, the one above the box says how far: `─── History 15/27 ───`.
 */
const RULE = /^(?:[─▔]{10,}|─+ History (\d+)\/(\d+) ─)/
const OPTION = /^\s*(?:❯\s*)?(\d)\.\s+(?:\[([^\]])\]\s*)?(\S.*?)\s*$/
/** options that want some words of one's own */
const WORDS = /^(?:Type something|Tell Claude what)/i

/** Letters and digits only: a window breaks lines anywhere, and draws other characters its own way. */
const squeeze = (s: string) => s.replace(/[^\p{L}\p{N}]+/gu, '')
const PASTED = /\[Pasted text #\d+/

export interface PaneScreen extends TerminalScreen {
  /** what stands in the message box, unsent */
  draft: string
  /** a half-written message was set aside before */
  stashed: boolean
  /** what stands above the last line across: the end of a message that is taller than the window */
  above: string
  /** what is in the line of a screen with a `field`; Claude Code shows a code as stars, except for its end */
  typed?: string
  /** the same as `draft`, without the breaks the window made in it */
  whole?: string
  /** how many times arrow down leads from the earlier message that stands in the box back to what was being written */
  back?: number
}

/** goes on from a list where several can be picked */
const NEXT = 'next'
const GOES_ON = /^\s*(❯\s*)?((?:Next|Submit)\b.*)$/

const ROW = 'row:'

/**
 * A list without numbers, as Claude Code has at its start (`❯ No, exit`): one line has the mark, the others stand below
 * each other with it, and only the arrow keys and Enter pick one.
 */
function rowsOf(lines: string[]): { options: TerminalOption[]; asked?: number } {
  const mark = lines.findLastIndex((l) => /^\s*❯ \S/.test(l))
  if (mark < 0 || !lines.slice(mark + 1).some((l) => /^\s*enter to confirm\b/i.test(l))) return { options: [] }
  const indent = lines[mark].indexOf('❯') + 2
  const isRow = (l: string | undefined) => l !== undefined && l.length > indent && !l.slice(0, indent).trim() && l[indent] !== ' '
  let first = mark
  let last = mark
  while (isRow(lines[first - 1])) first--
  while (isRow(lines[last + 1])) last++
  return { asked: first, options: lines.slice(first, last + 1).map((l, i) => ({ key: `${ROW}${i}`, label: l.slice(indent).trim(), ...(first + i === mark ? { here: true } : {}) })) }
}

/** The numbered options at the end; a plan above them can have numbers of its own. `width`: where the window breaks lines. */
function optionsOf(lines: string[], width: number): { options: TerminalOption[]; asked?: number } {
  const found = lines.flatMap((l, i) => {
    const m = OPTION.exec(l)
    return m ? [{ i, key: m[1], checked: m[2], label: m[3] }] : []
  })
  const first = found.findLastIndex((o) => o.key === '1')
  if (first < 0) return rowsOf(lines)
  const listed = found.slice(first).filter((o, n) => o.key === String(n + 1))
  // some options come with a preview beside them
  const asked = lines.slice(listed[0].i).some((l) => /[│┌└]/.test(l)) ? {} : { asked: listed[0].i }
  const options: TerminalOption[] = listed.map(({ i, key, checked, label }) => {
    let whole = label
    let end = i + 1
    // a label that didn't fit goes on in the next line; a short one there is its description
    for (let at = i; lines[at + 1]?.trim() && !OPTION.test(lines[at + 1]) && lines[at].length + 1 + lines[at + 1].trim().split(' ')[0].length >= width; at++) {
      whole += ` ${lines[at + 1].trim()}`
      end = at + 2
    }
    // further in than the option itself; the line that goes on isn't one of them
    const hint: string[] = []
    for (; /^ {5,}\S/.test(lines[end] ?? '') && !GOES_ON.test(lines[end]) && !OPTION.test(lines[end]); end++) hint.push(lines[end].trim())
    return { key, label: whole.replace(/\s{2,}/g, '  '), ...(checked === undefined ? {} : { checked: checked.trim() !== '' }), ...(WORDS.test(label) ? { words: true } : {}), ...(hint.length > 0 ? { hint: hint.join(' ') } : {}) }
  })
  if (!options.some((o) => o.checked !== undefined)) return { options, ...asked }
  // where several can be picked, a line below the last one goes on
  const next = lines.slice(listed.at(-1)!.i + 1).flatMap((l) => GOES_ON.exec(l) ?? [])
  return { options: next.length > 0 ? [...options, { key: NEXT, label: next[2].trim(), ...(next[1] ? { here: true } : {}) }] : options, ...asked }
}

/** A line to write or paste into, as `/login` has for its code: what stands above it, and what is in it so far. */
function fieldOf(lines: string[]): { field: string; typed: string; asked: number } | null {
  const at = lines.findLastIndex((l) => /^\s*>(?:\s|$)/.test(l))
  const field = lines[at - 1]?.trim()
  if (!field) return null
  const end = lines.findIndex((l, i) => i > at && !l.trim())
  const below = end < 0 ? [] : lines.slice(end).filter((l) => l.trim())
  // only the keys that close it are below; anything else is a quote in a text
  if (below.length === 0 || below.length > 2 || !/\besc to\b/i.test(below[0])) return null
  return { field, typed: lines.slice(at, end).join('').replace(/^\s*>/, '').trim(), asked: at - 1 }
}

// eslint-disable-next-line no-control-regex
const LINK = /\u001b\]8;[^;]*;(https:\/\/[^\u0007\u001b]+)/

/** What Claude Code calls its permission modes below the message box: `⏵⏵ accept edits on (shift+tab to cycle)`. */
const MODES: Record<string, ClaudeMode> = { 'manual mode': 'default', 'accept edits': 'acceptEdits', 'plan mode': 'plan', 'auto mode': 'auto', 'don’t ask': 'dontAsk', 'bypass permissions': 'bypassPermissions' }
const MODE = new RegExp(`^\\s*[^\\w\\s]+\\s+(${Object.keys(MODES).join('|')}) on\\b`)

const nameOf = (mode: ClaudeMode): string => Object.keys(MODES).find((k) => MODES[k] === mode) ?? mode
/** tmux's own search in a window, for the first answer of a question with the mark on it */
const ASKED = '#{C/r:^ ❯ 1\\. }'

function modeOf(lines: Line[]): ClaudeMode | undefined {
  for (const l of lines) {
    const m = MODE.exec(l.text.replace("'", '’'))
    if (m) return MODES[m[1]]
  }
  return undefined
}

/** What `/model` opens: one model per line, a mark on one of them, and how hard that one thinks. */
export interface ModelMenu {
  rows: Array<{ label: string; here: boolean; /** the line older models are folded behind */ folded: boolean }>
  effort: string | null
  /** has a key that leaves the default for new sessions alone */
  once: boolean
}

const MODEL_ROW = /^\s*(❯)?\s*(?:\d+\.|([▸▾]))\s+(\S.*?)(?: ✔)?(?:\s{2,}.*)?$/
const MODEL_EFFORT = /^\s*\S\s+(\w+) effort\b.*←\/→/

export function readModelMenu(lines: string[]): ModelMenu | null {
  if (!/^\s*Select model\s*$/.test(lines[0] ?? '')) return null
  const rows = lines.flatMap((l) => {
    const m = MODEL_ROW.exec(l)
    return m ? [{ label: m[3], here: m[1] !== undefined, folded: m[2] === '▸' }] : []
  })
  return { rows, effort: lines.flatMap((l) => MODEL_EFFORT.exec(l)?.[1].toLowerCase() ?? [])[0] ?? null, once: lines.some((l) => /\bs to use this session only\b/.test(l)) }
}

/** `/btw` answers in a column beside the chat, or in a box below it, with a message box of its own: that one gets the keys. */
const SIDE = /│\s+esc to go back ·/

/** What stands in there, down to its message box; null when there is none. `top`: where the main message box starts. */
function sideOf(lines: string[], top: number): string[] | null {
  const foot = lines.findLastIndex((l, i) => i < top && i >= top - 4 && SIDE.test(l))
  if (foot < 0) return null
  const edge = lines[foot].search(SIDE)
  const its: string[] = []
  for (let i = foot - 1; i >= 0; i--) {
    // wide characters before it make a line shorter
    const at = lines[i].lastIndexOf('│', edge)
    if (at < 0 || edge - at > 12) break
    its.unshift(lines[i].slice(at + 1).replace(/\s*[│✕]?\s*$/, ''))
  }
  const across = (l: string) => /^\s*─{10,}/.test(l)
  // the column has a line below its message box, too
  while (its.length > 0 && (across(its.at(-1)!) || !its.at(-1))) its.pop()
  const box = its.findLastIndex(across)
  return box < 0 ? its : its.slice(0, box)
}

/** What stands in a box this wide, without the breaks that are only there because a line was full. */
export function unwrapped(box: string[], width: number): string {
  let out = ''
  box.forEach((l, i) => {
    const text = l.trimEnd()
    const before = box[i - 1]?.trimEnd()
    if (before === undefined) out = text
    // the next word had no room any more, or the word itself was too long for a line
    else if (before.length >= width - 1 && text) out += `${/ $/.test(box[i - 1].slice(0, width)) ? ' ' : ''}${text}`
    else if (text && before && before.length + 1 + text.split(' ')[0].length >= width) out += ` ${text}`
    else out += `\n${text}`
  })
  return out.trim()
}

/** What a Claude Code window shows: its message box, or something that has to be answered or closed first. */
export function readScreen(ansi: string): PaneScreen {
  const lines = parseLines(ansi)
  const rules = lines.flatMap((l, i) => (RULE.test(l.text) ? [i] : []))
  const last = rules.at(-1)
  const top = rules.at(-2)
  const boxed = last !== undefined && top !== undefined && /^[❯!]/.test(lines[top + 1].text)
  const above = last === undefined ? '' : lines.slice(0, last).map((l) => l.written).join('\n')
  const side = boxed ? sideOf(lines.slice(0, top).map((l) => l.text), top) : null
  // the session's agents are listed below; a hollow mark means that one of them is on screen, and would get the message
  if (boxed && !side && !lines.slice(last + 1).some((l) => /^\s*◯ main\b/.test(l.text))) {
    const box = lines.slice(top + 1, last).map((l) => l.written.slice(2))
    // what stands in it is meant for the shell: the mark is part of it, as it was typed
    const shell = lines[top + 1].text.startsWith('!') ? '!' : ''
    const mode = modeOf(lines.slice(last + 1))
    const [, at, of] = RULE.exec(lines[top].text) ?? []
    return { ready: true, ...(at ? { back: Number(of) - Number(at) + 1 } : {}), id: '', lines: [], options: [], draft: shell + box.join('\n').trim(), whole: shell + unwrapped(box, lines[last].text.trimEnd().length - 2), stashed: /\bstashed\s*$/.test(lines[top - 1]?.text ?? ''), above, ...(mode ? { mode } : {}) }
  }
  const shown = side ?? lines.slice(last !== undefined && !boxed ? last + 1 : 0).map((l) => l.text.trimEnd())
  while (shown.length > 0 && !shown[0]) shown.shift()
  while (shown.length > 0 && !shown[shown.length - 1]) shown.pop()
  // the empty part of a window below a long plan isn't worth a screenful here
  const text = shown.slice(-60).filter((l, i, all) => l || all[i - 1])
  // what a subagent on screen has numbered isn't an answer to anything
  const found = boxed ? { options: [] } : optionsOf(text, last === undefined ? Infinity : lines[last].text.trimEnd().length)
  const its = boxed || found.options.length > 0 ? null : fieldOf(text)
  const link = its && LINK.exec(ansi.split('\n').slice((last ?? -1) + 1).join('\n'))?.[1]
  const indent = Math.min(...text.filter(Boolean).map((l) => /^ */.exec(l)![0].length))
  const flush = text.map((l) => l.slice(Number.isFinite(indent) ? indent : 0))
  return { ready: false, id: createHash('sha1').update(flush.join('\n')).digest('hex').slice(0, 16), lines: flush, ...found, ...its, ...(link ? { link } : {}), draft: '', stashed: false, above }
}

/** So much at once stays a message somebody wrote: Claude Code marks more than that as pasted from elsewhere. */
const MOST_CHARS = 400
const MOST_BREAKS = 2

/** Cuts a message into pieces that are put into the box one by one. */
export function pieces(text: string): string[] {
  const out: string[] = []
  let piece = ''
  let chars = 0
  let breaks = 0
  const flush = () => {
    if (piece) out.push(piece)
    piece = ''
    chars = breaks = 0
  }
  // by whole characters, so none is cut in two
  for (const c of text) {
    if (chars >= MOST_CHARS || breaks >= MOST_BREAKS) flush()
    piece += c
    chars += c.length
    if (c === '\n') breaks += 1
  }
  flush()
  return out
}

/** Only text: a control character would be a key press. */
const textOnly = (text: string): string =>
  text
    .replace(/\r\n?/g, '\n')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '')

/** A first `!`, `&` or `#` would be more than a message, too. */
export const typeable = (text: string): string => textOnly(text).replace(/^[!&#]/, ' $&')

const KEYS: Record<TerminalKey, string> = { Escape: 'Escape', Enter: 'Enter', Tab: 'Tab', Space: 'Space', Up: 'Up', Down: 'Down', Left: 'Left', Right: 'Right' }
/** a box doesn't show more than some lines of a long message */
const MOST_LINES = 8
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** The tmux pane of a Claude Code session: what it shows, and typing into it the way a person would. */
export class Pane {
  private readonly tmux: Tmux
  private readonly pane: string
  readonly name: string
  private readonly tickMs: number
  /** somebody scrolled back in it: keys would move around in there */
  private scrolled: boolean

  constructor(tmux: Tmux, pane: string, name: string, opts: { scrolled?: boolean; tickMs?: number } = {}) {
    this.tmux = tmux
    this.pane = pane
    this.name = name
    this.scrolled = opts.scrolled === true
    this.tickMs = opts.tickMs ?? 50
  }

  async screen(): Promise<PaneScreen> {
    return readScreen(await this.tmux(['capture-pane', '-p', '-e', '-t', this.pane]))
  }

  private async key(...keys: string[]): Promise<void> {
    if (this.scrolled) await this.tmux(['send-keys', '-t', this.pane, '-X', 'cancel'])
    this.scrolled = false
    await this.tmux(['send-keys', '-t', this.pane, ...keys])
  }

  private async put(text: string): Promise<void> {
    const buffer = `sparkman-${this.pane.slice(1)}`
    for (const piece of pieces(text)) {
      await this.tmux(['load-buffer', '-b', buffer, '-'], piece)
      await this.tmux(['paste-buffer', '-p', '-d', '-b', buffer, '-t', this.pane])
      await pause(this.tickMs)
    }
  }

  /** Looks until `ok` says yes; the last look otherwise. */
  private async until(ok: (s: PaneScreen) => boolean, tries = 60): Promise<{ ok: boolean; screen: PaneScreen }> {
    for (let i = 0; ; i++) {
      const screen = await this.screen()
      if (ok(screen)) return { ok: true, screen }
      if (i >= tries) return { ok: false, screen }
      await pause(this.tickMs)
    }
  }

  private notReady(): BusyError {
    return new BusyError(`${this.name} shows something that has to be answered or closed first.`)
  }

  /** An empty message box: what somebody left there half-written is set aside, and comes back after the next message. */
  private async clearBox(): Promise<boolean> {
    let before = await this.screen()
    if (!before.ready) throw this.notReady()
    // an earlier message somebody looked at isn't half-written: below the latest one is what they had begun
    for (let i = 0; i < 40 && before.back; i++) {
      // never more than it takes: one press further leads out of the box. A message of several lines takes more
      await this.key('-N', String(before.back), 'Down')
      before = (await this.until((s) => !s.back, 8)).screen
      if (!before.ready) throw this.notReady()
    }
    if (before.back) throw new BusyError(`An earlier message is in the message box of ${this.name}. Clear it there first.`)
    if (!before.draft) return false
    if (before.stashed) throw new BusyError(`Two half-written messages are in ${this.name}. Send or clear one there first.`)
    // Claude Code's own way to do that
    await this.key('C-s')
    if (!(await this.until((s) => s.ready && !s.draft)).ok) throw new BusyError(`There is a half-written message in ${this.name}. Send or clear it there first.`)
    return true
  }

  /** What stands in the box, before Claude Code is closed; throws when something in there couldn't be written anew. */
  async leave(): Promise<{ draft: string; mode?: ClaudeMode }> {
    const { ready, back, draft, whole = draft, stashed, mode } = await this.screen()
    if (!ready) throw this.notReady()
    if (back) throw new BusyError(`An earlier message is in the message box of ${this.name}. Clear it there first.`)
    if (stashed || PASTED.test(draft) || /\[Image #/.test(draft) || draft.split('\n').length > MOST_LINES) throw new BusyError(`A half-written message is in ${this.name} that would get lost. Send or clear it there first.`)
    return { draft: whole, ...(mode ? { mode } : {}) }
  }

  /** Writes something into the empty box, and doesn't send it. */
  async begin(text: string): Promise<void> {
    // it draws its box a moment after it is up
    const { ok, screen } = await this.until((s) => s.ready, 200)
    if (!ok) throw this.notReady()
    if (screen.draft) throw new BusyError(`Something else is in the message box of ${this.name} by now.`)
    if (!text.startsWith('!')) return this.put(typeable(text))
    await this.toShell()
    await this.put(textOnly(text.slice(1)))
  }

  /** Picks another model or effort in the list `/model` opens, for this session only; says what it runs with then. */
  async pick(want: { model?: string; effort?: Effort }): Promise<{ model: string; effort?: string }> {
    await this.clearBox()
    await this.put('/model ')
    // a hint for its argument stands behind it: "/model [model]"
    const typed = await this.until((s) => s.ready && /^\/model(?:\s+\[[^\]]*\])?$/.test(s.draft))
    if (!typed.ok) throw new BusyError(`Nothing was changed: ${this.name} has something else in its message box. Look there first.`)
    await this.key('Enter')
    try {
      return await this.choose(want)
    } catch (err) {
      // the window goes back to what it was: nothing is picked with Escape
      for (let i = 0; i < 3 && !(await this.screen()).ready; i++) {
        await this.key('Escape')
        await this.until((s) => s.ready, 10)
      }
      throw err
    }
  }

  /** Goes through the permission modes with the window's own key until `mode` is on, or back to the one it had when that isn't among them. */
  async setMode(mode: ClaudeMode): Promise<PaneScreen> {
    // a note can stand in its place for a moment
    let screen = (await this.until((s) => !s.ready || s.mode !== undefined)).screen
    if (!screen.ready) throw this.notReady()
    const start = screen.mode
    if (start === mode) return screen
    const next = async (): Promise<ClaudeMode> => {
      const before = screen.mode
      await this.nextMode()
      const after = await this.until((s) => !s.ready || (s.mode !== undefined && s.mode !== before), 20)
      if (!after.screen.ready) throw new BusyError(`${this.name} asks something now. ${before && before !== start ? `It is in ${nameOf(before)} until you change that again.` : 'Its permission mode wasn’t changed.'} Answer that first.`)
      if (!after.ok) throw new BusyError(`The permission mode couldn’t be changed: ${this.name} didn’t react.`)
      screen = after.screen
      return screen.mode!
    }
    const passed: ClaudeMode[] = []
    for (;;) {
      const now = await next()
      if (now === mode) return screen
      if (now === start || passed.includes(now)) break
      passed.push(now)
    }
    // all the way around: the one it had is the last before the first
    const back = start ?? passed.at(-1)
    for (let i = 0; i < passed.length && screen.mode !== back; i++) await next()
    throw new NotOfferedError(`Nothing was changed: ${this.name} doesn’t offer ${nameOf(mode)}.${mode === 'plan' ? ' Start your message with /plan instead.' : ''}`)
  }

  /**
   * Shift+Tab. When an edit is asked about, the same key approves it and all others: tmux looks once more in the moment
   * it would press it, and doesn't when an answer to something is marked.
   */
  private async nextMode(): Promise<void> {
    if (this.scrolled) await this.tmux(['send-keys', '-t', this.pane, '-X', 'cancel'])
    this.scrolled = false
    await this.tmux(['if-shell', '-F', '-t', this.pane, ASKED, '', `send-keys -t ${this.pane} BTab`])
  }

  /** The list is open or about to be. Every key is only pressed on what it is meant for: Enter would send a message elsewhere. */
  private async choose({ model, effort }: { model?: string; effort?: Effort }): Promise<{ model: string; effort?: string }> {
    const failed = (why: string) => new BusyError(`Nothing was changed: ${why}`)
    const menuOf = (s: PaneScreen) => (s.ready ? null : readModelMenu(s.lines))
    let screen = (await this.until((s) => menuOf(s)?.rows.some((r) => r.here) === true)).screen
    const menu = (): ModelMenu => {
      const m = menuOf(screen)
      if (!m) throw failed(`${this.name} shows something else by now.`)
      return m
    }
    const press = async (key: string) => {
      menu()
      await this.key(key)
      const next = await this.until((s) => s.ready || s.id !== screen.id, 20)
      if (!next.ok) throw failed(`${this.name} didn’t react.`)
      screen = next.screen
    }
    const at = () => menu().rows.findIndex((r) => r.here)
    const passed = new Set<string>()
    for (;;) {
      const { rows } = menu()
      const here = rows[at()]
      if (!here) throw failed(`the list in ${this.name} looks different than expected.`)
      if (model === undefined || here.label === model) break
      const there = rows.findIndex((r) => r.label === model)
      if (there >= 0) await press(there < at() ? 'Up' : 'Down')
      else if (here.folded) await press('Enter')
      else {
        // the list is a circle
        if (passed.has(here.label)) throw failed(`${model} isn’t in the list there.`)
        passed.add(here.label)
        await press('Down')
      }
    }
    const level = (e: string | null) => EFFORTS.indexOf(e as Effort)
    for (let i = 0; effort !== undefined && menu().effort !== effort; i++) {
      const now = menu().effort
      if (now === null || i >= EFFORTS.length) throw failed(`${menu().rows[at()].label} can’t run with ${effort} effort.`)
      await press(level(now) < level(effort) ? 'Right' : 'Left')
    }
    const { rows, effort: its, once } = menu()
    if (!once) throw failed('this version of Claude Code can only change the default for all new sessions there.')
    const picked = { model: rows[at()].label, ...(its ? { effort: its } : {}) }
    await press('s')
    // asked when there is a conversation the other model hasn't read yet
    if (!screen.ready && /^\s*Switch model\?/.test(screen.lines[0] ?? '') && screen.lines.some((l) => /^\s*❯ 1\. Yes\b/.test(l))) {
      await this.key('Enter')
      screen = (await this.until((s) => s.ready)).screen
    }
    if (!screen.ready) throw failed(`${this.name} asks something else first. Look there.`)
    return picked
  }

  /** From here on, what is written into the empty box is a command for the shell: only the key itself does that. */
  private async toShell(): Promise<void> {
    await this.key('!')
    if (!(await this.until((s) => s.ready && s.draft === '!')).ok) throw new BusyError(`${this.name} doesn’t take a command right now. Look there before you try again.`)
  }

  /** Runs a command in Claude Code's own shell mode: what it prints is part of the conversation then. */
  async shell(command: string): Promise<void> {
    await this.clearBox()
    await this.toShell()
    await this.put(textOnly(command))
    await this.enter(textOnly(command))
  }

  /** Leaves an empty box behind when a command stands in it, as it does after it was stopped. */
  private async dropCommand(command: string): Promise<void> {
    const { ok } = await this.until((s) => s.ready && squeeze(s.draft) === squeeze(command) && s.draft.startsWith('!'), 30)
    if (!ok) return
    for (let i = 0; i < 6 && (await this.screen()).draft !== '!'; i++) {
      await this.key('-N', '20', 'C-u')
      await this.until((s) => s.draft === '!', 8)
    }
    if ((await this.screen()).draft === '!') await this.key('BSpace')
  }

  /** Writes a message into the box and sends it. What somebody left there half-written comes back afterwards. */
  async send(message: string, pictures: string[]): Promise<void> {
    await this.clearBox()
    // a path on its own turns into the picture
    for (const [i, file] of pictures.entries()) {
      await this.put(file)
      await this.until((s) => s.draft.includes(`[Image #`) && (s.draft.match(/\[Image #/g)?.length ?? 0) > i)
      await this.put(' ')
    }
    const text = typeable(message)
    // the space closes the list that opens behind a file or command name, so Enter sends
    await this.put(`${text} `)
    await this.enter(text)
  }

  /** Sends what was just put into the box, once it is there. */
  private async enter(text: string): Promise<void> {
    const end = squeeze(text).slice(-24)
    // a hint for its arguments stands behind a command
    const ends = (s: string) => (text.startsWith('/') ? squeeze(s).includes(end) : squeeze(s).endsWith(end))
    const there = await this.until((s) => (s.ready ? s.draft !== '' && (ends(s.draft) || PASTED.test(s.draft)) : end !== '' && ends(s.above)))
    if (!there.ok) throw new BusyError(`The message didn’t get into ${this.name}. Look there before you send it again.`)
    await this.key('Enter')
    const box = (s: PaneScreen) => (s.ready ? s.draft : s.above)
    const gone = (s: PaneScreen) => box(s) !== box(there.screen)
    if ((await this.until(gone, 20)).ok) return
    await this.key('Enter')
    if (!(await this.until(gone)).ok) throw new BusyError(`The message is in ${this.name}, but it wasn’t sent. Press Enter there.`)
  }

  /**
   * Arrow up in an empty box brings back all messages that wait, and they don't wait any more; `came` says whether
   * that happened. With none it brings back an earlier one instead. Either way the box is as it was afterwards.
   */
  async takeBack(came: () => Promise<boolean>): Promise<boolean> {
    const aside = await this.clearBox()
    await this.key('Up')
    let ok = false
    for (let i = 0; i < 40 && !ok; i++) {
      ok = await came()
      if (!ok) await pause(this.tickMs)
    }
    for (let i = 0; i < 10; i++) {
      await this.tmux(['send-keys', '-N', '40', '-t', this.pane, 'C-u'])
      if ((await this.until((s) => s.ready && !s.draft, 10)).ok) {
        // the key that set it aside
        if (aside) {
          await this.key('C-s')
          await this.until((s) => s.draft !== '', 20)
        }
        return ok
      }
    }
    throw new BusyError(ok ? `What waited is in the message box in ${this.name} now. Go on with it there.` : `The message box in ${this.name} couldn’t be cleared. Look there.`)
  }

  /** Answers what is on screen, if that is still what `id` was given for. `words`: what to write into the option. */
  async answer(id: string, key: string, words?: string): Promise<PaneScreen> {
    const before = await this.screen()
    if (before.ready || before.id !== id) throw new BusyError(`${this.name} shows something else by now.`)
    if (key === TERMINAL_WRITE) return this.write(before, words ?? '')
    const option = before.options.find((o) => o.key === key)
    if (!option && !(key in KEYS)) throw new BusyError('That isn’t one of the answers.')
    if (option && key.startsWith(ROW)) return this.answerRow(before, option)
    const there = (s: PaneScreen) => s.options.some((o) => o.key === NEXT && o.here)
    await this.key(key === NEXT ? (there(before) ? 'Enter' : 'Tab') : option ? key : KEYS[key as TerminalKey])
    let after = (await this.until((s) => s.ready || s.id !== id, 10)).screen
    // an arrow can be at the end of its list; anything else changes something, unless it came too early
    if (after.id === id && !after.ready && (option || key === 'Escape' || key === 'Enter')) throw new BusyError(`${this.name} didn’t react. Try it again.`)
    // with one question the first key only moves to the line that sends the answer
    if (key === NEXT && !there(before) && there(after)) {
      await this.key('Enter')
      after = (await this.until((s) => s.ready || s.id !== after.id, 10)).screen
    }
    if (words === undefined || !option?.words) return after
    const text = typeable(words.replace(/\s+/g, ' ').trim())
    await this.put(text)
    // Enter only on what was written: it would pick an option otherwise
    const seen = (s: PaneScreen) => !s.ready && squeeze(s.lines.join('')).includes(squeeze(text).slice(0, 60))
    const written = await this.until(seen, 20)
    if (!written.ok) throw new BusyError(`The answer didn’t get into ${this.name}. Look there first.`)
    await this.key('Enter')
    return (await this.until((s) => s.ready || s.id !== written.screen.id, 20)).screen
  }

  /** Writes into the line a screen has for that, in place of what is in it, and sends it once all of it is there. */
  private async write(before: PaneScreen, words: string): Promise<PaneScreen> {
    // eslint-disable-next-line no-control-regex
    const text = words.replace(/\s+/g, ' ').replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim()
    if (before.field === undefined || !text) throw new BusyError('There is nothing to write into.')
    // the key clears one line of the window, and a long code goes over several
    for (let i = 0, now = before; now.typed && i < 40; i++) {
      const { id } = now
      await this.key('C-u')
      now = (await this.until((s) => s.id !== id, 10)).screen
    }
    await this.put(text)
    const flat = (s: string) => s.replace(/\s+/g, '')
    const there = await this.until(({ field, typed = '' }) => {
      const n = flat(typed).length
      return field === before.field && n >= flat(text).length && n <= text.length && flat(text).endsWith(flat(typed).replace(/^.*\*/, ''))
    }, 40)
    if (!there.ok) throw new BusyError(`That didn’t get into ${this.name} as a whole. Try it again.`)
    await this.key('Enter')
    return (await this.until((s) => s.ready || s.id !== there.screen.id, 20)).screen
  }

  /** Goes to a line of a list without numbers, and presses Enter only when the mark is on it. A list that was only just drawn can lose a key or start over, so it goes there again. */
  private async answerRow(before: PaneScreen, option: TerminalOption): Promise<PaneScreen> {
    const labels = (s: PaneScreen) => s.options.map((o) => o.label).join('\n')
    const wanted = before.options.indexOf(option)
    const at = (s: PaneScreen) => s.options.findIndex((o) => o.here)
    const over = (s: PaneScreen) => s.ready || labels(s) !== labels(before)
    let screen = before
    for (let presses = 0; presses < 4 * before.options.length; presses++) {
      const from = at(screen)
      if (from < 0 || over(screen)) throw new BusyError(`${this.name} shows something else by now.`)
      await this.key(from === wanted ? 'Enter' : from < wanted ? 'Down' : 'Up')
      screen = (await this.until((s) => over(s) || at(s) !== from, 20)).screen
      if (from === wanted && over(screen)) return screen
    }
    throw new BusyError(`${this.name} didn’t react. Try it again.`)
  }

  async stop(command?: string): Promise<void> {
    if (!(await this.screen()).ready) throw this.notReady()
    await this.key('Escape')
    if (command !== undefined) await this.dropCommand(command)
  }
}
