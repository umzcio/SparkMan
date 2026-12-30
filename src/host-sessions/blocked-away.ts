const KEY = 'sparkman.blocked-away'
const MOST = 200

let away: string[] | undefined

function all(): string[] {
  if (away) return away
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]')
    away = Array.isArray(saved) ? saved.filter((id) => typeof id === 'string') : []
  } catch {
    away = []
  }
  return away
}

/** What auto mode blocked and somebody has put away: it is still on Claude Code's own list. */
export const isAway = (id: string): boolean => all().includes(id)

export function putAway(ids: string[]): void {
  away = [...all(), ...ids].slice(-MOST)
  try {
    localStorage.setItem(KEY, JSON.stringify(away))
  } catch {
    // storage is blocked: they stay away for as long as the page is open
  }
}
