/**
 * SparkMan's read-only tools for agents that would write a key down: they start this program, and it passes on what they
 * ask. The key stays in its file. Usage: node fleet-bridge.mjs <url> <key file>
 */
import { readFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

const [url, keyFile] = process.argv.slice(2)
const say = (message) => process.stdout.write(`${JSON.stringify(message)}\n`)

async function pass(line) {
  let id
  try {
    id = JSON.parse(line).id
    const { Authorization } = JSON.parse(readFileSync(keyFile, 'utf8'))
    const r = await fetch(url, { method: 'POST', headers: { Authorization, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: line, signal: AbortSignal.timeout(60_000) })
    const text = await r.text()
    if (id === undefined) return
    if (!r.ok) throw new Error(`SparkMan answered with ${r.status}`)
    say(JSON.parse(text))
  } catch (err) {
    if (id !== undefined) say({ jsonrpc: '2.0', id, error: { code: -32000, message: `SparkMan’s tools can’t be reached: ${err instanceof Error ? err.message : String(err)}` } })
  }
}

// each request stands on its own there; it ends with the agent that started it
createInterface({ input: process.stdin }).on('line', (line) => line.trim() && void pass(line))
