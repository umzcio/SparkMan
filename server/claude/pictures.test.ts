import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AgentEvent } from '../../src/host-sessions/protocol.ts'
import { normalize } from './normalize.ts'
import { isPictureName, readPicture } from './pictures.ts'
import { TranscriptReader } from './transcript.ts'

const b64 = (s: string) => Buffer.from(s).toString('base64')
const image = (data: string, media_type = 'image/png') => ({ type: 'image', source: { type: 'base64', media_type, data: b64(data) } })
const result = (tool: string, ...content: object[]) => ({ type: 'tool_result', tool_use_id: tool, content })
const user = (...content: object[]) => JSON.stringify({ type: 'user', uuid: 'u', message: { role: 'user', content } })

const LINES = [
  user({ type: 'text', text: 'Which one is newer?' }, image('mine')),
  user(result('toolu_a', { type: 'text', text: 'two of them' }, image('first'), image('second', 'image/jpeg'))),
  user(result('toolu_b', image('third')), result('toolu_c', image('fourth', 'image/svg+xml'), image('fifth'))),
  // much more than is read at once
  user(result('toolu_d', image('x'.repeat(5_000_000)))),
]

let dir: string
let file: string
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'pictures-'))
  file = path.join(dir, 't.jsonl')
  writeFileSync(file, LINES.join('\n') + '\n')
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const names = (events: AgentEvent[]) => events.flatMap((e) => ('pictures' in e ? (e.pictures ?? []) : []))
const fetch = async (name: string) => {
  const p = await readPicture(file, name)
  return p && `${p.type} ${p.data.toString().slice(0, 10)}`
}

describe('pictures in a transcript', () => {
  it('names every picture in it, and finds each by that name', async () => {
    const reader = new TranscriptReader()
    let at = 0
    const events = LINES.flatMap((l) => {
      const its = reader.read(l, at).map((e) => e.event)
      at += Buffer.byteLength(l) + 1
      return its
    })
    expect(events[0]).toMatchObject({ kind: 'user', text: 'Which one is newer?', images: 1 })
    expect(events.find((e) => e.kind === 'tool_result')).toMatchObject({ toolUseId: 'toolu_a', content: 'two of them' })
    const found = names(events)
    expect(found.every(isPictureName)).toBe(true)
    // one of a kind browsers could run scripts from is left out
    expect(await Promise.all(found.map(fetch))).toEqual(['image/png mine', 'image/png first', 'image/jpeg second', 'image/png third', 'image/png fifth', 'image/png xxxxxxxxxx'])
  })

  it('names those of a session in SparkMan by their tool call, and finds them in the transcript', async () => {
    const ctx = { messageId: '', lastAssistantUuid: '' }
    const events = LINES.slice(1).flatMap((l) => normalize(JSON.parse(l), ctx))
    expect(names(events)).toEqual(['seen-toolu_a-0.png', 'seen-toolu_a-1.jpg', 'seen-toolu_b-0.png', 'seen-toolu_c-0.png', 'seen-toolu_d-0.png'])
    expect(await Promise.all(names(events).map(fetch))).toEqual(['image/png first', 'image/jpeg second', 'image/png third', 'image/png fifth', 'image/png xxxxxxxxxx'])
  })

  it('hands out nothing else', async () => {
    const second = Buffer.byteLength(LINES[0]) + 1
    expect(await fetch(`seen-${second}-0.png`)).toBe('image/png first')
    // in the middle of a line, past the end, one too many, another type than it is, no such call
    for (const name of [`seen-${second + 1}-0.png`, 'seen-99999999-0.png', `seen-${second}-2.png`, `seen-${second}-0.jpg`, 'seen-toolu_x-0.png']) expect(await fetch(name)).toBeNull()
    for (const name of ['picture.png', 'seen--1-0.png', 'seen-0-0.svg', '../seen-0-0.png', 'seen-toolu_a"-0.png']) expect(isPictureName(name)).toBe(false)
    await expect(readPicture(path.join(dir, 'none.jsonl'), 'seen-0-0.png')).rejects.toThrow()
  })
})
