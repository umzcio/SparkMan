import type { ClientRequest } from 'node:http'
import { idOn } from '../../src/host-sessions/on-host.ts'
import { aboutSession, type Notice } from '../../src/notices/protocol.ts'
import type { Notices } from '../notices/notices.ts'
import type { Link } from './link.ts'

const RETRY_MS = 5000
/** the helper says something every 15 seconds */
const SILENT_MS = 45_000

/** Takes a stream of events apart, however it is cut on its way. */
export function eventReader(on: (event: string, data: string, id: string | null) => void): (chunk: string) => void {
  let rest = ''
  return (chunk) => {
    rest += chunk
    for (let end = rest.indexOf('\n\n'); end >= 0; end = rest.indexOf('\n\n')) {
      let [event, id]: [string, string | null] = ['message', null]
      const data: string[] = []
      for (const line of rest.slice(0, end).split('\n')) {
        const [, field, value] = /^(\w+): ?(.*)$/.exec(line) ?? []
        if (field === 'event') event = value
        if (field === 'id') id = value
        if (field === 'data') data.push(value)
      }
      rest = rest.slice(end + 2)
      on(event, data.join('\n'), id)
    }
  }
}

/** Tells here what the helper on another machine has to tell. What somebody wants to hear is set here. */
export function passOn(link: Link, host: { id: string; name: () => string }, notices: Notices): () => void {
  let over = false
  let last: string | null = null
  let req: ClientRequest | null = null
  let retry: NodeJS.Timeout | null = null
  const connect = () => {
    let done = false
    const again = () => {
      if (done || over) return
      done = true
      retry = setTimeout(connect, RETRY_MS)
    }
    const r = link.request('GET', `/api/notices/stream${last === null ? '' : `?after=${encodeURIComponent(last)}`}`)
    req = r
    r.setTimeout(SILENT_MS, () => r.destroy())
    r.on('error', again)
    r.on('close', again)
    r.on('response', (res) => {
      if (res.statusCode !== 200) return void res.destroy()
      res.setEncoding('utf8')
      const read = eventReader((event, data, id) => {
        if (id) last = id
        try {
          if (event !== 'gone' && event !== 'notice') return
          const { kind, title, body, about, quiet } = JSON.parse(data) as Notice
          // whatever else that machine says, only its conversations are news here
          const [, session] = /^session:([\w-]{1,80})$/.exec(about) ?? []
          if (!session) return
          const id = idOn(host.id, session)
          if (event === 'gone') return notices.forget(aboutSession(id))
          if (kind !== 'answer' && kind !== 'asks' && kind !== 'failed') return
          notices.tell({ kind, title: `${title} (${host.name()})`, body, path: `/sparkcode?session=${id}`, about: aboutSession(id), ...(quiet ? { quiet } : {}) })
        } catch {
          // not one of ours
        }
      })
      res.on('data', read)
      res.on('error', again)
    })
    r.end()
  }
  connect()
  return () => {
    over = true
    if (retry) clearTimeout(retry)
    req?.destroy()
  }
}
