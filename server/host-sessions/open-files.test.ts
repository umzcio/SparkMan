// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AgentEvent } from '../../src/host-sessions/protocol.ts'
import { firstFile, isClosed, names, openReal, Talk, viewOf } from './open-files.ts'

let dir: string
beforeEach(() => {
  dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'open-files-')))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))
const put = (name: string, text: string | Buffer = 'x') => {
  const file = path.join(dir, name)
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, text)
  return file
}
const talk = (...events: AgentEvent[]) => new Talk().read(events.map((event, i) => ({ seq: i + 1, ts: 0, event })))
const say = (text: string): AgentEvent => ({ kind: 'assistant_text', messageId: 'm', text })
const use = (name: string, input: Record<string, unknown>): AgentEvent => ({ kind: 'tool_use', toolUseId: 't', name, input })

describe('files that are never shown', () => {
  it('are those with keys and logins, whatever folder or copy they are in', () => {
    const closed = [
      '/home/ann/.ssh/config', '/home/ann/.ssh/id_ed25519', '/srv/app/.env', '/srv/app/.env.local', '/srv/app/.env.bak', '/etc/app/site.env', '/home/ann/.netrc', '/home/ann/.claude/.credentials.json',
      '/home/ann/.claude.json', '/home/ann/.codex/auth.json', '/srv/tls/server.key', '/srv/tls/server.pem.old', '/home/ann/backup/id_rsa', '/home/ann/.aws/credentials', '/home/ann/.config/gh/hosts.yml', '/etc/shadow', '/etc/shadow-',
      '/private/etc/shadow', '/proc/self/environ', '/home/ann/.cache/huggingface/token', '/home/ann/.cache/huggingface/stored_tokens', '/etc/app/secrets/switch', '/home/ann/.bash_history', '/srv/xai-api-key', '/srv/app/secrets.yaml', '/var/lib/tailscale/tailscaled.state',
    ]
    expect(closed.filter((f) => !isClosed(f))).toEqual([])
    const open = ['/srv/app/README.md', '/srv/app/.env.example', '/srv/app/src/token.ts', '/srv/app/tokenizer.json', '/home/ann/.ssh-notes.md', '/home/ann/id_rsa.pub', '/srv/app/keyboard.ts', '/srv/app/auth.ts', '/srv/app/monkey', '/etc/hosts', '/srv/app/.gitignore', '/srv/device/dev/a.txt', '/home/ann/.claude/projects/x/memory/notes.md']
    expect(open.filter((f) => isClosed(f))).toEqual([])
  })

  it('and SparkMan’s own, but for its Markdown', () => {
    const own = ['/etc/sparkman', '/home/ann/.sparkman/sessions.json']
    expect(['/etc/sparkman/users.json', '/etc/sparkman/fleet.json.bak', '/home/ann/.sparkman/sessions.json', '/etc/sparkman/notes.md', '/etc/sparkman-docs/a.txt'].map((f) => isClosed(f, own))).toEqual([true, true, true, false, false])
  })

  it('also not through a link, and only files are', async () => {
    put('real/.env', 'KEY=1')
    symlinkSync(path.join(dir, 'real/.env'), path.join(dir, 'notes.md'))
    symlinkSync(path.join(dir, 'real'), path.join(dir, 'folder.d'))
    execFileSync('mkfifo', [path.join(dir, 'pipe.txt')])
    expect(await firstFile([path.join(dir, 'notes.md')], [])).toEqual({ closed: true })
    expect(await firstFile([path.join(dir, 'folder.d'), path.join(dir, 'pipe.txt'), path.join(dir, 'gone.md')], [])).toBeNull()
    // put in its place after it was looked at
    await expect(openReal(path.join(dir, 'notes.md'))).rejects.toThrow()
    await expect(openReal(path.join(dir, 'pipe.txt'))).rejects.toThrow()
  })
})

describe('names in a conversation', () => {
  it('count when they stand there by themselves', () => {
    for (const text of ['See /srv/a.md.', '`/srv/a.md:12`', '[a](/srv/a.md)', 'cat </srv/a.md', '"/srv/a.md"', 'first /srv/a.md.bak, then /srv/a.md']) expect(names(text, '/srv/a.md'), text).toBe(true)
    for (const text of ['/srv/a.mdx', '/srv/a.md.bak', '/old/srv/a.md', '/srv/a.md/b', 'nothing']) expect(names(text, '/srv/a.md'), text).toBe(false)
    expect([names('in docs/a.md', 'a.md'), names('data.md', 'a.md'), names('a.md', 'a.md')]).toEqual([false, false, true])
  })

  it('are looked for in what was said and asked for, not in what was written into files', () => {
    const t = talk(say('It is in `notes.md`, and [here](my%20plan.md).'), use('Write', { file_path: '/srv/out.md', content: 'see /etc/hosts' }), use('Bash', { command: 'cat /srv/in.csv' }))
    expect(['notes.md', 'my plan.md', '/srv/out.md', '/srv/in.csv', '/etc/hosts', '/etc'].map((n) => t.mentions(n))).toEqual([true, true, true, true, false, false])
  })

  it('mean the file that was used last, then one in a folder it went to, then one where it works', () => {
    const t = talk(use('Edit', { file_path: '/srv/one/src/app.ts' }), use('Bash', { command: 'cd /srv/two && make' }), use('Read', { file_path: '/srv/three/src/app.ts' }))
    expect(t.meanings('src/app.ts', '/srv')).toEqual(['/srv/three/src/app.ts', '/srv/one/src/app.ts', '/srv/two/src/app.ts', '/srv/src/app.ts'])
    expect(t.meanings('./src/app.ts', '/srv')).toEqual(t.meanings('src/app.ts', '/srv'))
    expect(t.meanings('../a.md', '/srv/x')).toEqual(['/srv/a.md'])
    expect(t.meanings('/srv/../etc/hosts', '/srv')).toEqual(['/etc/hosts'])
    expect(t.meanings('~/a.md', '/srv')).toEqual([path.join(os.homedir(), 'a.md')])
  })
})

describe('what is shown of a file', () => {
  const view = async (file: string) => viewOf((await firstFile([file], [])) as { path: string; real: string })

  it('goes by its name, and by whether it is text', async () => {
    expect(await view(put('a.md', '# Hi'))).toMatchObject({ kind: 'markdown', name: 'a.md', size: 4, text: '# Hi' })
    expect(await view(put('b.html', '<p>'))).toMatchObject({ kind: 'page', text: '<p>' })
    expect(await view(put('Makefile', 'all:'))).toMatchObject({ kind: 'text', text: 'all:' })
    expect(await view(put('empty.txt', ''))).toMatchObject({ kind: 'text', text: '', size: 0 })
    for (const [name, kind] of [['c.pdf', 'pdf'], ['d.svg', 'picture'], ['e.bin', 'other']]) {
      const v = await view(put(name, Buffer.from([1, 0, 2])))
      expect([v.kind, v.text]).toEqual([kind, undefined])
    }
  })

  it('is the start of a long one, up to the end of a line', async () => {
    const v = await view(put('long.log', 'a line of some text\n'.repeat(60_000)))
    expect([v.cut, v.size, v.text!.length, v.text!.endsWith('text\n')]).toEqual([true, 1_200_000, 1_000_000, true])
  })
})
