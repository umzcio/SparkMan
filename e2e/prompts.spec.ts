import { expect, test } from './fixtures.ts'

// one test: the list is the same for everybody, and the keys go by its order
test('saved prompts go into the message box with a click or a key', async ({ page }) => {
  await page.goto('/claude')
  const menu = page.getByRole('button', { name: 'Prompts' })
  await menu.click()
  await expect(page.getByText('Save what you write often.')).toBeVisible()
  await page.getByRole('button', { name: 'New prompt' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Prompt', { exact: true }).fill('What runs right now?\nKeep it short.')
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(dialog).toHaveCount(0)

  // nowhere to put it yet
  await menu.click()
  await expect(page.getByText('Open a session you can write to')).toBeVisible()
  await page.keyboard.press('Escape')

  await page.getByRole('button', { name: 'New session' }).first().click()
  await page.getByRole('button', { name: 'Start session' }).click()
  const box = page.getByRole('textbox', { name: 'Message Claude' })
  await expect(box).toBeFocused()
  await menu.click()
  // without a name it goes by its first line
  await page.getByTestId('prompt').filter({ hasText: 'What runs right now?' }).click()
  await expect(box).toHaveValue('What runs right now?\nKeep it short.')
  await expect(box).toBeFocused()
  await expect(page.getByTestId('user-message')).toHaveCount(0)

  // what stands in the box becomes one, too, and gets the first key
  await box.fill('Check the logs of')
  await page.keyboard.press('Alt+KeyP')
  await page.getByRole('button', { name: 'Save what I’ve written' }).click()
  await dialog.getByLabel('Name').fill('Logs')
  await dialog.getByLabel('Key').click()
  await page.getByRole('option', { name: 'Alt+1' }).click()
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(dialog).toHaveCount(0)
  await box.fill('First:')
  // typed on at once, on a computer that draws slowly: the cursor doesn't jump back
  await page.evaluate(() => {
    const draw = window.requestAnimationFrame.bind(window)
    window.requestAnimationFrame = (then) => window.setTimeout(() => draw(then), 60)
  })
  await page.keyboard.press('Alt+Digit1')
  await page.keyboard.type(' spark-1', { delay: 25 })
  await expect(box).toHaveValue('First: Check the logs of spark-1')

  // the keyboard is enough: open, find, Enter
  await box.fill('')
  await page.keyboard.press('Alt+KeyP')
  await page.getByPlaceholder('Find a prompt…').fill('short runs')
  await expect(page.getByTestId('prompt')).toHaveCount(1)
  await page.keyboard.press('Enter')
  await expect(box).toHaveValue('What runs right now?\nKeep it short.')

  // the same list for Codex, and after a reload
  await page.goto('/codex')
  await menu.click()
  await expect(page.getByTestId('prompt')).toHaveCount(2)
  await expect(page.getByTestId('prompt').first()).toContainText('Logs')
  for (const name of ['Logs', 'What runs right now?']) {
    await page.getByRole('button', { name: `Edit ${name}` }).click()
    await dialog.getByRole('button', { name: 'Delete' }).click()
    await dialog.getByRole('button', { name: 'Delete it for good' }).click()
    await expect(dialog).toHaveCount(0)
    await menu.click()
  }
  await expect(page.getByTestId('prompt')).toHaveCount(0)
})
