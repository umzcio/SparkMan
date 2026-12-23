// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { connections } from './connections.ts'

const made: string[] = []
afterEach(() => made.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })))

interface Proc { pid: number; ppid?: number; sid?: number; name?: string; sockets?: number[] }

/** a /proc with these processes; `tcp` = [remote address and port, state, socket] */
function proc(processes: Proc[], tcp: [string, string, number][], tcp6: [string, string, number][] = []): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'proc-'))
  made.push(dir)
  const table = (rows: typeof tcp) => ['  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode',
    ...rows.map(([remote, state, socket], i) => `   ${i}: 0100000A:C350 ${remote} ${state} 00000000:00000000 00:00000000 00000000  1000        0 ${socket} 1 0000000000000000 20 4 30 10 -1`)].join('\n')
  for (const p of processes) {
    const at = path.join(dir, String(p.pid))
    mkdirSync(path.join(at, 'fd'), { recursive: true })
    mkdirSync(path.join(at, 'net'))
    mkdirSync(path.join(at, 'ns'))
    writeFileSync(path.join(at, 'stat'), `${p.pid} (${p.name ?? 'python3'}) S ${p.ppid ?? 1} ${p.sid ?? 1} ${p.sid ?? 1} 0 -1 4194560`)
    writeFileSync(path.join(at, 'net/tcp'), table(tcp))
    writeFileSync(path.join(at, 'net/tcp6'), table(tcp6))
    symlinkSync('net:[4026531840]', path.join(at, 'ns/net'))
    symlinkSync('/dev/null', path.join(at, 'fd/0'))
    p.sockets?.forEach((s, i) => symlinkSync(`socket:[${s}]`, path.join(at, `fd/${i + 3}`)))
  }
  writeFileSync(path.join(dir, 'uptime'), '1 1')
  return dir
}

describe('connections', () => {
  const servers: [string, string, number][] = [['0B00000A:22B8', '01', 501], ['0C00000A:1F40', '01', 502], ['0D00000A:22B8', '06', 503], ['0E00000A:22B8', '01', 504]]

  it('finds the servers a process tree is connected to, whoever in it holds the connection', () => {
    const dir = proc([
      { pid: 100, sid: 100, name: 'bash' },
      { pid: 110, ppid: 100, sid: 100, name: 'tb) S 1 (run', sockets: [501] },
      // its own parent has ended, so only the session ties it to the job
      { pid: 120, ppid: 1, sid: 100, sockets: [502] },
      // a connection that is closing, one the kernel no longer lists
      { pid: 130, ppid: 110, sid: 130, sockets: [503, 999] },
      { pid: 200, sid: 200, sockets: [504] },
      { pid: 300, sid: 300 },
    ], servers)
    const found = connections([100, 200, 300, 400], dir)
    expect([...found.get(100)!].sort()).toEqual(['10.0.0.11:8888', '10.0.0.12:8000'])
    expect([...found.get(200)!]).toEqual(['10.0.0.14:8888'])
    expect(found.get(300)!.size).toBe(0)
    expect(found.get(400)!.size).toBe(0)
  })

  it('reads IPv4 addresses from an IPv6 socket, and leaves IPv6 ones out', () => {
    const dir = proc([{ pid: 100, sid: 100, sockets: [601, 602] }], [], [['0000000000000000FFFF00000B00000A:22B8', '01', 601], ['B80D0120000000000000000001000000:22B8', '01', 602]])
    expect([...connections([100], dir).get(100)!]).toEqual(['10.0.0.11:8888'])
  })

  it('says nothing without a /proc, or when nobody asks', () => {
    expect(connections([100], '/nonexistent').get(100)!.size).toBe(0)
    expect(connections([]).size).toBe(0)
  })
})
