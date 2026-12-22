import { expect, test } from './fixtures.ts'

test('open, inspect and resolve the ongoing incident', async ({ page }) => {
  await page.goto('/alerts')
  await expect(page.getByTestId('alert-count')).toHaveText('1')
  const row = page.getByTestId('incident-row').filter({ hasText: 'spark-05 thermal throttling' })
  await expect(row).toContainText('ongoing')
  await row.click()
  await expect(page.getByText('GPU temperature crossed 80 °C (sustained 5 min)')).toBeVisible()
  await page.getByRole('button', { name: 'Resolve' }).click()
  await expect(row).toContainText('resolved')
  await expect(page.getByTestId('alert-count')).toHaveCount(0)
})

test('incident links to related logs', async ({ page }) => {
  await page.goto('/alerts')
  await page.getByTestId('incident-row').filter({ hasText: 'Xid 31 on spark-05' }).click()
  await page.getByRole('link', { name: 'View related logs' }).click()
  await expect(page).toHaveURL(/\/logs\?/)
  await expect(page.getByRole('combobox', { name: 'Log query' })).toHaveValue('host:spark-05')
})

test('toggle an alert rule', async ({ page }) => {
  await page.goto('/alerts')
  const rule = page.getByTestId('rule-row').filter({ hasText: 'Update failed' })
  const toggle = rule.getByRole('switch')
  await expect(toggle).toHaveAttribute('aria-checked', 'false')
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-checked', 'true')
})

test('incident opens from the keyboard', async ({ page }) => {
  await page.goto('/alerts')
  const row = page.getByTestId('incident-row').filter({ hasText: 'spark-05 thermal throttling' })
  await row.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByText('GPU temperature crossed 80 °C (sustained 5 min)')).toBeVisible()
})

test('change an alert’s limits, see it in the rule, and go back to the defaults', async ({ page }) => {
  await page.goto('/alerts')
  const rule = page.getByTestId('rule-row').filter({ hasText: 'Unified memory exhausted' })
  const condition = rule.getByTestId('rule-condition')
  await expect(condition).toHaveText('MemAvailable < 2 GB for 5 min')
  await rule.getByRole('button', { name: 'Edit the limits of Unified memory exhausted' }).click()
  const dialog = page.getByRole('dialog')
  const free = dialog.getByLabel('Available memory below')
  const save = dialog.getByRole('button', { name: 'Save' })
  // out of range: says what it takes, and can't be saved
  await free.fill('200')
  await expect(dialog).toContainText('Enter a number from 0.1 to 64')
  await expect(save).toBeDisabled()
  // the sentence follows what is typed
  await free.fill('1.2')
  await expect(dialog.getByTestId('limits-condition')).toHaveText('MemAvailable < 1.2 GB for 5 min')
  await save.click()
  await expect(dialog).toHaveCount(0)
  await expect(condition).toHaveText('MemAvailable < 1.2 GB for 5 mindefault 2 GB')

  await rule.getByRole('button', { name: /Edit the limits/ }).click()
  await dialog.getByRole('button', { name: 'Use defaults' }).click()
  await expect(free).toHaveValue('2')
  await free.press('Enter')
  await expect(condition).toHaveText('MemAvailable < 2 GB for 5 min')
})

test('temperature limits are edited in the chosen unit', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('sparkman-temp-unit', 'F'))
  await page.goto('/alerts')
  const rule = page.getByTestId('rule-row').filter({ hasText: 'GPU temperature high' })
  await expect(rule.getByTestId('rule-condition')).toHaveText('gpu_temp ≥ 176 °F for 5 min')
  await rule.getByRole('button', { name: /Edit the limits/ }).click()
  await page.getByLabel('GPU at or above').fill('190')
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click()
  await expect(rule.getByTestId('rule-condition')).toContainText('gpu_temp ≥ 190 °F for 5 min')
  await expect(rule.getByTestId('rule-condition')).toContainText('default 176 °F')
})
