import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { AttachedFile, FileAttachment, ImageAttachment } from '../../src/host-sessions/protocol.ts'

/** A file somebody attached to a message, saved on this host for the agent to open. */
export interface SavedFile extends AttachedFile {
  path: string
}

const EXTENSION: Record<ImageAttachment['mediaType'], string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' }
const TYPES: Record<string, string> = Object.fromEntries(Object.entries(EXTENSION).map(([type, ext]) => [ext, type]))

/** The type a saved picture is shown as; anything else is only ever downloaded. */
export const pictureType = (name: string): string | undefined => TYPES[path.extname(name).slice(1).toLowerCase()]

/** The start of `text` that fits into so many bytes, without cutting a character in two. */
function clipBytes(text: string, most: number): string {
  let out = ''
  let size = 0
  for (const char of text) {
    size += Buffer.byteLength(char)
    if (size > most) break
    out += char
  }
  return out
}

/** A name that is only a name: no folders, nothing hidden, nothing that breaks a line, and short enough for any disk. */
export function safeName(name: string): string {
  const base = name
    .replace(/^.*[\\/]/, '')
    // half of a character can't be part of an address
    .replace(/\p{Surrogate}/gu, '_')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f"<>|:*?`$]/g, '_')
    .replace(/^\.+/, '')
    .trim()
  if (!base) return 'file'
  const ext = path.extname(base)
  return `${clipBytes(base.slice(0, base.length - ext.length), 180)}${clipBytes(ext, 40)}`
}

/** Writes `data` under `name`, or `name-2` and so on when that is taken: nothing saved earlier is replaced. */
function saveAs(dir: string, name: string, data: Buffer): string {
  const ext = path.extname(name)
  const stem = name.slice(0, name.length - ext.length)
  for (let n = 1; ; n++) {
    const file = path.join(dir, n === 1 ? name : `${stem}-${n}${ext}`)
    try {
      writeFileSync(file, data, { flag: 'wx', mode: 0o600 })
      return file
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
    }
  }
}

/** Keeps what came with a message: the pictures so the chat can show them, the files so the agent can open them. */
export function saveAttachments(dir: string, images: ImageAttachment[], files: FileAttachment[]): { pictures: string[]; files: SavedFile[] } {
  if (images.length + files.length > 0) mkdirSync(dir, { recursive: true, mode: 0o700 })
  const pictures = images.map((i) => path.basename(saveAs(dir, `picture.${EXTENSION[i.mediaType]}`, Buffer.from(i.data, 'base64'))))
  const saved = files.map((f) => {
    const data = Buffer.from(f.data, 'base64')
    const file = saveAs(dir, safeName(f.name), data)
    return { name: path.basename(file), size: data.length, path: file }
  })
  return { pictures, files: saved }
}

const HEADING = 'Attached files, saved on this host:'

/**
 * The message as the agent gets it: with the paths of the files that came with it. `mention`: the way a terminal writes
 * a file, which Claude Code then opens without asking.
 */
export const withFiles = (text: string, files: SavedFile[], mention = false): string =>
  files.length === 0 ? text : `${text}${text ? '\n\n' : ''}${HEADING}\n${files.map((f) => `- ${mention ? `@"${f.path}"` : f.path} (${f.size} bytes)`).join('\n')}`

/** The other way round, for a message read back from a transcript. */
export function splitFiles(message: string): { text: string; files: AttachedFile[] } {
  const at = message.lastIndexOf(HEADING)
  if (at < 0) return { text: message, files: [] }
  const files = message
    .slice(at + HEADING.length)
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => /^- (?:@")?(.+?)"? \((\d+) bytes\)$/.exec(l.trim()))
  if (files.length === 0 || files.some((m) => !m)) return { text: message, files: [] }
  return { text: message.slice(0, at).trimEnd(), files: files.map((m) => ({ name: path.basename(m![1]), size: Number(m![2]) })) }
}
