import { CURVE_TEMP_MAX, CURVE_TEMP_MIN, type CurvePoint } from '@/lib/cooling'
import { curveTempFromDisplay, curveTempToDisplay, toUnit, type TempUnit } from '@/lib/temp'

export type Box = { w: number; h: number; pad: number }
/** the chart's temperature axis (°C): the front fans' GPU range unless given */
export type TempRange = { min: number; max: number }

const GPU: TempRange = { min: CURVE_TEMP_MIN, max: CURVE_TEMP_MAX }
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

export function toPx(p: CurvePoint, b: Box, r: TempRange = GPU): { x: number; y: number } {
  return {
    x: b.pad + ((p.tempC - r.min) / (r.max - r.min)) * (b.w - 2 * b.pad),
    y: b.h - b.pad - (p.duty / 100) * (b.h - 2 * b.pad),
  }
}

/** a chart position as a point: °C unrounded, duty rounded, both clamped to the chart */
export function fromPxRaw(x: number, y: number, b: Box, r: TempRange = GPU): CurvePoint {
  const tempC = r.min + ((x - b.pad) / (b.w - 2 * b.pad)) * (r.max - r.min)
  const duty = ((b.h - b.pad - y) / (b.h - 2 * b.pad)) * 100
  return { tempC: clamp(tempC, r.min, r.max), duty: Math.round(clamp(duty, 0, 100)) }
}

export function fromPx(x: number, y: number, b: Box, r: TempRange = GPU): CurvePoint {
  const p = fromPxRaw(x, y, b, r)
  return { tempC: Math.round(p.tempC), duty: p.duty }
}

// The editor works in whole degrees of the unit on screen; points stay °C underneath. A point the operator
// doesn't move along the temperature axis keeps its exact °C, so an unedited curve saves unchanged.

/** the axis in whole degrees of `unit` */
export function displayRange(r: TempRange, unit: TempUnit): TempRange {
  return { min: Math.ceil(toUnit(r.min, unit) - 1e-9), max: Math.floor(toUnit(r.max, unit) + 1e-9) }
}

const fromDisplay = (d: number, r: TempRange, unit: TempUnit) => clamp(curveTempFromDisplay(d, unit), r.min, r.max)

/** where a dragged point lands (°C): on a whole degree of `unit`; its old °C if it is still on the same one */
export function snapTemp(rawC: number, currentC: number, r: TempRange, unit: TempUnit): number {
  const dr = displayRange(r, unit)
  const d = clamp(Math.round(toUnit(rawC, unit)), dr.min, dr.max)
  return d === curveTempToDisplay(currentC, unit) ? currentC : fromDisplay(d, r, unit)
}

/** a point's °C after an arrow-key step of `step` whole degrees of `unit` */
export function stepTemp(currentC: number, step: number, r: TempRange, unit: TempUnit): number {
  const dr = displayRange(r, unit)
  const now = curveTempToDisplay(currentC, unit)
  const d = clamp(now + step, dr.min, dr.max)
  return d === now ? currentC : fromDisplay(d, r, unit)
}
