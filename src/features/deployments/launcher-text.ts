import type { Launcher } from '@/api/types'

/** a launcher that runs keeps how it starts, so only these change, start or go */
export const canEdit = (l: Launcher): boolean => l.state === 'idle' || l.state === 'failed'

/** decimal units, as the server's deploy messages and the library index count them */
export const gb = (b: number): string => `${(b / 1e9).toFixed(1)} GB`

/** a library entry's key as what people call it: the HF repo and short revision, or the folder */
export function modelLabel(key: string): string {
  const m = /models--([^_]+?)--(.+)__snapshots__([^_]+)$/.exec(key)
  return m ? `${m[1]}/${m[2]} @${m[3].slice(0, 8)}` : key.split('__').join('/')
}
