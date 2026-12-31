import { chromium, type Browser, type BrowserContext, type Page } from '@playwright/test'
import { expect, test } from './fixtures.ts'

/** A browser that says yes when it is asked, and only remembers what it would show. */
async function pretend(context: BrowserContext) {
  await context.addInitScript(() => {
    const shown: Array<{ title: string; body?: string; tag?: string; it: Notification; closed: boolean }> = []
    class Pretend {
      static get permission() {
        return localStorage.getItem('test.permission') ?? 'default'
      }
      static async requestPermission() {
        localStorage.setItem('test.permission', 'granted')
        return 'granted'
      }
      onclose: (() => void) | null = null
      constructor(title: string, o: NotificationOptions = {}) {
        shown.push({ title, body: o.body, tag: o.tag, it: this as unknown as Notification, closed: false })
      }
      close() {
        const s = shown.find((x) => x.it === (this as unknown as Notification))
        if (s) s.closed = true
        this.onclose?.()
      }
    }
    Object.assign(window, { Notification: Pretend, shown })
  })
}

type Shown = { title: string; body?: string; closed: boolean }
/** What this tab has shown for one conversation: the other tests have theirs. */
const shownFor = (page: Page, session: string) =>
  page.evaluate((tag) => (window as unknown as { shown: Array<Shown & { tag?: string }> }).shown.filter((s) => s.tag === tag).map(({ title, body, closed }) => ({ title, body, closed })), `session:${session}`)

async function newSession(page: Page): Promise<string> {
  // it asks before it runs something, unless it is only looking things up
  const res = await page.request.post('/api/claude/sessions', { data: {} })
  return ((await res.json()) as { id: string }).id
}
const say = (page: Page, session: string, text: string) => page.request.post(`/api/claude/sessions/${session}/messages`, { data: { text } })

test('an answer calls somebody who isn’t looking, a click leads to it, and a silent conversation stays silent', async ({ page, context }) => {
  await pretend(context)
  await page.goto('/settings?section=notifications')
  await page.getByRole('switch', { name: 'Notifications in this browser' }).click()
  await expect(page.getByRole('switch', { name: 'Notifications in this browser' })).toBeChecked()
  await page.getByRole('button', { name: 'Send a test' }).click()
  await expect.poll(() => page.evaluate(() => (window as unknown as { shown: Shown[] }).shown.map((s) => s.body))).toContain('Notifications arrive here.')

  const id = await newSession(page)
  await say(page, id, 'What is the capital of Montana?')
  await expect.poll(() => shownFor(page, id)).toEqual([{ title: 'What is the capital of Montana? needs you', body: expect.stringMatching(/^Wants your OK: /) as unknown as string, closed: false }])

  // a click leads to it, without loading the page anew
  await page.evaluate((tag) => (window as unknown as { shown: Array<{ tag?: string; it: Notification }> }).shown.find((s) => s.tag === tag)?.it.onclick?.(new Event('click')), `session:${id}`)
  await expect(page).toHaveURL(new RegExp(`/sparkcode\\?session=${id}`))
  await expect(page.getByTestId('user-message')).toContainText('capital of Montana')
  expect((await shownFor(page, id))[0].closed).toBe(true)
  await page.getByTestId('permission-card').getByRole('button', { name: 'Approve' }).click()
  await expect(page.getByTestId('turn-end')).toHaveCount(1)
  // somebody is looking at this one
  expect(await shownFor(page, id)).toHaveLength(1)
  await page.goto('/nodes')
  await say(page, id, 'hottest?')
  await expect.poll(() => shownFor(page, id)).toEqual([{ title: 'What is the capital of Montana? answered', body: expect.stringMatching(/\w/) as unknown as string, closed: false }])

  // another tab shows the conversation: whoever has the notifications stays quiet
  const other = await context.newPage()
  await other.goto(`/claude?session=${id}`)
  await expect(other.getByTestId('turn-end')).toHaveCount(2)
  await page.goto('/nodes')
  await say(page, id, 'hottest now?')
  await expect(other.getByTestId('turn-end')).toHaveCount(3)
  await page.waitForTimeout(500)
  expect(await shownFor(page, id)).toEqual([])
  expect(await shownFor(other, id)).toEqual([])

  // and with the bell, also when nobody looks
  await other.getByRole('button', { name: 'Mute this conversation' }).click()
  await expect(other.getByRole('button', { name: 'Unmute this conversation' })).toBeVisible()
  await other.goto('/settings?section=notifications')
  await expect(other.getByText('What is the capital of Montana?')).toBeVisible()
  await say(page, id, 'hottest by now?')
  await expect.poll(async () => ((await (await page.request.get(`/api/claude/sessions/${id}`)).json()) as { events: Array<{ event: { kind: string } }> }).events.filter((e) => e.event.kind === 'turn_end').length).toBe(4)
  await page.waitForTimeout(500)
  expect([...(await shownFor(page, id)), ...(await shownFor(other, id))]).toEqual([])
  await other.getByRole('button', { name: 'Unmute' }).click()
  await expect(other.getByText('Silent conversations')).toHaveCount(0)
})

test('what rings is the same on every device', async ({ page, browser }) => {
  await page.goto('/settings?section=notifications')
  const warnings = page.getByRole('switch', { name: 'Warnings' })
  await expect(warnings).not.toBeChecked()
  await warnings.click()
  await expect(warnings).toBeChecked()
  const phone = await browser.newContext({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } })
  const other = await phone.newPage()
  await other.goto('/settings?section=notifications')
  await expect(other.getByRole('switch', { name: 'Warnings' })).toBeChecked()
  await phone.close()
  await warnings.click()
  await expect(warnings).not.toBeChecked()
})

test('the Mac app shows them itself, and can go to a page', async ({ page }) => {
  await page.addInitScript(() => Object.assign(window, { sparkmanApp: { notices: true } }))
  await page.goto('/settings?section=notifications')
  await expect(page.getByText('Notifications in this app')).toBeVisible()
  await expect(page.getByRole('switch', { name: 'Notifications in this browser' })).toHaveCount(0)
  await page.evaluate(() => (window as unknown as { sparkman: { open: (path: string) => void } }).sparkman.open('/alerts'))
  await expect(page).toHaveURL(/\/alerts/)
  // the details of an incident have an address, which is where a notification leads
  await page.getByTestId('incident-row').first().click()
  await expect(page).toHaveURL(/\/alerts\?incident=/)
  await page.keyboard.press('Escape')
  await expect(page).toHaveURL(/\/alerts$/)
})

test('of two conversations side by side, neither calls somebody who looks at them', async ({ page, context }) => {
  await pretend(context)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/settings?section=notifications')
  await page.getByRole('switch', { name: 'Notifications in this browser' }).click()
  await expect(page.getByRole('switch', { name: 'Notifications in this browser' })).toBeChecked()
  const [a, b] = [await newSession(page), await newSession(page)]
  await page.goto(`/claude?session=${a}&beside=${b}`)
  await expect(page.getByTestId('pane')).toHaveCount(2)
  await say(page, b, 'which disks are almost full?')
  await expect(page.locator('[data-testid=pane][data-place="1"]').getByTestId('turn-end')).toHaveCount(1)
  await page.waitForTimeout(500)
  expect(await shownFor(page, b)).toEqual([])
  // a narrow window shows only the other one
  await page.setViewportSize({ width: 1100, height: 900 })
  await expect(page.locator('[data-testid=pane][data-place="1"]')).toBeHidden()
  await say(page, b, 'and now, almost full?')
  await expect.poll(() => shownFor(page, b)).toHaveLength(1)
})

/** A phone that lets itself be called; its keys are real, and nobody calls the address. */
async function phone(browser: Browser, { apple }: { apple?: 'safari' | 'home-screen' } = {}) {
  const context = await browser.newContext({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 }, permissions: ['notifications'] })
  await context.addInitScript((standalone) => {
    if (standalone !== null) Object.defineProperty(navigator, 'standalone', { value: standalone })
    const name = 'test.subscription'
    const kept = () => {
      const s = JSON.parse(localStorage.getItem(name) ?? 'null') as { endpoint: string; keys: object; key: number[] } | null
      return s && { endpoint: s.endpoint, options: { applicationServerKey: new Uint8Array(s.key).buffer }, toJSON: () => ({ endpoint: s.endpoint, expirationTime: null, keys: s.keys }), unsubscribe: async () => (localStorage.removeItem(name), true) }
    }
    PushManager.prototype.getSubscription = async () => kept() as unknown as PushSubscription
    PushManager.prototype.subscribe = async (o) => {
      const pair = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as CryptoKeyPair
      const text = (b: ArrayBuffer | Uint8Array<ArrayBuffer>) => btoa(String.fromCharCode(...new Uint8Array(b))).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
      const keys = { p256dh: text(await crypto.subtle.exportKey('raw', pair.publicKey)), auth: text(crypto.getRandomValues(new Uint8Array(16))) }
      localStorage.setItem(name, JSON.stringify({ endpoint: `https://web.push.apple.com/${crypto.randomUUID()}`, keys, key: [...(o!.applicationServerKey as Uint8Array)] }))
      return kept() as unknown as PushSubscription
    }
  }, apple === undefined ? null : apple === 'home-screen')
  return context
}

test('a phone lets the host call it, shows what it is told, and goes where that leads', async ({ baseURL }) => {
  // the smaller Chromium the other tests run in never allows notifications
  const browser = await chromium.launch({ channel: 'chromium' })
  const context = await phone(browser, { apple: 'home-screen' })
  const page = await context.newPage()
  const calls: Array<{ method: string; status: number; body: string | null }> = []
  page.on('response', (r) => {
    if (new URL(r.url()).pathname === '/api/notices/push') calls.push({ method: r.request().method(), status: r.status(), body: r.request().postData() })
  })
  await page.goto(`${baseURL}/settings?section=notifications`)
  const here = page.getByRole('switch', { name: 'Notifications on this phone' })
  await expect(here).not.toBeChecked()
  await expect(page.getByText('Also while SparkMan is closed.')).toBeVisible()
  await here.click()
  await expect(here).toBeChecked()
  await expect.poll(() => calls.filter((c) => c.method === 'POST').map((c) => c.status)).toContain(200)
  const address = (JSON.parse(calls.find((c) => c.method === 'POST')!.body!) as { endpoint: string }).endpoint

  // each time it is opened it says again where it can be called: at the same address
  calls.length = 0
  await page.reload()
  await expect(here).toBeChecked()
  await expect.poll(() => calls.filter((c) => c.method === 'POST').map((c) => (JSON.parse(c.body!) as { endpoint: string }).endpoint)).toEqual([address])

  // it is in the list, on every device, and can be taken off it: then it stays off when it says again that it is there
  await expect(page.getByText('this one')).toBeVisible()
  const web = await (await browser.newContext()).newPage()
  await web.goto(`${baseURL}/settings?section=notifications`)
  await expect(web.getByText('Added today')).toBeVisible()
  await expect(web.getByText('this one')).toHaveCount(0)
  await web.getByRole('button', { name: 'Remove Phone' }).click()
  await expect(web.getByText('None yet')).toBeVisible()
  await page.reload()
  await expect(here).not.toBeChecked()
  await expect(page.getByText('None yet')).toBeVisible()
  await here.click()
  await expect(here).toBeChecked()
  await expect(page.getByText('this one')).toBeVisible()
  const next = await page.evaluate(() => (JSON.parse(localStorage.getItem('test.subscription')!) as { endpoint: string }).endpoint)

  // the worker shows what comes in
  const cdp = await context.newCDPSession(page)
  let registrationId = ''
  cdp.on('ServiceWorker.workerRegistrationUpdated', ({ registrations }) => (registrationId = registrations[0]?.registrationId ?? registrationId))
  await cdp.send('ServiceWorker.enable')
  await expect.poll(() => registrationId).not.toBe('')
  const deliver = (what: object) => cdp.send('ServiceWorker.deliverPushMessage', { origin: new URL(page.url()).origin, registrationId, data: JSON.stringify(what) })
  const shown = () => page.evaluate(async () => (await (await navigator.serviceWorker.ready).getNotifications()).map((n) => ({ title: n.title, body: n.body, tag: n.tag, path: (n.data as { path: string }).path })))
  await deliver({ title: 'Disks answered', body: 'One.', path: '/sparkcode?session=a', about: 'session:a' })
  await expect.poll(shown).toEqual([{ title: 'Disks answered', body: 'One.', tag: 'session:a', path: '/sparkcode?session=a' }])
  await deliver({ title: 'Disks answered', body: 'Two.', path: '/sparkcode?session=a', about: 'session:a', quiet: true })
  await expect.poll(async () => (await shown()).map((n) => n.body)).toEqual(['Two.'])

  // a tap: the page goes there itself
  await page.evaluate(() => ((window as unknown as { old: boolean }).old = true))
  await context.serviceWorkers()[0].evaluate(async () => {
    const sw = self as unknown as { registration: ServiceWorkerRegistration; dispatchEvent: (e: Event) => void }
    const [n] = await sw.registration.getNotifications()
    Object.assign(n.data as object, { path: '/alerts' })
    sw.dispatchEvent(new (self as unknown as { NotificationEvent: new (type: string, o: object) => Event }).NotificationEvent('notificationclick', { notification: n }))
  })
  await expect(page).toHaveURL(/\/alerts$/)
  expect(await page.evaluate(() => (window as unknown as { old?: boolean }).old)).toBe(true)
  expect(await shown()).toEqual([])

  await page.goto(`${baseURL}/settings?section=notifications`)
  calls.length = 0
  await here.click()
  await expect(here).not.toBeChecked()
  expect(calls.filter((c) => c.method === 'DELETE')).toEqual([{ method: 'DELETE', status: 200, body: JSON.stringify({ endpoint: next }) }])
  await browser.close()
})

test('an iPhone says what to do first in Safari, and SparkMan can be put on the Home Screen', async ({ browser, request }) => {
  const context = await phone(browser, { apple: 'safari' })
  const page = await context.newPage()
  await page.goto('/settings?section=notifications')
  await expect(page.getByText('tap Share, then Add to Home Screen')).toBeVisible()
  await expect(page.getByRole('switch', { name: 'Notifications on this phone' })).toBeDisabled()
  const href = await page.locator('link[rel=manifest]').getAttribute('href')
  const res = await request.get(href!)
  expect(res.headers()['content-type']).toContain('application/manifest+json')
  const manifest = (await res.json()) as { display: string; icons: Array<{ src: string }> }
  expect(manifest.display).toBe('standalone')
  for (const { src } of manifest.icons) expect((await request.get(src)).headers()['content-type']).toBe('image/png')
  await context.close()
})

test('a conversation that is open on a phone doesn’t ring there, also when nobody has tapped the page yet', async ({ browser, baseURL }) => {
  const context = await phone(browser)
  // notifications are on there
  await context.addInitScript(() => {
    localStorage.setItem('sparkman.notices', 'on')
    Object.defineProperty(Notification, 'permission', { get: () => 'granted' })
  })
  // an iPhone says so until somebody taps
  await context.addInitScript(() => (document.hasFocus = () => false))
  const page = await context.newPage()
  // the host would really call it
  await page.route('**/api/notices/push', (r) => (r.request().method() === 'POST' ? r.fulfill({ json: { ok: true } }) : r.continue()))
  const told: string[] = []
  page.on('request', (r) => {
    if (r.method() === 'POST' && /\/api\/(notices\/seen|claude\/marks\/)/.test(r.url())) told.push(`${new URL(r.url()).pathname} ${r.postData()}`)
  })
  const listens = page.waitForRequest(/\/api\/notices\/stream/)
  await page.goto(`${baseURL}/nodes`)
  await listens
  const [open, other] = [await newSession(page), await newSession(page)]
  await page.goto(`${baseURL}/claude?session=${open}`)
  await say(page, other, 'hottest?')
  await say(page, open, 'which disks are almost full?')
  await expect(page.getByTestId('turn-end')).toHaveCount(1)
  // both ways: the answer to the host when it tells, and the mark in the list
  await expect.poll(() => told).toContain(`/api/notices/seen {"about":"session:${open}"}`)
  await expect.poll(() => told).toContain(`/api/claude/marks/${open} {"seen":true}`)
  expect(told.filter((t) => t.includes(other))).toEqual([])
  await context.close()
})
