import { mkdtempSync, rmSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { HostInfo, OtherHost } from '../../src/host-sessions/protocol.ts'
import type { Notices } from '../notices/notices.ts'
import { readHosts, type OtherHostConfig } from './config.ts'
import { Link } from './link.ts'
import { passOn } from './notices.ts'

const LOOK_MS = 5000
const AGAIN_MS = 3000

interface Known {
  cfg: OtherHostConfig
  link: Link
  info: HostInfo | null
  online: boolean
  why?: string
  stopNotices: () => void
}

/** The other machines whose agents SparkCode shows, and whether their helpers answer. They are in a file, which may change at any time. */
export class OtherHosts {
  private all: Known[] = []
  private readonly file: string
  private readonly notices?: Notices
  private readonly dir = mkdtempSync(path.join(os.tmpdir(), 'sparkcode-hosts-'))
  private changed = NaN
  private timer: NodeJS.Timeout | null = null
  private readonly lookMs: number

  constructor(file: string, notices?: Notices, lookMs = LOOK_MS) {
    this.file = file
    this.lookMs = lookMs
    this.notices = notices
    this.read()
  }

  start(): void {
    const look = async () => {
      this.read()
      await Promise.all(this.all.map((h) => this.look(h)))
      if (this.timer) this.timer = setTimeout(look, this.lookMs)
    }
    // the first look finds a connection that is just being made
    this.timer = setTimeout(look, 300)
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.all.forEach(drop)
    rmSync(this.dir, { recursive: true, force: true })
  }

  list(): OtherHost[] {
    return this.all.map(({ cfg, info, online, why }) => ({ id: cfg.id, name: cfg.name ?? info?.name ?? cfg.id, os: info?.os ?? 'linux', online, ...(online || !why ? {} : { why }) }))
  }

  link(id: string): Link | null {
    return this.all.find((h) => h.cfg.id === id)?.link ?? null
  }

  private nameOf(id: string): string {
    return this.list().find((h) => h.id === id)?.name ?? id
  }

  /** One that stayed the same keeps its connection. */
  private read(): void {
    const at = statSync(this.file, { throwIfNoEntry: false })?.mtimeMs ?? 0
    if (at === this.changed) return
    this.changed = at
    let cfgs: OtherHostConfig[]
    try {
      cfgs = readHosts(this.file)
    } catch (err) {
      return console.warn(`  other hosts: ${this.file} can’t be used: ${err instanceof Error ? err.message : String(err)}`)
    }
    const before = this.all
    this.all = cfgs.map((cfg) => before.find((h) => JSON.stringify(h.cfg) === JSON.stringify(cfg)) ?? this.add(cfg, before))
    before.filter((h) => !cfgs.some((cfg) => cfg.id === h.cfg.id)).forEach(drop)
    if (this.all.length > 0 && this.all.some((h) => !before.includes(h))) console.log(`  other hosts: ${this.all.map((h) => h.cfg.id).join(', ')}`)
  }

  private add(cfg: OtherHostConfig, before: Known[]): Known {
    // the same machine, reached in another way: its socket here has to be free
    const old = before.find((h) => h.cfg.id === cfg.id)
    if (old) drop(old)
    const link = new Link(cfg, this.dir)
    link.start()
    return { cfg, link, info: old?.info ?? null, online: false, stopNotices: this.notices ? passOn(link, { id: cfg.id, name: () => this.nameOf(cfg.id) }, this.notices) : () => undefined }
  }

  private async look(h: Known): Promise<void> {
    const ask = () => h.link.json<HostInfo>('/api/host')
    try {
      // one that just starts anew is back in a moment
      h.info = await ask().catch(async (err: unknown) => {
        if (!h.online) throw err
        await new Promise((done) => setTimeout(done, AGAIN_MS))
        return ask()
      })
      h.online = true
      h.why = undefined
    } catch {
      h.online = false
      h.why = h.link.problem ?? 'It can be reached, but its SparkCode helper doesn’t answer.'
    }
  }
}

function drop({ link, stopNotices }: Known): void {
  stopNotices()
  link.stop()
}
