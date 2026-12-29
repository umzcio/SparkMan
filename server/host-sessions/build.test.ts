// @vitest-environment node
import { mkdirSync, mkdtempSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { createAgentVersions } from './agent-versions.ts'
import { codeOf, thisBuild } from './build.ts'

let dir: string
const write = (file: string, text: string) => {
  mkdirSync(path.join(dir, path.dirname(file)), { recursive: true })
  writeFileSync(path.join(dir, file), text)
}
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'build-'))
  write('server/index.ts', "import { serve } from '@web/server'\nimport {\n  a,\n  b,\n} from './claude/a.ts'\nimport { fleet } from './fleet/service.ts'\nimport type { T } from './claude/types.ts'\nconst later = import('../src/shared.ts')\n")
  write('server/claude/a.ts', "export * from './b.ts'")
  write('server/claude/b.ts', 'export const b = 1')
  write('server/claude/types.ts', 'export type T = 1')
  write('server/fleet/service.ts', 'export const fleet = 1')
  write('src/shared.ts', 'export const c = 1')
  write('src/page.tsx', 'page')
  write('deploy/sparkcode-helper.service', '[Unit]')
  write('node_modules/@web/server/package.json', '{"version":"1.0.0"}')
  write('node_modules/react/package.json', '{"version":"1.0.0"}')
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

test('only what a helper runs makes it another one', () => {
  const was = codeOf(dir)
  expect(was).toMatch(/^[\da-f]{12}$/)
  for (const [file, text] of [['src/page.tsx', 'new'], ['server/fleet/service.ts', 'new'], ['server/claude/types.ts', 'new'], ['server/claude/b.test.ts', 'new'], ['node_modules/react/package.json', '{"version":"2.0.0"}']]) {
    write(file, text)
    expect(codeOf(dir), file).toBe(was)
  }
  let last = was
  for (const [file, text] of [['server/claude/b.ts', 'new'], ['src/shared.ts', 'new'], ['deploy/sparkcode-helper.service', 'new'], ['node_modules/@web/server/package.json', '{"version":"1.0.1"}']]) {
    write(file, text)
    expect(codeOf(dir), file).not.toBe(last)
    last = codeOf(dir)
  }
})

test('says which commit it is, when somebody said so', () => {
  expect(thisBuild(dir)).toEqual({ code: codeOf(dir) })
  write('.commit', 'abc1234 2026-12-01T10:00:00+00:00\n')
  expect(thisBuild(dir)).toEqual({ code: codeOf(dir), commit: 'abc1234', date: '2026-12-01T10:00:00+00:00' })
})

test('asks an agent for its version again once it is another file', async () => {
  const bin = path.join(dir, 'claude')
  writeFileSync(bin, '')
  utimesSync(bin, 1, 1)
  let said = '2.1.0 (Claude Code)'
  const asked: string[] = []
  const versions = createAgentVersions({ claude: () => bin, codex: () => null, omp: () => path.join(dir, 'gone'), grok: () => path.join(dir, 'server/index.ts'), kimi: () => null }, { kimi: () => '1.0.0' }, async (b) => {
    asked.push(path.basename(b))
    if (b !== bin) throw new Error('no such option')
    return said
  })
  expect(await versions()).toEqual({ claude: '2.1.0', grok: null, kimi: '1.0.0' })
  said = 'claude-cli 2.2.0-beta.1\n'
  expect((await versions()).claude).toBe('2.1.0')
  expect(asked).toEqual(['claude', 'index.ts'])
  writeFileSync(`${bin}.new`, '')
  renameSync(`${bin}.new`, bin)
  expect((await versions()).claude).toBe('2.2.0-beta.1')
})
