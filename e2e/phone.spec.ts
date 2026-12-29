import type { Page } from '@playwright/test'
import { expect, test } from './fixtures.ts'

const box = (page: Page) => page.getByRole('textbox', { name: 'Message Claude' })
const header = (page: Page) => page.getByTestId('phone-header')
const more = async (page: Page, name: string | RegExp) => {
  await page.getByRole('button', { name: 'More', exact: true }).tap()
  await page.getByRole('menuitem', { name }).tap()
}
const send = async (page: Page, text: string) => {
  await box(page).fill(text)
  await page.getByRole('button', { name: 'Send' }).tap()
}
const start = async (page: Page) => {
  await page.goto('/claude')
  await header(page).getByRole('button', { name: 'New session' }).tap()
  await page.getByTestId('start').tap()
  await expect(page.getByRole('dialog')).toHaveCount(0)
}
const leave = (page: Page) => page.evaluate(() => (document.activeElement as HTMLElement).blur())
/** what a thumb can’t hit */
const small = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('[data-testid=phone-header] button, [data-box] button, [data-testid=session-bar] button, [data-testid=ask-dock] button')]
      .map((b) => ({ name: b.getAttribute('aria-label') ?? b.textContent, box: b.getBoundingClientRect() }))
      .filter(({ box }) => box.width > 0 && (box.width < 40 || box.height < 40))
      .map((b) => b.name),
  )

test.describe('SparkCode on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })

  test('has one row above the list and above a conversation, and room for a thumb', async ({ page }) => {
    await page.goto('/claude')
    await expect(header(page)).toHaveCount(1)
    await expect(page.getByTestId('mobile-topbar')).toHaveCount(0)
    await expect(page.getByTestId('plan-ring')).toContainText('%')
    // the other pages are still one tap away
    await page.getByRole('button', { name: /menu/ }).tap()
    await page.getByRole('link', { name: 'Jobs' }).tap()
    await expect(page).toHaveURL(/\/jobs/)
    await expect(page.getByTestId('mobile-topbar')).toBeVisible()
    await start(page)
    await expect(header(page).getByRole('heading')).toHaveText('New session')
    await expect(page.getByTestId('phone-line')).toContainText('· $0.00')
    expect(await small(page)).toEqual([])
    expect(await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.scrollHeight])).toEqual([390, 844])
    await page.getByTestId('back-to-sessions').tap()
    await expect(header(page).getByRole('heading')).toHaveText('SparkCode')
  })

  test('the empty message box is one line until somebody taps it', async ({ page }) => {
    await start(page)
    await leave(page)
    const around = page.locator('[data-box]')
    await expect(around).toHaveAttribute('data-box', 'slim')
    const height = async () => (await around.boundingBox())!.height
    const before = await height()
    await box(page).tap()
    await expect(around).toHaveAttribute('data-box', 'full')
    expect(await height()).toBeGreaterThan(before)
    // what was written stays in sight
    await box(page).fill('Two\nlines')
    await leave(page)
    await page.waitForTimeout(400)
    await expect(around).toHaveAttribute('data-box', 'full')
    await box(page).fill('')
    await leave(page)
    await expect(around).toHaveAttribute('data-box', 'slim')
    // below it, all of it is there
    for (const name of ['context-meter', 'model-menu']) await expect(page.getByTestId(name)).toBeInViewport({ ratio: 1 })
  })

  test('a question stands above the message box, and in the conversation once it is answered', async ({ page }) => {
    await start(page)
    await send(page, 'How full is the root disk?')
    const dock = page.getByTestId('ask-dock')
    await expect(dock.getByTestId('permission-card')).toBeInViewport({ ratio: 1 })
    await expect(page.getByTestId('permission-card')).toHaveCount(1)
    expect(await small(page)).toEqual([])
    const [ask, approve, deny] = await Promise.all([dock.boundingBox(), dock.getByRole('button', { name: 'Approve' }).boundingBox(), dock.getByRole('button', { name: 'Deny' }).boundingBox()])
    expect(approve!.width).toBeGreaterThan(330)
    expect(deny!.y).toBeGreaterThan(approve!.y + 40)
    expect(ask!.y + ask!.height).toBeLessThanOrEqual((await page.locator('[data-box]').boundingBox())!.y + 1)
    await dock.getByRole('button', { name: 'Approve' }).tap()
    await expect(page.getByTestId('chat-scroll').getByTestId('permission-card')).toContainText('Approved')
    await expect(dock).toBeEmpty()
  })

  test('the menu has what the other rows have on a larger screen', async ({ page }) => {
    await start(page)
    await send(page, 'How full is the root disk?')
    await page.getByRole('button', { name: 'Approve' }).tap()
    await expect(page.getByTestId('turn-end')).toBeVisible()
    await expect(page.getByTestId('phone-line')).not.toContainText('$0.00')
    await more(page, 'Rename')
    await page.getByRole('textbox', { name: 'New name' }).fill('Disk check')
    await page.getByRole('button', { name: 'Rename' }).tap()
    await expect(header(page).getByRole('heading')).toHaveText('Disk check')
    await more(page, /Session details/)
    const details = page.getByRole('dialog', { name: 'Session details' })
    await expect.poll(() => details.boundingBox()).toMatchObject({ x: 0, width: 390 })
    await details.getByRole('button', { name: 'Close' }).tap()
    await more(page, /Login/)
    await expect(page.getByRole('option').first()).toBeVisible()
    await page.keyboard.press('Escape')
    await more(page, 'To tmux')
    await expect(page.getByRole('dialog', { name: 'Go on in tmux?' })).toBeVisible()
    await page.getByRole('button', { name: 'Cancel' }).tap()
    await more(page, 'New session')
    await expect(page.getByTestId('start')).toBeVisible()
  })

  test('what a button opens comes from the bottom edge, and a tap beside it only closes it', async ({ page }) => {
    await page.goto('/claude')
    await page.getByTestId('terminal-item').filter({ hasText: 'docs' }).tap()
    const mode = page.getByRole('combobox', { name: 'Permission mode' })
    const sheet = page.locator('.phone-sheet')
    for (const open of [page.getByTestId('model-menu'), page.getByTestId('context-meter'), mode, page.getByRole('button', { name: 'More', exact: true })]) {
      await open.tap()
      await expect.poll(async () => {
        const at = await sheet.boundingBox()
        return at && [at.x, at.width, Math.round(at.y + at.height)]
      }).toEqual([0, 390, 844])
      // the page behind it is covered, all of it
      expect(await page.evaluate(() => document.elementFromPoint(24, 26)?.hasAttribute('data-radix-popper-content-wrapper'))).toBe(true)
      // where the button that leads back to the list is
      await page.touchscreen.tap(24, 26)
      await expect(sheet).toHaveCount(0)
      await expect(header(page).getByRole('heading')).toHaveText('docs')
    }
  })

  test('a finger that rests on a session gets a menu it can hit', async ({ page, context }) => {
    await page.goto('/claude')
    const at = (await page.getByTestId('terminal-item').filter({ hasText: 'docs' }).boundingBox())!
    const cdp = await context.newCDPSession(page)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 150, y: at.y + 20 }] })
    const pin = page.getByRole('menuitem', { name: 'Pin' })
    await expect(pin).toBeVisible()
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await expect(pin).toBeVisible()
    await expect.poll(async () => (await pin.boundingBox())!.height).toBeGreaterThanOrEqual(43)
    await expect(header(page).getByRole('heading')).toHaveText('SparkCode')
  })

  test('sorts the list from beside the search', async ({ page }) => {
    await page.goto('/sparkcode')
    const sort = page.getByRole('button', { name: 'By project' })
    const [search, button] = await Promise.all([page.getByRole('searchbox').boundingBox(), sort.boundingBox()])
    expect(button!.y).toBe(search!.y)
    await sort.tap()
    await page.getByRole('menuitemradio', { name: 'By time' }).tap()
    await expect(page.getByRole('button', { name: 'By time' })).toBeVisible()
    await page.getByRole('group', { name: 'Agents in the list' }).getByRole('button', { name: 'Codex' }).tap()
    await expect(page.getByTestId('terminal-item').filter({ hasText: 'docs' })).toHaveCount(0)
    await page.getByRole('button', { name: 'By time' }).tap()
    await page.getByRole('menuitem', { name: 'Show all agents' }).tap()
    await expect(page.getByTestId('terminal-item').filter({ hasText: 'docs' })).toBeVisible()
  })

  test('stays in what an iPhone shows above its keyboard', async ({ page }) => {
    // there, the keyboard covers the page and moves it up instead of making the window smaller
    await page.addInitScript(() => {
      const seen = window.visualViewport!
      let height: number | null = null
      let top = 0
      Object.defineProperty(seen, 'height', { get: () => height ?? innerHeight })
      Object.defineProperty(seen, 'offsetTop', { get: () => top })
      Object.assign(window, {
        keyboard: (h: number | null, t: number) => {
          height = h
          top = t
          seen.dispatchEvent(new Event('resize'))
        },
      })
    })
    const keyboard = (h: number | null, t: number) => page.evaluate(([a, b]) => (window as unknown as { keyboard: (h: number | null, t: number) => void }).keyboard(a, b!), [h, t] as const)
    await start(page)
    await box(page).tap()
    await keyboard(500, 180)
    const row = async () => (await header(page).boundingBox())!.y
    const bottom = async () => {
      const at = (await page.getByTestId('session-bar').boundingBox())!
      return at.y + at.height
    }
    await expect.poll(row).toBe(180)
    expect(await bottom()).toBeLessThanOrEqual(680)
    expect(await bottom()).toBeGreaterThan(660)
    await keyboard(null, 0)
    await expect.poll(row).toBe(0)
    expect(await bottom()).toBeGreaterThan(820)
  })
})
