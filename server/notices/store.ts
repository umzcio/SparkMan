import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { MAX_MUTED, NOTICE_SETTINGS, NOTICE_SWITCHES, type Notice, type NoticeSettings } from '../../src/notices/protocol.ts'

/** what a device that was asleep is told once it is back */
const KEEP = 50
const KEEP_MS = 24 * 3_600_000

interface Saved {
  settings: Partial<NoticeSettings>
  recent: Notice[]
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** What is wrong with a change to the settings; null when nothing is. */
export function settingsError(body: unknown): string | null {
  if (!isObject(body)) return 'Settings are an object'
  for (const [key, v] of Object.entries(body)) {
    if ((NOTICE_SWITCHES as readonly string[]).includes(key)) {
      if (typeof v !== 'boolean') return `${key} is true or false`
    } else if (key === 'muted') {
      if (!Array.isArray(v) || v.length > MAX_MUTED || !v.every((id) => typeof id === 'string' && /^[\w~-]{1,130}$/.test(id))) return `muted is a list of up to ${MAX_MUTED} sessions`
    } else return `There is no setting called ${key.slice(0, 40)}`
  }
  return null
}

/** What somebody wants to be told, and what they were told lately, in one file on the host. */
export class NoticeStore {
  private readonly file: string
  private readonly now: () => number
  private saved: Saved

  constructor(file: string, now: () => number = Date.now) {
    this.file = file
    this.now = now
    this.saved = this.read()
  }

  private read(): Saved {
    try {
      const all = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<Saved>
      const recent = Array.isArray(all.recent) ? all.recent.filter((n) => isObject(n) && Number.isInteger(n.id) && typeof n.about === 'string') : []
      return { settings: settingsError(all.settings) ? {} : all.settings!, recent }
    } catch {
      // none yet, or one that can't be read: nothing in it is worth stopping for
      return { settings: {}, recent: [] }
    }
  }

  get settings(): NoticeSettings {
    return { ...NOTICE_SETTINGS, ...this.saved.settings }
  }

  change(some: Partial<NoticeSettings>): NoticeSettings {
    this.saved.settings = { ...this.saved.settings, ...some, ...(some.muted ? { muted: [...new Set(some.muted)] } : {}) }
    this.write()
    return this.settings
  }

  /** The number of the last one. */
  get last(): number {
    return this.saved.recent.at(-1)?.id ?? 0
  }

  add(n: Omit<Notice, 'id' | 'at'>): Notice {
    const at = this.now()
    const notice: Notice = { id: Math.max(at, this.last + 1), at, ...n }
    this.saved.recent = [...this.saved.recent.filter((r) => r.about !== n.about && at - r.at < KEEP_MS), notice].slice(-KEEP)
    this.write()
    return notice
  }

  /** What was told up to `until` isn't news any more. Says whether there was something. */
  drop(about: string, until = Infinity): boolean {
    const left = this.saved.recent.filter((r) => r.about !== about || r.at > until)
    if (left.length === this.saved.recent.length) return false
    this.saved.recent = left
    this.write()
    return true
  }

  after(id: number): Notice[] {
    return this.saved.recent.filter((n) => n.id > id && this.now() - n.at < KEEP_MS)
  }

  private write(): void {
    mkdirSync(path.dirname(this.file), { recursive: true })
    const next = `${this.file}.next`
    writeFileSync(next, `${JSON.stringify(this.saved, null, 2)}\n`, { mode: 0o600 })
    chmodSync(next, 0o600)
    renameSync(next, this.file)
  }
}
