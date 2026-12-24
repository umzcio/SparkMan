import type { Page } from '@playwright/test'
import { expect, test } from './fixtures.ts'

async function newSession(page: Page) {
  await page.goto('/claude')
  await page.getByRole('button', { name: 'New session' }).first().click()
  await page.getByRole('button', { name: 'Start session' }).click()
  await expect(page).toHaveURL(/session=/)
  // the dialog's hidden native <select> lingers during its exit animation; wait it out
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByRole('textbox', { name: 'Message Claude' })).toBeFocused()
}

async function send(page: Page, text: string) {
  const box = page.getByRole('textbox', { name: 'Message Claude' })
  await box.fill(text)
  await box.press('Enter')
}

test('chat streams, asks permission, runs the tool after approval and reports cost', async ({ page }) => {
  await newSession(page)
  await send(page, 'How full is the root disk?')
  await expect(page.getByTestId('user-message')).toHaveText('How full is the root disk?')
  await expect(page.getByTestId('assistant-message').first()).toContainText("I'll check that for you.")
  const perm = page.getByTestId('permission-card')
  await expect(perm).toContainText('Claude wants to use Bash')
  await expect(perm).toContainText('df -h /')
  await expect(page.getByTestId('step')).toHaveCount(0)
  await perm.getByRole('button', { name: 'Approve' }).click()
  await expect(perm).toContainText('Approved')
  await expect(page.getByTestId('assistant-message').last()).toContainText('Root filesystem is 42% full (2.1 TB free).')
  await expect(page.getByTestId('turn-end')).toContainText('$0.01')
  // one line for the command, by what it is for; the rest is a click away
  const step = page.getByTestId('step')
  await expect(step).toContainText('Check root filesystem usage')
  await expect(step).not.toContainText('df -h /')
  await step.getByRole('button').click()
  await expect(step).toContainText('df -h /')
  await expect(step).toContainText('/dev/nvme0n1p2')
  await expect(page.getByTestId('session-item').filter({ hasText: 'How full is the root disk?' })).toBeVisible()
})

test('denying a tool call is reported back to Claude', async ({ page }) => {
  await newSession(page)
  await send(page, 'check the disk')
  const perm = page.getByTestId('permission-card')
  await perm.getByRole('button', { name: 'Deny' }).click()
  await expect(perm).toContainText('Denied')
  await expect(page.getByTestId('assistant-message').last()).toContainText("Okay — I won't run that.")
})

test('bypass mode needs confirmation and then skips prompts', async ({ page }) => {
  await newSession(page)
  await page.getByRole('combobox', { name: 'Permission mode' }).click()
  await page.getByRole('option', { name: /Bypass/ }).click()
  await expect(page.getByRole('heading', { name: 'Bypass all permission checks?' })).toBeVisible()
  await page.getByRole('button', { name: 'Enable bypass' }).click()
  await expect(page.getByRole('combobox', { name: 'Permission mode' })).toHaveText('Bypass')
  await send(page, 'check the disk')
  await expect(page.getByTestId('assistant-message').last()).toContainText('Root filesystem is 42% full')
  await expect(page.getByTestId('permission-card')).toHaveCount(0)
})

async function pickMode(page: Page, name: RegExp) {
  await page.getByRole('combobox', { name: 'Permission mode' }).click()
  await page.getByRole('option', { name }).click()
}

test('reloading the page replays the conversation', async ({ page }) => {
  await newSession(page)
  await pickMode(page, /Don't ask/)
  await send(page, 'check only please')
  await expect(page.getByTestId('turn-end')).toBeVisible()
  await page.reload()
  await expect(page.getByTestId('user-message')).toHaveText('check only please')
  await expect(page.getByTestId('assistant-message').last()).toContainText("Okay — I won't run that.")
  await expect(page.getByRole('combobox', { name: 'Permission mode' })).toHaveText("Don't ask")
})

test('slash menu lists commands and skills, and command output lands in the chat', async ({ page }) => {
  await newSession(page)
  const box = page.getByRole('textbox', { name: 'Message Claude' })
  await box.fill('/')
  const menu = page.getByTestId('slash-menu')
  await expect(menu).toContainText('/compact')
  await expect(menu.getByRole('option', { name: /deploy-check/ })).toContainText('skill')
  await expect(menu).not.toContainText('/exit')
  await box.fill('/co')
  await expect(menu.getByRole('option').first()).toContainText('/compact')
  await box.press('ArrowDown')
  await box.press('Enter')
  await expect(box).toHaveValue('/cost ')
  await box.press('Enter')
  await expect(page.getByTestId('command-output')).toContainText('Total cost')
})

test('answers a question from Claude', async ({ page }) => {
  await newSession(page)
  await send(page, 'ask me which disk')
  const card = page.getByTestId('question-card')
  await expect(card).toContainText('Which disk should I check?')
  await card.getByRole('radio', { name: /Data/ }).click()
  await page.getByRole('button', { name: 'Submit answers' }).click()
  await expect(page.getByTestId('assistant-message').last()).toContainText('You picked Data.')
})

test('approves a plan and switches to auto-accept edits', async ({ page }) => {
  await newSession(page)
  await pickMode(page, /Plan/)
  await send(page, 'plan the disk check')
  await expect(page.getByTestId('plan-card')).toContainText('Report anything over 80%')
  await page.getByRole('button', { name: 'Approve & auto-accept edits' }).click()
  await expect(page.getByRole('combobox', { name: 'Permission mode' })).toHaveText('Accept edits')
  await expect(page.getByTestId('assistant-message').last()).toContainText('Plan approved')
})

test('shows an edit diff for approval, todos, thinking and a follow-up suggestion', async ({ page }) => {
  await newSession(page)
  await send(page, 'think, then edit the config')
  const perm = page.getByTestId('permission-card')
  await expect(perm.getByTestId('diff-view')).toContainText('replicas: 3')
  await perm.getByRole('button', { name: 'Approve' }).click()
  await expect(page.getByTestId('assistant-message').last()).toContainText('Replicas are now 3.')
  await page.getByTestId('thinking').getByRole('button').click()
  await expect(page.getByTestId('thinking')).toContainText('df is the quickest check')
  await page.getByTestId('suggestion').click()
  await expect(page.getByRole('textbox', { name: 'Message Claude' })).toHaveValue('Check /data too')

  await page.getByTestId('model-menu').click()
  await page.getByRole('switch', { name: 'Show thinking' }).click()
  await expect(page.getByTestId('thinking')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await send(page, 'make a todo list')
  await expect(page.getByTestId('todo-list').first()).toContainText('Rotating old logs')
})

test('switches model and effort, inspects context, and manages MCP, skills and tasks from the session panel', async ({ page }) => {
  await newSession(page)
  await expect(page.getByPlaceholder('Describe a task or ask a question')).toBeVisible()
  const model = page.getByTestId('model-menu')
  await expect(model).toHaveText('Opus 5.5')
  await model.click()
  // the one that only says "Default" is the same as one with a name
  await expect(page.getByRole('radio', { name: /Default/ })).toHaveCount(0)
  await expect(page.getByRole('radio', { name: /Opus 5\.5/ })).toBeChecked()
  await expect(page.getByRole('radio', { name: /Opus 4\.8/ })).toHaveCount(0)
  await page.getByRole('button', { name: 'More models' }).click()
  await expect(page.getByRole('radio', { name: /Opus 4\.8/ })).toBeVisible()
  await page.getByRole('radio', { name: 'xHigh' }).click()
  await expect(model).toHaveText('Opus 5.5xHigh')
  await page.getByRole('radio', { name: /Sonnet/ }).click()
  await expect(model).toContainText('Sonnet 5.5')
  await page.reload()
  await expect(model).toHaveText('Sonnet 5.5xHigh')

  await page.getByTestId('context-meter').click()
  await expect(page.getByTestId('context-breakdown')).toContainText('System tools')
  await page.keyboard.press('Escape')

  await page.getByRole('button', { name: 'Session details' }).click()
  await expect(page.getByTestId('plan-usage')).toContainText('34%')
  await page.getByRole('tab', { name: 'MCP' }).click()
  const mcp = page.getByTestId('mcp-list')
  await expect(mcp).toContainText('needs-auth')
  await mcp.getByRole('switch', { name: 'Enable github' }).click()
  await expect(mcp).toContainText('disabled')
  await page.getByRole('tab', { name: 'Skills' }).click()
  await expect(page.getByTestId('skills-list')).toContainText('/deploy-check')
  await expect(page.getByTestId('agents-list')).toContainText('Explore')
  await page.keyboard.press('Escape')

  await pickMode(page, /Bypass/)
  await page.getByRole('button', { name: 'Enable bypass' }).click()
  await send(page, 'run a background task')
  await page.getByRole('button', { name: 'Session details' }).click()
  await page.getByRole('tab', { name: /Tasks/ }).click()
  const tasks = page.getByTestId('tasks-list')
  await expect(tasks).toContainText('Survey GPU memory')
  await expect(tasks).toContainText(/completed|running/)
})

test('rewinds files after previewing, and forks a session from a finished turn', async ({ page }) => {
  await newSession(page)
  await pickMode(page, /Accept edits/)
  await send(page, 'edit the config')
  await expect(page.getByTestId('turn-end')).toBeVisible()

  await page.getByTestId('user-message').hover()
  await page.getByTestId('rewind-button').click()
  await expect(page.getByTestId('rewind-preview')).toContainText('/srv/sparkman/notes.md')
  await page.getByRole('button', { name: 'Rewind files' }).click()
  await expect(page.getByTestId('notice').last()).toContainText('Rewound 1 file')

  const before = page.url()
  await page.getByTestId('turn-end').hover()
  await page.getByTestId('fork-button').click()
  await expect(page).not.toHaveURL(before)
  await expect(page.getByTestId('session-item').filter({ hasText: '(fork)' })).toBeVisible()
  await expect(page.getByTestId('user-message')).toHaveText('edit the config')
  await send(page, 'check the disk')
  await expect(page.getByTestId('permission-card').last()).toContainText('df -h /')
})

test('attaches pictures and other files, picked or dropped, and shows them in the chat', async ({ page }) => {
  await newSession(page)
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
  await page.locator('input[type=file]').setInputFiles({ name: 'dot.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') })
  const waiting = page.getByTestId('attachments')
  await expect(waiting.getByRole('img', { name: 'dot.png' })).toBeVisible()

  const dropped = await page.evaluateHandle(() => {
    const d = new DataTransfer()
    d.items.add(new File(['a,b\n1,2\n'], 'rates.csv', { type: 'text/csv' }))
    d.items.add(new File(['x'], 'wrong.txt', { type: 'text/plain' }))
    return d
  })
  const box = page.getByRole('textbox', { name: 'Message Claude' })
  await box.dispatchEvent('dragenter', { dataTransfer: dropped })
  await expect(page.getByTestId('drop-here')).toBeVisible()
  await box.dispatchEvent('drop', { dataTransfer: dropped })
  await expect(page.getByTestId('drop-here')).toHaveCount(0)
  await waiting.getByRole('button', { name: 'Remove wrong.txt' }).click()
  await expect(waiting).toContainText('rates.csv')
  await expect(waiting).not.toContainText('wrong.txt')

  await send(page, 'what is this?')
  const message = page.getByTestId('user-message')
  await expect(message).toContainText('what is this?')
  await expect(waiting).toHaveCount(0)
  await expect(message.getByRole('img')).toHaveJSProperty('naturalWidth', 1)
  const [download] = await Promise.all([page.waitForEvent('download'), message.getByRole('link', { name: 'rates.csv' }).click()])
  expect(download.suggestedFilename()).toBe('rates.csv')
})

test('makes a photo smaller when it is too large to send', async ({ page }) => {
  await newSession(page)
  // noise doesn't compress: this comes out well above the limit
  await page.locator('input[type=file]').evaluate(async (input: HTMLInputElement) => {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 1600
    const pen = canvas.getContext('2d')!
    const px = pen.createImageData(1600, 1600)
    for (let i = 0; i < px.data.length; i += 65_536) crypto.getRandomValues(px.data.subarray(i, Math.min(i + 65_536, px.data.length)))
    for (let i = 3; i < px.data.length; i += 4) px.data[i] = 255
    pen.putImageData(px, 0, 0)
    const blob = await new Promise<Blob>((r) => canvas.toBlob((b) => r(b!), 'image/png'))
    if (blob.size < 4_000_000) throw new Error(`only ${blob.size} bytes`)
    const d = new DataTransfer()
    d.items.add(new File([blob], 'photo.png', { type: 'image/png' }))
    input.files = d.files
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await expect(page.getByTestId('attachments').getByRole('img', { name: 'photo.png' })).toBeVisible()
  await send(page, 'and this?')
  await expect(page.getByTestId('user-message').getByRole('img')).toBeVisible()
})

/** A terminal session whose conversation has 200 messages; what comes later is said by `say`. */
async function longChat(page: Page) {
  const line = (seq: number, text: string) => ({ seq, ts: 0, event: seq % 2 ? { kind: 'user', text } : { kind: 'assistant_text', messageId: `m${seq}`, text } })
  await page.route(/\/transcripts\/[^/]+$/, (r) => r.fulfill({ json: { events: Array.from({ length: 200 }, (_, i) => line(i + 1, `message ${i + 1}`)) } }))
  let next = 201
  await page.addInitScript(() => {
    const w = window as unknown as { EventSource: unknown; __say: (data: string) => void }
    w.EventSource = class extends EventTarget {
      onmessage: ((m: { data: string }) => void) | null = null
      constructor() {
        super()
        w.__say = (data) => this.onmessage?.({ data })
      }
      close() {}
    }
  })
  await page.goto('/claude')
  await page.getByTestId('terminal-item').filter({ hasText: 'nightly-suite' }).click()
  await expect(page.getByText('message 200', { exact: true })).toBeInViewport()
  return (text: string) => page.evaluate((data) => (window as unknown as { __say: (data: string) => void }).__say(data), JSON.stringify(line(next++, text)))
}

test('stays where somebody reads back, and follows the chat again from its end', async ({ page }) => {
  const say = await longChat(page)
  await say('first news')
  await expect(page.getByText('first news')).toBeInViewport()

  const box = page.getByTestId('chat-scroll')
  await box.hover()
  await page.mouse.wheel(0, -700)
  const latest = page.getByTestId('to-latest')
  await expect(latest).toHaveText('Latest')
  const top = () => box.evaluate((el) => el.scrollTop)
  // a wheel turn takes a moment
  await expect.poll(async () => { const a = await top(); await page.waitForTimeout(120); return (await top()) === a }).toBe(true)
  const at = await top()
  await say('second news')
  await expect(latest).toHaveText('New messages')
  expect(await top()).toBe(at)
  await latest.click()
  await expect(page.getByText('second news')).toBeInViewport()
  await expect(latest).toHaveCount(0)
  await say('third news')
  await expect(page.getByText('third news')).toBeInViewport()
  // the message box takes more room, all at once
  const field = page.getByRole('textbox', { name: 'Message Claude' })
  await field.fill('one')
  for (const lines of [7, 1, 5]) {
    await field.fill(Array(lines).fill('line').join('\n'))
    await expect.poll(() => box.evaluate((el) => Math.round(el.scrollHeight - el.scrollTop - el.clientHeight))).toBeLessThan(2)
  }
})

test('draws the end of a long chat, and the rest while somebody reads back', async ({ page }) => {
  await longChat(page)
  const items = page.getByTestId('transcript').locator('> *')
  expect(await items.count()).toBeLessThan(200)
  const box = page.getByTestId('chat-scroll')
  await box.hover()
  await expect(async () => {
    await page.mouse.wheel(0, -1500)
    await expect(page.getByText('message 1', { exact: true })).toBeInViewport({ timeout: 100 })
  }).toPass({ timeout: 15_000 })
  await expect(items).toHaveCount(201)
})

test('shows a message the moment it is sent, and gives it back when it can’t be', async ({ page, consoleErrors }) => {
  await page.goto('/claude')
  await page.getByTestId('terminal-item').filter({ hasText: 'nightly-suite' }).click()
  await expect(page.getByTestId('transcript')).toBeVisible()
  let refuse = () => {}
  const held = new Promise<void>((r) => (refuse = r))
  await page.route('**/terminals/*/messages', async (r) => {
    await held
    await r.fulfill({ status: 409, json: { error: 'The window is gone.' } })
  })
  const box = page.getByRole('textbox', { name: 'Message Claude' })
  await page.locator('input[type=file]').setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('notes') })
  await expect(page.getByTestId('attachments')).toBeVisible()
  await send(page, 'Is it there?')
  await expect(page.getByTestId('sending-message')).toContainText('Is it there?')
  await expect(page.getByTestId('sending-message')).toContainText('notes.txt')
  await expect(box).toHaveValue('')
  await box.fill('and this')
  refuse()
  await expect(page.getByText('The window is gone.')).toBeVisible()
  await expect(page.getByTestId('sending-message')).toHaveCount(0)
  await expect(box).toHaveValue('Is it there?\nand this')
  await expect(page.getByTestId('attachments')).toContainText('notes.txt')
  // the browser notes the refusal
  expect(consoleErrors.splice(0)).toEqual([expect.stringContaining('409')])
})

// one after the other: they use the same few terminals
test.describe('sessions in terminals', () => {
  test.describe.configure({ mode: 'serial' })

  test('watches a session in a terminal, and reads along with its subagents', async ({ page }) => {
    await page.goto('/claude')
    const item = page.getByTestId('terminal-item').filter({ hasText: 'nightly-suite' })
    await expect(item).toContainText('working for 4m · claude')
    await expect(item.getByTitle('2 subagents at work')).toBeVisible()
    await item.click()
    const panel = page.getByTestId('terminal-panel')
    await expect(panel).toContainText('tmux evals')
    const bar = page.getByTestId('session-bar')
    await expect(bar).toContainText('Opus 5.5High')
    // what the window says, not what the conversation said last
    await expect(bar).toContainText('Manual mode')
    await page.getByRole('button', { name: 'Where it runs' }).click()
    await expect(page.getByRole('dialog')).toContainText('/srv/evals')
    await expect(page.getByRole('dialog')).toContainText('tmux attach -t evals')
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('context-meter')).toHaveText(/^3\d%$/)
    await page.getByTestId('context-meter').click()
    await expect(page.getByTestId('context-breakdown')).toContainText(/6\d\.\dK \/ 200/)
    await page.keyboard.press('Escape')
    await expect(panel.getByTestId('user-message')).toHaveText('Is the suite still on schedule?')
    // said while somebody watches
    await expect(panel).toContainText('Task 39 of 89 is done too.')
    // a direct link to it isn't looked up among SparkMan's own sessions first: that would be an error in the console
    await page.route('**/api/claude/terminals', async (r) => {
      await new Promise((done) => setTimeout(done, 400))
      await r.continue()
    })
    await page.reload()
    await expect(panel).toContainText('Task 39 of 89 is done too.')
    await page.unrouteAll({ behavior: 'wait' })

    await panel.getByTestId('steps-line').filter({ hasText: 'Started 2 subagents' }).click()
    await panel.getByTestId('step').filter({ hasText: 'Compare with earlier runs' }).getByRole('button').click()
    await expect(panel).toContainText('general-purpose · Opus 5.5')
    await expect(panel).toContainText('The task Claude gave it')
    await expect(panel).toContainText('I’ll count finished tasks per hour')
    await expect(panel.getByRole('button', { name: 'Stop this subagent' })).toHaveCount(0)
    await panel.getByRole('button', { name: 'Back to the chat' }).click()
    await panel.getByRole('button', { name: '1 finished' }).click()
    await page.getByRole('button', { name: /Check the disk space/ }).click()
    await expect(panel).toContainText('Finished. Claude has its answer.')
  })

  test('writes to the same session its tmux window shows', async ({ page }) => {
    await page.goto('/claude')
    await page.getByTestId('terminal-item').filter({ hasText: 'docs' }).click()
    const panel = page.getByTestId('terminal-panel')
    await expect(panel).toContainText('tmux docs')
    await expect(page.getByRole('button', { name: 'Take over' })).toHaveCount(0)
    await expect(page.getByPlaceholder('Message Claude, or type / for commands')).toBeVisible()
    await page.locator('input[type=file]').setInputFiles({ name: 'my notes.txt', mimeType: 'text/plain', buffer: Buffer.from('notes') })
    await send(page, 'Fix the links, too.')
    await expect(panel.getByTestId('user-message').last()).toContainText('Fix the links, too.')
    await expect(panel.getByTestId('user-message').last().getByRole('link', { name: /my notes\.txt/ })).toBeVisible()
    await expect(page.getByTestId('agent-working')).toBeVisible()
    await expect(panel.getByTestId('assistant-message').last()).toContainText('Done, in this terminal.')
    await expect(page.getByTestId('terminal-item').filter({ hasText: 'docs' })).toBeVisible()
    await expect(page.getByTestId('session-item').filter({ hasText: 'docs' })).toHaveCount(0)
  })

  test('answers what a session in tmux asks', async ({ page }) => {
    await page.goto('/claude')
    await page.getByTestId('terminal-item').filter({ hasText: 'docs' }).click()
    await send(page, 'run the build')
    const card = page.getByTestId('terminal-question')
    await expect(card).toContainText('Claude asks in tmux docs')
    await expect(card).toContainText('Do you want to proceed?')
    // written meanwhile, it stays until the question is answered
    const box = page.getByRole('textbox', { name: 'Message Claude' })
    await box.fill('ask me something')
    await expect(page.getByRole('button', { name: 'Send' })).toBeDisabled()
    await card.getByRole('button', { name: /^1\s*Yes$/ }).click()
    await expect(card).toHaveCount(0)
    await expect(page.getByTestId('assistant-message').last()).toContainText('The docs are built.')
    await expect(box).toHaveValue('ask me something')
    await box.press('Enter')

    await expect(card).toContainText('How much of it should go?')
    await expect(card.getByRole('button', { name: /Half\s*Only the steps/ })).toBeVisible()
    await card.getByRole('button', { name: 'Type something else' }).click()
    await card.getByRole('textbox', { name: 'Your answer' }).fill('two thirds')
    await card.getByRole('button', { name: 'Answer' }).click()
    await expect(card).toHaveCount(0)
    await expect(page.getByTestId('assistant-message').last()).toContainText('two thirds, then.')
  })

  test('folds what Claude did into one line, and keeps what runs right now in sight', async ({ page }) => {
    await page.goto('/claude')
    await page.getByTestId('terminal-item').filter({ hasText: 'docs' }).click()
    await send(page, 'Go through the steps.')
    const steps = page.getByTestId('steps').last()
    await expect(steps.getByTestId('step').getByLabel('running')).toBeVisible()
    await expect(steps.getByTestId('step')).toContainText('Check every link')
    // opened while it runs, it stays open when the next one starts
    await steps.getByTestId('step').getByRole('button').click()
    await expect(steps.getByTestId('step-detail')).toContainText('linkcheck docs/')
    await expect(steps.getByTestId('step-detail')).toContainText('2 of 41 links are dead')
    await expect(steps.getByTestId('step').filter({ hasText: 'grep in guide.md' })).toBeVisible()
    await expect(steps.getByTestId('step-detail')).toBeVisible()
    await steps.getByRole('button', { name: /^Check every link\b/ }).first().click()
    await expect(page.getByTestId('assistant-message').last()).toContainText('Both links work again.')

    const line = steps.getByTestId('steps-line')
    await expect(line).toHaveText(/^Edited 1 file, ran 3 commands · 1 failed · \d+s$/)
    await expect(steps.getByTestId('step')).toHaveCount(0)
    await line.click()
    await expect(steps.getByTestId('step')).toHaveText([/^Check every link/, /^grep in guide\.md, index\.md\s*failed/, /^Edit guide\.md/, /^Check every link again/])
    await steps.getByTestId('thinking').getByRole('button').click()
    await expect(steps.getByTestId('thinking')).toContainText('The links are in the guide')
    await steps.getByTestId('step').filter({ hasText: 'Edit guide.md' }).getByRole('button').click()
    await expect(steps.getByTestId('diff-view')).toContainText('https://docs.example.org/start')
    await line.click()
    await expect(line).toHaveAttribute('aria-expanded', 'false')
  })

  test('offers the commands of a session in tmux after a slash', async ({ page }) => {
    await page.goto('/claude')
    await page.getByTestId('terminal-item').filter({ hasText: 'docs' }).click()
    const box = page.getByRole('textbox', { name: 'Message Claude' })
    await expect(page.getByPlaceholder('Message Claude, or type / for commands')).toBeVisible()
    await box.fill('/')
    const menu = page.getByTestId('slash-menu')
    await expect(menu.getByRole('option', { name: /deploy-check/ })).toContainText('skill')
    await expect(menu).toContainText('/plan')
    // it would end the session
    await expect(menu).not.toContainText('/exit')
    // the marked one stays in sight, also at the far end
    await box.press('ArrowUp')
    await expect(menu.getByRole('option', { selected: true })).toContainText('/restart')
    await expect(menu.getByRole('option', { selected: true })).toBeInViewport()
    // not in the list: it goes out as it is, although something there is about that word
    await box.fill('/history')
    await expect(menu).toContainText('/compact')
    await box.press('Enter')
    await expect(page.getByTestId('user-message').last()).toHaveText('/history')
    await expect(page.getByTestId('assistant-message').last()).toContainText('Done, in this terminal.')
    await box.fill('/pla')
    await box.press('Enter')
    await expect(box).toHaveValue('/plan ')
    await box.pressSequentially('the links')
    await box.press('Enter')
    await expect(page.getByTestId('user-message').last()).toHaveText('/plan the links')
    await expect(page.getByTestId('assistant-message').last()).toContainText('Done, in this terminal.')
  })

  test('changes the permission mode of a session in tmux', async ({ page, consoleErrors }) => {
    await page.goto('/claude')
    await page.getByTestId('terminal-item').filter({ hasText: 'docs' }).click()
    const mode = page.getByRole('combobox', { name: 'Permission mode' })
    await expect(mode).toHaveText('Manual mode')
    await mode.click()
    // nothing here switches all checks off
    await expect(page.getByRole('option')).toHaveText([/^Manual mode/, /^Accept edits/, /^Plan mode/, /^Auto mode/])
    await page.getByRole('option', { name: /^Auto mode/ }).click()
    await expect(mode).toHaveText('Auto mode')
    await page.reload()
    await expect(mode).toHaveText('Auto mode')
    // this window doesn't have it, which only shows when it is tried
    await mode.click()
    await page.getByRole('option', { name: /^Plan mode/ }).click()
    await expect(page.getByText('Start your message with /plan instead.')).toBeVisible()
    await expect(mode).toHaveText('Auto mode')
    expect(consoleErrors.splice(0)).toEqual([expect.stringContaining('409')])
    await mode.click()
    await expect(page.getByRole('option')).toHaveText([/^Manual mode/, /^Accept edits/, /^Auto mode/])
    await page.getByRole('option', { name: /^Manual mode/ }).click()
    await expect(mode).toHaveText('Manual mode')
    // a question has to be answered first
    await send(page, 'Please run the build.')
    await expect(page.getByTestId('terminal-question')).toBeVisible()
    await expect(mode).toBeDisabled()
    await page.getByTestId('terminal-question').getByRole('button', { name: '3 No' }).click()
    await expect(mode).toBeEnabled()
  })

  test('fits the row below the message box on a small phone', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 700 })
    await page.goto('/claude')
    await page.getByTestId('terminal-item').filter({ hasText: 'docs' }).click()
    const mode = page.getByRole('combobox', { name: 'Permission mode' })
    await expect(mode).toHaveText('Manual mode')
    await mode.click()
    await page.getByRole('option', { name: /^Accept edits/ }).click()
    await expect(mode).toHaveText('Accept edits')
    await expect(page.getByTestId('context-meter')).toContainText('%')
    await expect(page.getByTestId('context-meter')).toBeInViewport({ ratio: 1 })
    const bar = page.getByTestId('session-bar')
    expect(await bar.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
  })

  test('changes model and effort of a session in tmux', async ({ page }) => {
    await page.goto('/claude')
    await page.getByTestId('terminal-item').filter({ hasText: 'docs' }).click()
    const model = page.getByTestId('model-menu')
    await expect(model).toHaveText('Opus 5.5High')
    await model.click()
    await expect(page.getByTestId('model-choices')).toContainText('Only for this session.')
    await page.getByRole('radio', { name: /Sonnet 5\.5/ }).click()
    await expect(model).toHaveText('Sonnet 5.5High')
    await expect(page.getByTestId('notice').last()).toContainText('Set model to Sonnet 5.5 for this session only with high effort')
    // the list is on screen in the window for a moment: nobody is asked anything
    await expect(page.getByTestId('terminal-question')).toHaveCount(0)
    await model.click()
    // this one goes no higher
    await expect(page.getByRole('radio', { name: 'xHigh' })).toHaveCount(0)
    await page.getByRole('radio', { name: 'Low' }).click()
    await expect(model).toHaveText('Sonnet 5.5Low')
    await page.keyboard.press('Escape')
    await send(page, 'And the glossary.')
    await expect(page.getByTestId('assistant-message').last()).toContainText('Done, in this terminal.')
    await expect(model).toHaveText('Sonnet 5.5Low')
    await page.reload()
    await expect(model).toHaveText('Sonnet 5.5Low')
  })

  test('stays with the window when it starts another conversation', async ({ page }) => {
    await page.goto('/claude')
    await page.getByTestId('terminal-item').filter({ hasText: 'docs' }).click()
    const panel = page.getByTestId('terminal-panel')
    await expect(panel.getByTestId('user-message').first()).toBeVisible()
    await send(page, '/clear')
    await expect(panel.getByTestId('user-message')).toHaveCount(0)
    await expect(panel).toContainText('tmux docs')
    await send(page, 'Something new.')
    await expect(panel.getByTestId('user-message')).toHaveText('Something new.')
    await expect(panel.getByTestId('assistant-message')).toContainText('Done, in this terminal.')
  })

  test('lets a message to tmux wait while Claude works, and stops it', async ({ page }) => {
    await page.goto('/claude')
    await page.getByTestId('terminal-item').filter({ hasText: 'nightly-suite' }).click()
    await send(page, 'Then write it up.')
    await expect(page.getByTestId('queued-message')).toContainText('Then write it up.')
    // its turn comes: from then on it's a message like any other
    await expect(page.getByTestId('user-message').filter({ hasText: 'Then write it up.' })).toBeVisible()
    await expect(page.getByTestId('queued-message')).toHaveCount(0)
    await page.getByRole('button', { name: 'Stop' }).click()
    await expect(page.getByTestId('agent-working')).toHaveCount(0)
    await expect(page.getByTestId('notice').last()).toContainText('Interrupted')
  })

  test('takes over a session outside tmux as soon as Claude is done, and moves it to tmux', async ({ page }) => {
    await page.goto('/claude')
    await page.getByTestId('terminal-item').filter({ hasText: 'log-rotation' }).click()
    await expect(page.getByTestId('session-bar')).toContainText('Accept edits')
    // only a session in tmux can be told from here
    await expect(page.getByTestId('model-text')).toHaveText('Opus 5.5High')
    await expect(page.getByTestId('model-menu')).toHaveCount(0)
    await expect(page.getByTestId('terminal-panel')).toContainText('Watching a terminal')
    await expect(page.getByRole('textbox', { name: 'Message Claude' })).toHaveCount(0)
    await page.getByRole('button', { name: 'Take over' }).click()
    await expect(page.getByRole('dialog')).toContainText('Claude is working in it right now.')
    await page.getByRole('button', { name: 'Take over when it’s done' }).click()
    await expect(page.getByTestId('terminal-panel')).toContainText('It moves here as soon as Claude is done.')
    await expect(page.getByTestId('notice')).toHaveText('Taken over from the terminal')
    await expect(page.getByTestId('assistant-message').last()).toContainText('The rule is in place: weekly, four kept.')
    await expect(page.getByTestId('terminal-item').filter({ hasText: 'log-rotation' })).toHaveCount(0)
    await send(page, 'check the disk')
    await page.getByTestId('permission-card').getByRole('button', { name: 'Approve' }).click()
    await expect(page.getByTestId('turn-end')).toHaveCount(2)

    await page.getByRole('button', { name: 'To tmux' }).click()
    await expect(page.getByRole('dialog')).toContainText('claude --resume 7d1f0a52')
    await page.getByRole('dialog').getByRole('button', { name: 'Start it in tmux' }).click()
    await expect(page.getByTestId('terminal-panel')).toContainText('tmux')
    await expect(page.getByTestId('session-item').filter({ hasText: 'log-rotation' })).toHaveCount(0)
    await send(page, 'Still there?')
    await expect(page.getByTestId('assistant-message').last()).toContainText('Done, in this terminal.')
  })
})

test('says which subagent asks, and stops one of them', async ({ page }) => {
  await newSession(page)
  await send(page, 'use two subagents')
  const card = page.getByTestId('permission-card')
  await expect(card).toContainText('Subagent “Find the big logs” wants to use Bash')
  const strip = page.getByTestId('subagents')
  await strip.getByRole('button', { name: /Find the big logs/ }).click()
  const panel = page.getByTestId('subagent-panel')
  await expect(panel).toContainText('needs your OK')
  await panel.getByRole('button', { name: 'Approve' }).click()
  await expect(panel).toContainText('Three logs are over 1 GB.')
  await panel.getByRole('button', { name: 'Back to the chat' }).click()
  await strip.getByRole('button', { name: 'Check the old images' }).click()
  await panel.getByRole('button', { name: 'Stop this subagent' }).click()
  await panel.getByRole('button', { name: 'Back to the chat' }).click()
  await expect(page.getByTestId('assistant-message').last()).toContainText('That is all I found.')
  await page.getByTestId('steps-line').filter({ hasText: 'Started 2 subagents' }).click()
  await expect(page.getByTestId('step').filter({ hasText: 'Check the old images' })).toContainText('Open')
})

test('starts a session as the login you pick, and moves it to another one', async ({ page }) => {
  await page.goto('/claude')
  await page.getByRole('button', { name: 'New session' }).first().click()
  const field = page.getByRole('combobox', { name: 'Profile' })
  await expect(field).toHaveText('claude — Max')
  await field.click()
  await expect(page.getByRole('option', { name: /claude-work/ })).toContainText('Enterprise · Example Labs')
  await page.getByRole('option', { name: /claude-work/ }).click()
  await page.getByRole('button', { name: 'Start session' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  const picker = page.getByRole('combobox', { name: 'Profile' })
  await expect(picker).toHaveText('claude-work')
  await pickMode(page, /Don't ask/)
  await send(page, 'move me to another login')
  await expect(page.getByTestId('turn-end')).toBeVisible()
  await expect(page.getByTestId('session-item').filter({ hasText: 'move me to another login' })).toContainText('claude-work')
  await page.getByRole('button', { name: 'Session details' }).click()
  await expect(page.getByRole('dialog')).toContainText('Example Labs')
  await page.keyboard.press('Escape')

  await picker.click()
  const guest = page.getByRole('option', { name: /claude-guest/ })
  await expect(guest).toHaveAttribute('aria-disabled', 'true')
  await expect(guest).toContainText('Keeps its own history')
  await page.getByRole('option', { name: /^claude Max/ }).click()
  await expect(picker).toHaveText('claude')
  await expect(page.getByTestId('notice')).toHaveText('Continues as claude')
  await send(page, 'still there?')
  await expect(page.getByTestId('turn-end')).toHaveCount(2)
})

test('the old address is free: nothing answers at /agent', async ({ page, request }) => {
  await page.goto('/agent')
  await expect(page).toHaveURL(/\/agent$/)
  await expect(page.getByRole('heading', { name: 'Claude' })).toHaveCount(0)
  expect((await request.get('/api/agent/health')).status()).toBe(404)
})
