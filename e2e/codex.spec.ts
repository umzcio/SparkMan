import type { Page } from '@playwright/test'
import { expect, test } from './fixtures.ts'

async function newSession(page: Page, mode?: RegExp) {
  await page.goto('/codex')
  await page.getByRole('button', { name: 'New session' }).first().click()
  if (mode) {
    await page.getByRole('combobox', { name: 'Permission mode' }).click()
    await page.getByRole('option', { name: mode }).click()
  }
  await page.getByRole('button', { name: 'Start session' }).click()
  await expect(page).toHaveURL(/session=/)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByRole('textbox', { name: 'Message Codex' })).toBeFocused()
}

async function send(page: Page, text: string) {
  const box = page.getByRole('textbox', { name: 'Message Codex' })
  await box.fill(text)
  await box.press('Enter')
}

test('Codex runs a turn in Auto without asking and reports tokens, not dollars', async ({ page }) => {
  await newSession(page)
  await expect(page.getByRole('combobox', { name: 'Permission mode' })).toHaveText('Auto')
  await send(page, 'How full is the root disk?')
  await expect(page.getByTestId('assistant-message').last()).toContainText('Root filesystem is 42% full')
  await expect(page.getByTestId('permission-card')).toHaveCount(0)
  await expect(page.getByTestId('turn-end')).toContainText('2.4K tokens')
  await expect(page.getByTestId('session-spend')).toHaveText('2.4K tok')
  const step = page.getByTestId('step').filter({ hasText: 'df -h /' })
  await step.getByRole('button').click()
  await expect(step).toContainText('/dev/nvme0n1p2')
})

test('Codex asks in "Ask every time", answers questions, and shows patches', async ({ page }) => {
  await newSession(page, /Ask every time/)
  await send(page, 'check the disk')
  const perm = page.getByTestId('permission-card')
  await expect(perm).toContainText('Codex wants to use Shell')
  await expect(perm).toContainText('df -h /')
  await perm.getByRole('button', { name: 'Always allow this session' }).click()
  await expect(perm).toContainText('Approved')
  await expect(page.getByTestId('assistant-message').last()).toContainText('42% full')

  await send(page, 'ask me which disk')
  await expect(page.getByTestId('question-card')).toContainText('Which disk should I check?')
  await page.getByTestId('question-card').getByRole('radio', { name: /Data/ }).click()
  await page.getByRole('button', { name: 'Submit answers' }).click()
  await expect(page.getByTestId('assistant-message').last()).toContainText('You picked Data.')

  await send(page, 'edit the config')
  const patch = page.getByTestId('permission-card').last()
  await expect(patch.getByTestId('diff-view')).toContainText('replicas: 3')
  await patch.getByRole('button', { name: 'Deny' }).click()
  await expect(page.getByTestId('assistant-message').last()).toContainText('won’t edit it')
})

test('Codex session panel lists models, plan limits, MCP and installs plugins; full access needs opt-in', async ({ page }) => {
  await newSession(page)
  await page.getByTestId('model-menu').click()
  await page.getByRole('radio', { name: /GPT-6.1-Mini/ }).click()
  await expect(page.getByTestId('model-menu')).toContainText('GPT-6.1-Mini')

  await page.getByRole('combobox', { name: 'Permission mode' }).click()
  await page.getByRole('option', { name: /Full access/ }).click()
  await expect(page.getByRole('heading', { name: 'Give Codex full access?' })).toBeVisible()
  await page.getByRole('button', { name: 'Cancel' }).click()

  await page.getByRole('button', { name: 'Session details' }).click()
  await expect(page.getByTestId('plan-usage')).toContainText('21%')
  await page.getByRole('tab', { name: 'MCP' }).click()
  await expect(page.getByTestId('mcp-list')).toContainText('github')
  await page.getByRole('tab', { name: 'Plugins' }).click()
  const github = page.getByTestId('plugin-item').filter({ hasText: 'GitHub' })
  await github.getByRole('button', { name: 'Install GitHub' }).click()
  await expect(github).toContainText('installed')
  await github.getByRole('button', { name: 'Uninstall GitHub' }).click()
  await expect(github).not.toContainText('installed')
})

test('Codex has a / menu: a skill, a review, a goal that takes two turns, and compacting', async ({ page }) => {
  await newSession(page)
  const box = page.getByRole('textbox', { name: 'Message Codex' })
  await box.fill('/')
  const menu = page.getByTestId('slash-menu')
  await expect(menu.getByRole('option')).toHaveText([/^\/compact/, /^\/review/, /^\/goal/, /^\/deploy-check/])
  await box.fill('/dep')
  await box.press('Tab')
  await expect(box).toHaveValue('/deploy-check ')
  await send(page, '/review')
  await expect(page.getByTestId('assistant-message').last()).toContainText('Keep at least one replica')
  await expect(page.getByTestId('user-message')).toHaveCount(1)
  await send(page, '/goal Three replicas are up')
  await expect(page.getByTestId('notice').last()).toHaveText(/The goal is reached\./)
  await expect(page.getByTestId('turn-end')).toHaveCount(3)
  await send(page, '/compact')
  await expect(page.getByTestId('notice').last()).toContainText('Context compacted')
})

test('Codex plan updates replace the plan card instead of stacking', async ({ page }) => {
  await newSession(page)
  await send(page, 'make a plan')
  await expect(page.getByTestId('assistant-message').last()).toContainText('Plan is underway.')
  await expect(page.getByTestId('todo-list')).toHaveCount(1)
  await expect(page.getByTestId('todo-list')).toContainText('Report findings')
})

test('Codex session starts in tmux, and both sides go on with it', async ({ page }) => {
  await page.goto('/codex')
  await page.getByRole('button', { name: 'New session' }).first().click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('radio', { name: 'tmux' }).click()
  await dialog.getByRole('textbox', { name: 'Name of the tmux session' }).fill('new notes')
  await dialog.getByRole('combobox', { name: 'Permission mode' }).click()
  await page.getByRole('option', { name: /Ask every time/ }).click()
  await dialog.getByRole('button', { name: 'Start session' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  const place = page.getByRole('button', { name: 'Where it runs' })
  await expect(place).toContainText(/tmux new-notes/)
  await place.click()
  await expect(page.getByText(/^tmux attach -t new-notes/)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('button', { name: 'Open in tmux' })).toHaveCount(0)

  // answered there
  await send(page, 'check the disk, I approve in tmux')
  await expect(page.getByTestId('permission-card')).toContainText('Answered in a terminal')
  await expect(page.getByTestId('assistant-message').last()).toContainText('42% full')
  // and written there
  await send(page, 'make a plan, then you')
  await expect(page.getByTestId('user-message').last()).toContainText('And now from tmux: check the disk')
  await expect(page.getByTestId('permission-card')).toHaveCount(2)
  const card = page.getByTestId('permission-card').last()
  await card.getByRole('button', { name: 'Approve', exact: true }).click()
  await expect(card).toContainText('Approved')
  await expect(page.getByTestId('assistant-message').last()).toContainText('42% full')
  await expect(page.getByTestId('user-message')).toHaveCount(3)
})

test('Codex session on the page opens in tmux later', async ({ page }) => {
  await newSession(page)
  await send(page, 'How full is the root disk?')
  await expect(page.getByTestId('assistant-message').last()).toContainText('42% full')
  await page.getByRole('button', { name: 'Open in tmux' }).click()
  await expect(page.getByRole('button', { name: 'Where it runs' })).toContainText('How-full')
  await expect(page.getByRole('button', { name: 'Open in tmux' })).toHaveCount(0)
})
