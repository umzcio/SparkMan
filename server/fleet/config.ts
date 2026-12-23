import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import type { NodeModel, RackPosition, UpdateRing } from '../../src/api/types.ts'
import { DEFAULT_JOBS_DIR } from './jobs.ts'
import type { StorageConfig } from './storage.ts'
import type { SwitchConfig } from './switches.ts'

/**
 * Site config. Lives outside the repo (default /etc/sparkman/fleet.json, override with
 * SPARKMAN_FLEET_CONFIG) so hostnames and addresses never land in git. See deploy/fleet.example.json.
 */
export interface FleetFileConfig {
  /** account on the boxes (passwordless sudo) */
  sshUser: string
  sshKeyPath: string
  /** dnsmasq fixed leases, `MAC,IP,host,lease` per line */
  leasesFile?: string
  /** per-host enrollment snapshots: <dir>/<host>/{host,hardware,firmware}.json */
  stateDir?: string
  /** where NVIDIA's lifecycle tools are installed on every box */
  toolsDir?: string
  /** ConnectX-7 groups (pairs, rings), head node first: a model served by the head spans the group; `label` is how pages name it */
  groups?: { id: string; nodeIds: string[]; label?: string }[]
  /** the shelf the front fans cool (default 1, the top shelf) */
  fanShelf?: number
  /** update rings default to ring1 */
  nodes: { id: string; rack: RackPosition; model?: NodeModel; ip?: string; ring?: UpdateRing }[]
  /** switches the network page reads (read-only): the fleet LAN switch, the ConnectX-7 fabric switch */
  switches?: SwitchConfig[]
  /** hosts with ZFS pools the Storage page reads (read-only): the NAS the models live on */
  storage?: StorageConfig[]
  /** background jobs started with `pnpm job run` (the Jobs page); default /var/lib/sparkman/jobs */
  jobsDir?: string
}

export interface FleetHost {
  id: string
  ip: string
  mac: string | null
  rack: RackPosition
  ring: UpdateRing
  model: NodeModel
  serial: string
  assetTag: string
  dgxOs: string
  uefi: string
}

export interface FleetConfigResolved {
  groups: { id: string; nodeIds: string[]; label?: string }[]
  sshUser: string
  sshKeyPath: string
  toolsDir: string
  hosts: FleetHost[]
  switches: SwitchConfig[]
  storage: StorageConfig[]
  fanShelf: number
  /** where `pnpm job run` records jobs (see resolveJobsDir) */
  jobsDir?: string
}

export const DEFAULT_CONFIG_PATH = '/etc/sparkman/fleet.json'

/** dnsmasq `dhcp-hostsfile` lines → host → { ip, mac }. */
export function parseLeases(text: string): Map<string, { ip: string; mac: string }> {
  const out = new Map<string, { ip: string; mac: string }>()
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const [mac, ip, host] = line.split(',').map((s) => s.trim())
    if (mac && ip && host) out.set(host, { ip, mac: mac.toLowerCase() })
  }
  return out
}

/** DGX_PLATFORM / DMI vendor and product names → the UI's models. Lenovo's DGX_PLATFORM is a bare machine type
 * (30KL…), so the DMI vendor and product version are passed in too. */
export function modelFromPlatform(platform: string | undefined): NodeModel {
  const p = (platform ?? '').toLowerCase()
  if (p.includes('gx10') || p.includes('asus')) return 'ASUS GX10'
  if (p.includes('dell')) return 'Dell Pro Max GB10'
  if (p.includes('lenovo') || p.includes('thinkstation')) return 'Lenovo ThinkStation PGX'
  return 'DGX Spark FE'
}

function readJson(file: string): Record<string, unknown> | null {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
  } catch {
    return null
  }
}

const str = (v: unknown) => (typeof v === 'string' ? v : '')

/**
 * The jobs directory, read the same way by the server and by `pnpm job` (which runs from a plain shell without
 * the service's environment file, so this deliberately doesn't follow SPARKMAN_FLEET_DB_DIR): `jobsDir` in the
 * site config, else SPARKMAN_JOBS_DIR, else /var/lib/sparkman/jobs.
 */
export function resolveJobsDir(file = process.env.SPARKMAN_FLEET_CONFIG ?? DEFAULT_CONFIG_PATH, env: NodeJS.ProcessEnv = process.env): string {
  const fromFile = existsSync(file) ? readJson(file)?.jobsDir : undefined
  if (typeof fromFile === 'string' && fromFile.trim()) return fromFile
  return env.SPARKMAN_JOBS_DIR || DEFAULT_JOBS_DIR
}

export function loadFleetConfig(file = process.env.SPARKMAN_FLEET_CONFIG ?? DEFAULT_CONFIG_PATH): FleetConfigResolved | null {
  if (!existsSync(file)) return null
  const cfg = readJson(file) as unknown as FleetFileConfig | null
  if (!cfg || !Array.isArray(cfg.nodes)) throw new Error(`${file}: expected { sshUser, sshKeyPath, nodes: [...] }`)
  const leases = cfg.leasesFile && existsSync(cfg.leasesFile) ? parseLeases(readFileSync(cfg.leasesFile, 'utf8')) : new Map()
  const hosts: FleetHost[] = cfg.nodes.map((n) => {
    const lease = leases.get(n.id)
    const ip = n.ip ?? lease?.ip
    if (!ip) throw new Error(`${file}: no address for ${n.id} (set "ip" or add it to ${cfg.leasesFile ?? 'leasesFile'})`)
    const snap = cfg.stateDir ? path.join(cfg.stateDir, n.id) : null
    const host = snap ? readJson(path.join(snap, 'host.json')) : null
    const release = (host?.release ?? {}) as Record<string, unknown>
    const fw = snap ? ((readJson(path.join(snap, 'firmware.json'))?.data ?? {}) as Record<string, unknown>) : {}
    const dmi = (fw.platform_dmi ?? {}) as Record<string, unknown>
    return {
      id: n.id,
      ip,
      mac: lease?.mac ?? null,
      rack: n.rack,
      ring: n.ring === 'canary' || n.ring === 'ring2' ? n.ring : 'ring1',
      model: n.model ?? modelFromPlatform([release.DGX_PLATFORM, dmi.sys_vendor, dmi.product_name, dmi.product_version].map(str).join(' ')),
      serial: str(release.DGX_SERIAL_NUMBER) || str(dmi.product_serial),
      assetTag: str(fw.asset_id) || str(release.DGX_SERIAL_NUMBER),
      // SWBUILD is the factory image; each OTA appends its own version, and the snapshot keeps the last
      dgxOs: str(release.DGX_OTA_VERSION) || str(release.DGX_SWBUILD_VERSION),
      uefi: str(dmi.bios_version),
    }
  })
  const switches = (cfg.switches ?? []).map((s) => {
    if (!s.id || !s.host || !s.secretFile || (s.role !== 'fleet' && s.role !== 'fabric') || (s.kind !== 'snmp' && s.kind !== 'routeros')) {
      throw new Error(`${file}: each switch needs id, host, secretFile, role (fleet | fabric) and kind (snmp | routeros)`)
    }
    return s
  })
  const storage = (cfg.storage ?? []).map((s) => {
    if (!s.id || !/^[^@\s]+@[^@\s]+$/.test(s.host ?? '')) throw new Error(`${file}: each storage host needs id and host (user@address)`)
    return s
  })
  return { groups: (cfg.groups ?? []).filter((g) => Array.isArray(g.nodeIds) && g.nodeIds.length > 1), sshUser: cfg.sshUser, sshKeyPath: cfg.sshKeyPath, toolsDir: cfg.toolsDir ?? '/opt/dgx_spark_management', hosts, switches, storage, fanShelf: Number.isInteger(cfg.fanShelf) ? cfg.fanShelf! : 1, jobsDir: resolveJobsDir(file) }
}
