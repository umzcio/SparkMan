import { useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { formatBytes } from '@/lib/format'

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

function save(href: string, name: string) {
  const a = document.createElement('a')
  a.href = href
  a.download = name
  a.click()
}

/** An iPhone only takes a file from its own address. */
const isPhone = () => 'standalone' in navigator

/** Downloads a file and says how far it is, and when it is there. */
export async function download(url: string, name: string): Promise<void> {
  if (now.has(url)) return
  is(url, 'going')
  const id = `download ${url}`
  const byBrowser = () => {
    save(url, name)
    toast.success(`Download of ${name} started`, { id, description: undefined })
  }
  try {
    if (isPhone()) byBrowser()
    else {
      toast.loading(`Downloading ${name}`, { id })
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
        save(made, name)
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
