import type { Page } from '@playwright/test'
import { expect, inTmux, test } from './fixtures.ts'

test.use({ viewport: { width: 1600, height: 900 } })

async function session(page: Page, text: string) {
  const { id } = (await (await page.request.post('/api/claude/sessions', { data: {} })).json()) as { id: string }
  await page.request.post(`/api/claude/sessions/${id}/messages`, { data: { text } })
  return id
}
const tabs = (page: Page) => page.getByTestId('view-tabs').locator('[data-view]')
const tab = (page: Page, name: string) => tabs(page).filter({ hasText: name })
const current = (page: Page) => page.getByTestId('view-tabs').locator('[aria-current=true]')
const panes = (page: Page) => page.getByTestId('pane')
const row = (page: Page, id: string) => page.locator(`[data-session="${id}"]`)
const names = (page: Page) => tabs(page).evaluateAll((l) => l.map((e) => (e.querySelector('.truncate') ?? e).textContent))

async function save(page: Page, name: string) {
  await page.getByRole('button', { name: 'Save this view' }).click()
  const field = page.getByLabel('Name of the view')
  await expect(field).toBeFocused()
  await field.fill(name)
  await page.keyboard.press('Enter')
  await expect(current(page)).toContainText(name)
}

// one test: the tabs are the same for everybody, and the keys go by their order
test('saved views are tabs, each a click or a key away', async ({ page }) => {
  const [a, b, c] = [await session(page, 'first tabs disks'), await session(page, 'second tabs disks'), await session(page, 'third tabs disks')]
  await page.goto(`/sparkcode?session=${a}&beside=${b}`)
  await expect(panes(page)).toHaveCount(2)
  await page.getByRole('button', { name: 'Save this view' }).click()
  await expect(page.getByLabel('Name of the view')).toHaveValue(/first tabs disks/)
  await expect(page.getByTestId('view-picture')).toContainText('second tabs disks')
  await page.keyboard.press('Escape')
  await expect(page.getByLabel('Name of the view')).toHaveCount(0)
  await save(page, 'Two')
  await page.goto(`/sparkcode?session=${c}`)
  await expect(tab(page, 'Two')).toBeVisible()
  await expect(current(page)).toHaveCount(0)
  await save(page, 'One')
  expect(await names(page)).toEqual(['Two', 'One'])

  // by key and by click, with what was being written
  await page.keyboard.press('Control+Digit1')
  await expect(panes(page)).toHaveCount(2)
  await expect(current(page)).toContainText('Two')
  const box = page.locator('[data-testid=pane][data-place="1"]').getByRole('textbox', { name: /^Message / })
  await box.fill('half written')
  await tab(page, 'One').getByRole('button').click()
  await expect(panes(page)).toHaveCount(1)
  await expect(panes(page)).toHaveAttribute('data-pane', c)
  await page.keyboard.press('Control+Digit1')
  await expect(box).toHaveValue('half written')
  // the one used last there goes on
  await expect(box).toBeFocused()
  // no such tab
  await page.keyboard.press('Control+Digit7')
  await expect(panes(page)).toHaveCount(2)

  // one of its conversations is gone to, and the view stays
  const update = page.getByTestId('view-tabs').getByRole('button', { name: 'Update' })
  await row(page, a).getByRole('button', { name: /first tabs disks/ }).first().click()
  await expect(panes(page)).toHaveCount(2)
  await expect(current(page)).toContainText('Two')
  // another one is on its own, and the view is as it was
  const d = await session(page, 'fourth tabs disks')
  const e = await session(page, 'fifth tabs disks')
  await row(page, d).getByRole('button', { name: /fourth tabs disks/ }).first().click()
  await expect(panes(page)).toHaveCount(1)
  await expect(panes(page)).toHaveAttribute('data-pane', d)
  await expect(current(page)).toHaveCount(0)
  await expect(update).toHaveCount(0)
  await row(page, e).getByRole('button', { name: /fifth tabs disks/ }).first().click()
  await expect(panes(page)).toHaveAttribute('data-pane', e)
  await page.reload()
  await expect(panes(page)).toHaveAttribute('data-pane', e)
  await expect(tabs(page)).toHaveCount(2)
  await expect(current(page)).toHaveCount(0)
  await page.keyboard.press('Control+Digit1')
  await expect(panes(page)).toHaveCount(2)
  await expect(panes(page).nth(1)).toHaveAttribute('data-pane', b)

  // dragged into it, it is part of it; the tab stays as it was saved until somebody says so
  const dragIn = async () => {
    await row(page, c).hover({ position: { x: 60, y: 16 } })
    const to = (await panes(page).nth(1).boundingBox())!
    await page.mouse.down()
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 6 })
    await page.mouse.up()
    await expect(panes(page).nth(1)).toHaveAttribute('data-pane', c)
  }
  await dragIn()
  await expect(update).toBeVisible()
  await page.reload()
  await expect(update).toBeVisible()
  await page.keyboard.press('Control+Digit1')
  await expect(panes(page).nth(1)).toHaveAttribute('data-pane', b)
  await expect(update).toHaveCount(0)
  await dragIn()
  // and from there, too, a click on another one leaves
  await row(page, d).getByRole('button', { name: /fourth tabs disks/ }).first().click()
  await expect(panes(page)).toHaveCount(1)
  await expect(current(page)).toHaveCount(0)
  await page.keyboard.press('Control+Digit1')
  await expect(panes(page).nth(1)).toHaveAttribute('data-pane', b)
  await dragIn()
  await update.click()
  await expect(update).toHaveCount(0)
  await tab(page, 'One').getByRole('button').click()
  await expect(panes(page)).toHaveCount(1)
  await tab(page, 'Two').getByRole('button').click()
  await expect(panes(page)).toHaveCount(2)
  await expect(page.locator(`[data-pane="${c}"]`)).toBeVisible()

  // sizes are kept by themselves
  const line = page.getByRole('separator', { name: 'Width of the conversations' })
  await line.focus()
  await page.keyboard.press('ArrowRight')
  await expect(line).not.toHaveAttribute('aria-valuenow', '50')
  const wide = (await line.getAttribute('aria-valuenow'))!
  await expect(update).toHaveCount(0)
  await expect.poll(async () => ((await (await page.request.get('/api/views')).json()) as { open: { layout?: string } }[])[0].open.layout).toMatch(/^r2/)
  await page.keyboard.press('Control+Digit2')
  await expect(panes(page)).toHaveCount(1)
  await page.keyboard.press('Control+Digit1')
  await expect(line).toHaveAttribute('aria-valuenow', wide)

  // another name, by double-click and from the menu
  await tab(page, 'One').getByRole('button').dblclick()
  await expect(page.getByLabel('Name of the view')).toBeFocused()
  await page.keyboard.type('Third')
  await page.keyboard.press('Enter')
  await expect(tab(page, 'Third')).toBeVisible()
  await tab(page, 'Third').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Rename' }).click()
  await expect(page.getByLabel('Name of the view')).toBeFocused()
  await page.keyboard.type('Solo')
  await page.keyboard.press('Escape')
  expect(await names(page)).toEqual(['Two', 'Third'])

  // another place, by dragging; that isn't a click
  const [from, to] = [(await tab(page, 'Third').boundingBox())!, (await tab(page, 'Two').boundingBox())!]
  await page.keyboard.press('Control+Digit1')
  await expect(current(page)).toContainText('Two')
  await page.mouse.move(from.x + 20, from.y + 12)
  await page.mouse.down()
  await page.mouse.move(to.x + 4, to.y + 12, { steps: 6 })
  await page.mouse.up()
  await expect.poll(() => names(page)).toEqual(['Third', 'Two'])
  await expect(current(page)).toContainText('Two')
  await expect.poll(async () => ((await (await page.request.get('/api/views')).json()) as { name: string }[]).map((v) => v.name)).toEqual(['Third', 'Two'])

  // pointed at, another one shows what is in it
  await tab(page, 'Third').hover()
  await expect(page.getByTestId('view-picture')).toContainText('third tabs disks')
  // gone, and back
  await tab(page, 'Third').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Remove this tab' }).click()
  await expect(tabs(page)).toHaveCount(1)
  await page.getByRole('button', { name: 'Undo' }).click()
  await expect.poll(() => names(page)).toEqual(['Third', 'Two'])

  // in tmux, another conversation goes on in the same place after /clear
  const t = await inTmux(page, 'tabs-lab')
  await page.goto(`/sparkcode?session=${t}`)
  await save(page, 'Lab')
  const inLab = panes(page).getByRole('textbox', { name: /^Message / })
  await inLab.fill('/clear')
  await page.keyboard.press('Enter')
  await expect(panes(page)).not.toHaveAttribute('data-pane', t)
  const next = (await panes(page).getAttribute('data-pane'))!
  await expect(current(page)).toContainText('Lab')
  await expect(update).toHaveCount(0)
  await page.keyboard.press('Control+Digit1')
  await expect(panes(page)).toHaveAttribute('data-pane', c)
  await page.keyboard.press('Control+Digit3')
  await expect(panes(page)).toHaveAttribute('data-pane', next)

  // on a phone the page is as it was
  await page.setViewportSize({ width: 390, height: 800 })
  await expect(page.getByTestId('view-tabs')).toHaveCount(0)
  for (const v of (await (await page.request.get('/api/views')).json()) as { id: string }[]) await page.request.delete(`/api/views/${v.id}`, { headers: { 'content-type': 'application/json' } })
})
