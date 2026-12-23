import { localFiles, type Files } from './files.ts'

// The process FileHelper (files.ts) starts: answers each call on its own, so one that hangs holds up no other.

process.on('message', ({ id, what, args }: { id: number; what: keyof Files; args: never[] }) => {
  const answer = (m: object) => process.connected && process.send!({ id, ...m })
  ;(localFiles[what] as (...a: never[]) => Promise<unknown>)(...args).then(
    (value) => answer({ value }),
    (e: unknown) => answer({ error: e instanceof Error ? e.message : String(e) }),
  )
})
// an ordinary exit would wait for a call that hangs
process.on('disconnect', () => process.kill(process.pid, 'SIGKILL'))
