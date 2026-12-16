import { CURVE_TEMP_MAX, CURVE_TEMP_MIN, type CurvePoint } from '@/lib/cooling'

export type Box = { w: number; h: number; pad: number }
/** the chart's temperature axis: the front fans' GPU range unless given */
export type TempRange = { min: number; max: number }

const GPU: TempRange = { min: CURVE_TEMP_MIN, max: CURVE_TEMP_MAX }
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

export function toPx(p: CurvePoint, b: Box, r: TempRange = GPU): { x: number; y: number } {
  return {
    x: b.pad + ((p.tempC - r.min) / (r.max - r.min)) * (b.w - 2 * b.pad),
    y: b.h - b.pad - (p.duty / 100) * (b.h - 2 * b.pad),
  }
}

export function fromPx(x: number, y: number, b: Box, r: TempRange = GPU): CurvePoint {
  const tempC = r.min + ((x - b.pad) / (b.w - 2 * b.pad)) * (r.max - r.min)
  const duty = ((b.h - b.pad - y) / (b.h - 2 * b.pad)) * 100
  return { tempC: Math.round(clamp(tempC, r.min, r.max)), duty: Math.round(clamp(duty, 0, 100)) }
}
