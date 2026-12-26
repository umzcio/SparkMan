import { execFile } from 'node:child_process'
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import type { GatewayDb } from '../gateway/store.ts'
import { OmpModels, writeConfig, type OmpSources } from './models.ts'
import { spawnOmp } from './rpc.ts'
import { COMMANDS, type OmpHost } from './session.ts'
import { ASK_TOOL } from './tools.ts'

/** What of the environment goes on to omp and the commands it runs. No keys: those of this program, and any for a cloud provider, stay here. */
const PASSED = ['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL', 'TZ', 'TMPDIR', 'SSH_AUTH_SOCK', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS']

/** The environment omp runs in, here and in a terminal. `dir`: its own folder. */
export const ompEnv = (dir: string, env: NodeJS.ProcessEnv = process.env): Record<string, string> => ({
  ...Object.fromEntries(PASSED.flatMap((k) => (env[k] === undefined ? [] : [[k, env[k]!]]))), PI_CODING_AGENT_DIR: dir, OMP_SKIP_SETUP: '1', PI_NO_TITLE: '1',
})

/** A gateway key of omp's own, so that Usage shows what it did: made once, and again when somebody revoked it. */
export function gatewayKey(db: Pick<GatewayDb, 'createKey' | 'listKeys'>, file: string): () => string {
  return () => {
    try {
      const { id, secret } = JSON.parse(readFileSync(file, 'utf8')) as { id: string; secret: string }
      if (db.listKeys().some((k) => k.id === id && k.revokedAt === null)) return secret
    } catch {
      // none yet
    }
    const { key, secret } = db.createKey('omp in SparkMan', 100_000)
    writeFileSync(file, JSON.stringify({ id: key.id, secret }), { mode: 0o600 })
    chmodSync(file, 0o600)
    return secret
  }
}

/** omp on this host, with a folder of its own under `dir`: what somebody set up for their terminal stays as it is. */
export async function createOmpHost(opts: { bin: string; dir: string; sources: OmpSources; /** folders it always asks about */ restricted: string[]; env?: NodeJS.ProcessEnv }): Promise<OmpHost> {
  const { bin, dir, sources } = opts
  const env = opts.env ?? process.env
  const { stdout } = await promisify(execFile)(bin, ['--version'], { timeout: 10_000, env: { PATH: env.PATH, HOME: env.HOME } })
  const models = new OmpModels(sources)
  const home = env.HOME ?? os.homedir()
  const restricted = [...new Set([dir, ...opts.restricted, ...['.ssh', '.gnupg', '.aws', '.claude', '.codex', '.config/gh'].map((d) => path.join(home, d))])].filter((d) => existsSync(d))
  const host: OmpHost = {
    version: /\d+\.\d+\.\d+\S*/.exec(stdout)?.[0] ?? stdout.trim(),
    commands: COMMANDS,
    models: () => models.list(),
    prepare: async () => {
      const list = await models.list()
      writeConfig(dir, sources, list, { restricted, tools: [ASK_TOOL.name, ...(host.lookups?.()?.tools ?? []).map((t) => t.name)] })
      return list
    },
    start: (s) => spawnOmp(bin, s, ompEnv(dir, env)),
  }
  return host
}
