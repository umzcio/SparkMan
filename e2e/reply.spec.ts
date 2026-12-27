import type { Locator, Page } from '@playwright/test'
import { expect, test } from './fixtures.ts'

async function ask(page: Page, text: string, agent = 'claude') {
  const { id } = (await (await page.request.post(`/api/${agent}/sessions`, { data: {} })).json()) as { id: string }
  await page.request.post(`/api/${agent}/sessions/${id}/messages`, { data: { text } })
  await page.goto(`/${agent}?session=${id}`)
  await expect(page.getByTestId('turn-end')).toHaveCount(1)
}

/** Draws the mouse over a text, from its start to its end. */
async function select(page: Page, from: Locator, to = from) {
  const [a, b] = [(await from.boundingBox())!, (await to.boundingBox())!]
  await page.mouse.move(a.x + 1, a.y + 4)
  await page.mouse.down()
  await page.mouse.move(b.x + b.width - 1, b.y + b.height - 4, { steps: 5 })
  await page.mouse.up()
}

const reply = (page: Page) => page.getByRole('button', { name: 'Reply', exact: true })

test('selected text goes into the next message as a quote', async ({ page }) => {
  await ask(page, 'Which disks are almost full?')
  const answer = page.getByTestId('assistant-message')
  const box = page.getByRole('textbox', { name: 'Message Claude' })
  await expect(reply(page)).toHaveCount(0)

  // a passage over several lines of a list, below what is there already
  await box.fill('About this:')
  const items = answer.getByRole('row')
  await select(page, items.nth(1), items.nth(2))
  await reply(page).click()
  await expect(box).toHaveValue(/^About this:\n\n(> .*\n)+\n$/)
  await expect(box).toHaveValue(/> spark-2 \| 86% \| 0\.5 TB/)
  await expect(box).toBeFocused()
  await expect(reply(page)).toHaveCount(0)
  expect(await page.evaluate(() => document.getSelection()?.toString())).toBe('')

  // three clicks take a paragraph, and nothing of the next one
  await page.keyboard.type('Why?')
  await answer.getByText('Two Sparks are').click({ clickCount: 3 })
  await reply(page).click()
  await page.keyboard.type('And since when?')
  await expect(box).toHaveValue(/\n\nWhy\?\n\n> Two Sparks are almost full:\n\nAnd since when\?$/)

  // in the chat it looks like a quote
  await page.keyboard.press('Enter')
  const mine = page.getByTestId('user-message').last()
  await expect(mine.getByRole('blockquote')).toHaveCount(2)
  await expect(mine.getByRole('blockquote').last()).toHaveText('Two Sparks are almost full:')
  await expect(mine).toContainText('And since when?')
  await expect(mine).not.toContainText('>')
})

test('the button goes with the selection, and only comes in the chat', async ({ page }) => {
  await ask(page, 'Which disks are almost full?')
  const line = page.getByTestId('assistant-message').getByText('Two Sparks are')
  await select(page, line)
  await expect(reply(page)).toBeInViewport({ ratio: 1 })
  // next to the text, not on it
  const [button, text] = [(await reply(page).boundingBox())!, (await line.boundingBox())!]
  expect(button.y).toBeGreaterThanOrEqual(text.y + text.height - 4)
  expect(button.y).toBeLessThan(text.y + text.height + 30)
  await page.getByTestId('turn-end').click()
  await expect(reply(page)).toHaveCount(0)

  // from the end to the start: above it
  const row = page.getByTestId('assistant-message').getByText('Give this to whoever')
  const at = (await row.boundingBox())!
  await page.mouse.move(at.x + 200, at.y + 10)
  await page.mouse.down()
  await page.mouse.move(at.x + 1, at.y + 10, { steps: 5 })
  await page.mouse.up()
  await expect.poll(async () => (await reply(page).boundingBox())!.y).toBeLessThan(at.y)

  // the list of sessions isn't part of the conversation
  await page.getByTestId('sessions').getByRole('heading').last().click({ clickCount: 3 })
  expect(await page.evaluate(() => document.getSelection()?.toString())).toBeTruthy()
  await page.waitForTimeout(400)
  await expect(reply(page)).toHaveCount(0)
})

test('after three clicks the button is below the paragraph, not on it', async ({ page }) => {
  await page.setViewportSize({ width: 820, height: 900 })
  await ask(page, 'write the report')
  const text = page.getByTestId('assistant-message').last().getByText('The report is done')
  const at = (await text.boundingBox())!
  expect(at.height).toBeGreaterThan(40)
  await text.click({ clickCount: 3, position: { x: 30, y: 8 } })
  await expect(reply(page)).toBeInViewport({ ratio: 1 })
  expect((await reply(page).boundingBox())!.y).toBeGreaterThanOrEqual(at.y + at.height - 4)
})

test('the entries of a list keep what stands before them', async ({ page }) => {
  await ask(page, 'write the report')
  const box = page.getByRole('textbox', { name: 'Message Claude' })
  const entries = page.getByTestId('assistant-message').last().getByRole('listitem')
  await select(page, entries.first(), entries.last())
  await reply(page).click()
  await expect(box).toHaveValue(/^> - The numbers come from measure\.py:7, and the chart shows them\.\n> - Everything .*\n> - The raw data .*\n\n$/)

  const { id } = (await (await page.request.post('/api/claude/sessions', { data: { mode: 'plan' } })).json()) as { id: string }
  await page.request.post(`/api/claude/sessions/${id}/messages`, { data: { text: 'plan the disk check' } })
  await page.goto(`/claude?session=${id}`)
  const steps = page.getByTestId('plan-card').getByRole('listitem')
  await select(page, steps.nth(1))
  await reply(page).click()
  await expect(box).toHaveValue('> 2. Report anything over 80%\n\n')
})

test('sessions in tmux take quotes, and there is no button where nothing can be written', async ({ page }) => {
  await page.goto('/claude')
  await page.getByTestId('terminal-item').filter({ hasText: 'docs' }).click()
  const panel = page.getByTestId('terminal-panel')
  await panel.getByTestId('assistant-message').getByText('The guide is down').click({ clickCount: 3 })
  await reply(page).click()
  // it isn't sent: other tests write into the same session
  await expect(page.getByRole('textbox', { name: 'Message Claude' })).toHaveValue(/^> The guide is down from 14 steps to 9\..*\n\n$/)

  await page.getByRole('searchbox', { name: 'Find a session' }).fill('backup')
  await page.getByTestId('past-item').filter({ hasText: 'Clean up the backup script' }).click()
  await page.getByTestId('past-panel').getByTestId('assistant-message').getByText('It went from').click({ clickCount: 3 })
  expect(await page.evaluate(() => document.getSelection()?.toString())).toContain('It went from 210 lines')
  await page.waitForTimeout(400)
  await expect(reply(page)).toHaveCount(0)
})

test('Codex takes quotes, too', async ({ page }) => {
  await ask(page, 'hello', 'codex')
  await page.getByTestId('assistant-message').last().locator('p').first().click({ clickCount: 3 })
  await reply(page).click()
  await expect(page.getByRole('textbox', { name: 'Message Codex' })).toHaveValue(/^> .+\n\n$/)
})
