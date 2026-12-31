import { noticesApi } from './api'

const isApple = () => 'standalone' in navigator

/** Phones and tablets stop a page as soon as it is in the background: the host has to call them. */
export const isPhone = (): boolean => isApple() || window.matchMedia('(pointer: coarse)').matches

/** An iPhone or iPad can only be called by what is on its Home Screen, not by a page in Safari. */
export const needsHomeScreen = (): boolean => isApple() && (navigator as { standalone?: boolean }).standalone !== true

export const canBeCalled = (): boolean => 'serviceWorker' in navigator && 'PushManager' in window

const bytes = (key: string) => Uint8Array.from(atob(key.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0))
const same = (a: ArrayBuffer | null | undefined, b: Uint8Array) => a != null && a.byteLength === b.length && new Uint8Array(a).every((v, i) => v === b[i])

/** Gives the host what it needs to call this phone. Also done each time SparkMan is opened: a phone may have a new address by then. */
export async function letCall(): Promise<void> {
  await navigator.serviceWorker.register('/sw.js')
  const [{ pushManager }, { key }] = await Promise.all([navigator.serviceWorker.ready, noticesApi.phoneKey()])
  const applicationServerKey = bytes(key)
  let to = await pushManager.getSubscription()
  // from before the host got another key
  if (to && !same(to.options.applicationServerKey, applicationServerKey)) {
    await to.unsubscribe()
    to = null
  }
  to ??= await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey })
  await noticesApi.addPhone(to.toJSON())
}

export async function stopCalls(): Promise<void> {
  if (!canBeCalled()) return
  const to = await (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription()
  if (!to) return
  await noticesApi.removePhone(to.endpoint).catch(() => undefined)
  // the host hears that from the service when it couldn't be told
  await to.unsubscribe()
}

/** Keeps it up, and goes where a notification leads that somebody taps. */
export function answerCalls(open: (path: string) => void): () => void {
  const hear = (m: MessageEvent<{ open?: unknown }>) => {
    if (typeof m.data?.open === 'string') open(m.data.open)
  }
  navigator.serviceWorker.addEventListener('message', hear)
  letCall().catch((e: unknown) => console.warn('This phone can’t be called:', e))
  return () => navigator.serviceWorker.removeEventListener('message', hear)
}
