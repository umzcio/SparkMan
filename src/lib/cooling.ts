// Fan control for the rack's front fans and its rack fan. Pure, so the simulator and the host's Pico bridge share it.
// Everything here is °C; `unit` only changes how the texts for the UI read.

import { formatTemp, tempValue, unitSymbol, type TempUnit } from './temp'

export interface CurvePoint {
  tempC: number
  /** 0–100 */
  duty: number
}

export interface CoolingPolicy {
  /** 2–6 points, temperatures increasing, duty never decreasing */
  curve: CurvePoint[]
  /** a box at or above `util` % GPU asks for at least `duty` %, before its heat shows */
  loadFloor: { util: number; duty: number }
  minDuty: number
  /** how long a fan holds after its last rise before slowing down */
  holdMs: number
  /** duty points per second once the hold is over */
  rampDownPerSec: number
}

export type FanReasonKind = 'temp' | 'load' | 'no-data' | 'idle' | 'manual' | 'failsafe'

/** why a fan runs at its speed: the box that set it and the reading */
export interface FanReason {
  kind: FanReasonKind
  nodeId?: string
  value?: number
}

/** what the loop needs from a box; null when it is offline, rebooting or silent */
export type Thermal = { gpuTempC: number; gpuUtil: number } | null

export interface Demand {
  duty: number
  reason: FanReason
}

export interface DutyState {
  duty: number
  /** last time the duty rose (starts the hold) */
  heldAt: number
  /** last step */
  at: number
}

export const CURVE_TEMP_MIN = 30
export const CURVE_TEMP_MAX = 95

export const DEFAULT_POLICY: CoolingPolicy = {
  curve: [
    { tempC: 45, duty: 25 },
    { tempC: 60, duty: 40 },
    { tempC: 72, duty: 65 },
    { tempC: 82, duty: 100 },
  ],
  loadFloor: { util: 80, duty: 50 },
  minDuty: 20,
  holdMs: 30_000,
  rampDownPerSec: 2,
}

const clampDuty = (d: number) => Math.min(100, Math.max(0, d))

export function curveDuty(curve: CurvePoint[], tempC: number): number {
  const first = curve[0]
  const last = curve[curve.length - 1]
  if (tempC <= first.tempC) return first.duty
  if (tempC >= last.tempC) return last.duty
  for (let i = 1; i < curve.length; i++) {
    const a = curve[i - 1]
    const b = curve[i]
    if (tempC <= b.tempC) return a.duty + ((tempC - a.tempC) / (b.tempC - a.tempC)) * (b.duty - a.duty)
  }
  return last.duty
}

export function nodeDemand(policy: CoolingPolicy, nodeId: string, thermal: Thermal): Demand {
  if (!thermal) return { duty: 100, reason: { kind: 'no-data', nodeId } }
  const byTemp = curveDuty(policy.curve, thermal.gpuTempC)
  const byLoad = thermal.gpuUtil >= policy.loadFloor.util ? policy.loadFloor.duty : 0
  const duty = clampDuty(Math.max(byTemp, byLoad, policy.minDuty))
  return byLoad > byTemp
    ? { duty, reason: { kind: 'load', nodeId, value: thermal.gpuUtil } }
    : { duty, reason: { kind: 'temp', nodeId, value: thermal.gpuTempC } }
}

/** The fan follows its hungriest box; ties go to the hotter one, and a silent box counts as hottest. */
export function zoneTarget(policy: CoolingPolicy, zone: { id: string; thermal: Thermal }[]): Demand {
  let best: (Demand & { temp: number }) | null = null
  for (const n of zone) {
    const d = nodeDemand(policy, n.id, n.thermal)
    const temp = n.thermal ? n.thermal.gpuTempC : Infinity
    if (!best || d.duty > best.duty || (d.duty === best.duty && temp > best.temp)) best = { ...d, temp }
  }
  return best ? { duty: best.duty, reason: best.reason } : { duty: policy.minDuty, reason: { kind: 'idle' } }
}

/** Rise at once; after a rise, hold `holdMs`, then fall at `rampDownPerSec` until reaching the target. */
export function stepDuty(prev: DutyState | null, target: number, now: number, policy: Pick<CoolingPolicy, 'holdMs' | 'rampDownPerSec'>): DutyState {
  if (!prev || target >= prev.duty) return { duty: target, heldAt: now, at: now }
  const holdEnds = prev.heldAt + policy.holdMs
  if (now < holdEnds) return { duty: prev.duty, heldAt: prev.heldAt, at: now }
  const from = Math.max(prev.at, holdEnds)
  return { duty: Math.max(target, prev.duty - (policy.rampDownPerSec * (now - from)) / 1000), heldAt: prev.heldAt, at: now }
}

const inRange = (v: number, lo: number, hi: number) => Number.isFinite(v) && v >= lo && v <= hi

export function validateCurve(curve: CurvePoint[], min = CURVE_TEMP_MIN, max = CURVE_TEMP_MAX, unit: TempUnit = 'C'): string | null {
  if (!Array.isArray(curve) || curve.length < 2 || curve.length > 6) return 'The curve needs 2 to 6 points'
  for (const p of curve) {
    if (!p || !inRange(p.tempC, min, max)) return `Points must sit between ${tempValue(min, unit)}–${tempValue(max, unit)} ${unitSymbol(unit)}`
    if (!inRange(p.duty, 0, 100)) return 'Fan speed must be 0–100 %'
  }
  for (let i = 1; i < curve.length; i++) {
    if (curve[i].tempC <= curve[i - 1].tempC) return 'Temperatures must increase from left to right'
    if (curve[i].duty < curve[i - 1].duty) return 'A hotter point can’t run the fans slower'
  }
  return null
}

export function validatePolicy(p: CoolingPolicy, unit: TempUnit = 'C'): string | null {
  if (!p || typeof p !== 'object') return 'Missing cooling policy'
  const curve = validateCurve(p.curve, CURVE_TEMP_MIN, CURVE_TEMP_MAX, unit)
  if (curve) return curve
  if (!p.loadFloor || !inRange(p.loadFloor.util, 0, 100) || !inRange(p.loadFloor.duty, 0, 100)) return 'Load floor must be 0–100 %'
  if (!inRange(p.minDuty, 0, 100)) return 'Minimum speed must be 0–100 %'
  if (!inRange(p.holdMs, 0, 600_000)) return 'Hold must be 0–600 s'
  if (!(Number.isFinite(p.rampDownPerSec) && p.rampDownPerSec > 0)) return 'Ramp-down must be above 0 %/s'
  return null
}

export function reasonText(r: FanReason, unit: TempUnit = 'C'): string {
  switch (r.kind) {
    case 'temp':
      return `${r.nodeId} ${formatTemp(r.value ?? 0, unit)}`
    case 'load':
      return `Load floor · ${r.nodeId} ${Math.round(r.value ?? 0)}% GPU`
    case 'no-data':
      return `${r.nodeId} offline — running safe`
    case 'idle':
      return 'No boxes in this zone'
    case 'manual':
      return 'Manual'
    case 'failsafe':
      return 'Pico failsafe'
  }
}

// ---------- the rack fan ----------
// Its own channel on the Pico (the fans on the rack's roof), apart from the front fans: no zone, no
// node temperatures. It runs at a fixed speed, or follows the rack-air probe on its own curve.

/** the rack-air curve's temperature range */
export const RACK_TEMP_MIN = 15
export const RACK_TEMP_MAX = 50

export type RackMode = 'fixed' | 'temp'

export interface RackPolicy {
  /** fixed: always `fixedDuty`; temp: `curve` over the rack-air probe (only once a probe has reported) */
  mode: RackMode
  /** 0–100 */
  fixedDuty: number
  /** rack air °C → duty, 2–6 points */
  curve: CurvePoint[]
}

export const DEFAULT_RACK_POLICY: RackPolicy = {
  mode: 'fixed',
  fixedDuty: 40,
  curve: [
    { tempC: 25, duty: 30 },
    { tempC: 30, duty: 45 },
    { tempC: 35, duty: 70 },
    { tempC: 40, duty: 100 },
  ],
}

/** temp mode slows down gently: rack air moves slowly and the probe reads in 1/16 °C steps */
export const RACK_SMOOTHING = { holdMs: 60_000, rampDownPerSec: 1 }

export type RackReasonKind = 'fixed' | 'temp' | 'probe-lost' | 'failsafe' | 'firmware'

export interface RackReason {
  kind: RackReasonKind
  /** rack air °C for temp */
  value?: number
}

/**
 * What the rack fan should run at. Until a probe has ever reported it runs fixed, whatever the mode says;
 * in temp mode a probe that stopped reporting (`tempC` null) runs it at 100 %.
 */
export function rackTarget(policy: RackPolicy, tempC: number | null, probeSeen: boolean): { duty: number; reason: RackReason } {
  if (policy.mode === 'fixed' || !probeSeen) return { duty: policy.fixedDuty, reason: { kind: 'fixed' } }
  if (tempC === null) return { duty: 100, reason: { kind: 'probe-lost' } }
  return { duty: clampDuty(curveDuty(policy.curve, tempC)), reason: { kind: 'temp', value: tempC } }
}

export function validateRackPolicy(p: RackPolicy, unit: TempUnit = 'C'): string | null {
  if (!p || typeof p !== 'object') return 'Missing rack fan settings'
  if (p.mode !== 'fixed' && p.mode !== 'temp') return 'Mode must be fixed or temp'
  if (!inRange(p.fixedDuty, 0, 100)) return 'Fan speed must be 0–100 %'
  return validateCurve(p.curve, RACK_TEMP_MIN, RACK_TEMP_MAX, unit)
}

export function rackReasonText(r: RackReason, fixedDuty: number, unit: TempUnit = 'C'): string {
  switch (r.kind) {
    case 'fixed':
      return `Fixed at ${fixedDuty}%`
    case 'temp':
      return `Rack air ${formatTemp(r.value ?? 0, unit, { digits: 1 })}`
    case 'probe-lost':
      return 'Rack probe lost — running 100%'
    case 'failsafe':
      return 'Pico failsafe'
    case 'firmware':
      return 'The Pico’s firmware has no rack channel yet'
  }
}
