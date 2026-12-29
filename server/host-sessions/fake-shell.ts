import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { StartShell } from './shell.ts'

/** What a command prints in the simulator, and when: nothing is ever run there. */
function script(command: string): { lines: Array<[ms: number, text: string]>; end: number; code: number } {
  if (/\blogin\b/.test(command)) {
    const lines: Array<[number, string]> = [
      [200, 'Open this page in a browser, on any device:'],
      [200, '\nhttps://sign-in.example.com/device?user_code=KQMN-TRVB\n'],
      [200, 'Then enter the code:\n\nKQMN-TRVB\n'],
      [3500, 'Signed in as ops@example.com.'],
    ]
    return { lines, end: 3600, code: 0 }
  }
  if (/\b(?:tail|watch|sleep)\b/.test(command)) return { lines: Array.from({ length: 200 }, (_, i): [number, string] => [150 + i * 250, `line ${i + 1} of the log`]), end: 60_000, code: 0 }
  if (/\bfalse\b|\bmissing\b/.test(command)) return { lines: [[100, `${command.split(' ')[0]}: no such file`]], end: 200, code: 2 }
  if (/^true\b/.test(command)) return { lines: [], end: 200, code: 0 }
  return { lines: [[100, 'Filesystem      Size  Used Avail Use% Mounted on'], [100, '/dev/nvme0n1p2  916G  412G  458G  48% /']], end: 400, code: 0 }
}

export const fakeShell: StartShell = (command) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sparkman-fake-shell-'))
  const file = path.join(dir, 'output')
  writeFileSync(file, '')
  const { lines, end, code } = script(command)
  let finish: (how: number | string) => void = () => undefined
  const done = new Promise<number | string>((resolve) => (finish = resolve))
  const timers = lines.map(([ms, text]) => setTimeout(() => appendFileSync(file, `${text}\n`), ms))
  timers.push(setTimeout(() => finish(code), end))
  for (const t of timers) t.unref()
  return {
    file,
    done,
    stop: () => {
      timers.forEach(clearTimeout)
      finish('SIGTERM')
    },
    clean: () => {
      timers.forEach(clearTimeout)
      rmSync(dir, { recursive: true, force: true })
    },
  }
}
