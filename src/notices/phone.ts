import { noticesApi } from './api'

const isApple = () => 'standalone' in navigator

/** Phones and tablets stop a page as soon as it is in the background: the host has to call them. */
export const isPhone = (): boolean => isApple() || window.matchMedia('(pointer: coarse)').matches

/**
 * Whether somebody looks at this page. On a phone the page that can be seen is the one in use: there it often has no focus
 * until somebody taps it.
 */
export const inFront = (): boolean => document.visibilityState === 'visible' && (isPhone() || document.hasFocus())

/** An iPhone or iPad can only be called by what is on its Home Screen, not by a page in Safari. */
export const needsHomeScreen = (): boolean => isApple() && (navigator as { standalone?: boolean }).standalone !== true

export const canBeCalled = (): boolean => 'serviceWorker' in navigator && 'PushManager' in window

/** What it is called in the list of phones. An iPad says that it is a Mac, but a Mac has no touch screen. */
export function deviceName(): string {
  const { userAgent: ua, maxTouchPoints } = navigator
  if (/iPhone/.test(ua)) return 'iPhone'
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && maxTouchPoints > 1)) return 'iPad'
  if (/Android/.test(ua)) return /Mobile/.test(ua) ? 'Android phone' : 'Android tablet'
  return 'Phone'
}

const bytes = (key: string) => Uint8Array.from(atob(key.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0))
const same = (a: ArrayBuffer | null | undefined, b: Uint8Array) => a != null && a.byteLength === b.length && new Uint8Array(a).every((v, i) => v === b[i])

/**
 * Gives the host what it needs to call this phone. Also done each time SparkMan is opened (`again`): a phone may have a new
 * address by then. False when it was removed in Settings meanwhile.
 */
export async function letCall(again = false): Promise<boolean> {
  await navigator.serviceWorker.register('/sw.js')
  const [{ pushManager }, { key }] = await Promise.all([navigator.serviceWorker.ready, noticesApi.phones()])
  const applicationServerKey = bytes(key)
  let to = await pushManager.getSubscription()
  // from before the host got another key
  if (to && !same(to.options.applicationServerKey, applicationServerKey)) {
    await to.unsubscribe()
    to = null
  }
  to ??= await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey })
  return (await noticesApi.addPhone({ ...to.toJSON(), name: deviceName(), again })).ok
}

const subscription = async () => (canBeCalled() ? await (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription() : null)

/** Which one in the list of phones this is: the host makes the same out of the address. */
export async function ownPhoneId(): Promise<string | null> {
  const to = await subscription()
  if (!to) return null
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(to.endpoint)))
  return btoa(String.fromCharCode(...hash)).replaceAll('+', '-').replaceAll('/', '_').slice(0, 22)
}

export async function stopCalls(): Promise<void> {
  const to = await subscription()
  if (!to) return
  await noticesApi.removePhone(to.endpoint).catch(() => undefined)
  // the host hears that from the service when it couldn't be told
  await to.unsubscribe()
}

/** Keeps it up, and goes where a notification leads that somebody taps. `removed`: somebody took this phone off the list. */
export function answerCalls(open: (path: string) => void, removed: () => void): () => void {
  const hear = (m: MessageEvent<{ open?: unknown }>) => {
    if (typeof m.data?.open === 'string') open(m.data.open)
  }
  navigator.serviceWorker.addEventListener('message', hear)
  letCall(true).then((ok) => ok || removed()).catch((e: unknown) => console.warn('This phone can’t be called:', e))
  return () => navigator.serviceWorker.removeEventListener('message', hear)
}
