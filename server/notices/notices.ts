import type { Notice, NoticeSettings } from '../../src/notices/protocol.ts'
import type { NoticeStore } from './store.ts'

/** What goes to everybody who listens: something new, or that an earlier one about this isn't news any more. */
export type NoticeEvent = { type: 'notice'; notice: Notice } | { type: 'gone'; about: string }

/** Decides what is told, and passes it on to the apps and browsers that listen. */
export class Notices {
  private readonly store: NoticeStore
  private readonly listeners = new Set<(e: NoticeEvent) => void>()

  constructor(store: NoticeStore) {
    this.store = store
  }

  get settings(): NoticeSettings {
    return this.store.settings
  }

  change(some: Partial<NoticeSettings>): NoticeSettings {
    return this.store.change(some)
  }

  get last(): number {
    return this.store.last
  }

  after(id: number): Notice[] {
    return this.store.after(id)
  }

  /** `since`: when it happened. One that was told about after that isn't told again, for one after a restart. */
  tell(n: Omit<Notice, 'id' | 'at'>, since?: number): void {
    const { settings } = this
    if (n.kind !== 'incident' && !settings[n.kind]) return
    if (n.about.startsWith('session:') && settings.muted.includes(n.about.slice('session:'.length))) return
    if (since !== undefined && this.store.after(0).some((r) => r.about === n.about && r.at >= since)) return
    this.send({ type: 'notice', notice: this.store.add(n) })
  }

  /** Whoever was told about this knew at `when`, or knows by now. */
  forget(about: string, when?: number): void {
    if (this.store.drop(about, when)) this.send({ type: 'gone', about })
  }

  /** Shows that they arrive, whatever is switched off. */
  test(): void {
    this.send({ type: 'notice', notice: this.store.add({ kind: 'answer', title: 'SparkMan', body: 'Notifications arrive here.', path: '/settings?section=notifications', about: 'test' }) })
    this.store.drop('test')
  }

  subscribe(fn: (e: NoticeEvent) => void): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  private send(e: NoticeEvent): void {
    for (const fn of this.listeners) fn(e)
  }
}
