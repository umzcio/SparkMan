import { open, type FileHandle } from 'node:fs/promises'
import { pictureType } from '../host-sessions/files.ts'

/** What is needed to show the pictures a transcript holds: those Claude looked at, and those that came with a message in a terminal. */

interface Block {
  type?: string
  tool_use_id?: string
  content?: unknown
  source?: { type?: string; media_type?: string; data?: string }
}

interface Picture {
  type: string
  data: string
  /** the tool call it is a result of */
  tool?: string
}

const ENDING: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' }

/** The pictures in the content of a message, in order. */
export function picturesIn(content: unknown, tool?: string): Picture[] {
  if (!Array.isArray(content)) return []
  return (content as Block[]).flatMap((b): Picture[] => {
    if (b.type === 'tool_result') return picturesIn(b.content, b.tool_use_id)
    const { media_type: type = '', data } = b.source ?? {}
    return b.type === 'image' && ENDING[type] && data ? [{ type, data, ...(tool ? { tool } : {}) }] : []
  })
}

/**
 * The name a picture is asked for by. `ref`: where its line starts in the transcript, with `n` counting the pictures in
 * that line; or the tool call it is a result of, with `n` counting those of that call.
 */
export const pictureName = (ref: number | string, n: number, type: string): string => `seen-${ref}-${n}.${ENDING[type]}`

const NAME = /^seen-(\d{1,15}|toolu_\w{1,80})-(\d{1,3})\.(?:png|jpg|gif|webp)$/
export const isPictureName = (name: string): boolean => NAME.test(name)
export const byCall = (name: string): boolean => NAME.exec(name)?.[1].startsWith('toolu_') === true

const CHUNK = 4 * 1024 * 1024
const LONGEST_LINE = 64 * 1024 * 1024

async function read(file: FileHandle, from: number, length: number): Promise<Buffer> {
  const { buffer, bytesRead } = await file.read(Buffer.allocUnsafe(length), 0, length, from)
  return buffer.subarray(0, bytesRead)
}

/** The whole line that starts at `at`; null when none does. */
async function lineAt(file: FileHandle, at: number): Promise<string | null> {
  if (at > 0 && (await read(file, at - 1, 1))[0] !== 10) return null
  const parts: Buffer[] = []
  for (let from = at; from - at < LONGEST_LINE; from += CHUNK) {
    const part = await read(file, from, CHUNK)
    const end = part.indexOf(10)
    parts.push(end < 0 ? part : part.subarray(0, end))
    if (end >= 0 || part.length < CHUNK) return Buffer.concat(parts).toString('utf8')
  }
  return null
}

/** Where the line with the result of a tool call starts, looked for from the end; null when there is none. */
async function lineOf(file: FileHandle, tool: string): Promise<number | null> {
  const needle = Buffer.from(`"tool_use_id":"${tool}"`)
  const { size } = await file.stat()
  let found = -1
  for (let end = size; end > 0 && found < 0; end -= CHUNK) {
    const from = Math.max(0, end - CHUNK)
    const at = (await read(file, from, end - from + needle.length)).lastIndexOf(needle)
    if (at >= 0) found = from + at
  }
  for (let end = found; end > 0; end -= CHUNK) {
    const from = Math.max(0, end - CHUNK)
    const nl = (await read(file, from, end - from)).lastIndexOf(10)
    if (nl >= 0) return from + nl + 1
  }
  return found < 0 ? null : 0
}

/** A picture out of a transcript, by its name; null when it isn't there. */
export async function readPicture(transcript: string, name: string): Promise<{ type: string; data: Buffer } | null> {
  const [, ref, n] = NAME.exec(name) ?? []
  if (ref === undefined) return null
  const tool = ref.startsWith('toolu_') ? ref : undefined
  const file = await open(transcript, 'r')
  try {
    const at = tool ? await lineOf(file, tool) : Number(ref)
    const line = at === null ? null : await lineAt(file, at)
    if (!line) return null
    const { message } = JSON.parse(line) as { message?: { content?: unknown } }
    const picture = picturesIn(message?.content).filter((p) => !tool || p.tool === tool)[Number(n)]
    // only what the name says it is: that is how it will be shown
    return picture && picture.type === pictureType(name) ? { type: picture.type, data: Buffer.from(picture.data, 'base64') } : null
  } catch (err) {
    if (err instanceof SyntaxError) return null
    throw err
  } finally {
    await file.close()
  }
}
