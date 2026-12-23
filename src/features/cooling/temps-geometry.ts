// The lines of the small temperature charts, in a box 100 high and one wide per step. Values are °C; null is a gap.
import { fromUnit, type TempUnit } from '@/lib/temp'

export type Step = number | null

/** the average over all nodes at each step, of those that reported */
export function averageLine(lines: Step[][]): Step[] {
  return (lines[0] ?? []).map((_, i) => {
    const values = lines.map((l) => l[i]).filter((v) => v != null)
    return values.length ? values.reduce((a, b) => a + b, 0) / values.length : null
  })
}

export interface TempScale {
  min: number
  max: number
  /** height of a value in the box, from the top */
  y: (c: number) => number
}

/** One scale for every chart: 30 to 90 °C, so a line's height always means the same, and wider only when a reading needs it. */
export function tempScale(lines: Step[][]): TempScale {
  let min = 30
  let max = 90
  for (const v of lines.flat()) {
    if (v === null) continue
    min = Math.min(min, Math.floor(v / 10) * 10)
    max = Math.max(max, Math.ceil(v / 10) * 10)
  }
  return { min, max, y: (c) => Math.round(((max - c) / (max - min)) * 1000) / 10 }
}

/** grid lines at round numbers of the unit on screen, inside the scale */
export function scaleTicks({ min, max }: TempScale, unit: TempUnit): { c: number; label: string }[] {
  const every = unit === 'F' ? 40 : 20
  const ticks: { c: number; label: string }[] = []
  for (let v = 0; fromUnit(v, unit) < max; v += every) if (fromUnit(v, unit) > min) ticks.push({ c: fromUnit(v, unit), label: `${v}°` })
  return ticks
}

/** a line that breaks at its gaps; a reading with gaps on both sides stays visible as a dot (round line caps) */
export function linePath(line: Step[], y: TempScale['y']): string {
  return line.map((v, i) => (v === null ? '' : line[i - 1] == null ? `M${i},${y(v)}h0` : `L${i},${y(v)}`)).join('')
}

/** the area between a line and the one under it, only where it runs above */
export function abovePath(line: Step[], under: Step[], y: TempScale['y']): string {
  let out = ''
  let top: string[] = []
  let bottom: string[] = []
  const add = (x: number, a: number, b: number) => {
    top.push(`${x},${y(a)}`)
    bottom.unshift(`${x},${y(b)}`)
  }
  const close = () => {
    if (top.length > 1) out += `M${[...top, ...bottom].join('L')}Z`
    top = []
    bottom = []
  }
  const gap = (i: number) => (line[i] == null || under[i] == null ? null : line[i] - under[i])
  line.forEach((v, i) => {
    const d = gap(i)
    const before = gap(i - 1)
    if (d !== null && before !== null && d * before < 0) {
      // the lines cross between the two steps
      const f = before / (before - d)
      const at = under[i - 1]! + f * (under[i]! - under[i - 1]!)
      add(Math.round((i - 1 + f) * 100) / 100, at, at)
    }
    if (d !== null && d >= 0) add(i, v!, under[i]!)
    else close()
  })
  close()
  return out
}
