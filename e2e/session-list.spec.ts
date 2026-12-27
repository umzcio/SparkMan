import type { Page } from '@playwright/test'
import { expect, test } from './fixtures.ts'

const row = (page: Page, title: string) => page.locator('[data-session]').filter({ hasText: title })
const group = (page: Page, name: string) => page.getByRole('region', { name })
const find = (page: Page) => page.getByRole('searchbox', { name: 'Find a session' })
const pick = async (page: Page, title: string, entry: string) => {
  await row(page, title).click({ button: 'right' })
  await page.getByRole('menuitem', { name: entry, exact: true }).click()
}
/** a session that is told something and not looked at */
const start = async (page: Page, text: string, options: object = { mode: 'dontAsk' }) => {
  const made = await page.request.post('/api/claude/sessions', { data: { cwd: '/', ...options } })
  const { id } = (await made.json()) as { id: string }
  expect((await page.request.post(`/api/claude/sessions/${id}/messages`, { data: { text } })).ok()).toBe(true)
  return id
}

/** the latest first, without headings */
test.beforeEach(({ page }) => page.addInitScript(() => localStorage.setItem('sparkman.session-list.view', JSON.stringify({ sort: 'time', ...JSON.parse(localStorage.getItem('sparkman.session-list.view') ?? '{}') }))))

test('the list goes by what the sessions do, and says what that is', async ({ page }) => {
  await page.goto('/claude')
  const suite = group(page, 'Working').locator('[data-session]').filter({ hasText: 'nightly-suite' })
  await expect(suite).toContainText(/Read the failed tasks|Task 39 of 89/)
  await expect(suite.getByTitle('2 subagents at work')).toHaveText('2')
  await expect(suite.getByTitle('Runs in tmux evals')).toBeVisible()
  // only a login that isn't the usual one is named
  await expect(suite).not.toContainText('claude')
  await expect(page.getByTestId('activity')).toContainText(/\d+ working/)
})

test('who needs you is on top, and one click away', async ({ page }) => {
  const id = await start(page, 'check the disk of the archive', {})
  await page.goto('/claude')
  const mine = group(page, 'Needs you').locator(`[data-session="${id}"]`)
  await expect(mine).toContainText('check the disk of the archive')
  await expect(mine).toContainText('Wants your OK: Check root filesystem usage')
  const pill = page.getByTestId('activity').getByRole('button', { name: /needs? you$/ })
  await expect(pill).toBeVisible()
  await pill.click()
  await expect(page.getByTestId('permission-card')).toBeVisible()

  await mine.click()
  await page.getByTestId('permission-card').getByRole('button', { name: 'Approve' }).click()
  await expect(group(page, 'Recent').locator(`[data-session="${id}"]`)).toContainText('Root filesystem is 42% full')
})

test('an answer is new until somebody has looked', async ({ page }) => {
  const id = await start(page, 'Say something about the spare fans')
  await page.goto('/claude')
  const mine = page.locator(`[data-session="${id}"]`)
  await expect(mine.getByRole('img', { name: 'new' })).toBeVisible()
  await mine.click()
  await expect(page.getByTestId('user-message')).toHaveText('Say something about the spare fans')
  await expect(mine.getByRole('img', { name: 'new' })).toHaveCount(0)
  await page.goto('/claude')
  await expect(mine).toBeVisible()
  await expect(mine.getByRole('img', { name: 'new' })).toHaveCount(0)
})

test('finds sessions by any of their words', async ({ page }) => {
  await page.goto('/claude')
  await find(page).fill('docs evals')
  await expect(page.locator('[data-session]')).toHaveCount(0)
  await expect(page.getByText('No session says that.')).toBeVisible()
  await find(page).fill('DOCS claude-work')
  await expect(page.locator('[data-session]')).toHaveCount(1)
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('terminal-panel')).toBeVisible()
  await find(page).press('Escape')
  await expect(find(page)).toHaveValue('')
  await expect(row(page, 'nightly-suite')).toBeVisible()
})

test('a session gets another name, a pin, and goes out of the way', async ({ page }) => {
  const [a, b] = [await start(page, 'First of the marked ones'), await start(page, 'Second of the marked ones')]
  await page.goto('/claude')
  await pick(page, 'First of the marked', 'Rename')
  const name = page.getByRole('textbox', { name: 'New name' })
  await expect(name).toBeFocused()
  // Escape leaves it as it was
  await name.fill('Nonsense')
  await name.press('Escape')
  await expect(page.locator(`[data-session="${a}"]`)).toContainText('First of the marked ones')
  await pick(page, 'First of the marked', 'Rename')
  await name.fill('Spare parts')
  await name.press('Enter')
  await expect(page.locator(`[data-session="${a}"]`)).toContainText('Spare parts')

  await pick(page, 'Spare parts', 'Pin')
  await expect(group(page, 'Pinned').locator(`[data-session="${a}"]`)).toBeVisible()
  await pick(page, 'Second of the marked', 'Hide')
  await expect(page.locator(`[data-session="${b}"]`)).toHaveCount(0)
  // the same after a reload, and in another browser
  await page.reload()
  await expect(group(page, 'Pinned').locator(`[data-session="${a}"]`)).toContainText('Spare parts')
  await expect(page.locator(`[data-session="${b}"]`)).toHaveCount(0)
  await find(page).fill('second of the marked')
  await expect(page.locator(`[data-session="${b}"]`)).toBeVisible()
  await find(page).fill('')
  await page.getByRole('button', { name: /^\d+ hidden$/ }).click()
  await pick(page, 'Second of the marked', 'Show again')
  await page.getByRole('button', { name: 'Hide them again' }).click({ timeout: 2000 }).catch(() => undefined)
  await expect(page.locator(`[data-session="${b}"]`)).toBeVisible()
  await pick(page, 'Spare parts', 'Unpin')
  // it is the name on the page, too
  await page.locator(`[data-session="${a}"]`).click()
  await pick(page, 'Spare parts', 'Rename')
  await name.fill('Spare parts, again')
  await find(page).click()
  await expect(page.locator(`[data-session="${a}"]`)).toContainText('Spare parts, again')
})

test('an earlier session can have another name', async ({ page }) => {
  await page.goto('/claude')
  await find(page).fill('vendor changelog')
  await pick(page, 'Read the vendor changelog', 'Rename')
  await page.getByRole('textbox', { name: 'New name' }).fill('Vendor changelog, October')
  await page.keyboard.press('Enter')
  await page.reload()
  await find(page).fill('vendor changelog')
  await expect(page.locator('[data-session]')).toHaveCount(1)
  await expect(page.getByTestId('past-item')).toContainText('Vendor changelog, October')
  // it doesn't count as used
  await expect(page.getByTestId('past-item')).toContainText('10d')
})

test('plan usage is that of the login of the open conversation, and one click shows all', async ({ page }) => {
  await page.goto('/claude')
  const ring = page.getByTestId('plan-ring')
  await expect(ring).toHaveText('34% 5-hour')
  await page.getByTestId('terminal-item').filter({ hasText: 'docs' }).click()
  await expect(ring).toHaveText('81% weekly')
  await ring.click()
  const login = (name: string) => page.getByTestId('plan-table').locator(`[data-login="${name}"]`)
  await expect(login('claude')).toContainText(/Max34%.*12%/)
  await expect(login('claude-work')).toContainText(/Enterprise–no limit81%/)
  await expect(login('claude-work').getByRole('img', { name: 'the login of the open conversation' })).toBeVisible()
  await expect(page.getByTestId('plan-table').getByRole('img')).toHaveCount(1)
})

test('a link to the page an agent had leads to its sessions', async ({ page }) => {
  await page.goto('/omp')
  await expect(page).toHaveURL(/\/sparkcode$/)
  const filter = page.getByRole('group', { name: 'Agents in the list' })
  await expect(filter.getByRole('button', { name: 'omp' })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('[data-session]').getByRole('img', { name: /omp/ }).first()).toBeVisible()
  await expect(page.locator('[data-session]').getByRole('img', { name: /Claude/ })).toHaveCount(0)
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  test('a finger that rests on a session brings its menu, a tap opens it', async ({ page }) => {
    const id = await start(page, 'Held with a finger')
    await page.goto('/claude')
    const mine = page.locator(`[data-session="${id}"]`)
    await expect(group(page, 'Recent').locator(`[data-session="${id}"]`).getByRole('img', { name: 'new' })).toBeVisible()
    await page.waitForTimeout(400)
    await mine.scrollIntoViewIfNeeded()
    const at = (await mine.boundingBox())!
    const touch = await page.context().newCDPSession(page)
    const point = { x: at.x + 80, y: at.y + 20 }
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] })
    await expect(page.getByRole('menuitem', { name: 'Pin' })).toBeVisible()
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await page.waitForTimeout(300)
    await expect(page.getByRole('menuitem', { name: 'Pin' })).toBeVisible()
    await expect(page.getByRole('menuitem', { name: 'Open beside' })).toHaveCount(0)
    expect(page.url()).not.toContain(id)
    await page.getByRole('menuitem', { name: 'Open', exact: true }).tap()
    await expect(page.getByTestId('user-message')).toHaveText('Held with a finger')
    await expect(page.getByTestId('plan-ring')).toBeHidden()
    await page.getByTestId('back-to-sessions').tap()
    await expect(page.getByTestId('plan-ring')).toHaveText(/^\d+%/)
    await mine.tap()
    await expect(page.getByTestId('user-message')).toHaveText('Held with a finger')
  })

  test('the way back says when another session needs you', async ({ page }) => {
    const id = await start(page, 'Look at me')
    const other = await start(page, 'check the disk while I am elsewhere', {})
    await page.goto(`/claude?session=${id}`)
    await expect(page.getByTestId('back-to-sessions')).toHaveAccessibleName('Sessions: another one needs you')
    await page.getByTestId('back-to-sessions').tap()
    await group(page, 'Needs you').locator(`[data-session="${other}"]`).tap()
    await page.getByTestId('permission-card').getByRole('button', { name: 'Deny' }).tap()
  })
})

test('a pinned session stays above those at work, whether it works or not', async ({ page }) => {
  await page.goto('/claude')
  const suite = row(page, 'nightly-suite')
  await expect(group(page, 'Working').locator(suite)).toBeVisible()
  await pick(page, 'nightly-suite', 'Pin')
  await expect(group(page, 'Pinned').locator(suite)).toBeVisible()
  await expect(suite.getByRole('img', { name: 'Claude, working' })).toBeVisible()
  // it still counts as one at work
  await expect(page.getByTestId('activity')).toContainText(/\d+ working/)
  const names = await page.getByTestId('sessions').getByRole('region').evaluateAll((l) => l.map((x) => x.getAttribute('aria-label')))
  expect(names.filter((n) => n !== 'Needs you')[0]).toBe('Pinned')
  await pick(page, 'nightly-suite', 'Unpin')
  await expect(group(page, 'Working').locator(suite)).toBeVisible()
})
