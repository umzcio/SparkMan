import type { Incident } from '../../src/api/types.ts'
import type { Notices } from './notices.ts'
import { shorten } from './text.ts'

/** those that come at once are told in one go */
const COLLECT_MS = 2000
/** one that opens this soon after another most likely has the same cause */
const TOGETHER_MS = 120_000

/** Tells about incidents that open. Four fans that stop together ring once. */
export class IncidentNotices {
  private readonly notices: Notices
  private readonly now: () => number
  private readonly collectMs: number
  private group: { about: string; all: Incident[]; lastAt: number; told: boolean } | null = null
  private timer: ReturnType<typeof setTimeout> | null = null

  constructor(notices: Notices, opts: { now?: () => number; collectMs?: number } = {}) {
    this.notices = notices
    this.now = opts.now ?? Date.now
    this.collectMs = opts.collectMs ?? COLLECT_MS
  }

  opened(inc: Incident): void {
    if (!this.notices.settings[inc.severity === 'critical' ? 'critical' : 'warning']) return
    const now = this.now()
    if (!this.group || now - this.group.lastAt > TOGETHER_MS) this.group = { about: `incident:${inc.id}`, all: [], lastAt: now, told: false }
    this.group.all.push({ ...inc })
    this.group.lastAt = now
    this.timer ??= setTimeout(() => this.tell(), this.collectMs)
    this.timer.unref?.()
  }

  private tell(): void {
    this.timer = null
    const g = this.group
    if (!g) return
    const [first] = g.all
    const critical = g.all.filter((i) => i.severity === 'critical').length
    const kind = critical === g.all.length ? 'critical incidents' : 'incidents'
    this.notices.tell({
      kind: 'incident',
      ...(g.all.length === 1
        ? { title: first.title, body: shorten(first.timeline[0]?.text ?? '', 240), path: `/alerts?incident=${encodeURIComponent(first.id)}` }
        : { title: `${g.all.length} ${kind}`, body: shorten(g.all.map((i) => i.title).join(', '), 240), path: '/alerts' }),
      about: g.about,
      ...(g.told ? { quiet: true } : {}),
    })
    g.told = true
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }
}
