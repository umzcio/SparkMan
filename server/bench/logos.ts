import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'

/**
 * Hugging Face organization avatars, fetched once and kept on disk, so the page never calls Hugging Face and works
 * offline. `<dir>/<org>.<ext>` plus `index.json` (source URL, fetch date, content type, or why there is none).
 * The organizations API answers 404 for a name that is not an organization (a personal account): nothing more is
 * fetched for those, and the page shows initials. A failed fetch is recorded and not retried until `refresh`.
 */

export const ORG_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/
const MAX_BYTES = 1024 * 1024
const TYPES: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' }
const EXT_TYPE: Record<string, string> = Object.fromEntries(Object.entries(TYPES).map(([t, e]) => [e, t]))

export interface LogoEntry {
  /** cached file name, null when there is none */
  file: string | null
  contentType?: string | null
  sourceUrl: string | null
  apiUrl: string
  fetched: string
  /** why there is no logo: 'not an organization', 'no avatar', or the fetch error */
  problem?: string
}

export class LogoCache {
  private dir: string
  private fetchFn: typeof fetch
  private pending = new Map<string, Promise<void>>()
  private now: () => Date

  constructor(dir: string, opts: { fetch?: typeof fetch; now?: () => Date } = {}) {
    this.dir = dir
    this.fetchFn = opts.fetch ?? fetch
    this.now = opts.now ?? (() => new Date())
  }

  index(): Record<string, LogoEntry> {
    try {
      return JSON.parse(readFileSync(path.join(this.dir, 'index.json'), 'utf8')) as Record<string, LogoEntry>
    } catch {
      return {}
    }
  }

  private save(org: string, entry: LogoEntry): void {
    mkdirSync(this.dir, { recursive: true })
    const idx = { ...this.index(), [org]: entry }
    const tmp = path.join(this.dir, `index.json.${process.pid}.tmp`)
    writeFileSync(tmp, JSON.stringify(idx, null, 1) + '\n')
    renameSync(tmp, path.join(this.dir, 'index.json'))
  }

  has(org: string): boolean {
    return this.file(org) !== null
  }

  /** The cached image, or null. */
  file(org: string): { path: string; contentType: string } | null {
    if (!ORG_RE.test(org)) return null
    const e = this.index()[org]
    if (!e?.file || path.basename(e.file) !== e.file) return null
    const p = path.join(this.dir, e.file)
    if (!existsSync(p)) return null
    const ext = e.file.split('.').pop() ?? ''
    const type = e.contentType && EXT_TYPE[TYPES[e.contentType] ?? ''] ? e.contentType : EXT_TYPE[ext]
    return type ? { path: p, contentType: type } : null
  }

  /** Fetch an org's avatar unless the cache already holds an answer for it (a logo, or a recorded reason for none). */
  ensure(org: string, force = false): Promise<void> {
    if (!ORG_RE.test(org)) return Promise.resolve()
    if (!force && this.index()[org]) return Promise.resolve()
    const running = this.pending.get(org)
    if (running) return running
    const p = this.fetchOne(org).finally(() => this.pending.delete(org))
    this.pending.set(org, p)
    return p
  }

  private async fetchOne(org: string): Promise<void> {
    const apiUrl = `https://huggingface.co/api/organizations/${encodeURIComponent(org)}/overview`
    const fetched = this.now().toISOString().slice(0, 10)
    const none = (problem: string, sourceUrl: string | null = null) => this.save(org, { file: null, contentType: null, sourceUrl, apiUrl, fetched, problem })
    try {
      const r = await this.fetchFn(apiUrl, { signal: AbortSignal.timeout(15_000) })
      if (r.status === 404) return none('not an organization')
      if (!r.ok) return none(`organizations API answered ${r.status}`)
      const j = (await r.json()) as { avatarUrl?: unknown }
      const url = typeof j.avatarUrl === 'string' ? j.avatarUrl : null
      if (!url || !url.startsWith('https://')) return none('no avatar')
      const img = await this.fetchFn(url, { signal: AbortSignal.timeout(15_000) })
      if (!img.ok) return none(`avatar answered ${img.status}`, url)
      const type = (img.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
      const ext = TYPES[type]
      if (!ext) return none(`avatar is ${type || 'of no stated type'}, not a raster image`, url)
      const buf = Buffer.from(await img.arrayBuffer())
      if (buf.length === 0 || buf.length > MAX_BYTES) return none(`avatar is ${buf.length} bytes`, url)
      mkdirSync(this.dir, { recursive: true })
      const file = `${org}.${ext}`
      const tmp = path.join(this.dir, `${file}.${process.pid}.tmp`)
      writeFileSync(tmp, buf)
      renameSync(tmp, path.join(this.dir, file))
      this.save(org, { file, contentType: type, sourceUrl: url, apiUrl, fetched })
    } catch (e) {
      return none(e instanceof Error ? e.message : String(e))
    }
  }

  /** Fetch the listed orgs again (Settings: refresh logos). */
  async refresh(orgs: string[]): Promise<void> {
    await Promise.all(orgs.filter((o) => ORG_RE.test(o)).map((o) => this.ensure(o, true)))
  }
}
