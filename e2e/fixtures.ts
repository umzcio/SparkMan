import { test as base, expect, type Page } from '@playwright/test'

export const test = base.extend<{ consoleErrors: string[] }>({
  consoleErrors: [
    async ({ page }, use) => {
      const errors: string[] = []
      page.on('console', (m) => {
        if (m.type() === 'error') errors.push(m.text())
      })
      page.on('pageerror', (e) => errors.push(e.message))
      await use(errors)
      expect(errors, 'console errors').toEqual([])
    },
    { auto: true },
  ],
})

/** A Claude session in a tmux session of its own: the ones that are there anyway are other tests' business, too. */
export async function inTmux(page: Page, name: string): Promise<string> {
  const { id } = (await (await page.request.post('/api/claude/terminals', { data: { cwd: '/srv/docs', name } })).json()) as { id: string }
  await expect.poll(async () => ((await (await page.request.get(`/api/claude/terminals/${id}/screen`)).json()) as { ready?: boolean }).ready).toBe(true)
  return id
}

export { expect }
