import type { Page } from '@playwright/test'
import { expect, test } from './fixtures.ts'

async function newSession(page: Page, opts: { mode?: RegExp; model?: RegExp } = {}) {
  await page.goto('/omp')
  await page.getByRole('button', { name: 'New session' }).first().click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('combobox', { name: 'Model' })).toBeEnabled()
  if (opts.model) {
    await dialog.getByRole('combobox', { name: 'Model' }).click()
    await page.getByRole('option', { name: opts.model }).click()
  }
  if (opts.mode) {
    await dialog.getByRole('combobox', { name: 'Permission mode' }).click()
    await page.getByRole('option', { name: opts.mode }).click()
  }
  await dialog.getByRole('button', { name: 'Start session' }).click()
  await expect(page).toHaveURL(/session=/)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByRole('textbox', { name: 'Message omp' })).toBeFocused()
}

async function send(page: Page, text: string) {
  const box = page.getByRole('textbox', { name: 'Message omp' })
  await box.fill(text)
  await box.press('Enter')
}

test('omp asks before a command, remembers the OK, and reports tokens', async ({ page }) => {
  await newSession(page, { model: /gpt-oss-120b/ })
  await expect(page.getByTestId('model-menu')).toContainText('gpt-oss-120b')
  await send(page, 'How full is the root disk?')
  const ask = page.getByTestId('permission-card')
  await expect(ask).toContainText('omp wants to use Bash')
  await expect(ask).toContainText('df -h /')
  await ask.getByRole('button', { name: 'Don’t ask again' }).click()
  await expect(page.getByTestId('assistant-message').last()).toContainText('42% full')
  await expect(page.getByTestId('turn-end')).toContainText('3.7K tokens')
  await expect(page.getByTestId('session-spend')).toHaveText('3.7K tok')
  await send(page, 'And now?')
  await expect(page.getByTestId('turn-end')).toHaveCount(2)
  await expect(page.getByTestId('permission-card')).toHaveCount(1)
})

test('omp edits without asking when told to, shows the change, and asks its questions', async ({ page }) => {
  await newSession(page, { mode: /Accept edits/ })
  await send(page, 'edit the notes')
  await expect(page.getByTestId('assistant-message').last()).toContainText('three replicas now')
  await expect(page.getByTestId('permission-card')).toHaveCount(0)
  await page.getByTestId('step').filter({ hasText: 'notes.md' }).getByRole('button').first().click()
  await expect(page.getByTestId('diff-view')).toContainText('replicas: 3')
  await send(page, 'ask me which disk')
  await page.getByTestId('question-card').getByRole('radio', { name: /Data/ }).click()
  await page.getByRole('button', { name: 'Submit answers' }).click()
  await expect(page.getByTestId('assistant-message').last()).toContainText('You picked Data.')
  await send(page, 'plan it')
  await expect(page.getByTestId('assistant-message').last()).toContainText('The plan is underway.')
  await expect(page.getByTestId('todo-list').last()).toContainText('Report findings')
})

test('omp’s models are the ones served here, and one can be changed in the middle', async ({ page }) => {
  await newSession(page, { model: /gemma3/ })
  await page.getByTestId('model-menu').click()
  await expect(page.getByTestId('model-choices')).toContainText('Ollama · 32K context · sees pictures')
  await page.getByRole('radio', { name: /gpt-oss-120b/ }).click()
  await expect(page.getByTestId('model-menu')).toContainText('gpt-oss-120b')
  // the one used last comes first
  await page.getByRole('button', { name: 'Session details' }).click()
  await expect(page.getByRole('tab', { name: 'MCP' })).toHaveCount(0)
  await expect(page.getByRole('dialog')).not.toContainText('Account')
  await page.keyboard.press('Escape')
  const box = page.getByRole('textbox', { name: 'Message omp' })
  await box.fill('/')
  await expect(page.getByRole('listbox')).toContainText('compact')
  await expect(page.getByRole('listbox')).not.toContainText('share')
})

test('a message to omp waits while it works, and Stop ends an answer', async ({ page }) => {
  await newSession(page)
  await send(page, 'a long answer')
  await expect(page.getByTestId('assistant-message').last()).toContainText('word3')
  await page.getByRole('button', { name: /^Stop/ }).click()
  await expect(page.getByTestId('turn-end')).toHaveCount(1)
  await expect(page.getByTestId('assistant-message').last()).not.toContainText('word59')
})

test('omp session starts in tmux, and both sides go on with it', async ({ page }) => {
  await page.goto('/omp')
  await page.getByRole('button', { name: 'New session' }).first().click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('combobox', { name: 'Model' })).toBeEnabled()
  await expect(dialog).toContainText('A restart of SparkMan ends what it is doing')
  await dialog.getByRole('radio', { name: 'tmux' }).click()
  await dialog.getByRole('textbox', { name: 'Name of the tmux session' }).fill('disk notes')
  await dialog.getByRole('button', { name: 'Start session' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  const place = page.getByRole('button', { name: 'Where it runs' })
  await expect(place).toContainText(/tmux disk-notes/)
  await place.click()
  await expect(page.getByText(/^tmux attach -t disk-notes/)).toBeVisible()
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
  // a protected folder is for the window
  await send(page, 'read the secret, I approve in tmux')
  const secret = page.getByTestId('permission-card').last()
  await expect(secret).toContainText('Answer this one in the window in tmux')
  await expect(secret.getByRole('button', { name: 'Approve' })).toHaveCount(0)
  await expect(secret).toContainText('Answered in a terminal')
})

test('omp session opens in tmux later, and goes on here when omp is closed there', async ({ page }) => {
  await newSession(page)
  await send(page, 'make a plan')
  await expect(page.getByTestId('assistant-message').last()).toContainText('underway')
  await page.getByRole('button', { name: 'Open in tmux' }).click()
  await expect(page.getByRole('button', { name: 'Where it runs' })).toContainText('make-a-plan')
  await send(page, 'make a plan, then quit')
  await expect(page.getByText('omp was closed in the terminal')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Open in tmux' })).toBeVisible()
  await send(page, 'check the disk')
  await page.getByTestId('permission-card').getByRole('button', { name: 'Approve', exact: true }).click()
  await expect(page.getByTestId('assistant-message').last()).toContainText('42% full')
})
