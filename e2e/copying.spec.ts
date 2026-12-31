import type { Page } from '@playwright/test'
import { expect, test } from './fixtures.ts'

/** What was copied: as text, and for programs that show more than that. */
const copied = (page: Page) =>
  page.evaluate(async () => {
    const read = async () => {
      const [item] = await navigator.clipboard.read()
      const as = async (type: string) => (item.types.includes(type) ? (await item.getType(type)).text() : undefined)
      return { text: await as('text/plain'), html: await as('text/html') }
    }
    // the next copy can come in between
    return read().catch(read)
  })

async function ask(page: Page, text: string) {
  const { id } = (await (await page.request.post('/api/claude/sessions', { data: {} })).json()) as { id: string }
  await page.request.post(`/api/claude/sessions/${id}/messages`, { data: { text } })
  await page.goto(`/claude?session=${id}`)
  await expect(page.getByTestId('turn-end')).toHaveCount(1)
}

test('messages, tables and boxes can be copied', async ({ page }) => {
  await ask(page, 'Which disks are almost full?')
  const answer = page.getByTestId('assistant-message')

  // a table is one in Excel, and Markdown in plain text
  await answer.getByRole('table').hover()
  await answer.getByRole('button', { name: 'Copy table' }).click()
  await expect(answer.getByRole('button', { name: 'Copied' })).toBeVisible()
  const table = await copied(page)
  expect(table.text).toBe('| Spark | Disk | Free |\n|---|---|---:|\n| `spark-1` | **89%** | 0.4 TB |\n| spark-2 | 86% | 0.5 TB |')
  expect(table.html).toMatch(/<table border="1"[^>]*>.*<td><code[^>]*>spark-1<\/code><\/td>\s*<td><strong>89%<\/strong><\/td>/s)
  expect(table.html).not.toMatch(/class=|button/)

  // the button covers nothing that is written there
  const [button, last] = await Promise.all([answer.getByRole('button', { name: /^Cop/ }).first().boundingBox(), answer.getByRole('columnheader').last().evaluate((th) => {
    const r = document.createRange()
    r.selectNodeContents(th)
    return r.getBoundingClientRect().right
  })])
  expect(button!.x).toBeGreaterThanOrEqual(last)

  // a box: just what is in it
  const boxes = answer.locator('pre')
  await boxes.nth(0).hover()
  await answer.getByRole('button', { name: 'Copy', exact: true }).nth(0).click()
  await expect.poll(async () => (await copied(page)).text).toMatch(/^Free some space on spark-1 and spark-2\.\n\n1\. List .* going on\.\n2\. Ask before you delete anything\.$/)

  // text goes on below, code and columns keep their lines
  const runsOut = (n: number) => boxes.nth(n).evaluate((e) => [e.scrollWidth > e.clientWidth, getComputedStyle(e).whiteSpace])
  expect(await runsOut(0)).toEqual([false, 'pre-wrap'])
  expect(await runsOut(1)).toEqual([expect.any(Boolean), 'pre'])
  expect(await runsOut(2)).toEqual([false, 'pre'])
  // and the first line starts where the others do
  const starts = await boxes.nth(2).evaluate((e) => {
    const walk = document.createTreeWalker(e, NodeFilter.SHOW_TEXT).nextNode()!
    const at = (from: number) => {
      const r = document.createRange()
      r.setStart(walk, from)
      r.setEnd(walk, from + 1)
      return Math.round(r.getBoundingClientRect().left)
    }
    return [at(0), at(walk.textContent!.indexOf('1.1T'))]
  })
  expect(starts[0]).toBe(starts[1])

  // the whole answer, and what was asked
  await answer.hover()
  await answer.getByRole('button', { name: 'Copy message' }).click()
  await expect.poll(async () => (await copied(page)).text).toMatch(/^Two Sparks are \*\*almost full\*\*:\n\n\| Spark .*checkpoints\n```$/s)
  expect((await copied(page)).html).toMatch(/^<p style="margin: ?0[^"]*">Two Sparks are <strong>almost full<\/strong>:<\/p><p[^>]*><br><\/p><table/)
  await page.getByTestId('user-message').hover()
  await page.getByRole('button', { name: 'Copy message' }).first().click()
  await expect.poll(() => copied(page)).toEqual({ text: 'Which disks are almost full?', html: undefined })
})

test('what a command was and said can be copied, without the rest', async ({ page }) => {
  await ask(page, 'What is the hottest node?')
  await page.getByTestId('steps-line').first().click()
  const step = page.getByTestId('step').first()
  await step.getByRole('button').first().click()
  await step.getByText('4 Sparks, 4 online.').hover()
  await step.getByRole('button', { name: 'Copy output' }).click()
  await expect.poll(async () => (await copied(page)).text).toMatch(/^4 Sparks, 4 online\.\nspark-1: online/)
})

test('the buttons stay out of sight until somebody points there', async ({ page }) => {
  await ask(page, 'Which disks are almost full?')
  await page.getByRole('heading', { name: 'SparkCode' }).first().hover()
  const seen = () => page.getByTestId('transcript').getByRole('button', { name: /^Copy/ }).evaluateAll((all) => all.map((b) => getComputedStyle(b).opacity))
  await expect.poll(async () => new Set(await seen())).toEqual(new Set(['0']))
  await page.getByTestId('assistant-message').getByRole('table').hover()
  await expect.poll(async () => (await seen()).filter((o) => o === '1').length).toBe(2)
})

test('what is selected is copied without the colors of the page, and with room between the paragraphs', async ({ page }) => {
  await ask(page, 'Which disks are almost full?')
  const answer = page.getByTestId('assistant-message')
  await answer.locator('[data-said]').evaluate((e) => document.getSelection()!.selectAllChildren(e))
  await page.keyboard.press('ControlOrMeta+c')
  await expect.poll(async () => (await copied(page)).html).toMatch(/<strong>almost full<\/strong>:<\/p><p[^>]*><br><\/p><table/)
  const { html, text } = await copied(page)
  expect(html).not.toMatch(/color|background|font-size|class=|<button/)
  expect(text).toContain('Two Sparks are almost full:')

  // in a box there is only text
  await answer.locator('pre').first().evaluate((e) => document.getSelection()!.selectAllChildren(e))
  await page.keyboard.press('ControlOrMeta+c')
  await expect.poll(() => copied(page)).toEqual({ text: expect.stringMatching(/^Free some space on spark-1/), html: undefined })
})
