import type { Page } from '@playwright/test'
import { expect, test } from './fixtures.ts'

test.use({ viewport: { width: 1440, height: 900 } })

async function session(page: Page, text: string, agent = 'claude') {
  const { id } = (await (await page.request.post(`/api/${agent}/sessions`, { data: {} })).json()) as { id: string }
  await page.request.post(`/api/${agent}/sessions/${id}/messages`, { data: { text } })
  return id
}
const row = (page: Page, id: string) => page.locator(`[data-session="${id}"]`)
const panes = (page: Page) => page.getByTestId('pane')
const active = (page: Page) => page.locator('[data-testid=pane][data-active=true]')
const boxOf = (page: Page, n: number) => panes(page).nth(n).getByRole('textbox', { name: /^Message / })

test('two conversations side by side, each with its own message', async ({ page }) => {
  const [a, b, c] = [await session(page, 'first disks almost full'), await session(page, 'second disks almost full'), await session(page, 'third disks almost full')]
  await page.goto(`/claude?session=${a}`)
  await expect(panes(page)).toHaveCount(1)
  await expect(page.getByTestId('pane-title')).toHaveCount(0)
  await boxOf(page, 0).fill('half written')

  // with the button that comes when somebody points at it; the one that is open has none
  await row(page, a).hover()
  await expect(row(page, a).getByRole('button', { name: /beside$/ })).toHaveCount(0)
  await row(page, b).hover()
  await row(page, b).getByRole('button', { name: /beside$/ }).click()
  await expect(page).toHaveURL(new RegExp(`session=${a}&beside=${b}`))
  await expect(panes(page)).toHaveCount(2)
  await expect(panes(page).nth(1).getByTestId('user-message')).toHaveText('second disks almost full')
  await expect(active(page).getByTestId('user-message')).toHaveText('second disks almost full')
  await expect(boxOf(page, 1)).toBeFocused()
  await expect(boxOf(page, 0)).toHaveValue('half written')
  await expect(row(page, b).getByRole('button', { name: /second disks/ })).toHaveAttribute('aria-current', 'true')

  // each sends its own
  await boxOf(page, 1).fill('only for the second')
  await page.keyboard.press('Enter')
  await expect(panes(page).nth(1).getByTestId('user-message')).toHaveCount(2)
  await expect(panes(page).nth(0).getByTestId('user-message')).toHaveCount(1)
  // and quotes its own
  await panes(page).nth(0).getByTestId('user-message').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Reply' }).click()
  await expect(boxOf(page, 0)).toHaveValue('half written\n\n> first disks almost full\n\n')
  await expect(boxOf(page, 1)).toHaveValue('')
  await expect(active(page).getByTestId('user-message')).toHaveText('first disks almost full')

  // the list is about the active one; what is open already only gets active
  await row(page, b).getByRole('button', { name: /second disks/ }).click()
  await expect(active(page).getByTestId('user-message').first()).toHaveText('second disks almost full')
  await expect(boxOf(page, 0)).toHaveValue(/^half written/)
  await row(page, c).getByRole('button', { name: /third disks/ }).first().click()
  await expect(page).toHaveURL(new RegExp(`session=${a}&beside=${c}`))
  await expect(boxOf(page, 0)).toHaveValue(/^half written/)

  // a reload brings both back, and the first one gets the keyboard
  await page.reload()
  await expect(panes(page)).toHaveCount(2)
  await expect(boxOf(page, 0)).toBeFocused()
  await expect(panes(page).nth(1).getByTestId('user-message')).toHaveText('third disks almost full')

  // the left one closes: the right one stays as it is
  await boxOf(page, 1).fill('keep me')
  await panes(page).nth(0).getByRole('button', { name: /^Close / }).click()
  await expect(page).toHaveURL(new RegExp(`/claude\\?session=${c}$`))
  await expect(panes(page)).toHaveCount(1)
  await expect(boxOf(page, 0)).toHaveValue('keep me')
  await page.goBack()
  await expect(panes(page)).toHaveCount(2)
  await expect(boxOf(page, 1)).toHaveValue('keep me')
})

test('a right click on a session opens it beside, a third one takes the place of the other', async ({ page }) => {
  const [a, b, c] = [await session(page, 'one more A'), await session(page, 'one more B'), await session(page, 'one more C')]
  await page.goto(`/claude?session=${a}&beside=${b}`)
  await expect(panes(page)).toHaveCount(2)
  await row(page, c).click({ button: 'right' })
  expect(await page.getByRole('menuitem').allTextContents()).toEqual(['Open', 'Open beside'])
  await page.getByRole('menuitem', { name: 'Open beside' }).click()
  await expect(page).toHaveURL(new RegExp(`session=${a}&beside=${c}`))
  await expect(active(page).getByTestId('user-message')).toHaveText('one more C')
  await row(page, b).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Open', exact: true }).click()
  await expect(page).toHaveURL(new RegExp(`session=${a}&beside=${b}`))
})

test('the divider changes the widths and remembers them, and the list can go', async ({ page }) => {
  const [a, b] = [await session(page, 'left side'), await session(page, 'right side')]
  await page.goto(`/claude?session=${a}&beside=${b}`)
  const width = async (n: number) => (await panes(page).nth(n).boundingBox())!.width
  const line = page.getByRole('separator', { name: 'Width of the two conversations' })
  await expect.poll(async () => Math.abs((await width(0)) - (await width(1)))).toBeLessThan(3)
  const at = (await line.boundingBox())!
  await page.mouse.move(at.x + 8, at.y + 300)
  await page.mouse.down()
  await page.mouse.move(at.x + 108, at.y + 300, { steps: 4 })
  await page.mouse.up()
  const dragged = await width(0)
  expect(dragged - (await width(1))).toBeGreaterThan(150)
  await page.reload()
  await expect.poll(() => width(0)).toBeCloseTo(dragged, -1)
  // neither gets too narrow
  await line.hover()
  await page.mouse.down()
  await page.mouse.move(20, 300, { steps: 4 })
  await page.mouse.up()
  expect(await width(0)).toBeGreaterThan(300)
  await line.focus()
  const before = await width(0)
  await page.keyboard.press('ArrowRight')
  await expect.poll(() => width(0)).toBeGreaterThan(before + 10)
  await line.dblclick()
  await expect.poll(async () => Math.abs((await width(0)) - (await width(1)))).toBeLessThan(3)

  const narrow = await width(0)
  await page.getByRole('button', { name: 'Hide the list of sessions' }).click()
  await expect(row(page, a)).toBeHidden()
  expect(await width(0)).toBeGreaterThan(narrow + 100)
  await page.reload()
  await expect(panes(page)).toHaveCount(2)
  await expect(row(page, a)).toBeHidden()
  await page.getByRole('button', { name: 'Show the list of sessions' }).click()
  await expect(row(page, a)).toBeVisible()
})

test('a narrow window shows one of them, and nothing gets lost', async ({ page }) => {
  const [a, b] = [await session(page, 'wide A'), await session(page, 'wide B')]
  await page.goto(`/claude?session=${a}&beside=${b}`)
  await boxOf(page, 1).fill('still here')
  await page.setViewportSize({ width: 1100, height: 800 })
  await expect(panes(page).nth(0)).toBeHidden()
  await expect(panes(page).nth(1)).toBeVisible()
  await expect(page.getByTestId('pane-title').first()).toBeHidden()
  await row(page, a).hover()
  await expect(page.getByRole('button', { name: /beside$/ })).toHaveCount(0)
  await row(page, a).getByRole('button').first().click()
  await expect(panes(page).nth(0)).toBeVisible()
  await expect(panes(page).nth(1)).toBeHidden()
  await page.setViewportSize({ width: 1440, height: 900 })
  await expect(boxOf(page, 1)).toHaveValue('still here')
})

test('the words at the top stay in their row', async ({ page }) => {
  const a = await session(page, 'a title that is long enough to need some room for itself')
  for (const width of [820, 1030, 1440]) {
    await page.setViewportSize({ width, height: 800 })
    await page.goto(`/claude?session=${a}`)
    const [head, line] = [(await page.locator('header:visible').first().boundingBox())!, (await page.getByTestId('status-line').boundingBox())!]
    expect(line.height).toBeLessThanOrEqual(24)
    expect(line.y).toBeGreaterThanOrEqual(head.y)
    expect(line.y + line.height).toBeLessThanOrEqual(head.y + head.height)
    // what doesn't fit is out of sight as a whole
    const cut = await page.getByTestId('status-line').evaluate((e) => {
      const box = e.getBoundingClientRect()
      return [...e.children].filter((c) => { const r = c.getBoundingClientRect(); return r.width > 0 && r.top < box.bottom - 1 && r.right > box.right + 1 }).length
    })
    expect(cut).toBe(0)
  }
})

test('Codex sessions go side by side, too', async ({ page }) => {
  const [a, b] = [await session(page, 'codex A', 'codex'), await session(page, 'codex B', 'codex')]
  await page.goto(`/codex?session=${a}&beside=${b}`)
  await expect(panes(page)).toHaveCount(2)
  await expect(panes(page).nth(1).getByTestId('user-message')).toHaveText('codex B')
})

test('a notification about one of the two leads to it, and the other one stays', async ({ page }) => {
  const [a, b, c] = [await session(page, 'note A almost full'), await session(page, 'note B almost full'), await session(page, 'note C almost full')]
  await page.goto(`/claude?session=${a}&beside=${b}`)
  await expect(active(page).getByTestId('user-message')).toHaveText('note A almost full')
  const lead = (id: string) => page.evaluate((path) => (window as unknown as { sparkman: { open: (path: string) => void } }).sparkman.open(path), `/claude?session=${id}`)
  await lead(b)
  await expect(active(page).getByTestId('user-message')).toHaveText('note B almost full')
  await expect(page).toHaveURL(new RegExp(`session=${a}&beside=${b}`))
  // one that isn't open comes alone
  await lead(c)
  await expect(page).toHaveURL(new RegExp(`/claude\\?session=${c}$`))
  await expect(panes(page)).toHaveCount(1)
})
