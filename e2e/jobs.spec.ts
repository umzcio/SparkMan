import { expect, test } from './fixtures.ts'

const SUITE = /Atlas 2x: agent suite again/

test('running jobs come first, with progress and time left', async ({ page }) => {
  await page.goto('/jobs')
  const rows = page.getByTestId('job-running')
  await expect(rows).toHaveCount(3)
  const suite = rows.filter({ hasText: SUITE })
  await expect(suite).toContainText('38 of 89')
  await expect(suite).toContainText(/\d+–\d+ h/)
  await expect(suite).toContainText('agent suite, part 2 of 2')
  await expect(suite).toContainText(/last result \d+m ago/)
  // one that says nothing shows its last line, and when it wrote it
  const waiting = rows.filter({ hasText: 'waits for the copy' })
  await expect(waiting).toContainText('waiting for /srv/stage/nova.done')
  await expect(waiting).toContainText('Last output 6h ago')
  await expect(page.getByTestId('status-line')).toContainText('3 jobs running')
})

test('finished jobs are searched, filtered and paged, and the back button keeps that', async ({ page }) => {
  await page.goto('/jobs')
  const rows = page.getByTestId('job-row')
  await expect(rows).toHaveCount(50)
  await page.getByRole('button', { name: /^Show \d+ more$/ }).click()
  await expect(rows).toHaveCount(67)

  await page.getByRole('combobox', { name: 'Result' }).click()
  await page.getByRole('option', { name: 'Stopped' }).click()
  await expect(page.getByTestId('finished-count')).toHaveText(/^\d+ of 67 jobs$/)
  await expect(rows.first()).toHaveAttribute('data-state', 'stopped')
  await page.getByRole('combobox', { name: 'Project' }).click()
  await page.getByRole('option', { name: /^Atlas/ }).click()
  await expect(rows.first()).toContainText('54 of 89')
  await expect(rows.filter({ hasNotText: 'Atlas' })).toHaveCount(0)

  await rows.first().getByRole('link').click()
  await expect(page).toHaveURL(/\/jobs\/job-/)
  await page.goBack()
  await expect(page).toHaveURL(/project=atlas/)
  await expect(rows.first()).toContainText('Atlas')

  await page.getByRole('button', { name: 'Clear' }).click()
  const search = page.getByRole('searchbox', { name: 'Search finished jobs' })
  await search.fill('nova speed')
  await expect(rows.filter({ hasNotText: 'speed suite' })).toHaveCount(0)
  await expect(page).toHaveURL(/q=nova/)
  await search.fill('nothing like this')
  await expect(page.getByText('No finished job matches')).toBeVisible()
  // the running ones stay
  await expect(page.getByTestId('job-running')).toHaveCount(3)
})

test('a job has a page with its own log, what it printed and its command', async ({ page }) => {
  await page.goto('/jobs')
  await page.getByRole('link', { name: SUITE }).click()
  await expect(page.getByRole('heading', { level: 1 })).toContainText(SUITE)
  await expect(page.getByTestId('tile-results')).toContainText('38 of 89')
  await expect(page.getByTestId('tile-left')).toContainText('at the pace so far')
  const log = page.getByTestId('job-log')
  await expect(log).toContainText('/srv/evals/atlas-2x/run.log')
  await expect(page.getByTestId('job-output')).toContainText('task 38/89')
  await page.getByRole('radio', { name: 'Command output' }).click()
  await expect(page.getByTestId('job-output')).toContainText('server ready after 6m 40s')
  await expect(page.getByTestId('job-output')).not.toContainText('task 38/89')
  await expect(page.getByTestId('job-command')).toContainText('bash chains/atlas-agent.sh --tasks 89 --parallel 6')
})

test('output keeps coming while a job runs', async ({ page }) => {
  await page.goto('/jobs')
  await page.getByRole('link', { name: 'decode benchmark (4 nodes)' }).click()
  const output = page.getByTestId('job-output')
  await expect(output).toContainText('warming up')
  // its progress bar redraws in place
  const before = await output.textContent()
  await expect(output).not.toHaveText(before!)
  await expect(page.getByTestId('tile-output')).toContainText('just now')
})

test('links from before jobs had pages still work, and an unknown job says so', async ({ page }) => {
  await page.goto('/jobs')
  const href = (await page.getByRole('link', { name: SUITE }).getAttribute('href'))!
  const id = href.split('/').pop()!
  await page.goto(`/jobs?id=${id}`)
  await expect(page).toHaveURL(new RegExp(`/jobs/job-`))
  await page.goto('/jobs/job-none-000000')
  await expect(page.getByRole('heading', { level: 1, name: 'Job not found' })).toBeVisible()
  await page.getByRole('link', { name: 'Back to jobs' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Jobs' })).toBeVisible()
})
