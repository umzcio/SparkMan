import type { Page } from '@playwright/test'
import { expect, test } from './fixtures.ts'

const row = (page: Page, name: string) => page.getByTestId('deployment-row').filter({ hasText: name })
// by its own name: a row also names the models on its nodes
const setup = (page: Page, name: string) => page.getByTestId('launcher-row').filter({ has: page.getByRole('link', { name }) })

test('every model says who uses it: people by their key, jobs with their progress, or direct requests', async ({ page }) => {
  await page.goto('/deployments')
  await expect(page.getByTestId('deployment-row')).toHaveCount(7)
  const by = (name: string) => row(page, name).getByTestId('used-by')
  await expect(by('gpt-oss 120B')).toContainText('codex-cli')
  await expect(by('gpt-oss 120B')).toContainText('+ 1 more')
  await expect(by('Qwen3 235B')).toContainText('claude-code-laptop')
  await expect(by('Qwen3 235B')).toContainText('38 of 89')
  await expect(by('Mistral Small')).toContainText('Direct to engine')
  await expect(row(page, 'gpt-oss 120B').getByTestId('deployment-speed')).toContainText(/tok\/s\d+ requests? now|tok\/sno requests/)
  // Ollama counts no requests of its own: what came through the gateway instead
  await expect(row(page, 'Qwen3 Coder').getByTestId('deployment-speed')).toContainText('requests/h')
  await by('Qwen3 235B').getByRole('button', { name: 'qwen3-235b-a22b' }).click()
  await expect(page.getByText('Copied')).toBeVisible()
  await by('DeepSeek V3.1').getByRole('link', { name: 'decode benchmark (4 nodes)' }).click()
  await expect(page).toHaveURL(/\/jobs\//)
})

test('stop a model, start another on the node it leaves', async ({ page }) => {
  await page.goto('/deployments')
  await expect(page.getByTestId('free-row')).toHaveCount(0)
  // a job's progress is worth knowing before its model goes
  await page.getByRole('button', { name: 'Stop Qwen3 235B A22B Instruct' }).click()
  await expect(page.getByTestId('stop-warning')).toContainText('A job is using it: 38 of 89 done')
  await expect(page.getByTestId('stop-warning')).toContainText('claude-code-laptop')
  await page.getByRole('button', { name: 'Cancel' }).click()

  await page.getByRole('button', { name: 'Stop Mistral Small 3.2 24B' }).click()
  await expect(page.getByRole('dialog')).toContainText('dell-02 becomes free.')
  await expect(page.getByTestId('stop-warning')).toContainText('straight at its engine')
  await page.getByRole('button', { name: 'Stop model' }).click()
  await expect(page.getByTestId('deployment-row')).toHaveCount(6)
  await expect(page.getByTestId('free-row')).toContainText('dell-02')
  await expect(page.getByTestId('free-row')).toContainText('1 launcher can start here')

  await page.getByRole('button', { name: 'Start a model' }).click()
  await expect(page).toHaveURL(/view=launchers/)
  await expect(page.getByTestId('launcher-row')).toHaveCount(1)
  await setup(page, 'Orion 120B').getByRole('button', { name: 'Start on' }).click()
  await expect(page.getByRole('menuitem', { name: 'spark-05' })).toBeDisabled()
  await page.getByRole('menuitem', { name: 'dell-02' }).click()
  await expect(page.getByText('Starting Orion 120B')).toBeVisible()
  await page.getByRole('button', { name: 'Show', exact: true }).click()
  await expect(row(page, 'Orion 120B')).toContainText('Starting')
  await expect(row(page, 'Orion 120B')).toContainText(/tok\/s/, { timeout: 30_000 })
  await expect(page.getByTestId('free-row')).toHaveCount(0)
})

test('find a launcher by name, notes and node; the archived ones are tucked away', async ({ page }) => {
  await page.goto('/deployments')
  await page.getByTestId('view-launchers').click()
  await expect(page.getByTestId('launcher-row')).toHaveCount(4)
  // the same setup on three nodes is one line
  await expect(setup(page, 'Orion 120B')).toContainText('+1 more')
  await expect(setup(page, 'Atlas 400B 4x')).toContainText('DeepSeek V3.1')
  await page.getByRole('searchbox', { name: 'Search launchers' }).fill('reads images')
  await expect(page.getByTestId('launcher-row')).toHaveCount(1)
  await expect(page).toHaveURL(/q=reads/)
  await page.reload()
  await expect(page.getByTestId('launcher-row')).toHaveCount(1)
  await page.getByRole('searchbox', { name: 'Search launchers' }).fill('')
  await page.getByRole('combobox', { name: 'Node' }).click()
  await page.getByRole('option', { name: 'spark-01' }).click()
  await expect(page.getByTestId('launcher-row')).toHaveCount(1)
  await expect(page.getByText('Every launcher that matches needs a node that isn’t free.')).toBeVisible()
  await page.getByRole('button', { name: 'Archived (1)' }).click()
  await expect(page.getByTestId('launcher-row')).toHaveCount(2)
  await setup(page, 'first build').getByRole('button', { name: /actions$/ }).click()
  await page.getByRole('menuitem', { name: 'Unarchive' }).click()
  await expect(page.getByRole('button', { name: /^Archived/ })).toHaveCount(0)
  await expect(page.getByTestId('launcher-row')).toHaveCount(2)
})

test('on a node that also runs Ollama, a launcher asks before it starts', async ({ page }) => {
  await page.goto('/deployments?view=launchers')
  await setup(page, 'Small models').getByRole('button', { name: /actions$/ }).click()
  await page.getByRole('menuitem', { name: 'Start anyway…' }).click()
  await expect(page.getByRole('dialog')).toContainText('spark-04 also runs Ollama')
  await page.getByRole('button', { name: 'Start anyway' }).click()
  await page.getByTestId('view-running').click()
  await expect(row(page, 'Small models')).toContainText('spark-04')
  await expect(row(page, 'Qwen3 Coder')).toBeVisible()
})

test('a launcher that isn’t running has a page: where it can start, how it is set up, its notes', async ({ page }) => {
  await page.goto('/deployments?view=launchers')
  await setup(page, 'Nova 70B 2x').getByRole('link').click()
  await expect(page).toHaveURL(/\/deployments\/ln-nova-a$/)
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Idle')
  await expect(page.getByTestId('place-row')).toHaveCount(2)
  await expect(page.getByTestId('place-row').first()).toContainText('In use by Qwen3 235B A22B Instruct')
  await expect(page.getByRole('button', { name: 'Start' })).toHaveCount(0)
  await expect(page.getByTestId('setup')).toContainText('Nova 70B 2x (TensorFold, spark-01 + spark-02)')
  await expect(page.getByTestId('setup')).toContainText('~/nova')
  await expect(page.getByText('The first start on a node copies 42 GB.')).toBeVisible()
  // each place is a launcher of its own
  await page.getByRole('link', { name: /dell-01/ }).click()
  await expect(page).toHaveURL(/\/deployments\/ln-nova-b$/)
  await expect(page.getByText('No notes')).toBeVisible()
})

test('the tabs stay where they are from one view to the other', async ({ page }) => {
  await page.goto('/deployments')
  await expect(page.getByTestId('deployment-row').first()).toBeVisible()
  const at = () => page.getByTestId('view-launchers').boundingBox()
  const before = await at()
  await page.getByTestId('view-launchers').click()
  await expect(page.getByTestId('launcher-row').first()).toBeVisible()
  expect(await at()).toEqual(before)
  await page.getByTestId('view-running').click()
  await expect(page.getByTestId('deployment-row').first()).toBeVisible()
  expect(await at()).toEqual(before)
})

test('a deployment’s page: tiles, charts with history, failures, and links to its nodes', async ({ page }) => {
  // the simulated load follows the time of day: at quiet hours nobody waits, and a line at zero counts as hidden
  await page.clock.install({ time: new Date(2026, 11, 22, 14) })
  await page.goto('/deployments')
  await page.getByRole('link', { name: 'gpt-oss 120B' }).click()
  await expect(page).toHaveURL(/\/deployments\/dep-gptoss120$/)
  await expect(page.getByRole('heading', { level: 1 })).toContainText('gpt-oss 120B')
  await expect(page.getByTestId('deployment-status')).toHaveText('Serving')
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
  await page.getByRole('button', { name: 'Stop Qwen3 235B A22B Instruct' }).click()
  await page.getByRole('button', { name: 'Stop model' }).click()
  await expect(page.getByTestId('deployment-row')).toHaveCount(6)

  await page.getByTestId('view-launchers').click()
  await page.getByRole('button', { name: 'Add launcher' }).click()
  await page.getByLabel('Name').fill('GLM ring (TensorFold)')
  await page.getByRole('combobox', { name: 'Head node' }).click()
  await page.getByRole('option', { name: 'spark-01' }).click()
  await page.getByRole('checkbox', { name: 'spark-02' }).check()
  await page.getByLabel('Folder on the head').fill('~/swap')
  await page.getByLabel('Start script').fill('up-glm.sh')
  await page.getByLabel('Stop script').fill('down-glm.sh')
  await page.getByRole('dialog').getByRole('button', { name: 'Add launcher' }).click()

  await expect(setup(page, 'GLM ring')).toContainText('never')
  await setup(page, 'GLM ring').getByRole('button', { name: 'Start' }).click()
  // it moves to the running ones, holding both nodes
  await expect(setup(page, 'GLM ring')).toHaveCount(0)
  await page.getByTestId('view-running').click()
  const ring = row(page, 'GLM ring')
  await expect(ring).toContainText('spark-01 + spark-02')
  await expect(ring).toContainText('Starting')
  // the server's own tasks stand apart from the requests
  await expect(ring.getByTestId('deployment-speed')).toContainText(/\d+ requests? now.*\d+ background|no requests.*\d+ background/, { timeout: 30_000 })

  await ring.getByRole('button', { name: 'GLM ring actions' }).click()
  await page.getByRole('menuitem', { name: 'Show log' }).click()
  await expect(page.getByTestId('launcher-log')).toContainText('[rank 1] connected from spark-02')
  await page.keyboard.press('Escape')

  // its page: the drafting engine reports what it kept, the scripts' log opens from there too, and the setup is below
  await ring.getByRole('link', { name: 'GLM ring' }).click()
  await expect(page.getByTestId('tile-draft').getByTestId('stat-value')).toHaveText(/\d+%/)
  await expect(page.getByTestId('tile-running')).toContainText(/\d+ waiting · \d+ background · [\d.K]+ finished in 1h/)
  await expect(page.getByText('Background tasks are the server’s own')).toBeVisible()
  await expect(page.getByTestId('setup')).toContainText('up-glm.sh')
  await page.getByRole('button', { name: 'Show log' }).click()
  await expect(page.getByTestId('launcher-log')).toContainText('[rank 1] connected from spark-02')
  await page.keyboard.press('Escape')
  await page.goBack()

  await ring.getByRole('button', { name: 'Stop GLM ring' }).click()
  await page.getByRole('button', { name: 'Stop model' }).click()
  await expect(ring).toHaveCount(0)
  await page.getByTestId('view-launchers').click()
  await expect(setup(page, 'GLM ring').getByRole('button', { name: 'Start' })).toBeVisible()
})
