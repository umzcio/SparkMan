import type { Page } from '@playwright/test'
import { expect, test } from './fixtures.ts'

const list = (page: Page) => page.getByTestId('sessions')
const group = (page: Page, name: string) => list(page).getByRole('region', { name, exact: true })
const filter = (page: Page, agent: string) => page.getByRole('group', { name: 'Agents in the list' }).getByRole('button', { name: agent })
const pane = (page: Page) => page.locator('[data-testid=pane]:visible')
const titles = (page: Page) => page.getByTestId('pane-title')

async function open(page: Page) {
  await page.goto('/sparkcode')
  await page.getByRole('button', { name: 'New session' }).first().click()
  const dialog = page.getByTestId('new-session')
  const agent = (name: string) => dialog.getByRole('group', { name: 'Agent', exact: true }).getByRole('button', { name })
  return { dialog, agent, folder: (name: RegExp | string) => dialog.getByTestId('folder').filter({ hasText: name }) }
}
async function session(page: Page, text: string, agent: string, cwd: string) {
  const { id } = (await (await page.request.post(`/api/${agent}/sessions`, { data: { cwd } })).json()) as { id: string }
  await page.request.post(`/api/${agent}/sessions/${id}/messages`, { data: { text } })
  return id
}

test('every agent is in one list, by project, by host or by time', async ({ page }) => {
  const [a, b] = [await session(page, 'garden disks almost full', 'claude', '/srv/garden'), await session(page, 'plan the garden', 'antigravity', '/srv/garden')]
  await page.goto('/sparkcode')
  const garden = group(page, 'garden')
  await expect(garden.locator('[data-session]')).toHaveCount(2)
  await expect(garden.locator(`[data-session="${a}"]`).getByRole('img', { name: 'Claude' })).toBeVisible()
  await expect(garden.locator(`[data-session="${b}"]`).getByRole('img', { name: 'Antigravity' })).toBeVisible()

  await page.getByRole('button', { name: 'By project' }).click()
  await page.getByRole('menuitemradio', { name: 'By host' }).click()
  await expect(group(page, 'home-server').locator(`[data-session="${a}"]`)).toBeVisible()
  await expect(group(page, 'home-server').getByRole('img', { name: /^Ubuntu, active/ })).toBeVisible()
  // the same after a reload
  await page.reload()
  await page.getByRole('button', { name: 'By host' }).click()
  await page.getByRole('menuitemradio', { name: 'By time' }).click()
  await expect(group(page, 'Recent').locator(`[data-session="${a}"]`)).toBeVisible()
})

test('the logos say whose sessions are in the list', async ({ page }) => {
  await page.goto('/sparkcode')
  const rows = list(page).locator('[data-session]')
  await filter(page, 'Codex').click()
  await expect(rows.getByRole('img', { name: /Claude|omp|Antigravity|Kimi|Grok/ })).toHaveCount(0)
  await expect(rows.getByRole('img', { name: /Codex/ }).first()).toBeVisible()
  await filter(page, 'omp').click()
  await expect(rows.getByRole('img', { name: /omp/ }).first()).toBeVisible()
  await page.reload()
  await expect(filter(page, 'omp')).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('button', { name: 'Show all' }).click()
  await expect(rows.getByRole('img', { name: /Claude/ }).first()).toBeVisible()
})

test('a project folds up, stays that way, and says that something new is in it', async ({ page }) => {
  const id = await session(page, 'shed disks almost full', 'claude', '/srv/shed')
  await page.goto('/sparkcode')
  const shed = group(page, 'shed')
  const heading = shed.getByRole('heading').getByRole('button')
  const row = page.locator(`[data-testid=sessions] [data-session="${id}"]`)
  await expect(row).toBeVisible()
  await expect(heading).toHaveAttribute('aria-expanded', 'true')
  await heading.click()
  await expect(row).toHaveCount(0)
  await expect(heading).toHaveText('shed1')
  await page.reload()
  await expect(heading).toHaveAttribute('aria-expanded', 'false')
  await expect(shed.getByRole('img', { name: 'something new' })).toBeVisible()
  // whoever looks for it finds it
  const find = page.getByRole('searchbox', { name: 'Find a session' })
  await find.fill('shed disks')
  await expect(row).toBeVisible()
  await find.fill('')
  await expect(row).toHaveCount(0)

  const all = async (what: string) => {
    await page.getByRole('button', { name: 'By project' }).click()
    await page.getByRole('menuitem', { name: what }).click()
  }
  await all('Expand all')
  await expect(row).toBeVisible()
  await all('Collapse all')
  await expect(list(page).locator('[data-session]')).toHaveCount(0)
  await expect(list(page).locator('[aria-expanded=true]')).toHaveCount(0)
  await heading.press('Enter')
  await expect(row).toBeVisible()
})

test('a new session starts with its first message', async ({ page }) => {
  const { dialog, agent, folder } = await open(page)
  await dialog.getByRole('combobox', { name: 'Folder' }).or(dialog.getByPlaceholder('Folder or path…')).first().fill('docs')
  await folder('/srv/docs').click()
  await expect(dialog.getByRole('heading')).toHaveText(/^What should \w+ do in docs\?$/)
  await agent('Codex').click()
  await expect(dialog.getByRole('heading')).toHaveText('What should Codex do in docs?')
  await expect(dialog.getByTestId('start')).toContainText('Start blank')
  await dialog.getByTestId('model-menu').click()
  await page.getByTestId('model-choices').getByRole('radio', { name: /Mini/ }).click()
  await expect(dialog.getByTestId('model-menu')).toContainText('GPT-6.1-Mini')
  const box = dialog.getByRole('textbox', { name: 'First message' })
  await box.fill('Say which guide is the longest')
  await box.press('Control+Enter')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(titles(page)).toContainText('/srv/docs')
  await expect(page.getByTestId('user-message')).toHaveText('Say which guide is the longest')
  await expect(page.getByTestId('model-menu')).toContainText('GPT-6.1-Mini')
  // nothing of it is left for the next one
  await page.getByRole('button', { name: 'New session' }).first().click()
  await expect(box).toHaveValue('')
  // and that one is meant for where somebody is
  await expect(dialog.getByRole('heading')).toHaveText('What should Codex do in docs?')
})

test('any folder can be typed, and what was written is still there later', async ({ page }) => {
  const { dialog, folder } = await open(page)
  await dialog.getByRole('textbox', { name: 'First message' }).fill('Half a thought')
  const find = dialog.getByPlaceholder('Folder or path…')
  await find.fill('/usr/shar')
  await folder('/usr/share').click()
  await expect(dialog.getByRole('heading')).toContainText('do in share?')
  await find.fill('/no/such/place')
  await expect(dialog).toContainText('No such folder on this host.')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.reload()
  await page.getByRole('button', { name: 'New session' }).first().click()
  await expect(dialog.getByRole('textbox', { name: 'First message' })).toHaveValue('Half a thought')
})

test('Claude in tmux gets the first message once it is up, whoever looks', async ({ page }) => {
  const { dialog, agent } = await open(page)
  await agent('Claude').click()
  await dialog.getByRole('radio', { name: 'tmux' }).click()
  await dialog.getByRole('textbox', { name: 'Name of the tmux session' }).fill('new garden')
  await dialog.getByTestId('model-menu').click()
  await page.getByTestId('model-choices').getByRole('radio', { name: /Sonnet/ }).click()
  await dialog.getByRole('textbox', { name: 'First message' }).fill('Say hello to the garden')
  await dialog.getByTestId('start').click()
  const panel = page.getByTestId('terminal-panel')
  await expect(panel.getByTestId('user-message').or(panel.getByText('Say hello to the garden')).first()).toBeVisible()
  const question = panel.getByTestId('terminal-question')
  await expect(question).toContainText('Trust this folder?')
  await question.getByRole('button', { name: 'Yes, I trust this folder' }).click()
  await expect(panel.getByTestId('assistant-message')).toContainText('Done, in this terminal.')
  await expect(panel.getByTestId('user-message')).toHaveCount(1)
})

test('a first message isn’t lost when Claude is told not to go on', async ({ page }) => {
  const { dialog, agent } = await open(page)
  await agent('Claude').click()
  await dialog.getByRole('radio', { name: 'tmux' }).click()
  const question = page.getByTestId('terminal-question')
  await dialog.getByRole('textbox', { name: 'Name of the tmux session' }).fill('no new garden')
  await dialog.getByRole('textbox', { name: 'First message' }).fill('Something long about the garden')
  await dialog.getByTestId('start').click()
  await expect(question).toContainText('Claude asks in tmux no-new-garden')
  await question.getByRole('button', { name: 'No, exit' }).click()
  await expect(page.getByTestId('pane')).toContainText('Your message wasn’t sent.')
  await expect(page.getByRole('button', { name: 'Copy your message' })).toBeVisible()
})

test('several agents get the same task, side by side', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 1000 })
  const { dialog, agent } = await open(page)
  await agent('Claude').click()
  await dialog.getByRole('button', { name: /^Ask several/ }).click()
  await agent('Codex').click()
  await agent('omp').click()
  await expect(dialog.getByRole('heading')).toContainText('What should Claude, Codex and omp do in')
  await expect(dialog).toContainText('Ask first')
  await dialog.getByRole('textbox', { name: 'First message' }).fill('Say how you would do it')
  await dialog.getByRole('button', { name: /^Start all 3/ }).click()
  await expect(pane(page)).toHaveCount(3)
  await expect(page.getByTestId('user-message')).toHaveText(['Say how you would do it', 'Say how you would do it', 'Say how you would do it'])
  for (const name of ['Claude', 'Codex', 'omp']) {
    await expect(titles(page).getByRole('img', { name: new RegExp(`^${name}`) })).toHaveCount(1)
    await expect(page.getByRole('textbox', { name: `Message ${name}` })).toHaveCount(1)
  }
  // none of them does anything by itself
  const modes = await page.evaluate(async () => Promise.all(['claude', 'codex', 'omp'].map(async (a) => ((await (await fetch(`/api/${a}/sessions`)).json()) as { title: string; mode: string }[]).find((s) => s.title.startsWith('Say how you would'))?.mode)))
  expect(modes).toEqual(['default', 'read-only', 'ask'])
})

test('an agent that isn’t there is left out, and says how it comes', async ({ page, consoleErrors }) => {
  await page.route('**/api/omp/health', (r) => r.fulfill({ status: 404, json: { error: 'Not found' } }))
  const { dialog, agent } = await open(page)
  await expect(filter(page, 'omp')).toHaveCount(0)
  // not to be picked, but a click says why
  await agent('omp').click({ force: true })
  await expect(dialog.getByRole('status')).toContainText('Install omp on the SparkMan host')
  await expect(agent('omp')).toHaveAttribute('aria-pressed', 'false')
  await page.close()
  expect(consoleErrors.splice(0).every((e) => e.includes('404'))).toBe(true)
})

test('a conversation that is gone says so', async ({ page }) => {
  await page.goto('/sparkcode?session=never-was-one')
  await expect(page.getByText('This session isn’t there')).toBeVisible()
  await page.getByTestId('stage').getByRole('button', { name: 'Close', exact: true }).click()
  await expect(page.getByText('Pick a session, or start one')).toBeVisible()
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  test('the window has all the room, and the folders behind a tap', async ({ page }) => {
    const { dialog, folder } = await open(page)
    await expect.poll(() => dialog.boundingBox()).toMatchObject({ x: 0, y: 0, width: 390 })
    await expect(folder('/srv/docs')).toBeHidden()
    await dialog.getByTestId('folder-toggle').click()
    await folder('/srv/docs').click()
    await expect(folder('/srv/docs')).toBeHidden()
    await expect(dialog.getByTestId('folder-toggle')).toContainText('/srv/docs')
    await expect(dialog.getByTestId('start')).toBeInViewport()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
  })
})
