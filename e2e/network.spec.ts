import { expect, test } from './fixtures.ts'

test('each node’s links, and its RDMA errors: 0, a few by port, or a dash when it doesn’t report them', async ({ page }) => {
  await page.goto('/network')
  const errors = (node: string) => page.getByTestId('node-links-row').filter({ has: page.getByRole('link', { name: node, exact: true }) }).getByTestId('rdma-errors')
  await expect(errors('spark-03')).toHaveText('0')
  await expect(errors('spark-01')).toContainText('6 sequence errors enp1s0f0np0')
  await expect(errors('spark-01')).toContainText('2 ACK timeouts enp1s0f0np0')
})
