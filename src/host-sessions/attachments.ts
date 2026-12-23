import { MAX_ATTACHMENTS, MAX_FILE_BYTES, MAX_IMAGE_BASE64, type FileAttachment, type ImageAttachment } from './protocol'

/** A picture or file waiting to be sent. */
export type Attachment = { id: string; name: string; size: number } & ({ kind: 'image'; image: ImageAttachment; url: string } | { kind: 'file'; file: FileAttachment })

const IMAGE_TYPES: readonly string[] = ['image/png', 'image/jpeg', 'image/gif', 'image/webp']
const MAX_IMAGE_BYTES = Math.floor((MAX_IMAGE_BASE64 * 3) / 4)
/** the longest side a picture is shrunk to when it is too large to send */
const SHRUNK_SIDE = 2400

const isPicture = (type: string): type is ImageAttachment['mediaType'] => IMAGE_TYPES.includes(type)

function readDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    // a folder dropped on the page ends up here too
    reader.onerror = () => reject(new Error('unreadable'))
    reader.readAsDataURL(file)
  })
}

const base64 = (dataUrl: string) => dataUrl.slice(dataUrl.indexOf(',') + 1)

/** Draws a picture again as a JPEG that fits; null when this browser can't read the format. */
async function shrink(file: File): Promise<Blob | null> {
  let picture: ImageBitmap
  try {
    picture = await createImageBitmap(file)
  } catch {
    return null
  }
  const scale = Math.min(1, SHRUNK_SIDE / Math.max(picture.width, picture.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(picture.width * scale))
  canvas.height = Math.max(1, Math.round(picture.height * scale))
  const pen = canvas.getContext('2d')
  if (!pen) return null
  // JPEG has no transparency: without this it comes out black
  pen.fillStyle = '#fff'
  pen.fillRect(0, 0, canvas.width, canvas.height)
  pen.drawImage(picture, 0, 0, canvas.width, canvas.height)
  picture.close()
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', 0.88))
  return blob && blob.size <= MAX_IMAGE_BYTES ? blob : null
}

/** Pictures the agent can look at go along as pictures (large photos are made smaller), everything else as a file. */
export async function readAttachment(file: File): Promise<Attachment> {
  const name = file.name || 'file'
  const common = { id: crypto.randomUUID(), name }
  if (file.type.startsWith('image/') && file.type !== 'image/svg+xml') {
    const asIs = isPicture(file.type) && file.size <= MAX_IMAGE_BYTES
    const picture = asIs ? file : await shrink(file)
    if (picture) {
      const url = await readDataUrl(picture)
      return { ...common, kind: 'image', size: picture.size, url, image: { mediaType: asIs ? (file.type as ImageAttachment['mediaType']) : 'image/jpeg', data: base64(url) } }
    }
  }
  if (file.size > MAX_FILE_BYTES) throw new Error(`${name} is larger than ${MAX_FILE_BYTES / 1024 / 1024} MB. Copy it to the host and give its path instead.`)
  const url = await readDataUrl(file).catch(() => {
    throw new Error(`${name} couldn’t be read. Folders can’t be attached.`)
  })
  return { ...common, kind: 'file', size: file.size, file: { name, data: base64(url) } }
}

/** Reads what was picked, pasted or dropped, up to what fits; `error` is told what was left out and why. */
export async function readAttachments(files: File[], already: number, error: (message: string) => void): Promise<Attachment[]> {
  const room = Math.max(0, MAX_ATTACHMENTS - already)
  if (files.length > room) error(`Attach at most ${MAX_ATTACHMENTS} files to a message`)
  const read = await Promise.allSettled(files.slice(0, room).map(readAttachment))
  return read.flatMap((r) => {
    if (r.status === 'fulfilled') return [r.value]
    error(r.reason instanceof Error ? r.reason.message : String(r.reason))
    return []
  })
}
