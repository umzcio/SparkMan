// @vitest-environment node
import { expect, it } from 'vitest'
import { redactFreeText, redactSecrets } from './redact.ts'

it('masks credentials in launcher flags', () => {
  expect(redactSecrets('export API_KEY=abc\n--api-key hunter2 --port 8000')).toBe('export API_KEY=<redacted>\n--api-key <redacted> --port 8000')
})

it('masks credentials anywhere in free text, and leaves the rest', () => {
  const masked = [
    'GET /v1 authorization: Bearer abcdef123456789 200',
    'starting with OPENAI_API_KEY=abcd1234 on port 8000',
    '{"api_key":"abcd1234","model":"m"}',
    'cloning https://me:s3cretpw@example.com/x.git',
    'GET /file?token=abcd1234&page=2',
    'password: hunter22',
    'using sk-sm-abcdefghijklmnopqrstuvwx',
  ].map(redactFreeText)
  for (const l of masked) expect(l).toContain('<redacted>')
  expect(masked.join('\n')).not.toMatch(/abcd|hunter|s3cret/)
  expect(masked[4]).toContain('page=2')
  const plain = '1,204 tokens in 3.2 s; token budget: none; key: value; KV cache 40% full; tokens/s=52'
  expect(redactFreeText(plain)).toBe(plain)
})
