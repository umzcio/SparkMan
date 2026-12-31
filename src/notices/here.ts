import { useSyncExternalStore } from 'react'
import { canBeCalled, isPhone, letCall, needsHomeScreen, stopCalls } from './phone'

declare global {
  interface Window {
    /** put there by the Mac app; `notices`: it shows them itself */
    sparkmanApp?: { notices?: boolean }
    /** for the Mac app: `open` goes to a page without loading it anew, `shows` says whether what a notice leads to is on screen, `downloaded` that a file is there */
    sparkman?: { open: (path: string) => void; shows: (path: string) => boolean; downloaded: (file: Downloaded) => void }
    /** the Mac app opens a file it downloaded, or shows it in Finder; it says no with a reason */
    webkit?: { messageHandlers?: { download?: { postMessage: (to: { id: string; act: 'open' | 'show' }) => Promise<unknown> } } }
  }
}

/** A file the Mac app put in the Downloads folder. */
export interface Downloaded {
  /** what the app knows it by */
  id: string
  /** as it is called in the folder */
  name: string
  /** the address it came from */
  from: string
  /** it can be opened; what would run can only be shown */
  opens: boolean
}

/** Whether notifications show up here. `app`: the Mac app takes care of them; `home-screen`: only once SparkMan is there; `blocked`: the browser was told not to show any. */
export type Here = 'app' | 'unsupported' | 'home-screen' | 'blocked' | 'off' | 'on'

const KEY = 'sparkman.notices'
const CHANGED = 'sparkman:notices'

export function noticesHere(): Here {
  if (window.sparkmanApp?.notices) return 'app'
  if (needsHomeScreen()) return 'home-screen'
  if (!('Notification' in window) || !window.isSecureContext || (isPhone() && !canBeCalled())) return 'unsupported'
  if (Notification.permission === 'denied') return 'blocked'
  try {
    return Notification.permission === 'granted' && localStorage.getItem(KEY) === 'on' ? 'on' : 'off'
  } catch {
    return 'off'
  }
}

/** Switches them on or off in this browser, which asks for permission the first time. A phone also has to let the host call it, which can fail. */
export async function setNoticesHere(on: boolean): Promise<Here> {
  if (on && Notification.permission === 'default') await Notification.requestPermission()
  if (isPhone() && Notification.permission === 'granted') await (on ? letCall() : stopCalls())
  try {
    if (on && Notification.permission === 'granted') localStorage.setItem(KEY, 'on')
    else localStorage.removeItem(KEY)
  } catch {
    // storage is blocked: it stays off
  }
  window.dispatchEvent(new Event(CHANGED))
  return noticesHere()
}

function subscribe(fn: () => void): () => void {
  window.addEventListener(CHANGED, fn)
  // another tab switched them
  window.addEventListener('storage', fn)
  // or somebody did, in the settings of the browser
  window.addEventListener('focus', fn)
  return () => {
    window.removeEventListener(CHANGED, fn)
    window.removeEventListener('storage', fn)
    window.removeEventListener('focus', fn)
  }
}

export const useNoticesHere = (): Here => useSyncExternalStore(subscribe, noticesHere, () => 'off')
