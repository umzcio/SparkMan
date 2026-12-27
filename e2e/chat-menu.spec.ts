import type { Locator, Page } from '@playwright/test'
import { expect, test } from './fixtures.ts'

async function ask(page: Page, text: string) {
  const { id } = (await (await page.request.post('/api/claude/sessions', { data: {} })).json()) as { id: string }
  await page.request.post(`/api/claude/sessions/${id}/messages`, { data: { text } })
  await page.goto(`/claude?session=${id}`)
  await expect(page.getByTestId('turn-end')).toHaveCount(1)
}

const entries = (page: Page) => page.getByRole('menuitem').allTextContents()
const pick = (page: Page, name: string) => page.getByRole('menuitem', { name, exact: true }).click()
const copied = (page: Page) => page.evaluate(() => navigator.clipboard.readText())
const looks = (page: Page) => page.evaluate(async () => (await (await navigator.clipboard.read())[0].getType('text/html')).text())
const selected = (page: Page) => page.evaluate(() => document.getSelection()?.toString())
const box = (page: Page) => page.getByRole('textbox', { name: 'Message Claude' })
const floating = (page: Page) => page.getByRole('button', { name: 'Reply', exact: true })

/** Whether the browser's own menu comes. */
async function itsOwn(page: Page, where: Locator, opts: Parameters<Locator['click']>[0] = {}) {
  await page.evaluate(() => window.addEventListener('contextmenu', (e) => ((window as unknown as { own: boolean }).own = !e.defaultPrevented), { once: true }))
  await where.click({ button: 'right', ...opts })
  return page.evaluate(() => (window as unknown as { own: boolean }).own)
}

/** As on a Mac: a right click selects the word there, before anybody hears of it. */
const likeOnMac = (page: Page) =>
  page.addInitScript(() =>
    addEventListener('mousedown', (e) => {
      const s = getSelection()!
      const at = document.caretRangeFromPoint(e.clientX, e.clientY)
      if (e.button !== 2 || !at || (s.rangeCount > 0 && !s.isCollapsed && s.getRangeAt(0).isPointInRange(at.startContainer, at.startOffset))) return
      s.collapse(at.startContainer, at.startOffset)
      s.modify('move', 'backward', 'word')
      s.modify('extend', 'forward', 'word')
    }, true),
  )

for (const mac of [false, true]) {
  test(`a right click on a message offers what can be done with it${mac ? ', on a Mac, too' : ''}`, async ({ page }) => {
    if (mac) await likeOnMac(page)
    await ask(page, 'Which disks are almost full?')
    const line = page.getByTestId('assistant-message').getByText('Two Sparks are')

    await line.click({ button: 'right' })
    expect(await entries(page)).toEqual(['Reply', 'Copy message', 'Save as prompt'])
    expect(await selected(page)).toBe('')
    await pick(page, 'Copy message')
    await expect.poll(() => copied(page)).toMatch(/^Two Sparks are \*\*almost full\*\*:\n\n\|/)
    expect(await looks(page)).toContain('<table')
    await expect(page.getByRole('menu')).toHaveCount(0)

    // a long one is quoted by its beginning
    await line.click({ button: 'right' })
    await pick(page, 'Reply')
    await expect(box(page)).toHaveValue(/^> Two Sparks are \*\*almost full\*\*:\n>\n(> .*\n|>\n)+> …\n\n$/)
    await expect(box(page)).toBeFocused()
    await box(page).fill('')

    const mine = page.getByTestId('user-message')
    await mine.click({ button: 'right' })
    await pick(page, 'Reply')
    await expect(box(page)).toHaveValue('> Which disks are almost full?\n\n')
    await mine.click({ button: 'right' })
    await pick(page, 'Save as prompt')
    await expect(page.getByRole('dialog').getByLabel('Prompt', { exact: true })).toHaveValue('Which disks are almost full?')
    await page.getByRole('button', { name: 'Cancel' }).click()

    // what is selected comes first
    await line.click({ clickCount: 3 })
    await expect(floating(page)).toBeVisible()
    await line.click({ button: 'right' })
    await expect(floating(page)).toHaveCount(0)
    expect(await entries(page)).toEqual(['Reply', 'Copy'])
    await pick(page, 'Copy')
    await expect.poll(() => copied(page)).toMatch(/^Two Sparks are almost full:\s*$/)
    expect((await selected(page))?.trim()).toBe('Two Sparks are almost full:')
    await box(page).fill('')
    await line.click({ clickCount: 3 })
    await line.click({ button: 'right' })
    await pick(page, 'Reply')
    await expect(box(page)).toHaveValue('> Two Sparks are almost full:\n\n')

    // but only a click on it is about it
    await line.click({ clickCount: 3 })
    await mine.click({ button: 'right' })
    expect(await entries(page)).toEqual(['Reply', 'Copy message', 'Save as prompt'])
    await expect(floating(page)).toHaveCount(0)
  })
}

test('a right click on a file opens it, downloads it, or copies its path', async ({ page }) => {
  await ask(page, 'write the report')
  const link = page.getByTestId('assistant-message').last().getByRole('link', { name: 'report.md' })
  await link.click({ button: 'right' })
  expect(await entries(page)).toEqual(['Open', 'Download', 'Copy path'])
  await pick(page, 'Copy path')
  await expect.poll(() => copied(page)).toMatch(/^\/.+\/report\.md$/)

  await link.click({ button: 'right' })
  const [file] = await Promise.all([page.waitForEvent('download'), pick(page, 'Download')])
  expect(file.suggestedFilename()).toBe('report.md')

  await link.click({ button: 'right' })
  await pick(page, 'Open')
  await expect(page.getByRole('dialog')).toContainText('report.md')
})

test('elsewhere, and with Shift, the browser’s own menu comes', async ({ page }) => {
  await ask(page, 'Which disks are almost full?')
  const line = page.getByTestId('assistant-message').getByText('Two Sparks are')
  expect(await itsOwn(page, line, { modifiers: ['Shift'] })).toBe(true)
  expect(await itsOwn(page, box(page))).toBe(true)
  expect(await itsOwn(page, page.getByTestId('turn-end'))).toBe(true)
  expect(await itsOwn(page, page.getByTestId('sessions').getByRole('heading').last())).toBe(true)
  await expect(page.getByRole('menu')).toHaveCount(0)
  expect(await itsOwn(page, line)).toBe(false)

  // another click takes it to the new place
  const first = (await page.getByRole('menu').boundingBox())!
  expect(await itsOwn(page, page.getByTestId('assistant-message').getByText('Give this to whoever'))).toBe(false)
  await expect(page.getByRole('menu')).toHaveCount(1)
  await expect.poll(async () => (await page.getByRole('menu').boundingBox())!.y).toBeGreaterThan(first.y + 40)
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menu')).toHaveCount(0)
})

test('where nothing can be written there is no Reply', async ({ page }) => {
  await page.goto('/claude')
  await page.getByRole('searchbox', { name: 'Find a session' }).fill('backup')
  await page.getByTestId('past-item').filter({ hasText: 'Clean up the backup script' }).click()
  await page.getByTestId('past-panel').getByText('It went from').click({ button: 'right' })
  expect(await entries(page)).toEqual(['Copy message', 'Save as prompt'])
})
