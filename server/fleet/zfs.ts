import type { DriveHealth, StorageDrive, StoragePool, StorageRole, StorageScan } from '../../src/api/types.ts'
import { shq } from './ssh.ts'

// What SparkMan runs on a storage host, all of it read-only, and how it reads the answers.

/** A command stuck on a dying pool or drive can't be killed: once a few are, don't add another every time. */
const notStuck = (name: string) => `[ "$(pgrep -cx ${name})" -gt 3 ] && { echo "earlier ${name} commands on this host are still hanging" >&2; exit 75; }`

/** Every pool with its drives, then how full each one is. Needs OpenZFS 2.3 (`zpool status -j`) and no root. */
export const POOLS_COMMAND = `PATH=$PATH:/usr/sbin:/sbin
${notStuck('zpool')}
timeout 15 zpool status -j --json-int && echo === && timeout 15 zfs list -Hp -d 0 -o name,used,avail`

/** What `smartctl` is asked. `-n standby` leaves a sleeping drive asleep; the rest are the reads that are quick on every drive. */
export const SMARTCTL_ARGS = '--json=c -n standby -i -H -A -l scttempsts'

/** Each drive's own health, by the path the pool has for it (a partition or a link: smartctl gets the drive itself). Needs root. */
export const healthCommand = (paths: string[]): string => `PATH=$PATH:/usr/sbin:/sbin
command -v smartctl > /dev/null || { echo "smartctl is not installed there (smartmontools)" >&2; exit 69; }
${notStuck('smartctl')}
[ "$(id -u)" = 0 ] || as="sudo -n"
for p in ${paths.map(shq).join(' ')}; do
  d=$(readlink -f "$p"); k=\${d##*/}
  [ -e "/sys/class/block/$k/partition" ] && d=/dev/$(basename "$(readlink -f "/sys/class/block/$k/..")")
  echo "=== $p"; $as smartctl ${SMARTCTL_ARGS} "$d"; echo
done`

interface Vdev {
  name: string
  path?: string
  state?: string
  /** a drive that is gone goes by a number; this is where it was */
  was?: string
  aux?: string
  read_errors?: number
  write_errors?: number
  checksum_errors?: number
  vdevs?: Record<string, Vdev>
}

type Vdevs = Record<string, Vdev>

interface PoolJson {
  name: string
  state: string
  status?: string
  msgid?: string
  error_count?: number
  scan_stats?: Record<string, number | string>
  vdevs?: Vdevs
  special?: Vdevs
  dedup?: Vdevs
  logs?: Vdevs
  l2cache?: Vdevs
  spares?: Vdevs
}

/** A pool as ZFS reports it: its drives' own health and what the alerts say of them come later. */
export type PoolReading = Omit<StoragePool, 'drives'> & { drives: DriveReading[] }
export type DriveReading = Omit<StorageDrive, 'health' | 'kind' | 'problem' | 'hot'> & { path: string }

/** '/dev/disk/by-id/ata-WD_Red_SA500_24AB0000123-part1' → its id, model and serial, as far as the name tells. */
export function driveName(path: string): { id: string; model: string; serial: string } {
  const id = path.replace(/^.*\//, '').replace(/-part\d+$/, '')
  // an NVMe drive's name ends with its namespace: nvme-<model>_<serial>_1
  const m = /^(?:ata|scsi|nvme|usb)-(.+)_([^_]+)$/.exec(id.replace(/^(nvme-.+_.+)_\d{1,3}$/, '$1'))
  return { id, model: m ? m[1].replaceAll('_', ' ') : id, serial: m ? m[2] : '' }
}

const CLASSES: [keyof PoolJson, StorageRole][] = [['special', 'metadata'], ['dedup', 'dedup'], ['logs', 'log'], ['l2cache', 'cache'], ['spares', 'spare']]

/** The drives below a group; one that is being replaced sits next to its replacement, a level deeper. */
const leaves = (v: Vdev): Vdev[] => (v.vdevs ? Object.values(v.vdevs).flatMap(leaves) : [v])

export function parsePools(text: string, now: number): PoolReading[] {
  const [status, list = ''] = text.split(/^===$/m)
  const pools = (JSON.parse(status) as { pools?: Record<string, PoolJson> }).pools ?? {}
  const space = new Map(list.trim().split('\n').map((l) => l.split('\t')).map(([name, used, avail]) => [name, { used: Number(used), free: Number(avail) }]))
  return Object.values(pools).map((p) => {
    const groups: { role: StorageRole; vdev: Vdev }[] = [
      ...Object.values(p.vdevs?.[p.name]?.vdevs ?? {}).map((vdev) => ({ role: 'data' as const, vdev })),
      ...CLASSES.flatMap(([key, role]) => Object.values((p[key] as Vdevs | undefined) ?? {}).map((vdev) => ({ role, vdev }))),
    ]
    const at = space.get(p.name)
    return {
      name: p.name,
      state: p.state,
      layout: layoutOf(groups),
      // ZFS also remarks on healthy pools (a feature that isn't enabled yet): only its numbered messages are problems
      problem: p.state !== 'ONLINE' || p.msgid ? (p.status ?? `The pool is ${p.state}`).replace(/\s+/g, ' ').trim() : null,
      dataErrors: p.error_count ?? 0,
      usedBytes: at?.used ?? null,
      freeBytes: at?.free ?? null,
      scan: scanOf(p.scan_stats, now),
      drives: groups.flatMap(({ role, vdev }) => leaves(vdev).map((d) => {
        const path = d.path ?? d.was ?? d.name
        return {
          ...driveName(path), path, role, group: vdev.vdevs ? vdev.name : '', state: d.state ?? 'UNKNOWN', reason: d.aux ?? null,
          errors: { read: d.read_errors ?? 0, write: d.write_errors ?? 0, checksum: d.checksum_errors ?? 0 },
        }
      })),
    }
  })
}

/** 'raidz2 of 6 drives, metadata on a mirror of 2' */
function layoutOf(groups: { role: StorageRole; vdev: Vdev }[]): string {
  const roles: StorageRole[] = ['data', 'metadata', 'dedup', 'log', 'cache', 'spare']
  return roles.flatMap((role) => {
    const kinds = new Map<string, number>()
    for (const g of groups) {
      if (g.role !== role) continue
      const size = Object.keys(g.vdev.vdevs ?? {}).length
      const kind = size ? `${g.vdev.name.replace(/[-:].*$/, '')} of ${size}` : 'single drive'
      kinds.set(kind, (kinds.get(kind) ?? 0) + 1)
    }
    if (!kinds.size) return []
    if (role === 'spare') return [`${kinds.get('single drive')} spare`]
    const text = [...kinds].map(([kind, n]) => (kind === 'single drive' ? `${n} single ${n === 1 ? 'drive' : 'drives'}` : `${n > 1 ? `${n} × ` : ''}${kind}${role === 'data' ? ' drives' : ''}`)).join(' + ')
    return [role === 'data' ? text : `${role} on ${/^\d/.test(text) ? '' : 'a '}${text}`]
  }).join(', ')
}

/** Progress and time left the way `zpool status` works them out: a block is done once it was issued. */
function scanOf(s: PoolJson['scan_stats'], now: number): StorageScan | null {
  if (!s?.function || s.function === 'NONE') return null
  const n = (k: string) => Number(s[k] ?? 0)
  const kind = s.function === 'RESILVER' ? 'resilver' : 'scrub'
  const base = { kind, startedAt: n('start_time') * 1000, errors: n('errors') } as const
  if (s.state !== 'SCANNING') return { ...base, state: s.state === 'CANCELED' ? 'canceled' : 'finished', endedAt: n('end_time') * 1000 }
  const [total, issued, paused] = [n('to_examine') - n('skipped'), n('issued'), n('scrub_pause') > 0]
  const rate = n('issued_bytes_per_scan') / Math.max(1, now / 1000 - n('pass_start') - n('scrub_spent_paused'))
  const told = !paused && total >= issued && rate >= 10 * 1024 ** 2 && (kind === 'resilver' ? n('processed') > 0 : issued > 0)
  return {
    ...base, state: paused ? 'paused' : 'running', ...(total > 0 && { percent: Math.min(100, (100 * issued) / total) }),
    ...(told && { leftMs: Math.round(((total - issued) / rate) * 1000) }),
  }
}

interface SmartJson {
  model_name?: string
  scsi_model_name?: string
  serial_number?: string
  rotation_rate?: number
  device?: { protocol?: string }
  smartctl?: { exit_status?: number; messages?: { string: string }[] }
  power_mode?: { name?: string }
  smart_status?: { passed?: boolean }
  temperature?: { current?: number; op_limit_max?: number; drive_trip?: number }
  power_on_time?: { hours?: number }
  endurance_used?: { current_percent?: number }
  ata_smart_attributes?: { table?: { id: number; raw: { value: number } }[] }
  nvme_smart_health_information_log?: { media_errors?: number }
  scsi_grown_defect_list?: number
}

export interface SmartReading {
  model: string | null
  serial: string | null
  kind: StorageDrive['kind']
  /** null when it said nothing: asleep, or it couldn't be read */
  health: DriveHealth | null
  asleep: boolean
  error: string | null
}

/** `healthCommand`'s output → each path's reading. */
export function parseHealth(stdout: string, stderr: string, now: number): Map<string, SmartReading> {
  const out = new Map<string, SmartReading>()
  for (const block of stdout.split(/^=== /m).slice(1)) {
    const nl = block.indexOf('\n')
    let j: SmartJson | null = null
    try {
      j = JSON.parse(block.slice(nl + 1)) as SmartJson
    } catch {
      // nothing from smartctl: sudo refused, say
    }
    out.set(block.slice(0, nl), smartReading(j, stderr, now))
  }
  return out
}

function smartReading(j: SmartJson | null, stderr: string, now: number): SmartReading {
  const none = { model: j?.model_name ?? null, serial: j?.serial_number ?? null, kind: null, health: null, asleep: false, error: null }
  if (!j) return { ...none, error: stderr.trim().split('\n')[0] || 'smartctl printed nothing' }
  // exit 2 is both "asleep, left alone" and "can't open it"; only the first knows the power mode
  if ((j.smartctl?.exit_status ?? 0) & 3) {
    return j.power_mode ? { ...none, asleep: true } : { ...none, error: j.smartctl?.messages?.map((m) => m.string).join(' ') || 'smartctl could not read it' }
  }
  const raw = (id: number) => j.ata_smart_attributes?.table?.find((a) => a.id === id)?.raw.value
  const bad = [raw(197), raw(198)].filter((v) => v !== undefined)
  return {
    model: j.model_name ?? j.scsi_model_name ?? null,
    serial: j.serial_number ?? null,
    kind: j.device?.protocol === 'NVMe' ? 'nvme' : j.rotation_rate === undefined ? null : j.rotation_rate > 0 ? 'hdd' : 'ssd',
    asleep: false,
    error: null,
    health: {
      passed: j.smart_status?.passed ?? null,
      tempC: j.temperature?.current ?? null,
      maxTempC: j.temperature?.op_limit_max ?? j.temperature?.drive_trip ?? null,
      poweredOnHours: j.power_on_time?.hours ?? null,
      reallocated: raw(5) ?? j.scsi_grown_defect_list ?? null,
      // the same sectors usually show in both
      unreadable: bad.length ? Math.max(...bad) : (j.nvme_smart_health_information_log?.media_errors ?? null),
      linkErrors: raw(199) ?? null,
      wornPct: j.endurance_used?.current_percent ?? null,
      readAt: now,
    },
  }
}
