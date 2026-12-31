import { readFileSync } from 'node:fs'
import type { Page } from '@playwright/test'
import { expect, test } from './fixtures.ts'

async function report(page: Page) {
  const { id } = (await (await page.request.post('/api/claude/sessions', { data: {} })).json()) as { id: string }
  await page.request.post(`/api/claude/sessions/${id}/messages`, { data: { text: 'Write the report', files: [{ name: 'notes.txt', data: 'V2hhdCBJIHNhdw==' }] } })
  await page.goto(`/claude?session=${id}`)
  await expect(page.getByTestId('turn-end')).toHaveCount(1)
  return { answer: page.getByTestId('assistant-message'), viewer: page.getByTestId('file-viewer'), body: page.getByTestId('file-body') }
}

test('files an answer names open on top of the page', async ({ page }) => {
  const { answer, viewer, body } = await report(page)
  const copied = () => page.evaluate(() => navigator.clipboard.readText())

  // what is a file is a link, and nothing else
  await expect(answer.getByRole('link')).toHaveText(['report.md', 'report.html', 'report.pdf', 'measure.py:7', 'the chart', /\/report\/run\.log$/, 'runs.bin'])

  await answer.getByRole('link', { name: 'report.md' }).click()
  await expect(viewer.getByRole('heading', { name: 'report.md' })).toBeVisible()
  await expect(body.getByRole('heading', { name: 'How it was measured' })).toBeVisible()
  await expect(body.getByRole('table')).toContainText('6.9 GB/s')
  await expect(body.getByText('title: Disk speed')).toBeVisible()
  // what the file links to didn't come up here: words
  await expect(body.getByRole('link')).toHaveCount(0)
  await viewer.getByRole('banner').getByRole('button', { name: 'Copy', exact: true }).click()
  await expect.poll(copied).toMatch(/^---\ntitle: Disk speed\n[\s\S]*- Measure again\.\n$/)
  await viewer.getByRole('button', { name: 'Copy path' }).click()
  await expect.poll(copied).toMatch(/^\/.*\/report\/report\.md$/)
  const [download] = await Promise.all([page.waitForEvent('download'), viewer.getByRole('link', { name: 'Download' }).click()])
  expect([download.suggestedFilename(), readFileSync(await download.path(), 'utf8')]).toEqual(['report.md', expect.stringContaining('# Disk speed')])
  await expect(viewer.getByRole('link', { name: 'Downloaded' })).toBeVisible()
  await expect(page.getByText('Downloaded report.md')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(viewer).toBeHidden()
  await expect(answer.getByRole('link', { name: 'report.md' })).toBeFocused()

  // the line it points at
  await answer.getByRole('link', { name: 'measure.py:7' }).click()
  await expect(body.getByTestId('file-text')).toContainText('def measure(file: Path')
  await expect(body.getByTestId('marked-line')).toBeInViewport()
  await page.keyboard.press('Escape')

  await answer.getByRole('link', { name: 'the chart' }).click()
  await expect.poll(() => body.getByRole('img', { name: 'chart.png' }).evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(96)
  await page.keyboard.press('Escape')

  await answer.getByRole('link', { name: /run\.log$/ }).click()
  await expect(viewer.getByText(/^The first .* of .*\. Download it to get all of it\.$/)).toBeVisible()
  await expect(viewer.getByRole('button', { name: 'Copy this part' })).toBeVisible()
  await page.keyboard.press('Escape')

  await answer.getByRole('link', { name: 'runs.bin' }).click()
  await expect(body.getByText('A browser can’t show this kind of file')).toBeVisible()
})

test('a page shows as it looks and can’t reach SparkMan', async ({ page, consoleErrors }) => {
  const { answer, body } = await report(page)
  await answer.getByRole('link', { name: 'report.html' }).click()
  const inside = body.frameLocator('iframe')
  await expect(inside.getByRole('heading', { name: 'Disk speed of two Sparks' })).toBeVisible()
  await expect(inside.getByText('The script ran.')).toBeVisible()
  await expect(inside.getByText('Reached: nothing')).toBeVisible()
  // the browser says what it kept the page from
  expect(consoleErrors.splice(0).every((e) => /Content Security Policy/.test(e))).toBe(true)
})

test('files open from a step and from a message', async ({ page }) => {
  const { viewer, body } = await report(page)
  await page.getByTestId('steps-line').click()
  const step = page.getByTestId('step').filter({ hasText: 'Read measure.py' })
  await step.getByRole('link', { name: 'measure.py' }).click()
  await expect(body.getByTestId('file-text')).toContainText('Reads a large file')
  await page.keyboard.press('Escape')
  await expect(viewer).toBeHidden()
  // the rest of the row still unfolds the step
  await expect(step.getByTestId('step-detail')).toHaveCount(0)
  await step.getByRole('button', { name: 'Read measure.py' }).click()
  await expect(step.getByTestId('step-detail')).toBeVisible()

  await page.getByTestId('user-message').getByRole('link', { name: 'notes.txt' }).click()
  await expect(body.getByTestId('file-text')).toHaveText('What I saw')
})

test('on a phone the file fills the screen', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const { answer, viewer, body } = await report(page)
  await answer.getByRole('link', { name: 'report.md' }).click()
  await expect(body.getByRole('table')).toBeVisible()
  // it grows into its place
  await expect.poll(async () => (await viewer.boundingBox())!.width).toBe(374)
  expect((await viewer.boundingBox())!.height).toBe(828)
  expect(await viewer.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true)
  await expect(viewer.getByRole('button', { name: 'Close' })).toBeInViewport()
})

test('a download says how far it is, and clicks on it meanwhile are the same one', async ({ page, consoleErrors }) => {
  await page.addInitScript(() => {
    const real = window.fetch
    // half of it at once, the rest when the test says so
    window.fetch = async (url, init) => {
      const r = await real(url, init)
      if (!r.ok || !String(url).includes('download=1')) return r
      const all = new Uint8Array(await r.arrayBuffer())
      const half = Math.floor(all.length / 2)
      const body = new ReadableStream({
        async start(to) {
          to.enqueue(all.slice(0, half))
          await new Promise((go) => ((window as unknown as { rest: unknown }).rest = go))
          to.enqueue(all.slice(half))
          to.close()
        },
      })
      return new Response(body, { status: r.status, headers: r.headers })
    }
  })
  const { answer, viewer } = await report(page)
  await answer.getByRole('link', { name: 'report.md' }).click()
  let files = 0
  page.on('download', () => files++)
  await viewer.getByRole('link', { name: 'Download', exact: true }).click()
  const going = viewer.getByRole('link', { name: 'Downloading…' })
  await expect(page.getByText(/^(49|50)% of /)).toBeVisible()
  for (let i = 0; i < 4; i++) await going.click({ force: true })
  await page.evaluate(() => (window as unknown as { rest: () => void }).rest())
  const done = viewer.getByRole('link', { name: 'Downloaded' })
  await done.click()
  await done.click()
  await expect(viewer.getByRole('link', { name: 'Download', exact: true })).toBeVisible({ timeout: 6_000 })
  expect(files).toBe(1)

  // one that doesn't work can be tried again at once
  await page.route('**/file/raw?**', (r) => r.fulfill({ status: 404, json: { error: 'This file is gone.' } }))
  await viewer.getByRole('link', { name: 'Download', exact: true }).click()
  await expect(page.getByText('Couldn’t download report.md')).toBeVisible()
  await expect(page.getByText('This file is gone.')).toBeVisible()
  await expect(viewer.getByRole('link', { name: 'Download', exact: true })).toBeVisible()
  expect(consoleErrors.splice(0)).toEqual([expect.stringContaining('404')])
})
