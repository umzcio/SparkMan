import type { AlertLimit, AlertRule } from '../api/types.ts'
import { curveTempFromDisplay, curveTempToDisplay, formatTemp, unitSymbol, type TempUnit } from './temp.ts'

// The numbers in an alert rule. The server stores them (temperatures in °C) and writes them into its activity
// lines; the Alerts page shows and edits them, temperatures in the operator's unit.

const PLURAL = new Set<AlertLimit['unit']>(['polls', 'errors'])

/** a limit's value with its unit: "85 °C", "90%", "5 min", "1 poll" */
export function formatLimit({ unit }: Pick<AlertLimit, 'unit'>, value: number, temp: TempUnit = 'C'): string {
  if (unit === '°C') return formatTemp(value, temp)
  if (unit === '%') return `${value}%`
  return `${value.toLocaleString('en-US')} ${PLURAL.has(unit) && value === 1 ? unit.slice(0, -1) : unit}`
}

/** a rule's condition cut at its limits: text, and each limit where its value belongs */
export function conditionParts(rule: Pick<AlertRule, 'condition' | 'limits'>): (string | AlertLimit)[] {
  return rule.condition
    .split(/\{(\w+)\}/)
    .map((s, i) => (i % 2 ? (rule.limits.find((l) => l.key === s) ?? s) : s))
    .filter((p) => p !== '')
}

/** why a value can't be this limit, or null when it can */
export function limitProblem(l: Omit<AlertLimit, 'value'>, v: unknown, temp: TempUnit = 'C'): string | null {
  const whole = l.unit === '°C' || Number.isInteger(l.step)
  const steps = typeof v === 'number' ? v / l.step : NaN
  // a temperature typed in °F lands between whole °C, so its step isn't checked
  if (typeof v === 'number' && v >= l.min && v <= l.max && (l.unit === '°C' || Math.abs(steps - Math.round(steps)) < 1e-6)) return null
  return `Enter a ${whole ? 'whole number' : 'number'} from ${limitText(l, l.min, temp)} to ${limitText(l, l.max, temp)}${whole ? '' : `, in steps of ${l.step}`}.`
}

/** a limit's value as its field shows it: no unit, temperatures in whole degrees of `temp` */
export const limitText = ({ unit }: Pick<AlertLimit, 'unit'>, value: number, temp: TempUnit): string => String(unit === '°C' ? curveTempToDisplay(value, temp) : value)

/** what was typed into a limit's field as the value to store; NaN when it isn't a number */
export function limitFromText({ unit }: Pick<AlertLimit, 'unit'>, text: string, temp: TempUnit): number {
  const n = text.trim() === '' ? NaN : Number(text)
  return unit === '°C' ? curveTempFromDisplay(n, temp) : n
}

export const limitUnit = ({ unit }: Pick<AlertLimit, 'unit'>, temp: TempUnit): string => (unit === '°C' ? unitSymbol(temp) : unit)
