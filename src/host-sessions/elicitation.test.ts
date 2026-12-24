import { expect, it } from 'vitest'
import { complete, fieldsOf, startValues, toContent, webPage } from './elicitation'

const schema = {
  type: 'object',
  required: ['project', 'count'],
  properties: {
    project: { type: 'string', title: 'Project', description: 'Where it goes' },
    count: { type: 'integer', default: 2 },
    mail: { type: 'string', format: 'email' },
    kind: { type: 'string', enum: ['bug', 'task'], enumNames: ['Bug', 'Task'] },
    size: { type: 'string', oneOf: [{ const: 's', title: 'Small' }, { const: 'l', title: 'Large' }] },
    watch: { type: 'boolean', default: true },
    tags: { type: 'array', items: { type: 'string', enum: ['a', 'b'] } },
  },
}

it('reads the fields of a form an MCP server asks for', () => {
  const fields = fieldsOf(schema)
  expect(fields.map((f) => [f.name, f.label, f.kind, f.required])).toEqual([
    ['project', 'Project', 'text', true],
    ['count', 'count', 'number', true],
    ['mail', 'mail', 'text', false],
    ['kind', 'kind', 'choice', false],
    ['size', 'size', 'choice', false],
    ['watch', 'watch', 'boolean', false],
    ['tags', 'tags', 'several', false],
  ])
  expect(fields[3].choices).toEqual([{ value: 'bug', label: 'Bug' }, { value: 'task', label: 'Task' }])
  expect(fields[4].choices[1]).toEqual({ value: 'l', label: 'Large' })
  expect([undefined, null, 'x', {}, { properties: 3 }].map(fieldsOf)).toEqual([[], [], [], [], []])
})

it('sends what was filled in, as what it is', () => {
  const fields = fieldsOf(schema)
  const values = startValues(fields)
  expect(complete(fields, values)).toBe(false)
  expect(complete(fields, { ...values, project: 'x', count: 'many' })).toBe(false)
  const filled = { ...values, project: 'x', tags: ['b'], mail: '' }
  expect(complete(fields, filled)).toBe(true)
  expect(toContent(fields, filled)).toEqual({ project: 'x', count: 2, watch: true, tags: ['b'] })
})

it('only opens web pages', () => {
  expect(webPage('https://example.com/login')).toBe('https://example.com/login')
  expect(['javascript:alert(1)', 'file:///etc/passwd', 'data:text/html,x', 'nowhere', 7].map(webPage)).toEqual([null, null, null, null, null])
})
