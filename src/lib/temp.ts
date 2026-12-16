// Temperatures: the server, the API, the database, alert rules and fan curves are all °C. The UI shows them in
// the operator's chosen unit (a display preference, see use-temp-unit.ts) and converts at render time. Pure, so
// lib/cooling (shared with the server) can use it.

export type TempUnit = 'C' | 'F'

export const TEMP_UNITS: TempUnit[] = ['C', 'F']

const DASH = '—'

export const cToF = (c: number): number => (c * 9) / 5 + 32
export const fToC = (f: number): number => ((f - 32) * 5) / 9

/** a °C value in `unit` */
export const toUnit = (c: number, unit: TempUnit): number => (unit === 'F' ? cToF(c) : c)
/** a value in `unit` back to °C */
export const fromUnit = (v: number, unit: TempUnit): number => (unit === 'F' ? fToC(v) : v)

export const unitSymbol = (unit: TempUnit): string => (unit === 'F' ? '°F' : '°C')

export const isTempUnit = (v: unknown): v is TempUnit => v === 'C' || v === 'F'

/** a °C value as a number in `unit`, rounded to `digits` decimals */
export function tempValue(c: number, unit: TempUnit, digits = 0): number {
  const f = 10 ** digits
  return Math.round(toUnit(c, unit) * f) / f + 0
}

/**
 * A °C reading for display in `unit`: `digits` decimals (each place keeps the rounding it had in °C), a space
 * before the symbol unless `tight` (`45 °C` vs `45°C`), and a dash when there is no reading.
 */
export function formatTemp(c: number | null | undefined, unit: TempUnit = 'C', opts: TempFormat = {}): string {
  return c == null || Number.isNaN(c) ? DASH : formatInUnit(toUnit(c, unit), unit, opts)
}

export type TempFormat = { digits?: number; tight?: boolean }

/** a value already in `unit` (a chart axis over converted data), formatted like formatTemp */
export function formatInUnit(v: number | null | undefined, unit: TempUnit, { digits = 0, tight = false }: TempFormat = {}): string {
  if (v == null || Number.isNaN(v)) return DASH
  const f = 10 ** digits
  // + 0 turns -0 into 0
  return `${(Math.round(v * f) / f + 0).toFixed(digits)}${tight ? '' : ' '}${unitSymbol(unit)}`
}

/**
 * A curve point's temperature after the operator moved it to `display` (in `unit`, whole degrees): its exact °C.
 * Kept to 1/100 °C so the stored value stays readable and still reads back as the same whole °F.
 */
export function curveTempFromDisplay(display: number, unit: TempUnit): number {
  return unit === 'F' ? Math.round(fToC(display) * 100) / 100 : display
}

/** a curve point's temperature as the editor shows it: whole degrees in `unit` */
export const curveTempToDisplay = (c: number, unit: TempUnit): number => Math.round(toUnit(c, unit))
