import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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
  helper: { start: () => void; stop: () => Promise<void> }
}

/** SparkMan, and a pretend second machine with a helper: only a socket is between them. */
const test = base.extend<{ two: Two }>({
  two: async ({ page }, ready) => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'two-hosts-'))
    const socket = path.join(dir, 'helper.sock')
    const file = path.join(dir, 'hosts.json')
    writeFileSync(file, JSON.stringify([{ id: 'garage', name: 'garage-box', socket }]))
    const run = (env: Record<string, string>) => spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], { env: { ...ENV, ...env }, stdio: 'ignore' })
    const end = (p: ChildProcess) =>
      new Promise<void>((done) => {
        p.once('exit', () => done())
        p.kill('SIGTERM')
      })
    let other: ChildProcess | null = null
    const helper = {
      start: () => void (other = run({ SPARKMAN_HELPER_SOCKET: socket, SPARKMAN_FAKE_HOST: 'garage-box' })),
      stop: async () => {
        if (other) await end(other)
        other = null
      },
    }
    helper.start()
    const port = await freePort()
    const main = run({ SPARKMAN_PORT: String(port), SPARKMAN_HOSTS_FILE: file })
    const url = `http://127.0.0.1:${port}`
    await expect.poll(async () => (await fetch(`${url}/api/hosts`).then((r) => r.json(), () => []) as { online?: boolean }[])[0]?.online, { timeout: 30_000 }).toBe(true)
    await ready({ url, helper })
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
  // the browser says so itself when it asks for something from a machine that isn't there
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
