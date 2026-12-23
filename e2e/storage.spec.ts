import { expect, test } from './fixtures.ts'

test('the storage host: its pool, space, last scrub, and every drive', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('link', { name: 'Storage', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Storage', level: 1 })).toBeVisible()
  await expect(page.getByTestId('pool-state')).toContainText('Healthy')
  await expect(page.getByTestId('pool-state')).toContainText('raidz2 of 6 drives, metadata on a mirror of 2')
  await expect(page.getByTestId('pool-space')).toContainText('31.4 TB of 73.2 TB used (43%)')
  await expect(page.getByTestId('pool-scan')).toContainText('9d ago')
  await expect(page.getByTestId('pool-scan')).toContainText('no errors, took 5h 0m')
  await expect(page.getByTestId('pool-reach')).toContainText('NFS answers in under 1 ms, SSH works')
  const drives = page.getByTestId('drive-row')
  await expect(drives).toHaveCount(8)
  await expect(drives.nth(3).getByTestId('drive-health')).toHaveText('Passed · 2 CRC errors')
  await expect(drives.last()).toContainText('metadata')
})
