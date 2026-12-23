import net from 'node:net'

const NFS_PROGRAM = 100003

/**
 * Ask an NFS server for nothing (procedure 0 of NFSv4) and resolve with the milliseconds it took. It proves the server
 * answers without going near a mount, where a read would hang for as long as the server is gone.
 */
export function nfsPing(host: string, { port = 2049, timeoutMs = 5000 }: { port?: number; timeoutMs?: number } = {}): Promise<number> {
  return new Promise((resolve, reject) => {
    const started = performance.now()
    const xid = Math.floor(Math.random() * 2 ** 32)
    // a record mark, then the RPC call: xid, CALL, RPC version 2, program, version 4, procedure 0, no credentials
    const call = Buffer.alloc(44)
    ;[0x80000028, xid, 0, 2, NFS_PROGRAM, 4, 0, 0, 0, 0, 0].forEach((word, i) => call.writeUInt32BE(word, i * 4))
    const socket = net.connect({ host, port })
    const timer = setTimeout(() => end(new Error(`no answer within ${timeoutMs / 1000} s`)), timeoutMs)
    let got = Buffer.alloc(0)
    function end(e: Error | null) {
      clearTimeout(timer)
      socket.destroy()
      if (e) reject(e)
      else resolve(performance.now() - started)
    }
    socket.on('connect', () => socket.write(call))
    socket.on('data', (chunk) => {
      got = Buffer.concat([got, chunk])
      // mark, xid, REPLY: whatever it thinks of the call, something is serving
      if (got.length >= 12) end(got.readUInt32BE(4) === xid && got.readUInt32BE(8) === 1 ? null : new Error('what answers there is not an NFS server'))
    })
    socket.on('error', end)
    socket.on('close', () => end(new Error('it closed the connection')))
  })
}
