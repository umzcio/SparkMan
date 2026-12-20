import type { LogFields, LogLine, LogQueryInput } from '@/api/types'

export interface LogFilter {
  key: string
  value: string
  negate: boolean
}
export interface LogTerm {
  text: string
  negate: boolean
}
export interface ParsedLogQuery {
  filters: LogFilter[]
  terms: LogTerm[]
}
export type HighlightKind = 'key' | 'value' | 'negate' | 'term' | 'space'

interface RawToken {
  text: string
  /** text accumulated before the first quote, or null when the token had no quote */
  beforeQuote: string | null
}

function tokenize(input: string): RawToken[] {
  const tokens: RawToken[] = []
  let i = 0
  while (i < input.length) {
    if (/\s/.test(input[i])) {
      i++
      continue
    }
    let text = ''
    let beforeQuote: string | null = null
    while (i < input.length && !/\s/.test(input[i])) {
      if (input[i] === '"') {
        if (beforeQuote === null) beforeQuote = text
        const close = input.indexOf('"', i + 1)
        const end = close === -1 ? input.length : close
        text += input.slice(i + 1, end)
        i = close === -1 ? input.length : close + 1
      } else {
        text += input[i]
        i++
      }
    }
    tokens.push({ text, beforeQuote })
  }
  return tokens
}

export function parseLogQuery(input: string): ParsedLogQuery {
  const filters: LogFilter[] = []
  const terms: LogTerm[] = []
  for (const tok of tokenize(input)) {
    let text = tok.text
    let negate = false
    if (text.startsWith('-')) {
      if (text.length === 1) continue
      negate = true
      text = text.slice(1)
    }
    const keyPart = tok.beforeQuote === null ? text : tok.beforeQuote.replace(/^-/, '')
    const colon = keyPart.indexOf(':')
    const isFilter = tok.beforeQuote === null ? colon > 0 : colon > 0 && colon === keyPart.length - 1
    if (isFilter) {
      const value = text.slice(colon + 1)
      if (value) filters.push({ key: text.slice(0, colon).toLowerCase(), value, negate })
      continue
    }
    if (text) terms.push({ text, negate })
  }
  return { filters, terms }
}

function fieldValue(line: LogLine, key: string): string | undefined {
  switch (key) {
    case 'level':
      return line.level
    case 'host':
      return line.host
    case 'source':
      return line.source
    case 'service':
      return line.service
    case 'pattern':
      return line.pattern
    default:
      return line.attributes[key]
  }
}

export function matchesLogQuery(line: LogLine, q: ParsedLogQuery): boolean {
  const positive = new Map<string, string[]>()
  for (const f of q.filters) {
    const target = f.value.toLowerCase()
    if (f.negate) {
      if (fieldValue(line, f.key)?.toLowerCase() === target) return false
      continue
    }
    positive.set(f.key, [...(positive.get(f.key) ?? []), target])
  }
  for (const [key, values] of positive) {
    const v = fieldValue(line, key)?.toLowerCase()
    if (v === undefined || !values.includes(v)) return false
  }
  const msg = line.message.toLowerCase()
  for (const t of q.terms) {
    const hit = msg.includes(t.text.toLowerCase())
    if (t.negate ? hit : !hit) return false
  }
  return true
}

export function highlightLogQuery(input: string): { text: string; kind: HighlightKind }[] {
  return input
    .split(/(\s+)/)
    .filter(Boolean)
    .flatMap((chunk): { text: string; kind: HighlightKind }[] => {
      if (/^\s+$/.test(chunk)) return [{ text: chunk, kind: 'space' }]
      if (chunk.startsWith('-') && chunk.length > 1) return [{ text: chunk, kind: 'negate' }]
      const m = /^([\w.]+:)(.*)$/.exec(chunk)
      if (m) return m[2] ? [{ text: m[1], kind: 'key' }, { text: m[2], kind: 'value' }] : [{ text: m[1], kind: 'key' }]
      return [{ text: chunk, kind: 'term' }]
    })
}

/** The span a log query covers: ±60 s around a line, an explicit window, or the last `rangeMs`; never past now. */
export function logQueryWindow(input: Pick<LogQueryInput, 'around' | 'window'>, now: number, rangeMs: number): { from: number; to: number } {
  if (input.around !== undefined) return { from: input.around - 60_000, to: Math.min(input.around + 60_000, now) }
  if (input.window) return { from: Math.min(input.window.from, now), to: Math.min(input.window.to ?? now, now) }
  return { from: now - rangeMs, to: now }
}

/** A query's tokens as typed (quotes kept), for editing it a token at a time. */
export function rawLogTokens(input: string): string[] {
  return input.match(/(?:[^\s"]+|"[^"]*"?)+/g) ?? []
}

/** `key:value`, quoting a value with spaces or quotes. */
export function logFilterToken(key: string, value: string, negate = false): string {
  const v = /[\s"]/.test(value) ? `"${value.replace(/"/g, '')}"` : value
  return `${negate ? '-' : ''}${key}:${v}`
}

/** Whether the query includes (key:value), excludes (-key:value) or doesn't mention a value. */
export function logFilterState(query: string, key: string, value: string): 'include' | 'exclude' | null {
  const k = key.toLowerCase()
  const v = value.toLowerCase()
  const f = parseLogQuery(query).filters.find((x) => x.key === k && x.value.toLowerCase() === v)
  return f ? (f.negate ? 'exclude' : 'include') : null
}

/**
 * Add key:value to a query, or -key:value when `negate`; a filter already there in the same sense is removed
 * instead (a second click undoes the first), and one in the opposite sense is replaced.
 */
export function toggleLogFilter(query: string, key: string, value: string, negate = false): string {
  const k = key.toLowerCase()
  const v = value.toLowerCase()
  const state = logFilterState(query, key, value)
  const kept = rawLogTokens(query).filter((t) => {
    const f = parseLogQuery(t).filters[0]
    return !(f && f.key === k && f.value.toLowerCase() === v)
  })
  if (state === (negate ? 'exclude' : 'include')) return kept.join(' ')
  return [...kept, logFilterToken(key, value, negate)].join(' ')
}

/** The token around the caret: its start and end in the text, and its text. */
export function tokenAt(input: string, caret: number): { start: number; end: number; text: string } {
  let start = caret
  while (start > 0 && !/\s/.test(input[start - 1])) start--
  let end = caret
  while (end < input.length && !/\s/.test(input[end])) end++
  return { start, end, text: input.slice(start, end) }
}

export interface LogSuggestion {
  label: string
  hint: string
  /** replaces the token at the caret */
  insert: string
}

/** Field names while typing a word, then that field's known values after `key:`. */
export function suggestLogQuery(draft: string, caret: number, fields: LogFields | undefined): LogSuggestion[] {
  if (!fields) return []
  const tok = tokenAt(draft, caret)
  const negate = tok.text.startsWith('-')
  const body = negate ? tok.text.slice(1) : tok.text
  if (!body) return []
  const colon = body.indexOf(':')
  if (colon > 0) {
    const key = body.slice(0, colon).toLowerCase()
    const partial = body.slice(colon + 1).replace(/"/g, '').toLowerCase()
    return (fields.values[key] ?? [])
      .filter((v) => v.toLowerCase().includes(partial) && v.toLowerCase() !== partial)
      .sort((a, b) => Number(!a.toLowerCase().startsWith(partial)) - Number(!b.toLowerCase().startsWith(partial)))
      .slice(0, 8)
      .map((v) => ({ label: v, hint: negate ? `hide ${key}` : key, insert: `${logFilterToken(key, v, negate)} ` }))
  }
  if (body.includes('"')) return []
  const lower = body.toLowerCase()
  return fields.keys
    .filter((k) => k.startsWith(lower) && k !== lower)
    .slice(0, 8)
    .map((k) => ({ label: `${k}:`, hint: 'field', insert: `${negate ? '-' : ''}${k}:` }))
}
