import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import type { Page } from '@playwright/test'
import { expect, test as base } from './fixtures.ts'

const ENV = { ...process.env, SPARKMAN_FAKE: '1', SPARKMAN_ALLOW_BYPASS: '1', SPARKMAN_FAKE_DELAY_MS: '30' }

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address() as { port: number }
      s.close(() => resolve(port))
    })
  })

interface Two {
  url: string
  /** the helper on the other machine comes and goes */
  helper: { start: (code?: string) => void; stop: () => Promise<void> }
  /** what the installer was called with, once it was; it does nothing else */
  installed: () => string | null
}

/** Stands in for ssh: forwards the socket, as `ssh -N -L <here>:<there>` does. */
const SSH = `#!${process.execPath}
const net = require('node:net')
const [here, there] = process.argv[process.argv.indexOf('-L') + 1].split(':')
net.createServer((a) => {
  const b = net.connect(there)
  a.on('error', () => b.destroy()).on('close', () => b.destroy())
  b.on('error', () => a.destroy()).on('close', () => a.destroy())
  a.pipe(b).pipe(a)
}).listen(here)
`

/** SparkMan, and a pretend second machine with a helper: only a socket is between them. */
const test = base.extend<{ two: Two }>({
  two: async ({ page }, ready) => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'two-hosts-'))
    const socket = path.join(dir, 'helper.sock')
    const file = path.join(dir, 'hosts.json')
    writeFileSync(file, JSON.stringify([{ id: 'garage', name: 'garage-box', ssh: 'garage', socket }]))
    mkdirSync(path.join(dir, 'bin'))
    writeFileSync(path.join(dir, 'bin', 'ssh'), SSH, { mode: 0o755 })
    writeFileSync(path.join(dir, 'install.sh'), `sleep 1; echo "$@" > ${dir}/installed`)
    const run = (env: Record<string, string>) => spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], { env: { ...ENV, ...env }, stdio: 'ignore' })
    const end = (p: ChildProcess) =>
      new Promise<void>((done) => {
        p.once('exit', () => done())
        p.kill('SIGTERM')
      })
    let other: ChildProcess | null = null
    const helper: Two['helper'] = {
      start: (code) => void (other = run({ SPARKMAN_HELPER_SOCKET: socket, SPARKMAN_FAKE_HOST: 'garage-box', ...(code ? { SPARKMAN_FAKE_CODE: code } : {}) })),
      stop: async () => {
        if (other) await end(other)
        other = null
      },
    }
    helper.start()
    const port = await freePort()
    const main = run({ SPARKMAN_PORT: String(port), SPARKMAN_HOSTS_FILE: file, SPARKMAN_FAKE_INSTALLER: path.join(dir, 'install.sh'), PATH: `${path.join(dir, 'bin')}:${process.env.PATH}` })
    const url = `http://127.0.0.1:${port}`
    await expect.poll(async () => (await fetch(`${url}/api/hosts`).then((r) => r.json(), () => []) as { online?: boolean }[])[0]?.online, { timeout: 30_000 }).toBe(true)
    await ready({ url, helper, installed: () => (existsSync(path.join(dir, 'installed')) ? readFileSync(path.join(dir, 'installed'), 'utf8').trim() : null) })
    // before it loses what it follows
    await page.goto('about:blank')
    await Promise.all([helper.stop(), end(main)])
    rmSync(dir, { recursive: true, force: true })
  },
})

const list = (page: Page) => page.getByTestId('sessions')
const there = (page: Page) => list(page).locator('[data-session^="garage~"]')

test('sessions of another machine are in the list, by project, by host and alone', async ({ page, two }) => {
  await page.goto(`${two.url}/sparkcode`)
  await expect(there(page).first()).toBeVisible()
  await expect(there(page).first()).toContainText('garage-box')
  // this one says so just as much
  await expect(list(page).locator('[data-session]:not([data-session^="garage~"])').first()).toContainText('home-server')
  // the same agents run on both, with the same ids
  const both = await list(page).locator('[data-session]').count()

  await page.getByRole('button', { name: 'By project' }).click()
  await page.getByRole('menuitemradio', { name: 'By host' }).click()
  await expect(list(page).getByRole('button', { name: /^Debian, \w+ garage-box/ })).toBeVisible()
  await expect(list(page).getByRole('button', { name: /^Ubuntu, \w+ home-server/ })).toBeVisible()

  await page.getByRole('button', { name: 'All hosts' }).click()
  await page.getByRole('menuitem', { name: 'garage-box' }).click()
  await expect(list(page).locator('[data-session]:not([data-session^="garage~"])')).toHaveCount(0)
  expect(await there(page).count()).toBeLessThan(both)
  await page.getByRole('button', { name: 'Show all' }).click()
  await expect(list(page).locator('[data-session]:not([data-session^="garage~"])').first()).toBeVisible()

  await page.getByTestId('hosts').click()
  const table = page.getByTestId('host-table')
  await expect(table.locator('[data-host="garage"]')).toContainText('Debian · ')
  await expect(table.locator('[data-host=""]')).toContainText('Ubuntu · this host')
  await expect(table.locator('[data-host="garage"]').getByRole('img', { name: 'Codex' })).toBeVisible()
})

test('a session starts on another machine, answers, asks, and shows its files', async ({ page, two }) => {
  await page.goto(`${two.url}/sparkcode`)
  await page.getByRole('button', { name: 'New session' }).first().click()
  const dialog = page.getByTestId('new-session')
  // a path is looked for on both
  await dialog.getByPlaceholder('Folder, host or path…').fill('/us')
  await expect(dialog.getByText('On home-server')).toBeVisible()
  await expect(dialog.getByText('On garage-box')).toBeVisible()
  await dialog.locator('[cmdk-group]').filter({ hasText: 'On garage-box' }).getByTestId('folder').first().click()
  await expect(dialog.getByRole('heading')).toContainText('do in usr?')
  await expect(dialog.locator('section').getByText('garage-box').first()).toBeVisible()
  await dialog.getByRole('button', { name: 'Claude' }).click()
  await dialog.getByRole('radio', { name: 'SparkMan' }).click()
  await dialog.getByLabel('First message').fill('How full is the root disk?')
  await dialog.getByTestId('start').click()

  const pane = page.getByTestId('pane')
  await expect(pane).toHaveAttribute('data-pane', /^garage~/)
  await expect(pane.getByTestId('pane-title')).toContainText('garage-box')
  const card = pane.getByTestId('permission-card')
  await expect(card).toBeVisible()
  await card.getByRole('button', { name: /^(Approve|Allow)/ }).first().click()
  await expect(pane.getByTestId('turn-end').first()).toBeVisible()
  // SparkMan's own machine doesn't know it
  const id = (await pane.getAttribute('data-pane'))!.slice('garage~'.length)
  expect(JSON.stringify(await (await fetch(`${two.url}/api/claude/sessions`)).json())).not.toContain(id)
  expect(JSON.stringify(await (await fetch(`${two.url}/api/hosts/garage/claude/sessions`)).json())).toContain(id)

  // the address leads back to it
  await page.reload()
  await expect(pane.getByTestId('turn-end').first()).toBeVisible()
})

test('a machine that goes away is gray, and its session comes back with it', async ({ page, two, consoleErrors }) => {
  await page.goto(`${two.url}/sparkcode`)
  await there(page).filter({ hasText: 'garage-box' }).first().getByRole('button').first().click()
  await expect(page.getByTestId('pane')).toHaveAttribute('data-pane', /^garage~/)
  await two.helper.stop()
  await expect(page.getByTestId('host-away')).toContainText('garage-box is offline', { timeout: 25_000 })
  await expect(there(page).first()).toContainText('offline')
  await page.getByRole('button', { name: 'New session' }).first().click()
  await expect(page.getByTestId('new-session').getByTestId('folder').filter({ hasText: 'garage-box · offline' }).first()).toHaveAttribute('aria-disabled', 'true')
  await page.keyboard.press('Escape')
  two.helper.start()
  await expect(page.getByTestId('host-away')).toHaveCount(0, { timeout: 25_000 })
  // the browser says so itself when it asks for something from a machine that isn't there, or, as the simulator forgets its sessions, for one it no longer has
  await page.goto('about:blank')
  consoleErrors.splice(0)
})

test('files go to another machine and come from there', async ({ page, two, consoleErrors }) => {
  const api = `${two.url}/api/hosts/garage/claude/sessions`
  const { id } = (await (await page.request.post(api, { data: {} })).json()) as { id: string }
  await page.goto(`${two.url}/sparkcode?session=garage~${id}`)
  const pane = page.getByTestId('pane')
  await expect(pane).toHaveAttribute('data-pane', `garage~${id}`)
  await pane.locator('input[type=file]').setInputFiles('docs/screenshots/claude-dark.png')
  await expect(pane.getByTestId('attachments').getByRole('img')).toBeVisible()
  await pane.locator('input[type=file]').setInputFiles({ name: 'rates.csv', mimeType: 'text/csv', buffer: Buffer.from('a,b\n1,2\n') })
  await pane.getByRole('textbox', { name: 'Message Claude' }).fill('Write the report')
  await page.keyboard.press('Enter')
  await expect(pane.getByTestId('turn-end')).toHaveCount(1)
  const message = pane.getByTestId('user-message')
  await expect.poll(() => message.getByRole('img').evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(100)

  const viewer = page.getByTestId('file-viewer')
  const body = page.getByTestId('file-body')
  await message.getByRole('link', { name: 'rates.csv' }).click()
  const [download] = await Promise.all([page.waitForEvent('download'), viewer.getByRole('link', { name: 'Download' }).click()])
  expect([download.suggestedFilename(), readFileSync(await download.path(), 'utf8')]).toEqual(['rates.csv', 'a,b\n1,2\n'])
  await page.keyboard.press('Escape')

  const answer = pane.getByTestId('assistant-message')
  await answer.getByRole('link', { name: 'report.md' }).click()
  await expect(body.getByRole('heading', { name: 'How it was measured' })).toBeVisible()
  await page.keyboard.press('Escape')
  await answer.getByRole('link', { name: 'report.html' }).click()
  await expect(body.frameLocator('iframe').getByText('Reached: nothing')).toBeVisible()
  // the browser says what it kept the page from
  expect(consoleErrors.splice(0).every((e) => /Content Security Policy/.test(e))).toBe(true)
  await page.keyboard.press('Escape')
  await answer.getByRole('link', { name: 'the chart' }).click()
  await expect.poll(() => body.getByRole('img', { name: 'chart.png' }).evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(96)
})

test('a tmux session of another machine is written to, answered and gets new ones beside it', async ({ page, two }) => {
  await page.goto(`${two.url}/sparkcode`)
  await there(page).filter({ hasText: 'docs' }).first().click()
  const pane = page.getByTestId('pane')
  await expect(pane).toHaveAttribute('data-pane', /^garage~/)
  const box = pane.getByRole('textbox', { name: 'Message Claude' })
  await box.fill('Please run the build.')
  await page.keyboard.press('Enter')
  const question = pane.getByTestId('terminal-question')
  await question.getByRole('button', { name: '3 No' }).click()
  await expect(question).toHaveCount(0)
  const mode = pane.getByRole('combobox', { name: 'Permission mode' })
  await mode.click()
  await page.getByRole('option', { name: /^Accept edits/ }).click()
  await expect(mode).toHaveText('Accept edits')

  // one that runs in SparkMan there moves to a tmux window there
  const { id } = (await (await page.request.post(`${two.url}/api/hosts/garage/claude/sessions`, { data: {} })).json()) as { id: string }
  await page.request.post(`${two.url}/api/hosts/garage/claude/sessions/${id}/messages`, { data: { text: 'Write the report' } })
  await page.goto(`${two.url}/sparkcode?session=garage~${id}`)
  await expect(pane.getByTestId('turn-end')).toHaveCount(1)
  await pane.getByRole('button', { name: 'To tmux' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Start it in tmux' }).click()
  await expect(pane.getByTestId('terminal-panel')).toContainText('tmux')
  await expect(pane.getByTestId('pane-title')).toContainText('garage-box')
  await box.fill('Still there?')
  await page.keyboard.press('Enter')
  await expect(pane.getByTestId('assistant-message').last()).toContainText('Done, in this terminal.')
})

test('Settings say what runs on each host, and bring one up to date', async ({ page, two, consoleErrors }) => {
  await page.goto(`${two.url}/sparkcode`)
  await expect(there(page).first()).toBeVisible()
  await two.helper.stop()
  two.helper.start('b0bb1e5')
  const hosts = page.getByTestId('hosts')
  await expect(async () => {
    await hosts.click()
    await expect(page.getByTestId('host-table').locator('[data-host="garage"]')).toContainText('Update needed', { timeout: 1000 })
  }).toPass({ timeout: 25_000 })
  await page.getByTestId('host-table').getByRole('link', { name: 'Versions and updates' }).click()
  consoleErrors.splice(0)

  const list = page.getByTestId('settings-sparkcode-hosts')
  const garage = list.locator('[data-host="garage"]')
  await expect(list.locator('[data-host=""]')).toContainText('Ubuntu, this machine')
  await expect(list.locator('[data-host=""]').getByTestId('agent-versions')).toContainText('Grok2.0.0')
  const helper = garage.getByTestId('helper')
  await expect(helper).toContainText('SparkManb0bb1e5a1b2c3d')
  await expect(garage.getByTestId('agent-versions')).toContainText('Grok1.0.0')

  // it would stop a reply: say so first
  const api = `${two.url}/api/hosts/garage/claude/sessions`
  const { id } = (await (await page.request.post(api, { data: {} })).json()) as { id: string }
  await page.request.post(`${api}/${id}/messages`, { data: { text: 'How full is the root disk?' } })
  await helper.getByRole('button', { name: 'Update SparkMan on garage-box' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('garage-box is in the middle of something')
  await expect(dialog).toContainText('How full is the root disk?')
  await dialog.getByRole('button', { name: 'Not now' }).click()
  expect(two.installed()).toBeNull()
  await helper.getByRole('button', { name: 'Update SparkMan on garage-box' }).click()
  await dialog.getByRole('button', { name: 'Update anyway' }).click()
  await expect(helper).toContainText('Updating…')
  await expect.poll(two.installed).toBe('garage --id garage')
  await two.helper.stop()
  two.helper.start()
  await expect(helper).toContainText('Up to date', { timeout: 25_000 })
  await expect(helper.getByRole('button', { name: 'Update SparkMan on garage-box' })).toHaveCount(0)
  consoleErrors.splice(0)
})

test('agents get new versions from Settings, and sessions say so and start anew with them', async ({ page, two, consoleErrors }) => {
  await page.goto(`${two.url}/sparkcode`)
  await expect(there(page).first()).toBeVisible()
  await expect(page.getByTestId('has-update')).toHaveCount(0)
  await page.goto(`${two.url}/settings`)
  // six on each of the two
  await expect(page.getByTestId('settings-nav-sparkcode')).toContainText('12 updates')
  await page.getByTestId('settings-nav-sparkcode').click()
  const garage = page.locator('[data-host="garage"]')
  const row = (agent: string) => garage.locator(`[data-agent="${agent}"]`)
  await expect(row('claude')).toContainText('2.1.4')
  await garage.getByRole('button', { name: 'Update 6 agents' }).click()
  await expect(row('grok')).toContainText('Updating…')
  await expect(row('grok')).toContainText('updated from 1.0.0')
  await expect(row('omp')).toContainText('The update didn’t work: No space left on this machine.')
  // Codex is one service for all its sessions there: say what that would stop
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('Codex is in the middle of something')
  await expect(dialog).toContainText('Rotate the gateway logs')
  await dialog.getByRole('button', { name: 'Update anyway' }).click()
  await expect(row('codex')).toContainText('updated from 0.167.0')
  await expect(garage.getByRole('button', { name: /^Update/ })).toHaveCount(1)
  await expect(page.locator('[data-host=""] [data-agent="claude"]').getByRole('button', { name: 'Update Claude on home-server' })).toBeVisible()

  await page.goto(`${two.url}/sparkcode`)
  const docs = there(page).filter({ hasText: 'docs' }).first()
  await expect(docs.getByTestId('has-update')).toBeVisible()
  await expect(list(page).locator('[data-session]:not([data-session^="garage~"])').getByTestId('has-update')).toHaveCount(0)
  await docs.getByTestId('terminal-item').click()
  const pane = page.getByTestId('pane')
  const mark = pane.getByTestId('new-version')
  await expect(mark).toHaveText('2.1.4 ready')
  await mark.click()
  await page.getByRole('button', { name: 'Restart now' }).click()
  await expect(page.getByText('Claude runs 2.1.4 now')).toBeVisible()
  await expect(mark).toHaveCount(0)
  await expect(pane.getByTestId('terminal-panel')).toContainText('tmux docs')
  await pane.getByRole('textbox', { name: 'Message Claude' }).fill('Still there?')
  await page.keyboard.press('Enter')
  await expect(pane.getByTestId('assistant-message').last()).toContainText('Done, in this terminal.')

  // one at work waits, and can be told not to; and nobody has to hear about it again
  await there(page).filter({ hasText: 'nightly-suite' }).first().getByTestId('terminal-item').click()
  await mark.click()
  await page.getByRole('button', { name: 'Restart when it’s done' }).click()
  await expect(mark).toHaveText('Restarts when done')
  await mark.click()
  await page.getByRole('button', { name: 'Don’t restart' }).click()
  await expect(mark).toHaveText('2.1.4 ready')
  await mark.click()
  await page.getByRole('button', { name: 'Not now' }).click()
  await expect(mark).toHaveCount(0)
  consoleErrors.splice(0)
})
