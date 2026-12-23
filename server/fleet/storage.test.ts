// @vitest-environment node
import net from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FleetDb } from './db.ts'
import { AlertEngine } from './alerts.ts'
import { nfsPing } from './nfs.ts'
import { StorageManager, type StorageConfig } from './storage.ts'
import { driveName, healthCommand, parseHealth, parsePools } from './zfs.ts'

const T = Date.UTC(2026, 11, 22, 12)
const GiB = 1024 ** 3

// what OpenZFS 2.4 prints (`zpool status -j --json-int`), with made-up drives
const disk = (name: string, over: Record<string, unknown> = {}) => ({
  name, vdev_type: 'disk', guid: 1, path: `/dev/disk/by-id/${name}-part1`, phys_path: 'pci-0000:0b:00.0-ata-1.0', devid: `${name}-part1`, class: 'normal', state: 'ONLINE',
  rep_dev_size: 28000328176982, phys_space: 28001028800512, read_errors: 0, write_errors: 0, checksum_errors: 0, slow_ios: 0, ...over,
})
type Child = ReturnType<typeof disk> | ReturnType<typeof group>
const byName = (list: { name: string }[]) => Object.fromEntries(list.map((v) => [v.name, v]))
const group = (name: string, children: unknown[], state = 'ONLINE') => ({
  name, vdev_type: name.replace(/\d?-.*/, ''), guid: 2, class: 'normal', state, read_errors: 0, write_errors: 0, checksum_errors: 0, vdevs: byName(children as { name: string }[]),
})
const HDDS = ['HD01', 'HD02', 'HD03', 'HD04', 'HD05', 'HD06'].map((s) => `ata-ST28000NT000-4AB103_${s}`)
const SSDS = ['SS01', 'SS02'].map((s) => `ata-WD_Red_SA500_2.5_4TB_${s}`)
const SCRUBBED = { function: 'SCRUB', state: 'FINISHED', start_time: T / 1000 - 100_000, end_time: T / 1000 - 86_400, to_examine: 20528727543808, examined: 20528727801856, skipped: 913408, processed: 0, errors: 0, bytes_per_scan: 0, pass_start: 1, scrub_pause: 0, scrub_spent_paused: 0, issued_bytes_per_scan: 0, issued: 20528726888448 }

function pool({ state = 'ONLINE', data = [group('raidz2-0', HDDS.map((d) => disk(d)))] as Child[], used = 20_000 * GiB, free = 80_000 * GiB, ...over }: Record<string, unknown> & { state?: string; data?: Child[]; used?: number; free?: number } = {}): string {
  const tank = {
    name: 'tank', state, pool_guid: 3, txg: 4, spa_version: 5000, zpl_version: 5, scan_stats: SCRUBBED,
    vdevs: { tank: { name: 'tank', vdev_type: 'root', guid: 3, class: 'normal', state, read_errors: 0, write_errors: 0, checksum_errors: 0, vdevs: byName(data) } },
    special: byName([group('mirror-1', SSDS.map((d) => disk(d, { class: 'special' })))]), error_count: 0, ...over,
  }
  return `${JSON.stringify({ output_version: { command: 'zpool status', vers_major: 0, vers_minor: 1 }, pools: { tank } })}\n===\ntank\t${used}\t${free}\n`
}

const smart = (path: string, over: Record<string, unknown> = {}) =>
  `=== ${path}\n${JSON.stringify({
    smartctl: { exit_status: 0 }, device: { protocol: 'ATA' }, model_name: 'ST28000NT000-4AB103', serial_number: path.match(/_([A-Z0-9]+)-part1$/)?.[1], rotation_rate: 7200, smart_status: { passed: true },
    temperature: { current: 29, op_limit_max: 60 }, power_on_time: { hours: 6118 }, ata_smart_attributes: { table: [[5, 0], [197, 0], [198, 0], [199, 1]].map(([id, value]) => ({ id, raw: { value } })) }, ...over,
  })}\n`

describe('reading a pool', () => {
  it('reads its drives by group, its space after parity, and its last scrub', () => {
    const [p] = parsePools(pool(), T)
    expect(p).toMatchObject({
      name: 'tank', state: 'ONLINE', problem: null, dataErrors: 0, layout: 'raidz2 of 6 drives, metadata on a mirror of 2', usedBytes: 20_000 * GiB, freeBytes: 80_000 * GiB,
      scan: { kind: 'scrub', state: 'finished', errors: 0, endedAt: T - 86_400_000 },
    })
    expect(p.drives.map((d) => `${d.role} ${d.group} ${d.model} ${d.serial} ${d.state}`)).toEqual([
      ...['HD01', 'HD02', 'HD03', 'HD04', 'HD05', 'HD06'].map((s) => `data raidz2-0 ST28000NT000-4AB103 ${s} ONLINE`),
      ...['SS01', 'SS02'].map((s) => `metadata mirror-1 WD Red SA500 2.5 4TB ${s} ONLINE`),
    ])
  })

  it('names a drive that is gone by where it was, and finds one next to its replacement', () => {
    const gone = disk('1234567890123', { state: 'UNAVAIL', path: undefined, was: `/dev/disk/by-id/${HDDS[2]}-part1` })
    const [p] = parsePools(pool({
      state: 'DEGRADED', status: 'One or more devices is currently being resilvered.  The pool will\n\tcontinue to function, possibly in a degraded state.',
      data: [group('raidz2-0', [disk(HDDS[0]), disk(HDDS[1], { state: 'FAULTED', aux: 'too many errors', checksum_errors: 41 }), group('replacing-2', [gone, disk('ata-ST28000NT000-4AB103_HD99')], 'DEGRADED')], 'DEGRADED')],
      spares: byName([disk('ata-ST28000NT000-4AB103_SP01', { state: 'AVAIL' })]),
      // 400 of 1000 GiB, 100 GiB of them in the 1000 s since it was resumed: 600 GiB left at 0.1 GiB/s
      scan_stats: { function: 'RESILVER', state: 'SCANNING', start_time: T / 1000 - 5000, end_time: 0, to_examine: 1010 * GiB, skipped: 10 * GiB, issued: 400 * GiB, processed: 60 * GiB, errors: 0, pass_start: T / 1000 - 1000, scrub_pause: 0, scrub_spent_paused: 0, issued_bytes_per_scan: 100 * GiB },
    }), T)
    expect(p).toMatchObject({ state: 'DEGRADED', layout: 'raidz2 of 3 drives, metadata on a mirror of 2, 1 spare', problem: 'One or more devices is currently being resilvered. The pool will continue to function, possibly in a degraded state.' })
    expect(p.scan).toEqual({ kind: 'resilver', state: 'running', startedAt: T - 5_000_000, errors: 0, percent: 40, leftMs: 6_000_000 })
    expect(p.drives.filter((d) => d.role === 'data').map((d) => [d.serial, d.state, d.group])).toEqual([['HD01', 'ONLINE', 'raidz2-0'], ['HD02', 'FAULTED', 'raidz2-0'], ['HD03', 'UNAVAIL', 'raidz2-0'], ['HD99', 'ONLINE', 'raidz2-0']])
    expect(p.drives[1]).toMatchObject({ reason: 'too many errors', errors: { read: 0, write: 0, checksum: 41 } })
    expect(p.drives.at(-1)).toMatchObject({ role: 'spare', state: 'AVAIL', group: '' })
  })

  it('has no time left for a paused scrub, and no scan before the first one', () => {
    const paused = parsePools(pool({ scan_stats: { ...SCRUBBED, state: 'SCANNING', issued: SCRUBBED.to_examine / 2, issued_bytes_per_scan: 50 * GiB, scrub_pause: T / 1000 } }), T)[0]
    expect(paused.scan).toMatchObject({ state: 'paused', percent: expect.closeTo(50, 1) })
    expect(paused.scan).not.toHaveProperty('leftMs')
    expect(parsePools(pool({ scan_stats: undefined }), T)[0].scan).toBeNull()
  })

  it('describes other layouts', () => {
    const layout = (data: Child[], over = {}) => parsePools(pool({ data, special: undefined, ...over }), T)[0].layout
    expect(layout([group('mirror-0', [disk('a'), disk('b')]), group('mirror-1', [disk('c'), disk('d')])])).toBe('2 × mirror of 2 drives')
    expect(layout([disk('a')])).toBe('1 single drive')
    expect(layout([disk('a'), disk('b')], { logs: byName([disk('c')]), l2cache: byName([disk('d'), disk('e')]) })).toBe('2 single drives, log on 1 single drive, cache on 2 single drives')
    expect(layout([group('draid2:4d:10c:1s-0', [disk('a'), disk('b')])])).toBe('draid2 of 2 drives')
  })

  it('takes a drive’s model and serial from its name', () => {
    expect(driveName('/dev/disk/by-id/ata-WD_Red_SA500_2.5_4TB_24AB0000123-part1')).toEqual({ id: 'ata-WD_Red_SA500_2.5_4TB_24AB0000123', model: 'WD Red SA500 2.5 4TB', serial: '24AB0000123' })
    expect(driveName('/dev/disk/by-id/nvme-Samsung_SSD_990_PRO_4TB_S7AB00001_1-part2')).toEqual({ id: 'nvme-Samsung_SSD_990_PRO_4TB_S7AB00001_1', model: 'Samsung SSD 990 PRO 4TB', serial: 'S7AB00001' })
    expect(driveName('/dev/disk/by-id/wwn-0x5000c500e1234567')).toMatchObject({ model: 'wwn-0x5000c500e1234567', serial: '' })
    expect(driveName('/dev/sdb1')).toMatchObject({ id: 'sdb1', serial: '' })
  })
})

describe('reading a drive’s own health', () => {
  const [a, b] = ['/dev/disk/by-id/ata-ST28000NT000-4AB103_HD01-part1', '/dev/disk/by-id/ata-WD_Red_SA500_2.5_4TB_SS01-part1']
  it('reads hard drives, flash and NVMe', () => {
    const got = parseHealth([
      smart(a, { ata_smart_attributes: { table: [[5, 8], [197, 16], [198, 16], [199, 1]].map(([id, value]) => ({ id, raw: { value } })) } }),
      smart(b, { model_name: 'WD Red SA500 2.5 4TB', rotation_rate: 0, temperature: { current: 24 }, ata_smart_attributes: { table: [{ id: 5, raw: { value: 0 } }, { id: 199, raw: { value: 99 } }] } }),
      smart('/dev/nvme0n1p1', { device: { protocol: 'NVMe' }, rotation_rate: undefined, serial_number: 'NV01', temperature: { current: 41, op_limit_max: 83 }, ata_smart_attributes: undefined, endurance_used: { current_percent: 3 }, nvme_smart_health_information_log: { media_errors: 2 } }),
    ].join('\n'), '', T)
    expect(got.get(a)).toEqual({ model: 'ST28000NT000-4AB103', serial: 'HD01', kind: 'hdd', asleep: false, error: null, health: { passed: true, tempC: 29, maxTempC: 60, poweredOnHours: 6118, reallocated: 8, unreadable: 16, linkErrors: 1, wornPct: null, readAt: T } })
    // it doesn't say how hot it may get, nor which sectors it can't read
    expect(got.get(b)).toMatchObject({ kind: 'ssd', health: { tempC: 24, maxTempC: null, reallocated: 0, unreadable: null, linkErrors: 99 } })
    expect(got.get('/dev/nvme0n1p1')).toMatchObject({ kind: 'nvme', health: { tempC: 41, maxTempC: 83, unreadable: 2, wornPct: 3, reallocated: null } })
  })

  it('tells a sleeping drive from one it can’t open, and says when sudo refuses', () => {
    const got = parseHealth(`${smart(a, { smartctl: { exit_status: 2 }, power_mode: { ata_value: 0, name: 'STANDBY' } })}\n${smart(b, { smartctl: { exit_status: 2, messages: [{ string: 'Smartctl open device: /dev/sdg failed: No such device', severity: 'error' }] } })}`, '', T)
    expect(got.get(a)).toMatchObject({ asleep: true, error: null, health: null })
    expect(got.get(b)).toMatchObject({ asleep: false, error: 'Smartctl open device: /dev/sdg failed: No such device', health: null })
    expect(parseHealth(`=== ${a}\n\n=== ${b}\n\n`, 'sudo: a password is required\nsudo: a password is required\n', T).get(b)?.error).toBe('sudo: a password is required')
    // a warning bit (an old error in its log) is still a reading
    expect(parseHealth(smart(a, { smartctl: { exit_status: 64 } }), '', T).get(a)?.health?.passed).toBe(true)
  })

  it('quotes the paths it passes on', () => {
    expect(healthCommand(["/dev/disk/by-id/x'; reboot; '"])).toContain(`for p in '/dev/disk/by-id/x'\\''; reboot; '\\'''; do`)
  })
})

describe('watching a storage host', () => {
  const CFG: StorageConfig = { id: 'nas-01', host: 'admin@10.0.1.5', pools: ['tank'], nfs: true }

  function setup(cfg = CFG, db = new FleetDb(':memory:')) {
    const world = { now: T, pools: pool(), health: [...HDDS, ...SSDS].map((d) => smart(`/dev/disk/by-id/${d}-part1`)).join('\n'), stderr: '', sshDown: false, nfsDown: false }
    const alerts = new AlertEngine(db, () => {}, () => world.now)
    const run = vi.fn(async (script: string) => {
      if (world.sshDown) return { code: 255, stdout: '', stderr: 'ssh: connect to host 10.0.1.5 port 22: Connection timed out\r\n' }
      return script.includes('zpool status') ? { code: 0, stdout: world.pools, stderr: '' } : { code: 0, stdout: world.health, stderr: world.stderr }
    })
    const ping = async () => {
      if (world.nfsDown) throw new Error('connect ECONNREFUSED 10.0.1.5:2049')
      return 0.6
    }
    const m = new StorageManager(
      { incident: (rule, key, title, detail) => alerts.report(rule, key, title, detail), limit: (rule, key) => alerts.limit(rule, key), changed: () => {} },
      [cfg], { db, now: () => world.now, shell: () => ({ run, close: () => {} }), ping },
    )
    const open = () => alerts.list().filter((i) => i.status === 'ongoing').map((i) => `${i.severity}: ${i.title}. ${i.timeline[0].text}`)
    /** polls it for a while, every 30 s */
    const pass = async (minutes: number) => {
      for (const end = world.now + minutes * 60_000; world.now < end;) {
        world.now += 30_000
        await m.pollAll()
      }
    }
    return { m, world, alerts, open, pass, run, db }
  }

  it('shows a healthy one, reads its drives every 10 minutes and its pools every time', async () => {
    const { m, open, pass, run } = setup()
    await m.pollAll()
    const [h] = m.state().hosts
    expect(h).toMatchObject({ id: 'nas-01', name: 'nas-01', reachable: true, everReached: true, error: null, readAt: T, nfs: { ok: true, ms: 0.6 }, healthError: null })
    expect(h.pools[0].drives[0]).toEqual({
      id: HDDS[0], model: 'ST28000NT000-4AB103', serial: 'HD01', kind: 'hdd', group: 'raidz2-0', role: 'data', state: 'ONLINE', reason: null, errors: { read: 0, write: 0, checksum: 0 }, problem: null, hot: false,
      health: { passed: true, tempC: 29, maxTempC: 60, poweredOnHours: 6118, reallocated: 0, unreadable: 0, linkErrors: 1, wornPct: null, readAt: T },
    })
    await pass(10)
    expect(open()).toEqual([])
    expect(run.mock.calls.filter(([s]) => s.includes('zpool status'))).toHaveLength(21)
    expect(run.mock.calls.filter(([s]) => s.includes('for p in'))).toHaveLength(2)
  })

  it('raises a degraded pool after a minute, naming the drive, and closes it once it is whole again', async () => {
    const { world, open, pass } = setup()
    await pass(1)
    world.pools = pool({ state: 'DEGRADED', status: 'One or more devices has been removed by the administrator.', data: [group('raidz2-0', [disk(HDDS[0], { state: 'REMOVED' }), ...HDDS.slice(1).map((d) => disk(d))], 'DEGRADED')] })
    await pass(1)
    expect(open()).toEqual([])
    await pass(0.5)
    expect(open()).toEqual(['critical: nas-01: pool tank is not healthy. DEGRADED. ST28000NT000-4AB103 HD01 is REMOVED. One or more devices has been removed by the administrator.'])
    world.pools = pool()
    await pass(0.5)
    expect(open()).toEqual([])
  })

  it('raises lost data in a pool that is still ONLINE, and a pool that wasn’t imported', async () => {
    const { m, world, open, pass } = setup()
    await pass(0.5)
    world.pools = pool({ error_count: 3, msgid: 'ZFS-8000-8A', status: 'One or more devices has experienced an error resulting in data corruption.' })
    await pass(1.5)
    expect(open()).toEqual(['critical: nas-01: pool tank is not healthy. ONLINE, 3 files or blocks lost. One or more devices has experienced an error resulting in data corruption.'])
    world.pools = '{"output_version":{"command":"zpool status"},"pools":{}}\n===\n'
    await pass(0.5)
    expect(m.state().hosts[0].pools[0]).toMatchObject({ name: 'tank', state: 'MISSING', layout: 'raidz2 of 6 drives, metadata on a mirror of 2' })
    expect(open()).toHaveLength(1)
  })

  it('raises a drive with errors, one that fails its check and a hot one, at the limits set', async () => {
    const { m, world, alerts, open, pass } = setup()
    // ZFS remarks on the pool too, but it is ONLINE: one alert, not two
    world.pools = pool({ msgid: 'ZFS-8000-9P', status: 'One or more devices has experienced an unrecoverable error.', data: [group('raidz2-0', [disk(HDDS[0], { checksum_errors: 2, read_errors: 1 }), ...HDDS.slice(1).map((d) => disk(d))])] })
    world.health = [smart(`/dev/disk/by-id/${HDDS[1]}-part1`, { smart_status: { passed: false }, temperature: { current: 55 } }), smart(`/dev/disk/by-id/${SSDS[0]}-part1`, { rotation_rate: 0, temperature: { current: 64 } })].join('\n')
    await pass(2)
    expect(open().sort()).toEqual([
      'warning: nas-01: drive HD01 has errors. ST28000NT000-4AB103 in raidz2-0: 1 read, 2 checksum errors',
      'warning: nas-01: drive HD02 has errors. ST28000NT000-4AB103 in raidz2-0: its SMART check failed',
      'warning: nas-01: drive HD02 is hot. ST28000NT000-4AB103 in raidz2-0: 55 °C',
    ])
    expect(m.state().hosts[0].pools[0].drives.filter((d) => d.hot || d.problem).map((d) => d.serial)).toEqual(['HD01', 'HD02'])
    alerts.setLimits('rule-drive-errors', { errors: 4 })
    alerts.setLimits('rule-drive-temp', { hdd: 56, ssd: 60 })
    await pass(0.5)
    expect(open().sort()).toEqual(['warning: nas-01: drive HD02 has errors. ST28000NT000-4AB103 in raidz2-0: its SMART check failed', 'warning: nas-01: drive SS01 is hot. ST28000NT000-4AB103 in mirror-1: 64 °C'])
  })

  /** every incident there has been, open or not */
  const all = (alerts: AlertEngine) => alerts.list().map((i) => `${i.status}: ${i.title}`).sort()

  it('keeps its alerts open across a restart, until what raised them was read again', async () => {
    const first = setup()
    const bad = pool({ state: 'DEGRADED', used: 90_000 * GiB, free: 10_000 * GiB })
    const health = [smart(`/dev/disk/by-id/${HDDS[1]}-part1`, { smart_status: { passed: false } }), smart(`/dev/disk/by-id/${HDDS[2]}-part1`, { temperature: { current: 56 } })].join('\n')
    Object.assign(first.world, { pools: bad, health })
    await first.pass(2)
    first.world.nfsDown = true
    await first.pass(4)
    const five = ['nas-01 not answering', 'nas-01: drive HD02 has errors', 'nas-01: drive HD03 is hot', 'nas-01: pool tank is filling up', 'nas-01: pool tank is not healthy']
    expect(all(first.alerts)).toEqual(five.map((t) => `ongoing: ${t}`))
    const second = setup(CFG, first.db)
    // the space it uses isn't told this time
    Object.assign(second.world, { now: first.world.now, nfsDown: true, pools: bad.replace(/===[^]*/, '===\n'), health })
    await second.pass(4)
    expect(all(second.alerts)).toEqual(five.map((t) => `ongoing: ${t}`))
    // one that can't be read any more: a failed check stays, a temperature doesn't
    const third = setup(CFG, first.db)
    Object.assign(third.world, { now: second.world.now, pools: pool(), health: '', stderr: 'sudo: a password is required' })
    await third.pass(1)
    expect(third.open()).toEqual(['warning: nas-01: drive HD02 has errors. ST28000NT000-4AB103 in raidz2-0: its SMART check failed'])
    third.world.health = [...HDDS, ...SSDS].map((d) => smart(`/dev/disk/by-id/${d}-part1`)).join('\n')
    await third.pass(10)
    expect(all(third.alerts)).toEqual(five.map((t) => `resolved: ${t}`))
  })

  it('closes the alert of a drive whose name it learned later, and of a host that got another name', async () => {
    const [a, b] = ['wwn-0x5000c500e1234567', 'wwn-0x5000c500e1234568']
    const { world, alerts, pass, db } = setup()
    world.pools = pool({ data: [group('raidz1-0', [disk(a, { checksum_errors: 2 }), disk(b)])] })
    world.health = [a, b].map((d, i) => smart(`/dev/disk/by-id/${d}-part1`, { serial_number: `HD0${i + 1}` })).join('\n')
    await pass(1)
    expect(all(alerts)).toEqual([`ongoing: nas-01: drive ${a} has errors`])
    const renamed = setup({ ...CFG, name: 'Library' }, db)
    Object.assign(renamed.world, { now: world.now, pools: world.pools, health: world.health })
    await renamed.pass(1)
    expect(all(renamed.alerts)).toEqual([`ongoing: nas-01: drive ${a} has errors`])
    renamed.world.pools = pool({ data: [group('raidz1-0', [disk(a), disk(b)])] })
    await renamed.pass(0.5)
    expect(all(renamed.alerts)).toEqual([`resolved: nas-01: drive ${a} has errors`])
  })

  it('raises one alert for a drive its pool lists twice', async () => {
    const { m, world, alerts, pass } = setup()
    const spare = 'ata-ST28000NT000-4AB103_SP01'
    world.pools = pool({ data: [group('raidz2-0', [group('spare-0', [disk(HDDS[0], { state: 'FAULTED' }), disk(spare, { checksum_errors: 5 })], 'DEGRADED'), ...HDDS.slice(1).map((d) => disk(d))])], spares: byName([disk(spare, { class: 'spare', state: 'INUSE' })]) })
    await pass(10)
    expect(m.state().hosts[0].pools[0].drives.filter((d) => d.id === spare)).toHaveLength(2)
    expect(all(alerts)).toEqual(['ongoing: nas-01: drive SP01 has errors'])
  })

  it('closes the alert of a hot drive once its temperature is half an hour old', async () => {
    const { m, world, open, pass } = setup()
    world.health = smart(`/dev/disk/by-id/${HDDS[0]}-part1`, { temperature: { current: 56 } })
    await pass(1)
    world.health = smart(`/dev/disk/by-id/${HDDS[0]}-part1`, { smartctl: { exit_status: 2 }, power_mode: { name: 'STANDBY' } })
    await pass(28)
    expect(open()).toHaveLength(1)
    await pass(2)
    expect(open()).toEqual([])
    expect(m.state().hosts[0].pools[0].drives[0].health).toMatchObject({ passed: true, tempC: null })
  })

  it('closes the alerts of a host that was taken out of the site config', async () => {
    const first = setup()
    first.world.pools = pool({ used: 90_000 * GiB, free: 10_000 * GiB })
    await first.pass(1)
    expect(first.open()).toHaveLength(1)
    const second = setup({ id: 'nas-02', host: 'admin@10.0.1.6' }, first.db)
    second.world.sshDown = true
    second.m.start()
    second.m.stop()
    expect(second.open()).toEqual([])
  })

  it('closes the alert of a drive that was replaced, also when SparkMan restarted in between', async () => {
    const first = setup()
    first.world.pools = pool({ data: [group('raidz2-0', [disk(HDDS[0], { checksum_errors: 2 }), ...HDDS.slice(1).map((d) => disk(d))])] })
    await first.pass(0.5)
    expect(first.open()).toHaveLength(1)
    const second = setup(CFG, first.db)
    second.world.now += 3_600_000
    second.world.pools = pool({ data: [group('raidz2-0', [disk('ata-ST28000NT000-4AB103_HD99'), ...HDDS.slice(1).map((d) => disk(d))])] })
    await second.pass(0.5)
    expect(second.open()).toEqual([])
  })

  it('raises a pool that fills up', async () => {
    const { m, world, open, pass } = setup()
    world.pools = pool({ used: 85_500 * GiB, free: 14_500 * GiB })
    await pass(0.5)
    expect(open()).toEqual(['warning: nas-01: pool tank is filling up. 85% used'])
    expect(m.state().fullPct).toBe(85)
  })

  it('raises a host that stops answering after 3 minutes, and leaves its other alerts and last reading alone', async () => {
    const { m, world, open, pass } = setup()
    world.pools = pool({ used: 90_000 * GiB, free: 10_000 * GiB })
    await pass(1)
    const last = world.now
    world.sshDown = true
    await pass(3)
    expect(open()).toEqual(['warning: nas-01: pool tank is filling up. 90% used'])
    await pass(0.5)
    expect(open().sort()).toEqual(['critical: nas-01 not answering. Reading it over SSH fails: ssh: connect to host 10.0.1.5 port 22: Connection timed out', 'warning: nas-01: pool tank is filling up. 90% used'])
    expect(m.state().hosts[0]).toMatchObject({ reachable: false, readAt: last, pools: [{ state: 'ONLINE' }] })
    world.sshDown = false
    await pass(0.5)
    expect(open()).toEqual(['warning: nas-01: pool tank is filling up. 90% used'])
  })

  it('raises an NFS server that is down while the host itself answers', async () => {
    const { m, world, open, pass } = setup()
    await pass(0.5)
    world.nfsDown = true
    await pass(3.5)
    expect(open()).toEqual(["critical: nas-01 not answering. Its NFS server doesn't answer: connect ECONNREFUSED 10.0.1.5:2049"])
    expect(m.state().hosts[0]).toMatchObject({ reachable: true, nfs: { ok: false } })
    const noNfs = setup({ id: 'nas-01', host: 'admin@10.0.1.5' })
    await noNfs.pass(0.5)
    expect(noNfs.m.state().hosts[0].nfs).toBeNull()
  })

  it('stays quiet about a host that has never answered, and says why it can’t read one', async () => {
    const { m, world, open, pass, run } = setup()
    world.sshDown = true
    world.nfsDown = true
    await pass(10)
    expect(open()).toEqual([])
    expect(m.state().hosts[0]).toMatchObject({ reachable: false, everReached: false, readAt: null, pools: [] })
    run.mockResolvedValue({ code: 2, stdout: '', stderr: "invalid option 'j'\nusage:\n\tstatus [--power]" })
    await pass(0.5)
    expect(m.state().hosts[0].error).toBe('its ZFS is too old: SparkMan needs OpenZFS 2.3 or newer (zpool status -j)')
  })

  it('keeps a drive’s last health when it sleeps, and says when none can be read', async () => {
    const { m, world, pass } = setup()
    const drive = () => m.state().hosts[0].pools[0].drives[0]
    await pass(0.5)
    world.health = smart(`/dev/disk/by-id/${HDDS[0]}-part1`, { smartctl: { exit_status: 2 }, power_mode: { name: 'STANDBY' } })
    await pass(10)
    expect(drive().health).toMatchObject({ tempC: 29, readAt: T + 30_000 })
    world.health = HDDS.map((d) => `=== /dev/disk/by-id/${d}-part1\n\n`).join('')
    world.stderr = 'sudo: a password is required\n'
    await pass(10)
    expect(m.state().hosts[0].healthError).toBe('sudo: a password is required')
    expect(drive().health).toMatchObject({ tempC: 29 })
  })
})

describe('asking an NFS server for nothing', () => {
  const servers: net.Server[] = []
  afterEach(() => { for (const s of servers.splice(0)) s.close() })
  const serve = (onData: (call: Buffer, socket: net.Socket) => void) =>
    new Promise<number>((resolve) => {
      const s = net.createServer((socket) => socket.on('data', (d) => onData(d, socket)).on('error', () => {}))
      servers.push(s)
      s.listen(0, '127.0.0.1', () => resolve((s.address() as net.AddressInfo).port))
    })

  it('resolves on its reply', async () => {
    let call: Buffer = Buffer.alloc(0)
    const port = await serve((d, socket) => {
      call = d
      const reply = Buffer.alloc(28)
      reply.writeUInt32BE(0x80000018, 0)
      d.copy(reply, 4, 4, 8)
      reply.writeUInt32BE(1, 8)
      // in two pieces, as a network may
      socket.write(reply.subarray(0, 10))
      setTimeout(() => socket.write(reply.subarray(10)), 20)
    })
    expect(await nfsPing('127.0.0.1', { port })).toBeGreaterThan(0)
    // a NULL call of NFS version 4 (RFC 5531)
    expect([call.length, call.readUInt32BE(8), call.readUInt32BE(12), call.readUInt32BE(16), call.readUInt32BE(20), call.readUInt32BE(24)]).toEqual([44, 0, 2, 100003, 4, 0])
  })

  it('rejects one that is silent, closed, or something else', async () => {
    const silent = await serve(() => {})
    await expect(nfsPing('127.0.0.1', { port: silent, timeoutMs: 80 })).rejects.toThrow('no answer within 0.08 s')
    const other = await serve((_d, socket) => socket.write('SSH-2.0-OpenSSH_10.0\r\n'))
    await expect(nfsPing('127.0.0.1', { port: other })).rejects.toThrow('not an NFS server')
    const hangsUp = await serve((_d, socket) => socket.end())
    await expect(nfsPing('127.0.0.1', { port: hangsUp })).rejects.toThrow('closed the connection')
    await expect(nfsPing('127.0.0.1', { port: 1 })).rejects.toThrow('ECONNREFUSED')
  })
})
