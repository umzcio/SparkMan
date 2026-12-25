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
const paneAt = (page: Page, n: number) => page.locator(`[data-testid=pane][data-place="${n}"]`)
const active = (page: Page) => page.locator('[data-testid=pane][data-active=true]')
const boxOf = (page: Page, n: number) => paneAt(page, n).getByRole('textbox', { name: /^Message / })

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
  await expect(paneAt(page, 1).getByTestId('user-message')).toHaveText('second disks almost full')
  await expect(active(page).getByTestId('user-message')).toHaveText('second disks almost full')
  await expect(boxOf(page, 1)).toBeFocused()
  await expect(boxOf(page, 0)).toHaveValue('half written')
  await expect(row(page, b).getByRole('button', { name: /second disks/ })).toHaveAttribute('aria-current', 'true')

  // each sends its own
  await boxOf(page, 1).fill('only for the second')
  await page.keyboard.press('Enter')
  await expect(paneAt(page, 1).getByTestId('user-message')).toHaveCount(2)
  await expect(paneAt(page, 0).getByTestId('user-message')).toHaveCount(1)
  // and quotes its own
  await paneAt(page, 0).getByTestId('user-message').click({ button: 'right' })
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

  // a reload brings both back, and the one used last gets the keyboard
  await page.reload()
  await expect(panes(page)).toHaveCount(2)
  await expect(boxOf(page, 1)).toBeFocused()
  await expect(paneAt(page, 1).getByTestId('user-message')).toHaveText('third disks almost full')

  // the left one closes: the right one stays as it is
  await boxOf(page, 1).fill('keep me')
  await paneAt(page, 0).getByRole('button', { name: /^Close / }).click()
  await expect(page).toHaveURL(new RegExp(`/claude\\?session=${c}$`))
  await expect(panes(page)).toHaveCount(1)
  await expect(boxOf(page, 0)).toHaveValue('keep me')
  await page.goBack()
  await expect(panes(page)).toHaveCount(2)
  await expect(boxOf(page, 1)).toHaveValue('keep me')
})

test('a right click on a session opens it beside, and in a low window a third one takes the place of the other', async ({ page }) => {
  const [a, b, c] = [await session(page, 'one more A'), await session(page, 'one more B'), await session(page, 'one more C')]
  // too low for two rows
  await page.setViewportSize({ width: 1440, height: 700 })
  await page.goto(`/claude?session=${a}&beside=${b}`)
  await expect(panes(page)).toHaveCount(2)
  // it asks for something: that can't be put away
  await expect(page.getByRole('region', { name: 'Needs you' }).locator(`[data-session="${c}"]`)).toBeVisible()
  await row(page, c).click({ button: 'right' })
  expect(await page.getByRole('menuitem').allTextContents()).toEqual(['Open', 'Open beside', 'Rename'])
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
  const width = async (n: number) => (await paneAt(page, n).boundingBox())!.width
  const line = page.getByRole('separator', { name: 'Width of the conversations' })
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
  await expect(paneAt(page, 0)).toBeHidden()
  await expect(paneAt(page, 1)).toBeVisible()
  await expect(page.getByTestId('pane-title').first()).toBeHidden()
  await row(page, a).hover()
  await expect(page.getByRole('button', { name: /beside$/ })).toHaveCount(0)
  await row(page, a).getByRole('button').first().click()
  await expect(paneAt(page, 0)).toBeVisible()
  await expect(paneAt(page, 1)).toBeHidden()
  await page.setViewportSize({ width: 1440, height: 900 })
  await expect(boxOf(page, 1)).toHaveValue('still here')
})

test('the words at the top stay in their row', async ({ page }) => {
  const a = await session(page, 'a title that is long enough to need some room for itself')
  for (const width of [820, 1030, 1440]) {
    await page.setViewportSize({ width, height: 800 })
    await page.goto(`/claude?session=${a}`)
    const [head, line] = [(await page.locator('header:visible').first().boundingBox())!, (await page.getByTestId('activity').boundingBox())!]
    expect(line.height).toBeLessThanOrEqual(32)
    expect(line.y).toBeGreaterThanOrEqual(head.y)
    expect(line.y + line.height).toBeLessThanOrEqual(head.y + head.height)
    // what doesn't fit is out of sight as a whole
    const cut = await page.getByTestId('activity').evaluate((e) => {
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
  await expect(paneAt(page, 1).getByTestId('user-message')).toHaveText('codex B')
})

test('a notification about one of the two leads to it, and the other one stays', async ({ page }) => {
  const [a, b, c] = [await session(page, 'note A almost full'), await session(page, 'note B almost full'), await session(page, 'note C almost full')]
  await page.goto(`/claude?session=${a}&beside=${b}`)
  await expect(active(page).getByTestId('user-message')).toHaveText('note A almost full')
  const lead = (id: string) => page.evaluate((path) => (window as unknown as { sparkman: { open: (path: string) => void } }).sparkman.open(path), `/claude?session=${id}`)
  await lead(b)
  await expect(active(page).getByTestId('user-message')).toHaveText('note B almost full')
  await expect(page).toHaveURL(new RegExp(`session=${a}&beside=${b}`))
  // one that isn't open comes in the place of the active one, as from the list
  await lead(c)
  await expect(page).toHaveURL(new RegExp(`session=${a}&beside=${c}`))
  await expect(active(page).getByTestId('user-message')).toHaveText('note C almost full')
})

test('four conversations: the boxes beside the active one are down to a line, and each can have all the room', async ({ page }) => {
  const ids = await Promise.all(['A', 'B', 'C', 'D', 'E'].map((n) => session(page, `quad ${n} almost full`)))
  const [a, b, c, d, e] = ids
  const said = (n: number) => paneAt(page, n).getByTestId('user-message')
  const box = async (n: number) => (await paneAt(page, n).boundingBox())!
  const size = (n: number) => paneAt(page, n).locator('[data-box]').getAttribute('data-box')
  await page.goto(`/claude?session=${a}`)
  for (const id of [b, c, d]) {
    await row(page, id).hover()
    await row(page, id).getByRole('button', { name: /beside$/ }).click()
    await expect(active(page).getByTestId('user-message')).toHaveText(`quad ${'ABCDE'[ids.indexOf(id)]} almost full`)
  }
  await expect(page).toHaveURL(new RegExp(`session=${a}&beside=${b}.${c}.${d}`))
  // two in each column: the third below the second, the fourth below the first
  const [pa, pb, pc, pd] = [await box(0), await box(1), await box(2), await box(3)]
  expect([pb.y, pd.x, pc.x, pc.y]).toEqual([pa.y, pa.x, pb.x, pd.y])
  expect(pb.x).toBeGreaterThan(pa.x + pa.width)
  expect(pd.y).toBeGreaterThan(pa.y + pa.height)
  expect([await size(0), await size(1), await size(2), await size(3)]).toEqual(['small', 'small', 'small', 'full'])
  await expect(page.getByTestId('session-bar')).toHaveCount(1)
  // there is no room for a fifth; the list puts it in the place of the active one
  await row(page, e).hover()
  await expect(page.getByRole('button', { name: /beside$/ })).toHaveCount(0)

  // what leads to one's last message is only there for whoever points at that conversation
  const up = paneAt(page, 0).getByTestId('to-mine').locator('..')
  await expect(up).toHaveCSS('opacity', '0')
  await paneAt(page, 0).hover({ position: { x: 60, y: 200 } })
  await expect(up).toHaveCSS('opacity', '1')

  // pressing in a conversation doesn't move what is under the pointer
  const y = async () => (await said(0).boundingBox())!.y
  await said(0).scrollIntoViewIfNeeded()
  await page.waitForTimeout(200)
  const before = await y()
  await said(0).click()
  await expect(active(page).getByTestId('user-message')).toHaveText('quad A almost full')
  expect([await size(0), await size(3)]).toEqual(['small', 'small'])
  expect(await y()).toBe(before)
  // the box opens for whoever goes to it
  await boxOf(page, 0).click()
  await expect.poll(() => size(0)).toBe('full')
  await page.keyboard.type('first line')
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.type('second line')
  await boxOf(page, 1).click()
  await expect.poll(() => size(1)).toBe('full')
  await expect(boxOf(page, 1)).toBeFocused()
  expect(await size(0)).toBe('small')
  await expect(boxOf(page, 0)).toHaveValue('first line\nsecond line')
  // and for a session that is picked in the list
  await row(page, c).getByRole('button', { name: /quad C/ }).click()
  await expect.poll(() => size(2)).toBe('full')

  // one of them has all the room, and gives it back
  await paneAt(page, 2).getByRole('button', { name: /^Enlarge / }).click()
  await expect(paneAt(page, 0)).toBeHidden()
  expect((await box(2)).height).toBeGreaterThan(pc.height * 1.9)
  await row(page, b).getByRole('button', { name: /quad B/ }).click()
  await expect(paneAt(page, 1)).toBeVisible()
  await expect(paneAt(page, 2)).toBeHidden()
  await paneAt(page, 1).getByRole('button', { name: 'Show the others again' }).click()
  for (const n of [0, 1, 2, 3]) await expect(paneAt(page, n)).toBeVisible()
  await expect(boxOf(page, 0)).toHaveValue('first line\nsecond line')

  // the first closes: the last takes its place, high as both; the others stay
  const was = [await box(1), await box(2)]
  await paneAt(page, 0).getByRole('button', { name: /^Close / }).click()
  await expect(page).toHaveURL(new RegExp(`session=${d}&beside=${b}.${c}`))
  await expect(panes(page)).toHaveCount(3)
  expect([await box(1), await box(2)]).toEqual(was)
  expect((await box(0)).height).toBeGreaterThan(was[0].height * 1.9)
  await expect(said(0)).toHaveText('quad D almost full')
})

test('the heights of four change, too, and a low window shows two', async ({ page }) => {
  const [a, b, c, d] = await Promise.all(['A', 'B', 'C', 'D'].map((n) => session(page, `rows ${n} almost full`)))
  await page.goto(`/claude?session=${a}&beside=${b}.${c}.${d}`)
  await expect(panes(page)).toHaveCount(4)
  await expect(boxOf(page, 0)).toBeFocused()
  const high = async (n: number) => (await paneAt(page, n).boundingBox())!.height
  const line = page.getByRole('separator', { name: 'Height of the conversations' })
  const at = (await line.boundingBox())!
  await page.mouse.move(at.x + 100, at.y + 8)
  await page.mouse.down()
  await page.mouse.move(at.x + 100, at.y + 88, { steps: 4 })
  await page.mouse.up()
  const dragged = await high(0)
  expect(dragged - (await high(3))).toBeGreaterThan(120)
  await page.reload()
  await expect.poll(() => high(1)).toBeCloseTo(dragged, -1)
  await line.focus()
  await page.keyboard.press('ArrowUp')
  await expect.poll(() => high(1)).toBeLessThan(dragged - 5)
  await line.dblclick({ position: { x: 100, y: 8 } })
  await expect.poll(async () => Math.abs((await high(0)) - (await high(3)))).toBeLessThan(3)

  await paneAt(page, 2).getByTestId('user-message').click()
  await page.setViewportSize({ width: 1440, height: 700 })
  await expect(page.locator('[data-testid=pane]:visible')).toHaveCount(2)
  await expect(paneAt(page, 2)).toBeVisible()
  await page.setViewportSize({ width: 1440, height: 900 })
  await expect(page.locator('[data-testid=pane]:visible')).toHaveCount(4)
})

test('one that ended is down to a line, too', async ({ page }) => {
  const [a, b] = await Promise.all(['A', 'B'].map((n) => session(page, `line ${n} almost full`)))
  await page.goto(`/claude?session=${a}&beside=${b}`)
  const ended = page.locator('[data-session]').filter({ hasText: 'Clean up the backup script' })
  await page.getByRole('searchbox', { name: 'Find a session' }).fill('backup')
  await expect(page.locator('[data-session]')).toHaveCount(1)
  await ended.hover()
  await ended.getByRole('button', { name: /beside$/ }).click()
  await expect(paneAt(page, 2).getByRole('button', { name: 'Resume here' })).toBeVisible()
  await boxOf(page, 0).click()
  await expect(paneAt(page, 2).getByRole('button', { name: 'Resume here' })).toHaveCount(0)
  await paneAt(page, 2).getByRole('button', { name: /^Ended/ }).click()
  await expect(paneAt(page, 2).getByRole('button', { name: 'Resume here' })).toBeVisible()
})

test('the Mac app can ask what is on screen: not what a window hides', async ({ page }) => {
  const [a, b, c, d] = await Promise.all(['A', 'B', 'C', 'D'].map((n) => session(page, `asked ${n} almost full`)))
  const shown = () =>
    page.evaluate((paths) => paths.map((path) => (window as unknown as { sparkman: { shows: (path: string) => boolean } }).sparkman.shows(path)), [...[a, b, c, d, 'other'].map((id) => `/claude?session=${id}`), `/codex?session=${a}`, '/alerts?incident=3'])
  await page.goto(`/claude?session=${a}&beside=${b}.${c}.${d}`)
  await expect(panes(page)).toHaveCount(4)
  expect(await shown()).toEqual([true, true, true, true, false, false, false])
  await paneAt(page, 2).getByRole('button', { name: /^Enlarge / }).click()
  await expect.poll(shown).toEqual([false, false, true, false, false, false, false])
  await page.setViewportSize({ width: 1100, height: 900 })
  await expect.poll(shown).toEqual([false, false, true, false, false, false, false])
  await page.goto('/alerts')
  await page.waitForFunction(() => 'sparkman' in window)
  await expect.poll(shown).toEqual([false, false, false, false, false, false, true])
})
