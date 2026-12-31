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

test('in the Mac app a downloaded file can be opened, or shown in Finder', async ({ page }) => {
  await page.addInitScript(() => {
    const asked: unknown[] = []
    const download = {
      postMessage: (to: { act: string }) => {
        asked.push(to)
        return to.act === 'open' ? Promise.resolve() : Promise.reject(new Error('report.md isn’t in the Downloads folder anymore.'))
      },
    }
    Object.assign(window, { sparkmanApp: { notices: true }, webkit: { messageHandlers: { download } }, asked })
  })
  const { answer, viewer } = await report(page)
  const tell = (file: object) => page.evaluate((f) => (window as unknown as { sparkman: { downloaded: (f: object) => void } }).sparkman.downloaded(f), file)
  const asked = () => page.evaluate(() => (window as unknown as { asked: unknown[] }).asked)
  await answer.getByRole('link', { name: 'report.md' }).click()
  const [file] = await Promise.all([page.waitForEvent('download'), viewer.getByRole('link', { name: 'Download' }).click()])
  const message = page.locator('[data-sonner-toast]').filter({ hasText: 'Downloaded report' })
  await expect(message).toBeVisible()
  await expect(message.getByRole('button')).toHaveCount(0)
  await tell({ id: 'a', name: 'report 2.md', from: file.url(), opens: true })
  // the same message, with what the file is called now
  await expect(message).toHaveCount(1)
  await expect(message).toContainText('Downloaded report 2.md')
  await expect(message.getByRole('button')).toHaveText(['Show in Finder', 'Open'])
  await message.getByRole('button', { name: 'Open' }).click()
  await expect(message).toHaveCount(0)
  expect(await asked()).toEqual([{ id: 'a', act: 'open' }])
  // the file that is open stays open
  await expect(viewer).toBeVisible()

  // what would run is only shown; and the app says when it can't
  await tell({ id: 'b', name: 'setup.sh', from: 'https://example.com/setup.sh', opens: false })
  const other = page.locator('[data-sonner-toast]').filter({ hasText: 'Downloaded setup.sh' })
  await expect(other.getByRole('button')).toHaveText(['Show in Finder'])
  await other.getByRole('button').click()
  await expect(page.getByText('report.md isn’t in the Downloads folder anymore.')).toBeVisible()
  expect(await asked()).toEqual([{ id: 'a', act: 'open' }, { id: 'b', act: 'show' }])
})

test('a button in the viewer shows that it is pointed at, and that it is pressed', async ({ page }) => {
  const { answer, viewer } = await report(page)
  await answer.getByRole('link', { name: 'report.md' }).click()
  for (const button of [viewer.getByRole('button', { name: 'Copy path' }), viewer.getByRole('link', { name: 'Download' }), viewer.getByRole('button', { name: 'Close' })]) {
    const color = () => button.evaluate((e) => getComputedStyle(e).backgroundColor)
    await expect(button).toHaveCSS('cursor', 'pointer')
    await viewer.getByRole('heading').first().hover()
    await expect.poll(color).toBe('rgba(0, 0, 0, 0)')
    await button.hover()
    await expect.poll(color).toBe('rgba(237, 238, 236, 0.09)')
  }
  await page.mouse.down()
  await expect.poll(() => viewer.getByRole('button', { name: 'Close' }).evaluate((e) => getComputedStyle(e).backgroundColor)).toBe('rgba(237, 238, 236, 0.16)')
})
