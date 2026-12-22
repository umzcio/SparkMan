// The per-node metrics SparkMan samples, shared by the server's history and the simulator.
import type { MetricKey, MetricPoint } from '../api/types.ts'

export const METRIC_KEYS: MetricKey[] = [
  'gpuUtil', 'memUsedGB', 'gpuPowerW', 'gpuTempC', 'acpiTempC', 'cpuUser', 'cpuSystem',
  'netRxBps', 'netTxBps', 'cx7RxBps', 'cx7TxBps', 'diskReadBps', 'diskWriteBps', 'diskUsedPct',
]

/**
 * Metrics whose average hides short peaks: a chart step also carries its lowest and highest reading. Not CPU (drawn
 * stacked, where the parts' peaks don't add up) or disk usage (it barely moves).
 */
export const BAND_KEYS: MetricKey[] = METRIC_KEYS.filter((k) => k !== 'cpuUser' && k !== 'cpuSystem' && k !== 'diskUsedPct')

/** the point with its band closed on its own value: one reading, not an average of several */
export function singleReading(p: MetricPoint): MetricPoint {
  const out = { ...p }
  for (const k of BAND_KEYS) out[`${k}Lo`] = out[`${k}Hi`] = out[k]
  return out
}
