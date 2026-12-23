import type { DriveHealth, StorageDrive, StorageState } from '../types'

const DAY = 86_400_000
const TB = 1024 ** 4

/** One storage host with a healthy pool: six hard drives, and a pair of SSDs for the metadata. */
export function mockStorage(now: number): StorageState {
  const readAt = now - (now % 600_000)
  const wave = (i: number) => Math.round(Math.sin(readAt / 7_200_000 + i))
  const drive = (i: number, d: Pick<StorageDrive, 'model' | 'serial' | 'kind' | 'group' | 'role'>, health: Partial<DriveHealth>): StorageDrive => ({
    ...d, id: `ata-${d.model.replaceAll(' ', '_')}_${d.serial}`, state: 'ONLINE', reason: null, errors: { read: 0, write: 0, checksum: 0 }, problem: null, hot: false,
    health: { passed: true, tempC: 33 + (i % 3) + wave(i), maxTempC: 60, poweredOnHours: 9_480 + i * 3, reallocated: 0, unreadable: 0, linkErrors: 0, wornPct: null, readAt, ...health },
  })
  return {
    fullPct: 85,
    hosts: [{
      id: 'nas-01', name: 'nas-01', reachable: true, everReached: true, error: null, readAt: now - (now % 30_000), nfs: { ok: true, ms: 0.6, error: null }, healthError: null,
      pools: [{
        name: 'tank', state: 'ONLINE', layout: 'raidz2 of 6 drives, metadata on a mirror of 2', problem: null, dataErrors: 0, usedBytes: 31.4 * TB, freeBytes: 41.8 * TB,
        scan: { kind: 'scrub', state: 'finished', startedAt: now - 9 * DAY - 5 * 3_600_000, endedAt: now - 9 * DAY, errors: 0 },
        drives: [
          ...Array.from({ length: 6 }, (_, i) => drive(i, { model: 'HDD 20TB', serial: `HD20A00${i + 1}`, kind: 'hdd', group: 'raidz2-0', role: 'data' }, i === 3 ? { linkErrors: 2 } : {})),
          ...Array.from({ length: 2 }, (_, i) => drive(i, { model: 'SSD 2TB', serial: `SD02B00${i + 1}`, kind: 'ssd', group: 'mirror-1', role: 'metadata' }, { tempC: 28 + i, maxTempC: null, unreadable: null, wornPct: 4, poweredOnHours: 9_471 })),
        ],
      }],
    }],
  }
}
