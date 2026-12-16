import { useSyncExternalStore } from 'react'
import { isTempUnit, type TempUnit } from './temp'

// The °C/°F choice: a display preference kept in this browser, like the theme. Every component reading it
// re-renders the moment it changes (and when another tab changes it), no reload.

export const TEMP_UNIT_KEY = 'sparkman-temp-unit'
const DEFAULT: TempUnit = 'C'

const listeners = new Set<() => void>()
// in-memory copy for when storage is blocked
let memory: TempUnit | null = null

export function getTempUnit(): TempUnit {
  try {
    const v = localStorage.getItem(TEMP_UNIT_KEY)
    if (isTempUnit(v)) return v
  } catch {
    // storage unavailable: fall back to memory
  }
  return memory ?? DEFAULT
}

export function setTempUnit(unit: TempUnit): void {
  memory = unit
  try {
    localStorage.setItem(TEMP_UNIT_KEY, unit)
  } catch {
    // storage unavailable (private mode / blocked): keep the in-memory value
  }
  for (const l of listeners) l()
}

function subscribe(onChange: () => void): () => void {
  listeners.add(onChange)
  const onStorage = (e: StorageEvent) => {
    if (e.key === TEMP_UNIT_KEY || e.key === null) onChange()
  }
  window.addEventListener('storage', onStorage)
  return () => {
    listeners.delete(onChange)
    window.removeEventListener('storage', onStorage)
  }
}

export function useTempUnit(): [TempUnit, (unit: TempUnit) => void] {
  const unit = useSyncExternalStore(subscribe, getTempUnit, () => DEFAULT)
  return [unit, setTempUnit]
}
