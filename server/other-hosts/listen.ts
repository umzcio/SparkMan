import { chmodSync, chownSync, lstatSync, mkdirSync, rmSync } from 'node:fs'
import type { Server } from 'node:http'
import path from 'node:path'
import { createAdaptorServer } from '@hono/node-server'

/**
 * Listens on a socket instead of a port. Only one account can open it: `owner` as `uid:gid`, the one ssh comes in with,
 * or else the one this runs as.
 */
export function listenOn(socket: string, fetch: (req: Request) => Response | Promise<Response>, owner?: string): Server {
  mkdirSync(path.dirname(socket), { recursive: true, mode: 0o755 })
  try {
    // one that is left over from before; anything else is somebody's file
    if (lstatSync(socket).isSocket()) rmSync(socket)
  } catch {
    // there is none
  }
  const server = createAdaptorServer({ fetch }) as Server
  const before = process.umask(0o177)
  server.listen(socket, () => {
    process.umask(before)
    chmodSync(socket, 0o600)
    const [uid, gid] = owner?.split(':').map(Number) ?? []
    if (Number.isInteger(uid) && Number.isInteger(gid)) chownSync(socket, uid, gid)
  })
  return server
}
