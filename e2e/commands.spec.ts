import type { Page } from '@playwright/test'
import { expect, test } from './fixtures.ts'

const DOCS = '7d1f0a52-3c1e-4b7a-9f55-0c2b6f1d0a03'

async function newSession(page: Page, agent: string, name: string) {
  await page.goto(`/${agent}`)
  await page.getByRole('button', { name: 'New session' }).first().click()
  await page.getByTestId('start').click()
  await expect(page).toHaveURL(/session=/)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  return page.getByRole('textbox', { name: `Message ${name}` })
}

test('a message with a ! runs in the shell: its link is there while it waits, and Claude goes on with what it printed', async ({ page }) => {
  const box = await newSession(page, 'claude', 'Claude')
  await box.fill('! aws sso login --use-device-code')
  await expect(page.getByTestId('shell-hint')).toHaveText('Runs in the shell. Claude sees what it prints.')
  await page.getByRole('button', { name: 'Run', exact: true }).click()
  const run = page.getByTestId('shell-run')
  await expect(run.getByRole('link', { name: 'https://sign-in.example.com/device?user_code=KQMN-TRVB' })).toBeVisible()
  await expect(run.getByTestId('shell-command')).toHaveText('aws sso login --use-device-code')
  await expect(run).toContainText('Claude gets this when it’s done.')
  await expect(page.getByTestId('user-message')).toHaveCount(0)
  // a page that is opened meanwhile shows it, too
  await page.reload()
  await expect(run.getByRole('link')).toBeVisible()
  const block = page.getByTestId('shell-block')
  await expect(block).toContainText('Signed in as ops@example.com.')
  await expect(run).toHaveCount(0)
  await expect(page.getByTestId('assistant-message').first()).toBeVisible()
  await expect(page.getByTestId('session-item').filter({ hasText: '! aws sso login' })).toBeVisible()
  // arrow up brings it back as it was written
  await box.press('ArrowUp')
  await expect(box).toHaveValue('! aws sso login --use-device-code')
})

test('a command can be stopped, and the agent isn’t told', async ({ page, consoleErrors }) => {
  const box = await newSession(page, 'claude', 'Claude')
  await box.fill('!tail -f /var/log/syslog')
  await box.press('Enter')
  const run = page.getByTestId('shell-run')
  await expect(run.getByTestId('shell-output')).toContainText('line 2 of the log')
  // one at a time: the second one stays in the box
  await box.fill('! df -h')
  await box.press('Enter')
  await expect(page.getByText('A command is still running in this session.')).toBeVisible()
  await expect(box).toHaveValue('! df -h')
  expect(consoleErrors.splice(0)).toEqual([expect.stringContaining('409')])
  await run.getByRole('button', { name: 'Stop' }).click()
  await expect(run).toContainText('Stopped. Claude hasn’t seen it.')
  await expect(page.getByTestId('assistant-message')).toHaveCount(0)
  await box.press('Enter')
  await expect(page.getByTestId('shell-block')).toContainText('/dev/nvme0n1p2')
  await expect(run).toHaveCount(0)
})

test('only a ! right at the start is one', async ({ page }) => {
  const box = await newSession(page, 'claude', 'Claude')
  await box.fill(' ! is a mark')
  await expect(page.getByTestId('shell-hint')).toHaveCount(0)
  await box.press('Enter')
  await expect(page.getByTestId('user-message')).toHaveText('! is a mark')
  await box.fill('!')
  await expect(page.getByRole('button', { name: 'Run', exact: true })).toBeDisabled()
})

for (const [agent, name] of [['codex', 'Codex'], ['omp', 'omp'], ['antigravity', 'Antigravity'], ['kimi', 'Kimi'], ['grok', 'Grok']]) {
  test(`${name} has it, too`, async ({ page }) => {
    const box = await newSession(page, agent, name)
    await box.fill('! missing --long')
    await box.press('Enter')
    const block = page.getByTestId('shell-block')
    await expect(block.getByTestId('shell-output')).toContainText('missing: no such file')
    await expect(block).toContainText('Exit code 2')
    await expect(page.getByTestId('assistant-message').first()).toBeVisible()
    await expect(page.getByTestId('user-message')).toHaveCount(0)
  })
}

test('in tmux it runs in Claude Code’s own shell mode, and what was half-written there stays', async ({ page }) => {
  await page.goto(`/claude?session=${DOCS}`)
  const box = page.getByRole('textbox', { name: 'Message Claude' })
  await box.fill('! aws sso login --use-device-code')
  await box.press('Enter')
  const run = page.getByTestId('shell-run')
  await expect(run.getByRole('link')).toBeVisible()
  await expect(page.getByTestId('shell-block')).toContainText('Signed in as ops@example.com.')
  await expect(run).toHaveCount(0)
  await expect(page.getByTestId('assistant-message').last()).toContainText('That ran: aws sso login')
  // stopped there, the command goes back into the window's box: it must not stay
  await box.fill('! tail -f x.log')
  await box.press('Enter')
  await expect(run.getByTestId('shell-output')).toContainText('line 1 of the log')
  await expect(page.getByText('Working…')).toHaveCount(0)
  // the message box's own button stops it just as well
  await page.locator('form').getByRole('button', { name: 'Stop', exact: true }).click()
  await expect(run).toContainText('Stopped.')
  await box.fill('and now?')
  await box.press('Enter')
  await expect(page.getByTestId('user-message').last()).toHaveText('and now?')
  await expect(run).toHaveCount(0)
})
