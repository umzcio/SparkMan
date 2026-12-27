import type { BrowserContext, Page } from '@playwright/test'
import { expect, test } from './fixtures.ts'

/** A browser that says yes when it is asked, and only remembers what it would show. */
async function pretend(context: BrowserContext) {
  await context.addInitScript(() => {
    const shown: Array<{ title: string; body?: string; tag?: string; it: Notification; closed: boolean }> = []
    class Pretend {
      static get permission() {
        return localStorage.getItem('test.permission') ?? 'default'
      }
      static async requestPermission() {
        localStorage.setItem('test.permission', 'granted')
        return 'granted'
      }
      onclose: (() => void) | null = null
      constructor(title: string, o: NotificationOptions = {}) {
        shown.push({ title, body: o.body, tag: o.tag, it: this as unknown as Notification, closed: false })
      }
      close() {
        const s = shown.find((x) => x.it === (this as unknown as Notification))
        if (s) s.closed = true
        this.onclose?.()
      }
    }
    Object.assign(window, { Notification: Pretend, shown })
  })
}

type Shown = { title: string; body?: string; closed: boolean }
/** What this tab has shown for one conversation: the other tests have theirs. */
const shownFor = (page: Page, session: string) =>
  page.evaluate((tag) => (window as unknown as { shown: Array<Shown & { tag?: string }> }).shown.filter((s) => s.tag === tag).map(({ title, body, closed }) => ({ title, body, closed })), `session:${session}`)

async function newSession(page: Page): Promise<string> {
  // it asks before it runs something, unless it is only looking things up
  const res = await page.request.post('/api/claude/sessions', { data: {} })
  return ((await res.json()) as { id: string }).id
}
const say = (page: Page, session: string, text: string) => page.request.post(`/api/claude/sessions/${session}/messages`, { data: { text } })

test('an answer calls somebody who isn’t looking, a click leads to it, and a silent conversation stays silent', async ({ page, context }) => {
  await pretend(context)
  await page.goto('/settings?section=notifications')
  await page.getByRole('switch', { name: 'Notifications in this browser' }).click()
  await expect(page.getByRole('switch', { name: 'Notifications in this browser' })).toBeChecked()
  await page.getByRole('button', { name: 'Send a test' }).click()
  await expect.poll(() => page.evaluate(() => (window as unknown as { shown: Shown[] }).shown.map((s) => s.body))).toContain('Notifications arrive here.')

  const id = await newSession(page)
  await say(page, id, 'What is the capital of Montana?')
  await expect.poll(() => shownFor(page, id)).toEqual([{ title: 'What is the capital of Montana? needs you', body: expect.stringMatching(/^Wants your OK: /) as unknown as string, closed: false }])

  // a click leads to it, without loading the page anew
  await page.evaluate((tag) => (window as unknown as { shown: Array<{ tag?: string; it: Notification }> }).shown.find((s) => s.tag === tag)?.it.onclick?.(new Event('click')), `session:${id}`)
  await expect(page).toHaveURL(new RegExp(`/sparkcode\\?session=${id}`))
  await expect(page.getByTestId('user-message')).toContainText('capital of Montana')
  expect((await shownFor(page, id))[0].closed).toBe(true)
  await page.getByTestId('permission-card').getByRole('button', { name: 'Approve' }).click()
  await expect(page.getByTestId('turn-end')).toHaveCount(1)
  // somebody is looking at this one
  expect(await shownFor(page, id)).toHaveLength(1)
  await page.goto('/nodes')
  await say(page, id, 'hottest?')
  await expect.poll(() => shownFor(page, id)).toEqual([{ title: 'What is the capital of Montana? answered', body: expect.stringMatching(/\w/) as unknown as string, closed: false }])

  // another tab shows the conversation: whoever has the notifications stays quiet
  const other = await context.newPage()
  await other.goto(`/claude?session=${id}`)
  await expect(other.getByTestId('turn-end')).toHaveCount(2)
  await page.goto('/nodes')
  await say(page, id, 'hottest now?')
  await expect(other.getByTestId('turn-end')).toHaveCount(3)
  await page.waitForTimeout(500)
  expect(await shownFor(page, id)).toEqual([])
  expect(await shownFor(other, id)).toEqual([])

  // and with the bell, also when nobody looks
  await other.getByRole('button', { name: 'Mute this conversation' }).click()
  await expect(other.getByRole('button', { name: 'Unmute this conversation' })).toBeVisible()
  await other.goto('/settings?section=notifications')
  await expect(other.getByText('What is the capital of Montana?')).toBeVisible()
  await say(page, id, 'hottest by now?')
  await expect.poll(async () => ((await (await page.request.get(`/api/claude/sessions/${id}`)).json()) as { events: Array<{ event: { kind: string } }> }).events.filter((e) => e.event.kind === 'turn_end').length).toBe(4)
  await page.waitForTimeout(500)
  expect([...(await shownFor(page, id)), ...(await shownFor(other, id))]).toEqual([])
  await other.getByRole('button', { name: 'Unmute' }).click()
  await expect(other.getByText('Silent conversations')).toHaveCount(0)
})

test('what rings is the same on every device, and a phone says why it can’t', async ({ page, browser }) => {
  await page.goto('/settings?section=notifications')
  const warnings = page.getByRole('switch', { name: 'Warnings' })
  await expect(warnings).not.toBeChecked()
  await warnings.click()
  await expect(warnings).toBeChecked()
  const phone = await browser.newContext({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } })
  const other = await phone.newPage()
  await other.goto('/settings?section=notifications')
  await expect(other.getByRole('switch', { name: 'Warnings' })).toBeChecked()
  await expect(other.getByRole('switch', { name: 'Notifications in this browser' })).toBeDisabled()
  await expect(other.getByText('phones and tablets stop a page')).toBeVisible()
  await phone.close()
  await warnings.click()
  await expect(warnings).not.toBeChecked()
})

test('the Mac app shows them itself, and can go to a page', async ({ page }) => {
  await page.addInitScript(() => Object.assign(window, { sparkmanApp: { notices: true } }))
  await page.goto('/settings?section=notifications')
  await expect(page.getByText('Notifications in this app')).toBeVisible()
  await expect(page.getByRole('switch', { name: 'Notifications in this browser' })).toHaveCount(0)
  await page.evaluate(() => (window as unknown as { sparkman: { open: (path: string) => void } }).sparkman.open('/alerts'))
  await expect(page).toHaveURL(/\/alerts/)
  // the details of an incident have an address, which is where a notification leads
  await page.getByTestId('incident-row').first().click()
  await expect(page).toHaveURL(/\/alerts\?incident=/)
  await page.keyboard.press('Escape')
  await expect(page).toHaveURL(/\/alerts$/)
})

test('of two conversations side by side, neither calls somebody who looks at them', async ({ page, context }) => {
  await pretend(context)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/settings?section=notifications')
  await page.getByRole('switch', { name: 'Notifications in this browser' }).click()
  await expect(page.getByRole('switch', { name: 'Notifications in this browser' })).toBeChecked()
  const [a, b] = [await newSession(page), await newSession(page)]
  await page.goto(`/claude?session=${a}&beside=${b}`)
  await expect(page.getByTestId('pane')).toHaveCount(2)
  await say(page, b, 'which disks are almost full?')
  await expect(page.locator('[data-testid=pane][data-place="1"]').getByTestId('turn-end')).toHaveCount(1)
  await page.waitForTimeout(500)
  expect(await shownFor(page, b)).toEqual([])
  // a narrow window shows only the other one
  await page.setViewportSize({ width: 1100, height: 900 })
  await expect(page.locator('[data-testid=pane][data-place="1"]')).toBeHidden()
  await say(page, b, 'and now, almost full?')
  await expect.poll(() => shownFor(page, b)).toHaveLength(1)
})
