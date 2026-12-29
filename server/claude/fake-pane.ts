export interface FakeQuestion {
  lines: string[]
  options: string[]
  /** what stands below an option */
  hints?: string[]
  /** several can be picked; Tab goes to the line that sends them */
  multi?: boolean
  /** a list without numbers, as at the start: only the arrow keys and Enter pick */
  bare?: boolean
  /** a line to paste into instead of options, below the page that gives the code; Enter sends what is in it */
  field?: { label: string; link: string }
  /** the picked options, or the words written into the last one; null when it was closed with Escape */
  done: (answer: string[] | null) => void
}

/** A command auto mode refused, as `/permissions` lists it. */
export interface FakeBlocked {
  label: string
  reason: string
  command: string
}

const PAGES = ['Recently blocked', 'Allow', 'Ask', 'Deny', 'Auto mode', 'Workspace']
/** rows of the list that fit */
const ROWS = 10

export interface FakeModel {
  label: string
  efforts: string[]
  /** behind "More models" */
  older?: boolean
}

const RULE = '─'.repeat(60)
const FAINT = '\u001b[2m'
const PLAIN = '\u001b[0m'

/** A Claude Code window that only exists here: draws what the real one draws, and takes keys and pasted text like it. */
export class FakePane {
  box = ''
  /** `!` in the empty box: what is written there is for the shell */
  shell = false
  /** how far somebody went back through earlier messages, and what they had begun before */
  private past = 0
  private begun = ''
  stash: string | null = null
  question: FakeQuestion | null = null
  /** what `/model` lists; without any there is no such list */
  models: FakeModel[] = []
  model = 0
  effort = 'high'
  mode = 'manual mode'
  /** what Shift+Tab goes through */
  modes = ['manual mode', 'accept edits', 'auto mode']
  /** the latest first */
  blocked: FakeBlocked[] = []
  rules = ['Bash(make docs:*)', 'WebFetch(domain:docs.example.com)']
  private perms: { page: number; at: number; ticks: Map<number, 'approve' | 'retry'> } | null = null
  private menu: { at: number; effort: string; open: boolean; sure?: boolean } | null = null
  private at = 0
  private picked = new Set<number>()
  private words: string | null = null
  private pasted = 0
  private images = 0
  /** lines that fit */
  height = 40
  private readonly on: { send: (text: string) => void; /** a command, in shell mode */ shell?: (command: string) => void; /** says the command that ran, which goes back into the box */ stop: () => unknown; /** arrow up: what waited, if anything does */ up?: () => string | null; /** commands that may run after all; `now`: it goes on with them right away */ allow?: (commands: string[], now: boolean) => void; pick?: (model: FakeModel, effort: string, once: boolean) => void }

  constructor(on: FakePane['on']) {
    this.on = on
  }

  ask(q: FakeQuestion): void {
    this.question = q
    this.at = 0
    this.picked = new Set()
    this.words = q.field ? '' : null
  }

  screen(): string {
    return this.drawn().split('\n').slice(-this.height).join('\n')
  }

  /** the lines of the list, `null` being the one the older models are behind */
  private rows(): Array<FakeModel | null> {
    const older = this.models.filter((m) => m.older)
    return [...this.models.filter((m) => !m.older), ...(older.length > 0 ? [null, ...(this.menu?.open ? older : [])] : [])]
  }

  private drawnMenu(menu: NonNullable<FakePane['menu']>): string {
    const rows = this.rows()
    const on = rows[menu.at]
    if (menu.sure) return ['● Something said before', '▔'.repeat(60), '  Switch model?', '  Your next response will be slower and use more tokens', '', `  ❯ 1. Yes, switch to ${on?.label}`, '    2. No, go back', '', '  enter to confirm · esc to cancel'].join('\n')
    let n = 0
    const lines = rows.map((m, i) => `  ${i === menu.at ? '❯' : ' '} ${m ? `${`${++n}.`.padEnd(4)}${`${m.label}${m === this.models[this.model] ? ' ✔' : ''}`.padEnd(26)} For one thing or another` : `${menu.open ? '▾' : '▸'}   More models`}`)
    const effort = !on ? [] : on.efforts.length > 0 ? [`  ● ${menu.effort === 'xhigh' ? 'xHigh' : menu.effort.charAt(0).toUpperCase() + menu.effort.slice(1)} effort ←/→ to adjust`] : [`  ○ Effort not supported for ${on.label}`]
    return ['● Something said before', '▔'.repeat(60), '  Select model', '  Your pick is the default for new sessions. For other models, use --model.', '', ...lines, '', ...effort, '', on ? '  ↑/↓ to navigate · s to use this session only · enter to save · esc to cancel' : '  ↑/↓ to navigate · enter to expand · esc to cancel'].join('\n')
  }

  private menuKey(menu: NonNullable<FakePane['menu']>, key: string): void {
    const rows = this.rows()
    const on = rows[menu.at]
    const take = (once: boolean) => {
      if (!on) return
      const fresh = on !== this.models[this.model]
      if (fresh && !menu.sure) return void (menu.sure = true)
      this.model = this.models.indexOf(on)
      this.effort = menu.effort
      this.close()
      this.on.pick?.(on, menu.effort, once)
    }
    if (key === 'Escape') this.close()
    else if (menu.sure) {
      if (key === 'Enter' || key === '1') take(true)
    } else if (key === 'Up' || key === 'Down') menu.at = (menu.at + (key === 'Up' ? rows.length - 1 : 1)) % rows.length
    else if ((key === 'Left' || key === 'Right') && on) menu.effort = on.efforts[Math.max(0, Math.min(on.efforts.length - 1, on.efforts.indexOf(menu.effort) + (key === 'Left' ? -1 : 1)))] ?? menu.effort
    else if (key === 'Enter' && !on) menu.open = !menu.open
    else if (key === 'Enter' || key === 's') take(key === 's')
  }

  private drawnPerms({ page, at, ticks }: NonNullable<FakePane['perms']>): string {
    const tabs = PAGES.map((p, i) => (i === page ? `\u001b[7m ${p} ${PLAIN}` : ` ${p} `)).join(' ')
    const count = (what: string) => [...ticks.values()].filter((t) => t === what).length
    const leave = count('retry') ? `retry ${count('retry')} blocked` : count('approve') ? `approve ${count('approve')} blocked` : 'close'
    const top = ['● Something said before', '▔'.repeat(60), `  \u001b[1mPermissions ${PLAIN}${page === 0 ? '' : ' '}${tabs}`, '']
    if (page > 0) return [...top, '  Claude Code won’t ask to use these tools.', '', '  ⌕ type to search', '', ...['Add a new rule…', ...(page === 1 ? this.rules : [])].map((r, i) => `  ${i === at ? '❯' : ' '} ${r}`), '', `  ↑/↓ to navigate · ←/→ to switch · enter to select · esc to ${leave}`].join('\n')
    const from = Math.max(0, at - ROWS + 1)
    const rows = this.blocked.slice(from, from + ROWS).map((b, n) => {
      const i = from + n
      const tick = ticks.get(i)
      return `  ${i === at ? '❯' : n === ROWS - 1 && this.blocked.length > i + 1 ? '↓' : ' '} ${`${i + 1}.`.padEnd(3)} ${tick ? '✔' : '✘'} ${`${b.label}${tick === 'retry' ? ' (retry)' : ''}`.padEnd(40)}  Auto mode: [${b.reason}]`
    })
    const below = this.blocked.length - from - ROWS
    const dashes = `  ${'╌'.repeat(90)}`
    return [...top, '  Commands auto mode recently blocked. Approving adds no rule.', '', ...rows, ...(below > 0 ? [`     … +${below} blocked commands`] : []), ...(ticks.size > 0 ? [`     esc to ${leave} call`] : []), '', dashes, ...(this.blocked[at]?.command.split('\n').map((l) => `   │ ${l}`) ?? []), dashes, '', `  r to retry · enter to approve · esc to ${leave}`].join('\n')
  }

  private permsKey(perms: NonNullable<FakePane['perms']>, key: string): void {
    const rows = perms.page === 0 ? this.blocked.length : perms.page === 1 ? this.rules.length + 1 : 1
    const tick = (what: 'approve' | 'retry') => (perms.ticks.get(perms.at) === what ? perms.ticks.delete(perms.at) : perms.ticks.set(perms.at, what))
    if (key === 'Escape') {
      const { ticks } = perms
      const its = (what: string) => [...ticks].filter(([, t]) => t === what).map(([i]) => this.blocked[i].command)
      this.perms = null
      this.box = this.stash ?? ''
      this.stash = null
      if (ticks.size > 0) this.on.allow?.([...its('retry'), ...its('approve')], its('retry').length > 0)
    } else if (key === 'Left' || key === 'Right') Object.assign(perms, { page: (perms.page + (key === 'Left' ? PAGES.length - 1 : 1)) % PAGES.length, at: 0 })
    else if (key === 'Up' || key === 'Down') perms.at = Math.max(0, Math.min(rows - 1, perms.at + (key === 'Up' ? -1 : 1)))
    else if (perms.page === 0 && key === 'r') tick('retry')
    else if (perms.page === 0 && key === 'Enter') tick('approve')
  }

  /** what was set aside comes back */
  private close(): void {
    this.menu = null
    this.box = this.stash ?? ''
    this.stash = null
  }

  private drawn(): string {
    if (this.menu) return this.drawnMenu(this.menu)
    if (this.perms) return this.drawnPerms(this.perms)
    const q = this.question
    if (!q) {
      const [first, ...rest] = this.box.split('\n')
      // as the real one: what the command takes stands behind it, in gray
      const hint = this.box === '/model ' ? `\u001b[38;5;248m[model]${PLAIN}` : ''
      const box = this.shell ? [`! ${first}`, ...rest.map((l) => `  ${l}`)] : this.box ? [`❯ ${first}${hint}`, ...rest.map((l) => `  ${l}`)] : [`❯ ${FAINT}Try "fix the typecheck"${PLAIN}`]
      return ['● Something said before', this.stash === null ? '' : `${' '.repeat(40)}\u001b[38;5;248m◐ medium · draft stashed${PLAIN}`, `\u001b[38;5;244m${this.past > 0 ? `─── History ${4 - this.past}/3 ${RULE}` : RULE}`, `\u001b[39m${box.join('\n')}`, `\u001b[38;5;2m${RULE}${PLAIN}`, this.shell ? '  ! for shell mode' : `  ⏸ ${this.mode} on`, ''].join('\n')
    }
    if (q.field) {
      // broken wherever the window ends; the link itself stays whole
      const { label, link } = q.field
      const typed = [...(this.words ?? '')].map((c, i, all) => (i < all.length - 6 ? '*' : c)).join('')
      const open = `\u001b]8;id=a1;${link}\u001b\\`
      const shut = '\u001b]8;;\u001b\\'
      return ['● Something said before', '', '▔'.repeat(60), ...q.lines.map((l) => `  ${l}`), '', `${open}${link.slice(0, 60)}${shut}`, ...(link.length > 60 ? [`${open}${link.slice(60)}${shut}`] : []), '', `  ${label}`, `  > ${typed.slice(0, 54)}`, ...(typed.length > 54 ? [`    ${typed.slice(54)}`] : []), '', '  esc to cancel', ''].join('\n')
    }
    if (q.options.length === 0) return ['● Something said before', '', '▔'.repeat(60), ...q.lines.map((l) => `  ${l}`), '', '  esc to cancel', ''].join('\n')
    if (q.bare) return ['', RULE, ...q.lines.map((l) => ` ${l}`), '', ...q.options.map((o, i) => ` ${i === this.at ? '❯' : ' '} ${o}`), '', ' enter to confirm · esc to cancel', ''].join('\n')
    const covered = this.box !== ''
    if (this.asleep > 0) this.asleep--
    const last = q.options.length - 1
    const options = q.options.flatMap((o, i) => [` ${i === this.at && this.asleep === 0 ? '❯' : ' '} ${i + 1}. ${q.multi ? `[${this.picked.has(i) ? '✔' : ' '}] ` : ''}${i === last && this.words ? this.words : o}`, ...(q.hints?.[i] ? [`       ${q.hints[i]}`] : [])])
    if (q.multi) options.push(`  ${this.at === q.options.length ? '❯' : ' '}    Submit`)
    if (covered) return ['● Something said before', '', RULE, ...q.lines.map((l) => `  ${l}`), '', ...options.map((o) => o.replace('❯', ' ')), '', '  Send or clear your message to answer · ctrl+s to stash', '', RULE, `❯ ${this.box}`, RULE, `  ⏸ ${this.mode} on`, ''].join('\n')
    return ['● Something said before', '', RULE, ...q.lines.map((l) => `  ${l}`), '', ...options, '', '  enter to select · esc to cancel', ''].join('\n')
  }

  /** what waits comes back; without that, one of three earlier messages */
  private up(): void {
    const waited = this.box ? null : (this.on.up?.() ?? null)
    if (waited !== null) this.box = waited
    else if (this.past < 3) {
      if (this.past++ === 0) this.begun = this.box
      this.box = `Something said before, ${this.past}`
    }
  }

  paste(text: string): void {
    if (this.question) {
      if (this.words !== null) this.words += text
      return
    }
    if (/^\/\S+\.(?:png|jpg|gif|webp)$/.test(text)) this.box += `[Image #${++this.images}]`
    else if (text.length > 800 || text.split('\n').length > 4) this.box += `[Pasted text #${++this.pasted}]`
    else this.box += text
  }

  /** `if-shell -F` with a search in the window: the second command is the one for when nothing is found. */
  unless(args: string[]): void {
    const wanted = /^#\{C\/r:(.*)\}$/.exec(args.at(-3) ?? '')?.[1]
    const plain = this.screen().replace(/\u001b\[[\d;]*m/g, '')
    if (wanted && !new RegExp(wanted, 'm').test(plain)) this.key((args.at(-1) ?? '').split(' ').at(-1)!)
  }

  /** so many looks after a message was set aside, the answers count again */
  private asleep = 0

  key(key: string): void {
    if (this.menu) return this.menuKey(this.menu, key)
    if (this.perms) return this.permsKey(this.perms, key)
    const q = this.question
    if (!q) {
      if (key === '!' && !this.box) this.shell = true
      else if (key === 'BSpace' && !this.box) this.shell = false
      else if (this.shell && key === 'Enter') {
        const command = this.box.trim()
        if (!command) return
        this.shell = false
        this.box = this.stash ?? ''
        this.stash = null
        this.on.shell?.(command)
      } else if (this.shell && key === 'C-s') {
        this.shell = false
        this.box = ''
      } else if (key === 'Enter' && this.box.trim() === '/model' && this.models.length > 0) {
        this.box = ''
        this.menu = { at: this.model, effort: this.effort, open: false }
      } else if (key === 'Enter' && this.box.trim() === '/permissions') {
        this.box = ''
        this.perms = { page: this.blocked.length > 0 ? 0 : 1, at: 0, ticks: new Map() }
      } else if (key === 'Enter' && this.box.trim()) {
        const text = this.box.trim()
        this.box = this.stash ?? ''
        this.stash = null
        this.images = 0
        this.on.send(text)
      } else if (key === 'BTab') this.mode = this.modes[(this.modes.indexOf(this.mode) + 1) % this.modes.length]
      else if (key === 'C-s') [this.box, this.stash] = this.box ? ['', this.box] : [this.stash ?? '', null]
      else if (key === 'Up') this.up()
      else if (key === 'Down' && this.past > 0) this.box = --this.past > 0 ? `Something said before, ${this.past}` : this.begun
      else if (key === 'C-u') this.box = ''
      if (key === 'Enter' || key === 'C-s' || key === 'C-u') this.past = 0
      else if (key === 'Escape') {
        const command = this.on.stop()
        if (typeof command === 'string') [this.shell, this.box] = [true, command]
      }
      return
    }
    if (this.box && !q.field && !q.bare && q.options.length > 0) {
      if (key === 'C-s') [this.box, this.stash, this.asleep] = ['', this.box, 3]
      else if (key.length === 1) this.box += key
      return
    }
    if (this.asleep > 0) return
    const n = q.options.length
    const answer = (a: string[] | null) => {
      this.question = null
      q.done(a)
    }
    const pick = (i: number) => {
      this.at = i
      if (/^Type something/.test(q.options[i])) this.words = ''
      else if (q.multi) {
        if (!this.picked.delete(i)) this.picked.add(i)
      } else answer([q.options[i]])
    }
    if (key === 'Escape') answer(null)
    else if (q.field) {
      if (key === 'C-u') this.words = (this.words ?? '').slice(0, Math.max(0, Math.ceil((this.words ?? '').length / 54) - 1) * 54)
      else if (key === 'Enter' && this.words) answer([this.words])
    } else if (n === 0) key === 'Enter' && answer([])
    // the same key as for the next mode
    else if (key === 'BTab') q.options.some((o) => /^Yes, and switch to accept edits/.test(o)) && pick(1)
    else if (key === 'Up' || key === 'Down') this.at = (this.at + (key === 'Up' ? n - 1 : 1)) % n
    else if (key === 'Tab' && q.multi) this.at = n
    else if (key === 'Enter' && this.at === n) answer([...this.picked].sort().map((i) => q.options[i]))
    else if (key === 'Enter' && this.words !== null) answer([this.words])
    else if (key === 'Enter' || key === 'Space') pick(this.at)
    else if (!q.bare && /^\d$/.test(key) && Number(key) >= 1 && Number(key) <= n) pick(Number(key) - 1)
  }
}
