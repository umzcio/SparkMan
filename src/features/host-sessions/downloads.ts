import { useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { formatBytes } from '@/lib/format'
import type { Downloaded } from '@/notices/here'

/** What is being downloaded, by its address, and what just was: until then, more clicks on it are the same one. */
const now = new Map<string, 'going' | 'done'>()
const heard = new Set<() => void>()
const AFTER = 4_000

function is(url: string, state?: 'going' | 'done') {
  if (state) now.set(url, state)
  else now.delete(url)
  heard.forEach((f) => f())
}

const subscribe = (f: () => void) => {
  heard.add(f)
  return () => void heard.delete(f)
}
export const useDownload = (url: string) => useSyncExternalStore(subscribe, () => now.get(url))

/** Larger ones are the browser's: here, all of it would have to fit in the page first. */
const MOST_HERE = 200e6

/** the messages about what the browser saves, by the address it saves it from */
const messages = new Map<string, string>()

function save(href: string, name: string, message: string) {
  messages.set(new URL(href, location.href).href, message)
  const a = document.createElement('a')
  a.href = href
  a.download = name
  a.click()
}

/** An iPhone only takes a file from its own address. */
const isPhone = () => 'standalone' in navigator

/** In the Mac app, once a file is in its folder: a way to it. */
export function downloaded({ id, name, from, opens }: Downloaded) {
  const app = window.webkit?.messageHandlers?.download
  if (!app) return
  const does = (label: string, act: 'open' | 'show') => ({
    label,
    onClick: () => void app.postMessage({ id, act }).catch((e: unknown) => toast.error(e instanceof Error ? e.message : String(e))),
  })
  const show = does('Show in Finder', 'show')
  toast.success(`Downloaded ${name}`, { id: messages.get(from) ?? `downloaded ${id}`, duration: 10_000, ...(opens ? { action: does('Open', 'open'), cancel: show } : { action: show, cancel: undefined }) })
  messages.delete(from)
}

/** Downloads a file and says how far it is, and when it is there. */
export async function download(url: string, name: string): Promise<void> {
  if (now.has(url)) return
  is(url, 'going')
  const id = `download ${url}`
  const byBrowser = () => {
    save(url, name, id)
    toast.success(`Download of ${name} started`, { id, description: undefined })
  }
  try {
    if (isPhone()) byBrowser()
    else {
      // not with the buttons of the time before
      toast.loading(`Downloading ${name}`, { id, description: undefined, action: undefined, cancel: undefined, duration: undefined })
      const stop = new AbortController()
      const r = await fetch(url, { signal: stop.signal })
      if (!r.ok) throw new Error(((await r.json().catch(() => null)) as { error?: string } | null)?.error ?? `SparkMan answered ${r.status}.`)
      const size = Number(r.headers.get('content-length'))
      if (size > MOST_HERE) {
        stop.abort()
        byBrowser()
      } else {
        const parts: Uint8Array<ArrayBuffer>[] = []
        let got = 0
        let said = 0
        const reader = r.body?.getReader()
        for (let part = await reader?.read(); part && !part.done; part = await reader!.read()) {
          parts.push(part.value)
          got += part.value.length
          if (size === 0 || Date.now() - said < 150) continue
          said = Date.now()
          toast.loading(`Downloading ${name}`, { id, description: `${Math.min(100, Math.floor((100 * got) / size))}% of ${formatBytes(size)}` })
        }
        const made = URL.createObjectURL(new Blob(parts, { type: 'application/octet-stream' }))
        save(made, name, id)
        setTimeout(() => URL.revokeObjectURL(made), 60_000)
        toast.success(`Downloaded ${name}`, { id, description: formatBytes(got) })
      }
    }
    is(url, 'done')
    setTimeout(() => is(url), AFTER)
  } catch (err) {
    is(url)
    toast.error(`Couldn’t download ${name}`, { id, description: err instanceof TypeError ? 'The connection was lost.' : (err as Error).message })
  }
}
