/** A message of Google's protocol buffers without its definition: the values of each field, in order. Numbers, or bytes that hold a text or another message. */
export type Fields = Map<number, (number | Buffer)[]>

const EMPTY: Fields = new Map()

export function fieldsOf(buf: Buffer | undefined): Fields {
  if (!buf) return EMPTY
  const all: Fields = new Map()
  let i = 0
  const varint = (): number => {
    let n = 0
    for (let shift = 1; ; shift *= 128) {
      if (i >= buf.length) throw new Error('It ends in the middle of a number')
      const b = buf[i++]
      n += (b & 127) * shift
      if (b < 128) return n
    }
  }
  while (i < buf.length) {
    const key = varint()
    const type = key % 8
    let value: number | Buffer
    if (type === 0) value = varint()
    else if (type === 2) {
      const length = varint()
      if (i + length > buf.length) throw new Error('It ends in the middle of a field')
      value = buf.subarray(i, (i += length))
    } else if (type === 1) value = buf.readDoubleLE((i += 8) - 8)
    else if (type === 5) value = buf.readFloatLE((i += 4) - 4)
    else throw new Error(`There is no type ${type}`)
    const field = Math.floor(key / 8)
    const list = all.get(field)
    if (list) list.push(value)
    else all.set(field, [value])
  }
  return all
}

export const bytesIn = (f: Fields, field: number): Buffer[] => (f.get(field) ?? []).filter((v) => typeof v !== 'number')
export const messageIn = (f: Fields, field: number): Fields => fieldsOf(bytesIn(f, field)[0])
export const textIn = (f: Fields, field: number): string => bytesIn(f, field)[0]?.toString('utf8') ?? ''
export const numberIn = (f: Fields, field: number): number | undefined => {
  const v = f.get(field)?.[0]
  return typeof v === 'number' ? v : undefined
}

/** The other way around, for what stands in for Grok in tests. */
export function encode(fields: [field: number, value: number | string | Buffer | [number, unknown][]][]): Buffer {
  const varint = (n: number): Buffer => {
    const out: number[] = []
    for (; n > 127; n = Math.floor(n / 128)) out.push((n % 128) + 128)
    return Buffer.from([...out, n])
  }
  return Buffer.concat(
    fields.flatMap(([field, value]) => {
      if (typeof value === 'number') return [varint(field * 8), varint(value)]
      const body = Buffer.isBuffer(value) ? value : typeof value === 'string' ? Buffer.from(value) : encode(value as Parameters<typeof encode>[0])
      return [varint(field * 8 + 2), varint(body.length), body]
    }),
  )
}
