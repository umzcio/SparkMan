import { describe, expect, it } from 'vitest'
import { fileName, linkedFile, splitPaths } from './file-names'

describe('fileName', () => {
  it('takes what can be a file, with the line it points at', () => {
    expect(fileName('server/app.ts')).toEqual({ name: 'server/app.ts' })
    expect(fileName('notes.md')).toEqual({ name: 'notes.md' })
    expect(fileName('/srv/my notes (1).csv')).toEqual({ name: '/srv/my notes (1).csv' })
    for (const at of ['server/app.ts:42', 'server/app.ts:42:7', 'server/app.ts:42-60', 'server/app.ts#L42', 'server/app.ts#L42-L60']) expect(fileName(at), at).toEqual({ name: 'server/app.ts', line: 42 })
  })

  it('leaves commands, folders, websites and patterns alone', () => {
    for (const text of ['pnpm build', 'server/', 'https://example.com/a.md', 'src/**/*.ts', '--out=a.md', 'app.get("/x")', 'df -h', 'main', '$HOME/a.md', 'a\nb.md', '12', 'v2.1.0']) expect(fileName(text), text).toBeNull()
  })
})

it('splitPaths finds whole paths in a sentence', () => {
  expect(splitPaths('It is in /srv/docs/plan.md. See ~/notes/a.txt:12, and/or https://example.com/a/b.md')).toEqual([
    'It is in ', { name: '/srv/docs/plan.md', text: '/srv/docs/plan.md' }, '. See ', { name: '~/notes/a.txt', line: 12, text: '~/notes/a.txt:12' }, ', and/or https://example.com/a/b.md',
  ])
  expect(splitPaths('nothing here')).toEqual(['nothing here'])
})

it('linkedFile tells files from websites', () => {
  expect(linkedFile('docs/my%20plan.md')).toEqual({ name: 'docs/my plan.md' })
  expect(linkedFile('/srv/my%20plan.md')).toEqual({ name: '/srv/my plan.md' })
  expect(linkedFile('server/app.ts#L42')).toEqual({ name: 'server/app.ts', line: 42 })
  for (const href of ['https://example.com/a.md', '#top', '//example.com/a.md', 'mailto:a@example.com', '', undefined, '%E0%A4%A']) expect(linkedFile(href), href).toBeNull()
})
