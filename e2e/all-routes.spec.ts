import { expect, test } from './fixtures.ts'

const ROUTES: [string, string][] = [
  ['/', 'Overview'], ['/nodes', 'Nodes'], ['/nodes/spark-01', 'spark-01'], ['/cooling', 'Cooling'], ['/gateway', 'Endpoint'], ['/deployments', 'Deployments'], ['/deployments/dep-qwen235', 'Qwen3 235B A22B Instruct'], ['/benchmarks', 'Benchmarks'],
  ['/network', 'Network'], ['/storage', 'Storage'], ['/usage', 'Usage'], ['/keys', 'API Keys'], ['/logs', 'Logs'], ['/jobs', 'Jobs'], ['/alerts', 'Alerts'], ['/updates', 'Updates'], ['/settings', 'Settings'], ['/sparkcode', 'SparkCode'], ['/claude', 'SparkCode'], ['/codex', 'SparkCode'], ['/omp', 'SparkCode'], ['/antigravity', 'SparkCode'], ['/kimi', 'SparkCode'], ['/grok', 'SparkCode'],
]

for (const theme of ['dark', 'light'] as const) {
  for (const [path, heading] of ROUTES) {
    test(`${path} renders in ${theme}`, async ({ page }) => {
      await page.addInitScript((t) => localStorage.setItem('sparkman-theme', t), theme)
      await page.goto(path)
      await expect(page.getByRole('heading', { level: 1 })).toContainText(heading)
      await expect(page.getByText('Couldn’t load data')).toHaveCount(0)
      await page.waitForTimeout(2500)
    })
  }
}
