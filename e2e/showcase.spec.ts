import { expect, test } from './fixtures.ts'

test('a showcase streams every prompt into its own card and can be stopped', async ({ page }) => {
  await page.goto('/benchmarks?view=showcase')
  await page.getByTestId('showcase-count').click()
  await page.getByRole('option', { name: '4', exact: true }).click()
  await page.getByTestId('showcase-start').click()
  await expect(page.getByTestId('showcase-status')).toHaveText('running')
  await expect(page.getByTestId('showcase-stream')).toHaveCount(4)
  await expect(page.getByTestId('showcase-text').first()).not.toHaveText(/^\s*waiting/, { timeout: 10_000 })
  await expect(page.getByTestId('showcase-stream').first()).toHaveAttribute('data-status', 'streaming')
  await page.getByTestId('showcase-stop').click()
  await expect(page.getByTestId('showcase-status')).toHaveText('stopped')
  await expect(page.getByTestId('showcase-start')).toBeEnabled()
})

test('a short run ends with every stream done and the totals filled in', async ({ page }) => {
  await page.goto('/benchmarks?view=showcase')
  await page.getByTestId('showcase-count').click()
  await page.getByRole('option', { name: '2', exact: true }).click()
  await page.getByRole('combobox', { name: 'Max tokens per stream' }).click()
  await page.getByRole('option', { name: '256' }).click()
  await page.getByTestId('showcase-start').click()
  await expect(page.getByTestId('showcase-status')).toHaveText('done', { timeout: 40_000 })
  await expect(page.locator('[data-testid=showcase-stream][data-status=done]')).toHaveCount(2)
  await expect(page.getByTestId('showcase-rate').getByTestId('stat-value')).not.toHaveText(/^0\.0/)
})
