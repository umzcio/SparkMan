import type { Page } from '@playwright/test'
import { expect, test } from './fixtures.ts'

const NOW = /^\d{1,2}:\d\d (AM|PM)$/

async function session(page: Page, text: string) {
  const { id } = (await (await page.request.post('/api/claude/sessions', { data: {} })).json()) as { id: string }
  await page.request.post(`/api/claude/sessions/${id}/messages`, { data: { text } })
  return id
}

test('every message says when it was sent, also after a reload', async ({ page }) => {
  const id = await session(page, 'which disks are almost full?')
  await page.goto(`/claude?session=${id}`)
  await expect(page.getByTestId('turn-end')).toHaveCount(1)
  const times = page.getByTestId('transcript').locator('[data-testid=when]:visible')
  // mine, and the answer's
  await expect(times).toHaveCount(2)
  for (const t of await times.all()) await expect(t).toHaveText(NOW)
  await expect(times.first()).toHaveAttribute('title', new RegExp(`${new Date().getFullYear()} at \\d{1,2}:\\d\\d:\\d\\d [AP]M$`))
  const before = await times.evaluateAll((all) => all.map((t) => t.getAttribute('datetime')))
  await page.reload()
  await expect(times).toHaveCount(2)
  expect(await times.evaluateAll((all) => all.map((t) => t.getAttribute('datetime')))).toEqual(before)
  // it is no part of what gets copied, or quoted
  await expect(page.getByTestId('user-message')).toHaveText('which disks are almost full?')
  // all from today
  await expect(page.getByTestId('day')).toHaveCount(0)
})

test('a time never covers a message, nor the button that copies it', async ({ page }) => {
  const id = await session(page, 'which disks are almost full?')
  for (const width of [390, 700, 1440]) {
    await page.setViewportSize({ width, height: 900 })
    await page.goto(`/claude?session=${id}`)
    const answer = page.getByTestId('assistant-message').first()
    await answer.hover()
    const time = answer.getByTestId('when')
    if (width === 390) {
      // no room for it there: the end of the turn has it
      await expect(time).toBeHidden()
      await expect(page.getByTestId('turn-end').getByTestId('when')).toBeVisible()
      continue
    }
    const [said, at, copy, chat] = await Promise.all([answer.locator('[data-said]'), time, answer.getByRole('button', { name: 'Copy message' }), page.getByTestId('chat-scroll')].map(async (l) => (await l.boundingBox())!))
    expect(at.x + at.width).toBeLessThanOrEqual(chat.x + chat.width)
    if (width < 768) {
      // below what was said, one after the other
      expect(Math.min(at.y, copy.y)).toBeGreaterThanOrEqual(said.y + said.height)
      expect(at.x).toBeGreaterThanOrEqual(copy.x + copy.width)
    } else {
      expect(at.x).toBeGreaterThanOrEqual(said.x + said.width)
      expect(copy.y + copy.height).toBeLessThanOrEqual(at.y + 1)
    }
    expect(await page.getByTestId('chat-scroll').evaluate((e) => e.scrollWidth - e.clientWidth)).toBe(0)
  }
})

test('a conversation from another day says from which', async ({ page }) => {
  await page.goto('/claude')
  await page.getByRole('searchbox', { name: 'Find a session' }).fill('backup')
  await page.getByTestId('past-item').filter({ hasText: 'Clean up the backup script' }).click()
  await expect(page.getByTestId('user-message').first()).toBeVisible()
  await expect(page.getByTestId('day').first()).toHaveText(/^(Yesterday|\w+, \w+ \d+)$/)
})
