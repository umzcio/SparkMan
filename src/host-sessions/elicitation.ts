/** The forms MCP servers ask people to fill in: flat JSON schemas of text, numbers, yes or no, and choices. */

interface Choice {
  value: string
  label: string
}

export interface Field {
  name: string
  label: string
  description?: string
  required: boolean
  kind: 'text' | 'number' | 'boolean' | 'choice' | 'several'
  /** the input type of a text */
  format?: 'email' | 'url' | 'date'
  choices: Choice[]
  start?: string | boolean | string[]
}

export type FormValues = Record<string, string | boolean | string[] | undefined>

type Schema = Record<string, unknown>
const isSchema = (v: unknown): v is Schema => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined)

const FORMATS: Record<string, Field['format']> = { email: 'email', uri: 'url', date: 'date' }

function choicesOf(s: Schema): Choice[] {
  const named = [s.oneOf, s.anyOf].find(Array.isArray) as unknown[] | undefined
  if (named) return named.flatMap((o) => (isSchema(o) && typeof o.const === 'string' ? [{ value: o.const, label: str(o.title) ?? o.const }] : []))
  const names = Array.isArray(s.enumNames) ? s.enumNames : []
  return Array.isArray(s.enum) ? s.enum.flatMap((v, i) => (typeof v === 'string' && v ? [{ value: v, label: str(names[i]) ?? v }] : [])) : []
}

export function fieldsOf(schema: unknown): Field[] {
  if (!isSchema(schema) || !isSchema(schema.properties)) return []
  const required = Array.isArray(schema.required) ? schema.required : []
  return Object.entries(schema.properties).flatMap(([name, s]): Field[] => {
    if (!isSchema(s)) return []
    const several = s.type === 'array' && isSchema(s.items)
    const choices = choicesOf(several ? (s.items as Schema) : s)
    const kind = several ? 'several' : s.type === 'boolean' ? 'boolean' : s.type === 'number' || s.type === 'integer' ? 'number' : choices.length > 0 ? 'choice' : 'text'
    const start = Array.isArray(s.default) ? s.default.filter((v) => typeof v === 'string') : typeof s.default === 'number' ? String(s.default) : typeof s.default === 'string' || typeof s.default === 'boolean' ? s.default : undefined
    const format = typeof s.format === 'string' ? FORMATS[s.format] : undefined
    return [{ name, label: str(s.title) ?? name, ...(str(s.description) ? { description: str(s.description) } : {}), required: required.includes(name), kind, ...(format ? { format } : {}), choices, ...(start === undefined ? {} : { start }) }]
  })
}

export const startValues = (fields: Field[]): FormValues => Object.fromEntries(fields.map((f) => [f.name, f.start ?? (f.kind === 'boolean' ? false : undefined)]))

const empty = (v: FormValues[string]) => v === undefined || (typeof v !== 'boolean' && v.length === 0)

export const complete = (fields: Field[], values: FormValues): boolean =>
  fields.every((f) => (empty(values[f.name]) ? !f.required : f.kind !== 'number' || Number.isFinite(Number(values[f.name]))))

/** What the server gets: numbers as numbers, and nothing for what was left empty. */
export const toContent = (fields: Field[], values: FormValues): Record<string, unknown> =>
  Object.fromEntries(fields.flatMap((f) => (empty(values[f.name]) ? [] : [[f.name, f.kind === 'number' ? Number(values[f.name]) : values[f.name]]])))

/** An address a click may open; null for anything that isn't a web page. */
export function webPage(url: unknown): string | null {
  if (typeof url !== 'string' || !URL.canParse(url)) return null
  const u = new URL(url)
  return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : null
}
