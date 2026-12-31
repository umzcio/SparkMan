import { expect, test } from './fixtures.ts'

test('theme switch persists across reloads', async ({ page }) => {
  await page.goto('/settings')
  await page.getByRole('radio', { name: 'Light' }).click()
  await expect(page.locator('html')).not.toHaveClass(/dark/)
  await page.reload()
  await expect(page.locator('html')).not.toHaveClass(/dark/)
  await page.getByRole('radio', { name: 'Dark' }).click()
  await expect(page.locator('html')).toHaveClass(/dark/)
})

test('injected offline node shows offline state', async ({ page }) => {
  await page.goto('/settings?section=simulator')
  await page.getByRole('combobox', { name: 'Take a node offline' }).click()
  await page.getByRole('option', { name: 'spark-03' }).click()
  // navigate client-side: a full reload would reset the in-memory simulator
  await page.getByRole('link', { name: 'Nodes', exact: true }).click()
  await page.getByTestId('filter-offline').click()
  await expect(page.getByTestId('node-row')).toHaveCount(1)
  await page.getByTestId('node-row').click()
  await expect(page.getByTestId('node-status')).toHaveText('Offline')
  await expect(page.getByTestId('chart-GPU utilization')).toContainText('—')
  await expect(page.getByTestId('alert-count')).toHaveText('2')
})

test('failed API requests show the error state with retry', async ({ page }) => {
  await page.goto('/settings?section=simulator')
  await page.getByRole('switch', { name: 'Fail API requests' }).click()
  await expect(page.getByRole('switch', { name: 'Fail API requests' })).toBeChecked()
  await page.getByRole('link', { name: 'Deployments', exact: true }).click()
  await expect(page.getByText('Couldn’t load data')).toHaveCount(1)
  await expect(page.getByText('Simulated API failure (Settings → Simulator)').first()).toBeVisible()
  await page.getByRole('link', { name: 'Settings', exact: true }).click()
  await page.getByTestId('settings-nav-simulator').click()
  await expect(page.getByRole('switch', { name: 'Fail API requests' })).toBeChecked()
  await page.getByRole('switch', { name: 'Fail API requests' }).click()
  await expect(page.getByRole('switch', { name: 'Fail API requests' })).not.toBeChecked()
  await page.getByRole('link', { name: 'Deployments', exact: true }).click()
  await expect(page.getByTestId('deployment-row').first()).toBeVisible()
})

test('injected gateway errors show on the endpoint page', async ({ page }) => {
  await page.goto('/settings?section=simulator')
  await page.getByRole('switch', { name: 'Gateway 5xx errors' }).click()
  await page.getByRole('link', { name: 'Endpoint', exact: true }).click()
  await expect(page.getByTestId('tile-errors')).toContainText(/\D([5-9]|1\d)\.\d%/)
})

test('the theme can follow the device', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' })
  await page.goto('/settings')
  await expect(page.locator('html')).toHaveClass(/dark/)
  await page.getByRole('radio', { name: 'Automatic' }).click()
  await expect(page.locator('html')).not.toHaveClass(/dark/)
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect(page.locator('html')).toHaveClass(/dark/)
  await expect(page.getByTestId('settings-nav-general')).toContainText('Automatic, °C')
})

test('settings sections navigate, stay in the URL, and say how they stand', async ({ page }) => {
  await page.goto('/settings')
  await expect(page.getByRole('heading', { level: 2, name: 'General' })).toBeVisible()
  await expect(page.getByTestId('settings-nav-sparks')).toContainText('12 connected')
  await page.getByTestId('settings-nav-sparks').click()
  await expect(page).toHaveURL(/section=sparks/)
  await expect(page.getByTestId('settings-hosts').getByRole('listitem')).toHaveCount(12)
  await page.getByTestId('settings-nav-sparkcode').click()
  await expect(page.locator('[data-host=""] [data-agent="claude"]')).toBeVisible()
  await page.reload()
  await expect(page.getByTestId('settings-nav-sparkcode')).toHaveAttribute('aria-current', 'page')
  await expect(page.getByTestId('settings-nav-sparkcode')).toContainText(/\d updates/)
  // links from before they had these names
  for (const [was, now] of [['fleet', 'Sparks'], ['claude-codex', 'SparkCode'], ['hosts', 'SparkCode'], ['appearance', 'General']]) {
    await page.goto(`/settings?section=${was}`)
    await expect(page.getByRole('heading', { level: 2, name: now })).toBeVisible()
  }
  await page.getByTestId('settings-nav-about').click()
  await expect(page.getByTestId('about-hero')).toContainText(/SparkMan \d+\.\d+\.\d+/)
  await expect(page.getByTestId('about-hero')).toContainText('Running since today')
})

test('request logs: fewer days ask first, more don’t', async ({ page }) => {
  await page.goto('/settings?section=gateway')
  const state = page.getByTestId('settings-nav-gateway')
  await expect(page.getByRole('radio', { name: '30 days' })).toBeChecked()
  await page.getByRole('radio', { name: '7 days' }).click()
  const ask = page.getByRole('alert').filter({ hasText: 'older than 7 days' })
  await expect(ask).toBeVisible()
  await expect(state).toContainText('Logs 30 days')
  await ask.getByRole('button', { name: 'Cancel' }).click()
  await expect(ask).toHaveCount(0)
  await expect(page.getByRole('radio', { name: '30 days' })).toBeChecked()
  await page.getByRole('radio', { name: '7 days' }).click()
  await ask.getByRole('button', { name: 'Delete and keep 7 days' }).click()
  await expect(state).toContainText('Logs 7 days')
  await expect(ask).toHaveCount(0)
  await page.getByRole('radio', { name: '90 days' }).click()
  await expect(state).toContainText('Logs 90 days')
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })

  test('there is a list first, and back leads to it', async ({ page }) => {
    await page.goto('/settings')
    await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible()
    await expect(page.getByRole('radio', { name: 'Dark' })).toHaveCount(0)
    await page.getByTestId('settings-nav-notifications').click()
    await expect(page.getByRole('heading', { level: 1, name: 'Notifications' })).toBeVisible()
    await expect(page.getByTestId('settings-nav-general')).toHaveCount(0)
    // the switch is beside its text, not below it
    const [text, control] = await Promise.all([page.getByText('Warnings', { exact: true }).boundingBox(), page.getByRole('switch', { name: 'Warnings' }).boundingBox()])
    expect(control!.x).toBeGreaterThan(300)
    expect(Math.abs(control!.y - text!.y)).toBeLessThan(30)
    // the step back of the browser, and the one on the page
    await page.goBack()
    await expect(page.getByTestId('settings-nav-general')).toBeVisible()
    await page.getByTestId('settings-nav-gateway').click()
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    await expect(page.getByTestId('settings-nav-general')).toBeVisible()
    await expect(page).toHaveURL(/\/settings$/)
    // from a link right into a section there is a way to the list, too
    await page.goto('/settings?section=sparkcode')
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    await expect(page.getByTestId('settings-nav-general')).toBeVisible()
  })

  test('a long login, and the long name of a silent conversation, stay clear of the buttons beside them', async ({ page }) => {
    await page.route('**/api/auth/session', (r) => r.fulfill({ json: { authEnabled: true, user: 'somebody.with-a-long-name@subdomain.example.com' } }))
    const id = `muted-${'x'.repeat(60)}`
    await page.route('**/api/notices/settings', async (r) => r.fulfill({ json: { ...((await (await r.fetch()).json()) as object), muted: [id] } }))
    for (const [section, button] of [['', 'Sign out'], ['?section=notifications', 'Unmute']]) {
      await page.goto(`/settings${section}`)
      const control = page.getByRole('button', { name: button, exact: true })
      await expect(control).toBeVisible()
      const over = await control.evaluate((b) => {
        const text = document.createRange()
        text.selectNodeContents(b.parentElement!.previousElementSibling!)
        return text.getBoundingClientRect().right - b.getBoundingClientRect().left
      })
      expect(over, button).toBeLessThanOrEqual(0)
    }
  })

  test('no section scrolls sideways', async ({ page }) => {
    for (const s of ['general', 'notifications', 'sparkcode', 'gateway', 'sparks', 'simulator', 'about']) {
      await page.goto(`/settings?section=${s}`)
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
      await page.waitForLoadState('networkidle')
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), s).toBeLessThanOrEqual(0)
    }
  })
})
