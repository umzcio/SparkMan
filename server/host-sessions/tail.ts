import { closeSync, fstatSync, openSync, readFileSync, readSync } from 'node:fs'

/** How many lines there are by now. */
export function linesIn(file: string): number {
  try {
    return readFileSync(file, 'utf8').split('\n').length - 1
  } catch {
    return 0
  }
}

/** A line of a record as an object; one that can't be read stays a line, so that the others keep their numbers. */
export const objectIn = <T extends object>(line: string): T[] => {
  if (!line.trim()) return []
  try {
    const l = JSON.parse(line) as unknown
    return typeof l === 'object' && l !== null ? [l as T] : []
  } catch {
    return [{} as T]
  }
}

/** Follows a record another program writes, a line of JSON after the other, from one of its lines on. */
export class LineTail<T extends object> {
  private readonly file: string
  private at = 0
  private rest: Buffer = Buffer.alloc(0)
  private skip: number

  constructor(file: string, after: number) {
    this.file = file
    this.skip = after
  }

  /** What has come since the last time; an unfinished line is left for the next. */
  next(): T[] {
    let fd: number
    try {
      fd = openSync(this.file, 'r')
    } catch {
      return []
    }
    try {
      const { size } = fstatSync(fd)
      if (size <= this.at) return []
      const more = Buffer.alloc(size - this.at)
      const got = readSync(fd, more, 0, more.length, this.at)
      this.at += got
      const all = Buffer.concat([this.rest, more.subarray(0, got)])
      const end = all.lastIndexOf(10) + 1
      this.rest = all.subarray(end)
      const lines = all.subarray(0, end).toString('utf8').split('\n').slice(0, -1)
      const old = Math.min(this.skip, lines.length)
      this.skip -= old
      return lines.slice(old).flatMap((l) => objectIn<T>(l || '{}'))
    } finally {
      closeSync(fd)
    }
  }
}
