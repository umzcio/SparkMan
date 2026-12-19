import { randomBytes } from 'node:crypto'
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { DEFAULT_CONFIG_PATH } from './config.ts'

/**
 * Engine keys: the API key SparkMan gives a launcher's own server (the engine's --api-key), one per launcher.
 *
 * Some engines refuse to listen beyond loopback without a key, and with one every route but health needs
 * `Authorization: Bearer <key>`. SparkMan owns the key: it is made here, kept only in a 0600 file in the secrets
 * folder, copied to the launcher's head over SSH stdin at each start, and sent by everything in SparkMan that talks
 * to that server (status polls, the token-counter scrape, the gateway, the benches). It never goes in the
 * databases, the route table, API responses, the activity feed or logs.
 */

/** where the key files live: SPARKMAN_SECRETS_DIR, else `secrets` beside the site config */
export function secretsDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.SPARKMAN_SECRETS_DIR || path.join(path.dirname(env.SPARKMAN_FLEET_CONFIG ?? DEFAULT_CONFIG_PATH), 'secrets')
}

/** launcher ids are generated (`ln-<time>-<hex>`); anything else never names a file */
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const KEY_RE = /^[0-9a-f]{64}$/

export class EngineKeys {
  readonly dir: string
  private cache = new Map<string, { ino: number; mtimeMs: number; size: number; key: string | null }>()

  constructor(dir: string = secretsDir()) {
    this.dir = dir
  }

  /** the key file of a launcher; null for an id that can't be one */
  file(id: string): string | null {
    return ID_RE.test(id) ? path.join(this.dir, `launcher-${id}.key`) : null
  }

  /** the launcher's key, or null when it has none (cached until the file changes) */
  read(id: string): string | null {
    const file = this.file(id)
    if (!file) return null
    let st
    try {
      st = statSync(file)
    } catch {
      this.cache.delete(id)
      return null
    }
    const hit = this.cache.get(id)
    if (hit && hit.ino === st.ino && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.key
    let key: string | null = null
    try {
      const text = readFileSync(file, 'utf8').trim()
      key = KEY_RE.test(text) ? text : null
    } catch {
      key = null
    }
    this.cache.set(id, { ino: st.ino, mtimeMs: st.mtimeMs, size: st.size, key })
    return key
  }

  has(id: string): boolean {
    return this.read(id) !== null
  }

  /** headers for a request to the launcher's server: Bearer when it has a key, nothing otherwise */
  auth(id: string): Record<string, string> {
    const key = this.read(id)
    return key ? { authorization: `Bearer ${key}` } : {}
  }

  /** the key, made now if the launcher has none yet */
  ensure(id: string): string {
    return this.read(id) ?? this.rotate(id)
  }

  /** a new key (the old one stops working once the engine restarts with this one) */
  rotate(id: string): string {
    const file = this.file(id)
    if (!file) throw new Error('Not a launcher id')
    mkdirSync(this.dir, { recursive: true, mode: 0o700 })
    const key = randomBytes(32).toString('hex')
    const tmp = `${file}.${process.pid}.tmp`
    writeFileSync(tmp, `${key}\n`, { mode: 0o600 })
    chmodSync(tmp, 0o600)
    // rename is atomic: a reader sees the old key or the new one, never half of one
    renameSync(tmp, file)
    this.cache.delete(id)
    return key
  }

  remove(id: string): void {
    const file = this.file(id)
    if (file) rmSync(file, { force: true })
    this.cache.delete(id)
  }

  /** `text` with the launcher's key replaced, for anything shown or stored (a start script may echo its flags) */
  redact(id: string, text: string): string {
    const key = this.read(id)
    return key ? text.split(key).join('<engine key>') : text
  }
}
