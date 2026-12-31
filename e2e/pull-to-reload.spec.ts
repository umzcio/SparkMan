import type { Page } from '@playwright/test'
import { expect, test } from './fixtures.ts'

test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })

/** A finger that goes from one place to another; `hold`: it stays there. */
async function drag(page: Page, from: [number, number], to: [number, number], hold = false) {
  const cdp = await page.context().newCDPSession(page)
  const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', at?: [number, number]) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: at ? [{ x: at[0], y: at[1] }] : [] })
  await send('touchStart', from)
  for (let i = 1; i <= 8; i++) await send('touchMove', [from[0] + ((to[0] - from[0]) * i) / 8, from[1] + ((to[1] - from[1]) * i) / 8])
  if (!hold) await send('touchEnd')
  return () => send('touchEnd')
}
const old = (page: Page) => page.evaluate(() => (window as unknown as { old?: boolean }).old === true)
const mark = (page: Page) => page.evaluate(() => Object.assign(window, { old: true }))

test.describe('on the Home Screen', () => {
  test.beforeEach(({ page }) => page.addInitScript(() => Object.defineProperty(navigator, 'standalone', { value: true })))

  test('dragging down from the top loads the page anew', async ({ page }) => {
    await page.goto('/sparkcode')
    await expect(page.getByPlaceholder(/Find a session/)).toBeVisible()
    await mark(page)
    // not far enough, to the side, and up
    await drag(page, [200, 200], [200, 290])
    await drag(page, [100, 200], [330, 300])
    await drag(page, [200, 500], [200, 200])
    await page.waitForTimeout(300)
    expect(await old(page)).toBe(true)
    await expect(page.getByTestId('pull-to-reload')).toHaveCSS('opacity', '0')
    await page.evaluate(() => window.scrollTo(0, 0))

    // on the search field, which nobody writes in
    const { x, y } = (await page.getByPlaceholder(/Find a session/).boundingBox())!
    const release = await drag(page, [x + 80, y + 10], [x + 80, y + 230], true)
    await expect(page.getByTestId('pull-to-reload')).toHaveAttribute('data-far')
    await expect(page.getByTestId('pull-to-reload')).toBeInViewport({ ratio: 1 })
    await release()
    await expect.poll(() => old(page).catch(() => true)).toBe(false)
    await expect(page).toHaveURL(/\/sparkcode/)
  })

  test('not from the middle of a page, and not when the host is away', async ({ page, consoleErrors }) => {
    await page.goto('/settings?section=sparks')
    await expect(page.getByTestId('settings-hosts')).toBeVisible()
    await mark(page)
    await page.evaluate(() => window.scrollTo(0, 300))
    await drag(page, [200, 200], [200, 420])
    await page.waitForTimeout(300)
    expect(await old(page)).toBe(true)

    await page.evaluate(() => window.scrollTo(0, 0))
    await page.route((url) => url.pathname === '/', (r) => r.abort())
    await drag(page, [200, 200], [200, 420])
    await expect(page.getByText('SparkMan can’t be reached right now')).toBeVisible()
    await expect(page.getByTestId('pull-to-reload')).toHaveCSS('opacity', '0')
    expect(await old(page)).toBe(true)
    consoleErrors.splice(0)
  })
})

test('in a browser that is left to the browser', async ({ page }) => {
  await page.goto('/settings')
  await mark(page)
  await drag(page, [200, 200], [200, 420])
  await page.waitForTimeout(300)
  expect(await old(page)).toBe(true)
})
