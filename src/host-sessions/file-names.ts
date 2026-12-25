/** Finds what looks like the name of a file in what an agent says. Whether there is such a file only the host can tell. */

export interface FileName {
  /** as it was said: `/srv/app/notes.md`, `server/app.ts`, `notes.md` */
  name: string
  line?: number
}

/** `:42`, `:42:7`, `:42-60`, `#L42`, `#L42-L60` */
const PLACE = /(?::(\d+)(?:[:-]\d+)*|#L(\d+)(?:-L?\d+)?)$/
const ENDING = /\.[a-z]\w{0,9}$/i
const WHOLE = /^(?:~?\/|~$)/

function split(text: string): FileName {
  const [place, a, b] = PLACE.exec(text) ?? []
  return place ? { name: text.slice(0, -place.length), line: Number(a ?? b) } : { name: text }
}

/** What stands by itself in a text, as code or as the target of a link; null when it can't be a file. `linked`: a link says itself where its name ends. */
export function fileName(text: string, linked = false): FileName | null {
  const file = split(text.trim())
  const { name } = file
  if (name.length < 3 || name.length > 500 || name.endsWith('/') || /^-|:\/\//.test(name)) return null
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f*?<>|"`$;{}]/.test(name)) return null
  // a name with spaces or brackets is only known for one by its whole path
  if (!linked && !WHOLE.test(name) && /[\s()[\],=]/.test(name)) return null
  return ENDING.test(name) || name.includes('/') ? file : null
}

/** A whole path in the middle of a sentence. */
const PATH = /(?<![\w/.:~@-])(?:~|\/[\w.@+=-]+)(?:\/[\w.@+=-]*\w)+/g

/** Every whole path in a text. */
export const pathsIn = (text: string): string[] => text.match(PATH) ?? []

/** A text in pieces: what is said, and the whole paths in between with the line they point at. */
export function splitPaths(text: string): Array<string | (FileName & { text: string })> {
  const out: Array<string | (FileName & { text: string })> = []
  let from = 0
  for (const { 0: name, index } of text.matchAll(PATH)) {
    const line = /^:(\d+)(?![\w.])/.exec(text.slice(index + name.length))
    if (index > from) out.push(text.slice(from, index))
    from = index + name.length + (line?.[0].length ?? 0)
    out.push({ name, ...(line ? { line: Number(line[1]) } : {}), text: text.slice(index, from) })
  }
  if (from < text.length) out.push(text.slice(from))
  return out
}

/** The file a link leads to; null when it leads to a website or a place on the page. */
export function linkedFile(href: string | undefined): FileName | null {
  if (!href || /^(?:[a-z][a-z\d+-]*:|#|\/\/)/i.test(href) || href.includes('?')) return null
  try {
    return fileName(decodeURIComponent(href), true)
  } catch {
    return null
  }
}
