/** When something was said, as somebody reads it here: in their own time zone. */
const clock = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' })
const all = new Intl.DateTimeFormat('en-US', { dateStyle: 'full', timeStyle: 'medium' })
const thisYear = new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric' })
const otherYear = new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })
/** some browsers put a narrow space in front of AM and PM, which not every font has */
const plain = (text: string) => text.replace(/\u202f/g, ' ')

/** 8:27 PM */
export const clockOf = (at: number): string => plain(clock.format(at))
/** Thursday, December 24, 2026 at 8:27:05 PM */
export const allOf = (at: number): string => plain(all.format(at))

const dayOf = (at: number) => new Date(at).toDateString()

/** Today, Yesterday, or the date. */
export function dayName(at: number, now: number): string {
  if (dayOf(at) === dayOf(now)) return 'Today'
  const before = new Date(now)
  before.setDate(before.getDate() - 1)
  if (dayOf(at) === before.toDateString()) return 'Yesterday'
  return (new Date(at).getFullYear() === new Date(now).getFullYear() ? thisYear : otherYear).format(at)
}

/** Which of these are the first of another day than what comes before them; the very first one only when it isn't from today. */
export function newDays(times: Array<number | undefined>, now: number): Set<number> {
  const first = new Set<number>()
  let day = dayOf(now)
  times.forEach((at, i) => {
    if (at === undefined) return
    const its = dayOf(at)
    if (its !== day) first.add(i)
    day = its
  })
  return first
}
