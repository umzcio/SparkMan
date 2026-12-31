/** What SparkMan tells somebody who isn't looking at it, and what they want to be told. */

export type NoticeKind = 'answer' | 'asks' | 'failed' | 'incident'

export interface Notice {
  /** later ones have higher numbers, across restarts */
  id: number
  at: number
  kind: NoticeKind
  title: string
  body: string
  /** the page a click leads to */
  path: string
  /** a later one about the same thing takes the place of an earlier one */
  about: string
  /** it only brings an earlier one up to date: no sound */
  quiet?: boolean
}

export interface NoticeSettings {
  /** Claude, Codex, omp, Antigravity, Kimi or Grok answered a message, and is done with what it started for that */
  answer: boolean
  /** it can't go on without an answer */
  asks: boolean
  /** it stopped with an error */
  failed: boolean
  /** a critical incident opened */
  critical: boolean
  /** so did one that is only a warning */
  warning: boolean
  /** conversations that stay silent */
  muted: string[]
}

export const NOTICE_SETTINGS: NoticeSettings = { answer: true, asks: true, failed: true, critical: true, warning: false, muted: [] }

export const NOTICE_SWITCHES = ['answer', 'asks', 'failed', 'critical', 'warning'] as const satisfies ReadonlyArray<keyof NoticeSettings>

export const MAX_MUTED = 200

/** What a notice about a conversation is about. */
export const aboutSession = (id: string): string => `session:${id}`

/** Where a phone can be called, and the keys for what only it can read: a browser's push subscription. */
export interface PushTo {
  endpoint: string
  keys: { p256dh: string; auth: string }
}

/** A phone that is called, as Settings lists it. Its address stays on the host: that is all it takes to call it. */
export interface Phone {
  id: string
  name: string
  /** when it was switched on there; null for one from before 12/2026 */
  added: number | null
}

/** What a phone sends to be called. `again`: it was switched on there before, and only says so again. */
export type PhoneSignUp = PushTo & { name?: string; again?: boolean }
