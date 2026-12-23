import { expect, test } from './fixtures.ts'

test('stop a deployment frees its row', async ({ page }) => {
  await page.goto('/deployments')
  await expect(page.getByTestId('deployment-row')).toHaveCount(7)
  await expect(page.getByRole('button', { name: 'Deploy model' })).toHaveCount(0)
  await page.getByTestId('deployment-row').filter({ hasText: 'mistral-small-3.2-24b' }).getByRole('button', { name: 'Stop' }).click()
  await page.getByRole('button', { name: 'Stop deployment' }).click()
  await expect(page.getByTestId('deployment-row')).toHaveCount(6)
})

test('the table shows each engine’s queue and KV cache, and a dash where the engine says nothing', async ({ page }) => {
  await page.goto('/deployments')
  const row = (name: string) => page.getByTestId('deployment-row').filter({ hasText: name })
  await expect(row('gpt-oss-120b').getByTestId('deployment-queue')).toContainText(/\d+ running/)
  await expect(row('gpt-oss-120b')).toContainText(/\d+%/)
  // Ollama has no metrics to read
  await expect(row('qwen3-coder-30b-a3b').getByTestId('deployment-queue')).toHaveText('—')
})

test('a deployment’s page: tiles, charts with history, failures, and links to its nodes', async ({ page }) => {
  // the simulated load follows the time of day: at quiet hours nobody waits, and a line at zero counts as hidden
  await page.clock.install({ time: new Date(2026, 11, 22, 14) })
  await page.goto('/deployments')
  await page.getByRole('link', { name: 'gpt-oss 120B' }).click()
  await expect(page).toHaveURL(/\/deployments\/dep-gptoss120$/)
  await expect(page.getByRole('heading', { level: 1 })).toContainText('gpt-oss 120B')
  await expect(page.getByTestId('deployment-status')).toHaveText('serving')
  await expect(page.getByTestId('tile-running')).toContainText(/\d+ waiting · [\d.K]+ finished in 1h/)
  await expect(page.getByTestId('tile-kv').getByTestId('stat-value')).toHaveText(/\d+%/)
  await expect(page.getByTestId('tile-draft')).toContainText('no speculative decoding reported')
  for (const title of ['Throughput (tok/s)', 'Requests running', 'Requests waiting', 'KV cache', 'Prompt cache hits', 'Time to first token']) {
    await expect(page.getByTestId(`chart-${title}`).locator('.recharts-area').first()).toBeVisible()
  }
  // only what the engine reports gets a chart
  await expect(page.getByTestId('chart-Drafts kept')).toHaveCount(0)
  await page.getByRole('radio', { name: '7d' }).click()
  await expect(page).toHaveURL(/range=7d/)
  await expect(page.getByTestId('trouble-clientLeft')).toContainText(/Client left.*\d+/)
  await page.getByRole('main').getByRole('link', { name: 'spark-06' }).click()
  await expect(page).toHaveURL(/\/nodes\/spark-06$/)
  await page.getByRole('main').getByRole('link', { name: 'gpt-oss-120b' }).click()
  await expect(page).toHaveURL(/\/deployments\/dep-gptoss120$/)
})

test('a deployment’s page says so when the engine has no metrics, and when there is no such deployment', async ({ page }) => {
  await page.goto('/deployments/dep-qwencoder')
  await expect(page.getByText('Ollama doesn’t publish its queue, cache or speed')).toBeVisible()
  await page.goto('/deployments/nothing-here')
  await expect(page.getByRole('heading', { level: 1, name: 'Deployment not found' })).toBeVisible()
  await page.getByRole('link', { name: 'Back to deployments' }).click()
  await expect(page).toHaveURL(/\/deployments$/)
})

test('add a launcher for a two-node ring, start it, read its log, stop it', async ({ page }) => {
  await page.goto('/deployments')
  // free a ConnectX-7 pair for the ring
  await page.getByTestId('deployment-row').filter({ hasText: 'qwen3-235b-a22b' }).getByRole('button', { name: 'Stop' }).click()
  await page.getByRole('button', { name: 'Stop deployment' }).click()
  await expect(page.getByTestId('deployment-row')).toHaveCount(6)

  await page.getByRole('button', { name: 'Add launcher' }).click()
  await page.getByLabel('Name').fill('GLM ring')
  await page.getByRole('combobox', { name: 'Head node' }).click()
  await page.getByRole('option', { name: 'spark-01' }).click()
  await page.getByRole('checkbox', { name: 'spark-02' }).check()
  await page.getByLabel('Folder on the head').fill('~/swap')
  await page.getByLabel('Start script').fill('up-glm.sh')
  await page.getByLabel('Stop script').fill('down-glm.sh')
  await page.getByRole('dialog').getByRole('button', { name: 'Add launcher' }).click()

  const row = page.getByTestId('launcher-row').filter({ hasText: 'GLM ring' })
  await expect(row).toContainText('idle')
  await expect(row).toContainText('~/swap/up-glm.sh')
  await row.getByRole('button', { name: 'Start' }).click()
  await expect(row).toContainText(/starting/i)
  // it holds both nodes as one deployment
  await expect(page.getByTestId('deployment-row').filter({ hasText: 'GLM ring' })).toContainText('spark-02')
  await expect(row).toContainText(/serving/i, { timeout: 30_000 })
  // the server's own tasks stand apart from the requests
  await expect(page.getByTestId('deployment-row').filter({ hasText: 'GLM ring' }).getByTestId('deployment-queue')).toContainText(/\d+ running.*\d+ background/)

  await row.getByRole('button', { name: 'GLM ring actions' }).click()
  await page.getByRole('menuitem', { name: 'Show log' }).click()
  await expect(page.getByTestId('launcher-log')).toContainText('[rank 1] connected from spark-02')
  await page.keyboard.press('Escape')

  // its page: the drafting engine reports what it kept, and the scripts' log opens from there too
  await row.getByRole('link', { name: 'GLM ring' }).click()
  await expect(page.getByTestId('tile-draft').getByTestId('stat-value')).toHaveText(/\d+%/)
  await expect(page.getByTestId('tile-running')).toContainText(/\d+ waiting · \d+ background · [\d.K]+ finished in 1h/)
  await expect(page.getByText('Background tasks are the server’s own')).toBeVisible()
  await page.getByRole('button', { name: 'Show log' }).click()
  await expect(page.getByTestId('launcher-log')).toContainText('[rank 1] connected from spark-02')
  await page.keyboard.press('Escape')
  await page.goBack()

  await row.getByRole('button', { name: 'Stop' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Stop', exact: true }).click()
  await expect(row).toContainText('idle')
  await expect(page.getByTestId('deployment-row').filter({ hasText: 'GLM ring' })).toHaveCount(0)
})
