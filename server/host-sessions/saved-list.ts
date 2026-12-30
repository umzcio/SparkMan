import { randomUUID } from 'node:crypto'
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'

/** What somebody saved, in their order, in one file on the host: the same on every device. */
export class SavedList<T extends { id: string }> {
  private readonly file: string
  private readonly is: (v: unknown) => v is T
  private readonly what: string
  private readonly most: number

  /** `what`: how messages call them, such as "prompts" */
  constructor(file: string, is: (v: unknown) => v is T, what: string, most: number) {
    this.file = file
    this.is = is
    this.what = what
    this.most = most
  }

  list(): T[] {
    let text: string
    try {
      text = readFileSync(this.file, 'utf8')
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw err
    }
    // a file that can't be read must not be taken for an empty one, and then be written over
    const all: unknown = JSON.parse(text)
    if (!Array.isArray(all) || !all.every(this.is)) throw new Error(`${this.file} isn’t a list of ${this.what}`)
    return all
  }

  /** Adds one, or changes the one named `id`; null when that is gone. */
  protected put(body: Omit<T, 'id'>, id?: string, at?: number): T[] | null {
    const all = this.list()
    const was = id === undefined ? all.length : all.findIndex((p) => p.id === id)
    if (was < 0) return null
    if (id === undefined && all.length >= this.most) throw new RangeError(`There is room for ${this.most} ${this.what}. Delete one first.`)
    all.splice(was, 1)
    all.splice(at ?? was, 0, { id: id ?? randomUUID(), ...body } as T)
    return this.write(all)
  }

  remove(id: string): T[] {
    return this.write(this.list().filter((p) => p.id !== id))
  }

  private write(all: T[]): T[] {
    mkdirSync(path.dirname(this.file), { recursive: true })
    const next = `${this.file}.next`
    writeFileSync(next, `${JSON.stringify(all, null, 2)}\n`, { mode: 0o600 })
    chmodSync(next, 0o600)
    renameSync(next, this.file)
    return all
  }
}
