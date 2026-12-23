import { readdirSync, readFileSync, readlinkSync } from 'node:fs'

/**
 * Which servers this host's process trees are talking to, read from /proc: a benchmark says nowhere which model it runs
 * against, but it holds connections to it. This sees what is connected right now and only from here: a command that
 * runs over ssh or in a container connects from somewhere else.
 */

// a process can end between two reads, and then says nothing
const attempt = <T>(read: () => T, otherwise: T): T => {
  try {
    return read()
  } catch {
    return otherwise
  }
}
const list = (dir: string) => attempt(() => readdirSync(dir), [])
const text = (file: string) => attempt(() => readFileSync(file, 'utf8'), '')
const link = (file: string) => attempt(() => readlinkSync(file), '')

/** Each root and every process it started; one whose own parent has ended is still in the root's session. */
function trees(proc: string, roots: readonly number[]): Map<number, Set<number>> {
  const children = new Map<number, number[]>()
  const session = new Map<number, number[]>()
  const add = (to: Map<number, number[]>, key: number, pid: number) => void to.set(key, [...(to.get(key) ?? []), pid])
  for (const pid of list(proc).filter((name) => /^\d+$/.test(name)).map(Number)) {
    // "pid (name, which can hold anything) state ppid pgrp session …"
    const stat = text(`${proc}/${pid}/stat`)
    const [, ppid, , sid] = stat.slice(stat.lastIndexOf(')') + 2).split(' ').map(Number)
    if (!stat) continue
    add(children, ppid, pid)
    add(session, sid, pid)
  }
  return new Map(
    roots.map((root) => {
      const tree = new Set<number>()
      const todo = [root, ...(session.get(root) ?? [])]
      for (let pid = todo.pop(); pid !== undefined; pid = todo.pop()) {
        if (tree.has(pid)) continue
        tree.add(pid)
        todo.push(...(children.get(pid) ?? []))
      }
      return [root, tree]
    }),
  )
}

/** "0B00000A:22B8" → "10.0.0.11:8888": the address is a number in this machine's byte order. IPv6 is left out. */
function peerOf(hex: string): string | null {
  const [address, port] = hex.split(':')
  const v4 = address.length === 8 ? address : /^0{16}FFFF0000(.{8})$/i.exec(address)?.[1]
  return v4 ? `${v4.match(/../g)!.reverse().map((byte) => parseInt(byte, 16)).join('.')}:${parseInt(port, 16)}` : null
}

/** the established connections in a process's network: socket → the other end */
function established(proc: string, pid: number): Map<string, string> {
  const out = new Map<string, string>()
  for (const line of `${text(`${proc}/${pid}/net/tcp`)}\n${text(`${proc}/${pid}/net/tcp6`)}`.split('\n')) {
    const [, , remote, state, , , , , , socket] = line.trim().split(/\s+/)
    const peer = state === '01' ? peerOf(remote) : null
    if (peer) out.set(socket, peer)
  }
  return out
}

/** For each root process, the "address:port" its tree is connected to. */
export function connections(roots: readonly number[], proc = '/proc'): Map<number, Set<string>> {
  // almost every process shares the host's network
  const networks = new Map<string, Map<string, string>>()
  const networkOf = (pid: number) => {
    const ns = link(`${proc}/${pid}/ns/net`)
    const known = networks.get(ns) ?? established(proc, pid)
    if (known.size) networks.set(ns, known)
    return known
  }
  return new Map(
    [...(roots.length ? trees(proc, roots) : [])].map(([root, tree]) => {
      const peers = [...tree].flatMap((pid) => {
        const sockets = list(`${proc}/${pid}/fd`).map((fd) => /^socket:\[(\d+)\]$/.exec(link(`${proc}/${pid}/fd/${fd}`))?.[1]).filter((s) => s !== undefined)
        const open = sockets.length ? networkOf(pid) : null
        return sockets.map((s) => open!.get(s)).filter((p) => p !== undefined)
      })
      return [root, new Set(peers)]
    }),
  )
}
