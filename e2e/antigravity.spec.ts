import type { Page } from '@playwright/test'
import { expect, test } from './fixtures.ts'

async function newSession(page: Page, opts: { mode?: RegExp; model?: RegExp } = {}) {
  await page.goto('/antigravity')
  await page.getByRole('button', { name: 'New session' }).first().click()
  const dialog = page.getByRole('dialog')
  const field = dialog.getByRole('combobox', { name: 'Model' })
  await expect(field).toBeEnabled()
  if (opts.model) {
    await field.click()
    await page.getByRole('option', { name: opts.model }).click()
  }
  if (opts.mode) {
    await dialog.getByRole('combobox', { name: 'Permission mode' }).click()
    await page.getByRole('option', { name: opts.mode }).click()
  }
  await dialog.getByRole('button', { name: 'Start session' }).click()
  await expect(page).toHaveURL(/session=/)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByRole('textbox', { name: 'Message Antigravity' })).toBeFocused()
}

async function send(page: Page, text: string) {
  const box = page.getByRole('textbox', { name: 'Message Antigravity' })
  await box.fill(text)
  await box.press('Enter')
}

const answer = (page: Page) => page.getByTestId('assistant-message').last()

test('Antigravity asks before a command, and says what it took and what is left of the plan', async ({ page }) => {
  await newSession(page, { model: /Gemini Neon/ })
  await expect(page.getByTestId('model-menu')).toHaveText('Gemini NeonHigh')
  await send(page, 'How full is the root disk?')
  const ask = page.getByTestId('permission-card')
  await expect(ask).toContainText('Antigravity wants to use Bash')
  await expect(ask).toContainText('df -h /')
  // it has no "from now on"
  await expect(ask.getByRole('button')).toHaveText(['Approve', 'Deny'])
  await ask.getByRole('button', { name: 'Approve' }).click()
  await expect(answer(page)).toContainText('42% full')
  await expect(page.getByTestId('session-spend')).toHaveText('1.2K tok')
  await expect(page.getByTestId('context-meter')).toBeVisible()

  // the row of the model that is used
  const ring = page.getByTestId('plan-ring')
  await expect(ring).toHaveText('32% weekly')
  await ring.click()
  const table = page.getByTestId('plan-table')
  await expect(table.locator('[data-login]')).toHaveCount(2)
  await expect(table.locator('[data-login="Gemini"]')).toContainText('18%')
  await expect(table.locator('[data-login="Gemini"]').getByRole('img', { name: 'the limits of the open conversation' })).toBeVisible()
  await page.keyboard.press('Escape')
  await page.getByTestId('model-menu').click()
  await page.getByTestId('model-choices').getByRole('option', { name: /Claude Sonnet/ }).click()
  await expect(page.getByTestId('model-menu')).toHaveText('Claude Sonnet 5.5Medium')
  await expect(ring).toHaveText('4% weekly')
})

test('Antigravity’s questions, edits and plan', async ({ page }) => {
  await newSession(page, { mode: /Accept edits/ })
  await send(page, 'edit the notes')
  await expect(answer(page)).toContainText('three replicas now')
  await expect(page.getByTestId('permission-card')).toHaveCount(0)
  await page.getByTestId('step').filter({ hasText: 'notes.md' }).getByRole('button').first().click()
  await expect(page.getByTestId('diff-view')).toContainText('replicas: 3')

  await send(page, 'ask me')
  const card = page.getByTestId('question-card')
  await card.getByRole('radio', { name: /Data/ }).click()
  await card.getByRole('checkbox', { name: /Space/ }).click()
  await card.getByRole('checkbox', { name: /Health/ }).click()
  await page.getByRole('button', { name: 'Submit answers' }).click()
  await expect(answer(page)).toContainText('You picked {"q1":"2","q2":["1","3"]}.')

  const mode = page.getByRole('combobox', { name: 'Permission mode' })
  await mode.click()
  await expect(page.getByRole('option')).toHaveCount(3)
  await page.getByRole('option', { name: /Plan/ }).click()
  await expect(mode).toContainText('Plan')
  await send(page, 'make a plan')
  await expect(answer(page)).toContainText('The plan is written')
  await expect(mode).toContainText('Default')
})

test('Antigravity’s commands are in the menu, and a message in between is taken up', async ({ page }) => {
  await newSession(page, { mode: /Accept edits/ })
  await send(page, '/usage')
  await expect(answer(page)).toContainText('82% of the 5-hour limit')
  await page.getByRole('textbox', { name: 'Message Antigravity' }).fill('/')
  const menu = page.getByRole('listbox')
  await expect(menu).toContainText('compact')
  await expect(menu).toContainText('tidy-notes')
  await send(page, '/compact')
  await expect(page.getByText('The conversation was summarized to make room.')).toBeVisible()

  await send(page, 'a long answer')
  await expect(answer(page)).toContainText('word3')
  await send(page, 'edit the notes')
  await expect(page.getByTestId('user-message')).toHaveCount(4)
  await expect(answer(page)).toContainText('three replicas now')
  await expect(page.getByTestId('turn-end')).toHaveCount(4)
  await send(page, 'a long answer')
  await expect(answer(page)).toContainText('word3')
  await page.getByRole('button', { name: /^Stop/ }).click()
  await expect(page.getByTestId('turn-end')).toHaveCount(5)
  await expect(answer(page)).not.toContainText('word59')
})

test('Antigravity’s models are found by name', async ({ page }) => {
  await page.goto('/antigravity')
  await page.getByRole('button', { name: 'New session' }).first().click()
  const field = page.getByRole('dialog').getByRole('combobox', { name: 'Model' })
  await expect(field).toBeEnabled()
  await field.click()
  const choices = page.getByTestId('model-choices')
  await expect(choices.getByRole('group', { name: 'Gemini' }).getByRole('option')).toHaveCount(3)
  await expect(choices.getByRole('group', { name: 'Claude' }).getByRole('option')).toHaveCount(1)
  await choices.getByRole('combobox', { name: 'Find a model' }).fill('nothing like it')
  await expect(choices).toContainText('No model by that name.')
})
