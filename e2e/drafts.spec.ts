import type { Page } from '@playwright/test'
import { expect, test } from './fixtures.ts'

test.use({ viewport: { width: 1440, height: 900 } })

async function session(page: Page, text: string, agent = 'claude') {
  const { id } = (await (await page.request.post(`/api/${agent}/sessions`, { data: {} })).json()) as { id: string }
  await page.request.post(`/api/${agent}/sessions/${id}/messages`, { data: { text } })
  return id
}
const paneAt = (page: Page, n: number) => page.locator(`[data-testid=pane][data-place="${n}"]`)
const boxOf = (page: Page, n = 0) => paneAt(page, n).getByRole('textbox', { name: /^Message / })
const row = (page: Page, id: string) => page.locator(`[data-session="${id}"]`)
/** through the menu on the left, as somebody would */
const to = async (page: Page, name: string) => {
  await page.getByRole('link', { name, exact: true }).click()
  await expect(page).toHaveURL(new RegExp(`/${name.toLowerCase()}`))
}

test('a look at another page keeps what was open and what was being written', async ({ page }) => {
  const id = await session(page, 'disks almost full')
  await page.goto(`/claude?session=${id}`)
  await boxOf(page).fill('First line\nhalf of the sec')
  await page.locator('input[type=file]').setInputFiles({ name: 'notes.md', mimeType: 'text/markdown', buffer: Buffer.from('# Notes') })
  await expect(page.getByTestId('attachments')).toContainText('notes.md')
  await to(page, 'Logs')
  await to(page, 'SparkCode')
  await expect(page).toHaveURL(new RegExp(`/sparkcode\\?session=${id}$`))
  await expect(boxOf(page)).toHaveValue('First line\nhalf of the sec')
  await expect(page.getByTestId('attachments')).toContainText('notes.md')
  // with the cursor at the end: they just go on
  await expect(boxOf(page)).toBeFocused()
  await page.keyboard.type('ond')
  await expect(boxOf(page)).toHaveValue('First line\nhalf of the second')

  // Back leads to the page before, not to an empty one in between
  await page.goBack()
  await expect(page).toHaveURL(/\/logs/)
  await page.goForward()
  await expect(boxOf(page)).toHaveValue('First line\nhalf of the second')

  // a reload keeps the text
  await page.reload()
  await expect(boxOf(page)).toHaveValue('First line\nhalf of the second')
  // so does a closed window, whichever page the next one starts with
  const next = await page.context().newPage()
  await page.close()
  await next.goto('/')
  await to(next, 'SparkCode')
  await expect(boxOf(next)).toHaveValue('First line\nhalf of the second')

  // once it is sent, it is gone
  await next.keyboard.press('Enter')
  await expect(next.getByTestId('user-message')).toHaveCount(2)
  await to(next, 'Logs')
  await to(next, 'SparkCode')
  await expect(next.getByTestId('user-message')).toHaveCount(2)
  await expect(boxOf(next)).toHaveValue('')
})

test('conversations side by side come back the way they were', async ({ page }) => {
  const ids = [await session(page, 'one'), await session(page, 'two'), await session(page, 'three')]
  await page.goto(`/claude?session=${ids[0]}&beside=${ids[1]}.${ids[2]}`)
  await boxOf(page, 0).click()
  await boxOf(page, 0).fill('for the first')
  await boxOf(page, 1).click()
  await boxOf(page, 1).fill('for the second')
  await to(page, 'Jobs')
  await to(page, 'SparkCode')
  await expect(page.getByTestId('pane')).toHaveCount(3)
  await expect(paneAt(page, 1)).toHaveAttribute('data-active', 'true')
  await expect(boxOf(page, 0)).toHaveValue('for the first')
  await expect(boxOf(page, 1)).toHaveValue('for the second')
  await expect(boxOf(page, 1)).toBeFocused()
  // one that had all the room has it again
  await paneAt(page, 1).getByRole('button', { name: /^Enlarge/ }).click()
  await to(page, 'Jobs')
  await page.goBack()
  await expect(paneAt(page, 1)).toBeVisible()
  await expect(paneAt(page, 0)).toBeHidden()
  // a link to one of them is about that one
  await page.goto(`/claude?session=${ids[2]}`)
  await expect(page.getByTestId('pane')).toHaveCount(1)
  await expect(boxOf(page)).toHaveValue('')
})

test('each conversation has its own draft', async ({ page }) => {
  const [a, b] = [await session(page, 'one'), await session(page, 'two')]
  await page.goto(`/claude?session=${a}`)
  await boxOf(page).fill('for the first')
  await row(page, b).getByRole('button', { name: /two/ }).first().click()
  await expect(page.getByTestId('user-message')).toHaveText('two')
  await expect(boxOf(page)).toHaveValue('')
  await boxOf(page).fill('/com')
  await expect(page.getByTestId('slash-menu')).toBeVisible()
  await row(page, a).getByRole('button', { name: /one/ }).first().click()
  await expect(boxOf(page)).toHaveValue('for the first')
  // a half-written command comes back without its menu over the chat
  await row(page, b).getByRole('button', { name: /two/ }).first().click()
  await expect(boxOf(page)).toHaveValue('/com')
  await expect(page.getByTestId('slash-menu')).toHaveCount(0)

  // so has one with another agent
  const c = await session(page, 'three', 'codex')
  await page.goto(`/codex?session=${c}`)
  await boxOf(page).fill('for Codex')
  await row(page, b).getByRole('button', { name: /two/ }).first().click()
  await expect(boxOf(page)).toHaveValue('/com')
  await row(page, c).getByRole('button', { name: /three/ }).first().click()
  await expect(boxOf(page)).toHaveValue('for Codex')
})

test('a message that couldn’t be sent is there when somebody comes back', async ({ page, consoleErrors }) => {
  const id = await session(page, 'one')
  await page.goto(`/claude?session=${id}`)
  let fail = () => {}
  const failing = new Promise<void>((r) => (fail = r))
  await page.route(`**/api/claude/sessions/${id}/messages`, async (route) => {
    await failing
    await route.abort()
  })
  await boxOf(page).fill('don’t lose me')
  await page.keyboard.press('Enter')
  await expect(boxOf(page)).toHaveValue('')
  await to(page, 'Logs')
  fail()
  await expect(page.locator('[data-sonner-toast]')).toBeVisible()
  await to(page, 'SparkCode')
  await expect(boxOf(page)).toHaveValue('don’t lose me')
  expect(consoleErrors.splice(0)).toEqual([expect.stringContaining('ERR_FAILED')])
})

test('two tabs have the same draft', async ({ page, context }) => {
  const id = await session(page, 'one')
  await page.goto(`/claude?session=${id}`)
  const other = await context.newPage()
  await other.goto(`/claude?session=${id}`)
  await expect(boxOf(other)).toHaveValue('')
  await boxOf(page).fill('written in the first')
  await expect(boxOf(other)).toHaveValue('written in the first')
  await boxOf(page).press('Enter')
  await expect(boxOf(other)).toHaveValue('')
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  test('the menu leads back into the conversation, and the arrow to the list', async ({ page }) => {
    const id = await session(page, 'one')
    const menu = async (name: string) => {
      await page.getByRole('button', { name: /menu|pages/i }).first().click()
      await page.getByRole('navigation', { name: 'Pages' }).getByRole('link', { name, exact: true }).click()
    }
    await page.goto(`/claude?session=${id}`)
    await boxOf(page).fill('from the phone')
    // from inside a conversation, the search leads to the other pages
    await page.getByRole('button', { name: 'More', exact: true }).click()
    await page.getByRole('menuitem', { name: /Search SparkMan/ }).click()
    await page.getByRole('option', { name: 'Logs' }).first().click()
    await expect(page).toHaveURL(/\/logs/)
    await menu('SparkCode')
    await expect(boxOf(page)).toHaveValue('from the phone')
    // its keyboard stays away until somebody taps the box
    await expect(boxOf(page)).not.toBeFocused()
    await boxOf(page).tap()
    await expect(boxOf(page)).toBeFocused()
    await page.getByTestId('back-to-sessions').click()
    await expect(page.getByTestId('pane')).toHaveCount(0)
    await expect(row(page, id)).toBeVisible()
    await menu('Logs')
    await menu('SparkCode')
    await expect(row(page, id)).toBeVisible()
    await expect(page.getByTestId('pane')).toHaveCount(0)
  })
  test('Return is a new line, the button sends, and the keyboard is gone after another app', async ({ page }) => {
    const id = await session(page, 'one')
    await page.goto(`/claude?session=${id}`)
    await boxOf(page).tap()
    await page.keyboard.type('first line')
    await page.keyboard.press('Enter')
    await page.keyboard.type('second line')
    await expect(boxOf(page)).toHaveValue('first line\nsecond line')
    await expect(page.getByText('second line', { exact: false }).locator('visible=true')).toHaveCount(1)

    // off to another app and back
    const goAway = (hidden: boolean) =>
      page.evaluate((h) => {
        Object.defineProperty(document, 'hidden', { configurable: true, get: () => h })
        document.dispatchEvent(new Event('visibilitychange'))
      }, hidden)
    await expect(boxOf(page)).toBeFocused()
    await goAway(true)
    await goAway(false)
    await expect(boxOf(page)).not.toBeFocused()
    await expect(boxOf(page)).toHaveValue('first line\nsecond line')

    await page.getByRole('button', { name: 'Send', exact: true }).tap()
    await expect(boxOf(page)).toHaveValue('')
    await expect(page.getByTestId('pane')).toContainText('second line')
    // a keyboard that is attached to it
    await boxOf(page).fill('with a keyboard')
    await page.keyboard.press('ControlOrMeta+Enter')
    await expect(boxOf(page)).toHaveValue('')
    await expect(page.getByTestId('pane')).toContainText('with a keyboard')
  })
})
