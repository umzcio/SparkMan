import { readFileSync } from 'node:fs'
import path from 'node:path'

/** Another machine whose coding agents SparkCode shows; its helper is this same server, listening on a socket there. */
export interface OtherHostConfig {
  /** in addresses and in what the browser keeps: letters, digits and dashes */
  id: string
  /** what it is called on the page until it says so itself */
  name?: string
  /** where ssh goes, as on its command line; left out when the socket is on this machine */
  ssh?: string
  /** the helper's socket, on that machine */
  socket: string
}

export const HELPER_SOCKET = '/run/sparkcode/helper.sock'

/** The machines in the hosts file; none when there is no such file. */
export function readHosts(file: string): OtherHostConfig[] {
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw err
  }
  return checkHosts(JSON.parse(text))
}

export function checkHosts(all: unknown): OtherHostConfig[] {
  if (!Array.isArray(all)) throw new Error('the hosts file must be a list')
  const seen = new Set<string>()
  return all.map((h: Record<string, unknown> | null) => {
    const { id, name, ssh, socket = HELPER_SOCKET } = h ?? {}
    if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,39}$/i.test(id)) throw new Error('a host needs an id of letters, digits and dashes')
    if (seen.has(id)) throw new Error(`two hosts have the id ${id}`)
    seen.add(id)
    if (name !== undefined && (typeof name !== 'string' || !name.trim())) throw new Error(`${id}: name must be a text`)
    // it is an argument of ssh: one that starts with a dash would be an option
    if (ssh !== undefined && (typeof ssh !== 'string' || !/^[\w][\w.@:-]*$/.test(ssh))) throw new Error(`${id}: ssh must be like user@host`)
    if (typeof socket !== 'string' || !path.isAbsolute(socket) || socket.includes(':')) throw new Error(`${id}: socket must be an absolute path`)
    return { id, ...(name === undefined ? {} : { name: name as string }), ...(ssh === undefined ? {} : { ssh: ssh as string }), socket }
  })
}
