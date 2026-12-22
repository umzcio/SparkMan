import { expect, test } from './fixtures.ts'

test('decode bench runs to completion with live progress and results', async ({ page }) => {
  await page.goto('/benchmarks?node=spark-03')
  await expect(page.getByRole('heading', { level: 1, name: 'Benchmarks' })).toBeVisible()
  await expect(page.getByTestId('bench-target')).toContainText('gpt-oss 120B')
  await expect(page.getByText('No decode runs yet')).toBeVisible()

  // trim the sweep to 1, 2, 4 streams
  const levels = page.getByRole('toolbar', { name: 'Concurrency levels' })
  for (const off of ['3', '6', '8']) await levels.getByRole('button', { name: `${off} concurrent`, exact: true }).click()
  await expect(levels.getByRole('button', { name: '4 concurrent' })).toHaveAttribute('aria-pressed', 'true')

  await page.getByTestId('bench-run-button').click()
  const run = page.getByTestId('bench-run')
  await expect(run).toHaveAttribute('data-status', 'running')
  await expect(page.getByTestId('bench-progress')).toBeVisible()
  await expect(page.getByTestId('bench-run-button')).toBeDisabled()
  await expect(page.getByTestId('bench-busy')).toContainText('one bench per node')

  await expect(run).toHaveAttribute('data-status', 'completed', { timeout: 15_000 })
  await expect(page.getByTestId('bench-progress')).toHaveCount(0)
  await expect(page.getByTestId('decode-row')).toHaveCount(3)
  await expect(page.getByTestId('decode-chart')).toBeVisible()
  await expect(page.getByTestId('tile-peak')).toContainText('tok/s')
  await expect(page.getByTestId('bench-history-row')).toHaveCount(1)
  await expect(page.getByTestId('bench-run-button')).toBeEnabled()

  await run.getByRole('button', { name: 'Copy results' }).click()
  const clip = await page.evaluate(() => navigator.clipboard.readText())
  expect(clip).toContain('SparkMan Decode bench — gpt-oss-120b (vLLM, MXFP4) on spark-03')
  expect(clip).toMatch(/Concurrency\s+Aggregate tok\/s/)
})

test('two quality runs compare with an exact McNemar test', async ({ page }) => {
  await page.goto('/benchmarks?node=dell-01&kind=quality')
  await expect(page.getByTestId('bench-tab-quality')).toHaveAttribute('aria-selected', 'true')
  // a smaller suite keeps the test quick: QA + GSM8K + MMLU
  for (const label of ['Reasoning', 'Arithmetic chain', 'State tracking']) await page.getByRole('checkbox', { name: label }).uncheck()

  const run = page.getByTestId('bench-run')
  for (let i = 1; i <= 2; i++) {
    await page.getByTestId('bench-run-button').click()
    await expect(page.getByTestId('bench-history-row')).toHaveCount(i)
    await expect(run).toHaveAttribute('data-status', 'completed', { timeout: 15_000 })
  }
  await expect(page.getByTestId('quality-row')).toHaveCount(3)
  await expect(page.getByTestId('tile-overall')).toContainText('%')

  const compare = page.getByTestId('quality-compare')
  await compare.getByRole('combobox', { name: 'Compare with' }).click()
  await page.getByRole('option', { name: /dell-01 · qwen3\.6-35b-a3b/ }).click()
  await expect(compare.getByTestId('compare-result')).toBeVisible()
  await expect(compare.getByTestId('compare-p')).toContainText(/p [=<] /)
  await expect(compare.getByTestId('compare-verdict')).toContainText(/Difference within noise|Significant/)
  await expect(compare.getByTestId('compare-only-a')).toHaveText(/\d+/)

  // re-open the first run from history; the compare picker resets
  await page.getByTestId('bench-history-row').nth(1).getByRole('button').first().click()
  await expect(compare.getByTestId('compare-result')).toHaveCount(0)
})

test('cancel a running bench, keep its partial results, then delete it', async ({ page }) => {
  await page.goto('/benchmarks?node=spark-04&kind=tool-eval')
  await page.getByTestId('bench-run-button').click()
  const run = page.getByTestId('bench-run')
  await expect(run).toHaveAttribute('data-status', 'running')
  await expect(page.getByTestId('tool-eval-row').first()).toBeVisible()
  await page.getByTestId('bench-cancel').click()
  await expect(run).toHaveAttribute('data-status', 'cancelled')
  await expect(page.getByText('Cancelled. Steps that finished before the cancel are kept.')).toBeVisible()
  await expect(page.getByTestId('bench-history-row').first()).toHaveAttribute('data-status', 'cancelled')
  await expect(page.getByTestId('bench-run-button')).toBeEnabled()

  await page.getByTestId('bench-delete').first().click()
  await expect(page.getByTestId('bench-history-row')).toHaveCount(0)
  await expect(page.getByText('No tool eval runs yet')).toBeVisible()
})

test('switching node and bench type updates the URL', async ({ page }) => {
  await page.goto('/benchmarks?view=benches')
  await page.getByTestId('bench-node').click()
  await page.getByRole('option', { name: /dell-02/ }).click()
  await expect(page).toHaveURL(/node=dell-02/)
  await expect(page.getByTestId('bench-target')).toContainText('Mistral Small')
  await page.getByTestId('bench-tab-prefill').click()
  await expect(page).toHaveURL(/kind=prefill/)
  await expect(page.getByRole('toolbar', { name: 'Context sizes' }).getByRole('button', { name: '256k tokens' })).toBeDisabled()
})

test('a worker resolves to its group and benches through the head', async ({ page }) => {
  await page.goto('/benchmarks?node=spark-02')
  await expect(page.getByTestId('bench-node')).toContainText('spark-01 + 1')
  await expect(page.getByTestId('bench-target')).toContainText('Tensor-parallel over spark-01 + spark-02')
  const levels = page.getByRole('toolbar', { name: 'Concurrency levels' })
  for (const off of ['2', '3', '4', '6', '8']) await levels.getByRole('button', { name: `${off} concurrent`, exact: true }).click()
  await page.getByTestId('bench-run-button').click()
  const run = page.getByTestId('bench-run')
  await expect(run).toHaveAttribute('data-status', 'completed', { timeout: 15_000 })
  await expect(run).toContainText('spark-01 (group: spark-01 + spark-02)')
})

test('the gateway benches every copy of a model and breaks the result down per copy', async ({ page }) => {
  await page.goto('/benchmarks?view=benches')
  await page.getByTestId('bench-node').click()
  await page.getByRole('option', { name: /gpt-oss-120b.*2 copies/ }).click()
  await expect(page).toHaveURL(/node=gateway%3Adep-gptoss120|node=gateway:dep-gptoss120/)
  await expect(page.getByTestId('bench-target')).toContainText('Through the gateway to all 2 copies')
  await expect(page.getByTestId('bench-tab-quality')).toBeDisabled()
  const levels = page.getByRole('toolbar', { name: 'Concurrency levels' })
  for (const off of ['1', '2', '3', '6', '8']) await levels.getByRole('button', { name: `${off} concurrent`, exact: true }).click()
  await page.getByTestId('bench-run-button').click()
  const run = page.getByTestId('bench-run')
  await expect(run).toHaveAttribute('data-status', 'completed', { timeout: 15_000 })
  await expect(run).toContainText('gateway → 2 nodes')
  const breakdown = page.getByTestId('copy-breakdown')
  await expect(breakdown).toContainText('Per copy at 4 streams')
  await expect(breakdown).toContainText('spark-03')
  await expect(breakdown).toContainText('spark-06')
})

test('a decode bench runs at the temperature and thinking picked, and the results say so', async ({ page }) => {
  await page.goto('/benchmarks?node=spark-03&kind=decode')
  const levels = page.getByRole('toolbar', { name: 'Concurrency levels' })
  for (const off of ['2', '3', '4', '6', '8']) await levels.getByRole('button', { name: `${off} concurrent`, exact: true }).click()
  const temperature = page.getByLabel('Temperature')
  await expect(temperature).toHaveValue('0')
  await temperature.fill('3')
  await expect(page.getByText('Temperature must be 0–2')).toBeVisible()
  await expect(page.getByTestId('bench-run-button')).toBeDisabled()
  await temperature.fill('1')
  await page.getByRole('switch', { name: 'Thinking' }).click()
  await page.getByRole('radio', { name: 'Prose' }).click()
  await page.getByTestId('bench-run-button').click()
  await expect(page.getByTestId('bench-run')).toHaveAttribute('data-status', 'completed', { timeout: 15_000 })
  await expect(page.getByTestId('bench-run')).toContainText('1 stream · 500 tok · Prose · T 1 · thinking')
  await expect(page.getByTestId('bench-history-row')).toContainText('T 1 · thinking')
})

test('leaderboard: ranked builds, detail, compare and the site-table export', async ({ page }) => {
  await page.goto('/benchmarks')
  const board = page.getByTestId('leaderboard')
  await expect(board.locator('tr[data-testid=lb-row]').first()).toBeVisible()
  await expect(board.locator('tr[data-testid=lb-row]')).toHaveCount(8)
  await expect(page.getByTestId('lb-picks')).toContainText('Top ZR Eval overall')
  // a tab ranks by its own measure; builds without it sit unranked at the bottom
  await page.getByTestId('lb-tab-speed').click()
  await expect(page).toHaveURL(/cat=speed/)
  // prose at T=1 sits beside code at T=0; a build measured before it existed shows a dash there, not a zero
  await expect(board.getByRole('columnheader', { name: 'Prose at T=1 (tok/s)' })).toBeVisible()
  await expect(board.locator('tr[data-testid=lb-row]', { hasText: 'gpt-oss 120B 2×' })).toContainText('44.5')
  await expect(board.locator('tr[data-testid=lb-row]', { hasText: 'gpt-oss 120B 1×' }).getByRole('cell').nth(5)).toHaveText('—')
  await page.getByTestId('lb-tab-overall').click()
  // detail
  await board.locator('tr[data-testid=lb-row]').first().getByRole('button').first().click()
  await expect(page.getByTestId('build-detail')).toBeVisible()
  await expect(page.getByTestId('scorecard')).toBeVisible()
  // compare + export
  await page.getByTestId('view-compare').click()
  await expect(page.getByTestId('compare')).toBeVisible()
  await page.getByTestId('export-table').click()
  const copied = await page.evaluate(() => navigator.clipboard.readText())
  expect(copied).toMatch(/^<Tbl n="1" wide caption="/)
  expect(copied).toContain('</Tbl>')
  // quick benches still reachable, and node links open them
  await page.getByTestId('view-benches').click()
  await expect(page.getByTestId('bench-target')).toBeVisible()
})

test('run full suite (simulated): stages advance, results land on the leaderboard; a broken build fails its gates', async ({ page }) => {
  test.setTimeout(120_000)
  await page.goto('/benchmarks?view=run')
  await expect(page.getByTestId('run-form')).toBeVisible()
  await expect(page.getByTestId('run-replicas')).toContainText('2 of 2 replicas idle')
  await page.getByRole('textbox', { name: 'Build name' }).fill('gpt-oss 120B demo run')
  await page.getByRole('textbox', { name: 'Base model' }).fill('gpt-oss 120B')
  await page.getByTestId('run-start').click()
  const live = page.getByTestId('run-live')
  await expect(live.getByTestId('run-status')).toHaveText('running')
  await expect(live.getByTestId('stage-speed')).toHaveAttribute('data-status', /running|done/, { timeout: 15_000 })
  await expect(live.getByTestId('run-status')).toHaveText('done', { timeout: 60_000 })
  await expect(live.getByTestId('stage-load')).toHaveAttribute('data-status', 'skipped')
  await expect(live.getByTestId('stage-load')).toContainText('AIPerf not installed')
  await expect(live.getByTestId('stage-tier2')).toHaveAttribute('data-status', 'done')
  // its row is on the leaderboard with no hand step
  await page.getByTestId('view-board').click()
  const row = page.getByTestId('leaderboard').locator('tr[data-testid=lb-row]', { hasText: 'gpt-oss 120B demo run' })
  await expect(row).toBeVisible()
  await page.getByTestId('lb-tab-speed').click()
  for (const i of [2, 5]) await expect(row.getByRole('cell').nth(i)).toHaveText(/^\d/)

  // negative control: the broken demo build fails the exact gate and Tier 2 never starts
  await page.getByTestId('view-run').click()
  await page.getByTestId('run-launcher').click()
  await page.getByRole('option', { name: /unsafe flag/ }).click()
  await page.getByRole('textbox', { name: 'Build name' }).fill('broken demo')
  await page.getByRole('textbox', { name: 'Base model' }).fill('Example 70B')
  await page.getByTestId('run-start').click()
  await expect(live.getByTestId('stage-gates')).toHaveAttribute('data-status', 'failed', { timeout: 30_000 })
  await expect(live.getByTestId('stage-gates')).toContainText('exact fail')
  await expect(live.getByTestId('stage-tier2')).toHaveAttribute('data-status', 'skipped')
  await expect(live.getByTestId('run-status')).toHaveText('done', { timeout: 30_000 })
})
