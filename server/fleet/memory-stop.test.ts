// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { LogLine } from '../../src/api/types.ts'
import { LogStore } from './logs.ts'
import { memoryStop, memoryStopText } from './memory-stop.ts'

const line = (ts: number, host: string, service: string, message: string, source: LogLine['source'] = 'journald'): LogLine => ({ id: '', ts, level: 'info', source, host, service, message, pattern: '', attributes: {} })

function guard(logs: LogStore, ts: number, host: string, name: string) {
  logs.add(line(ts, host, 'earlyoom', 'mem avail:  6205 of 124608 MiB ( 4.98%), swap free: 14763 of 16383 MiB (90.11%)'))
  logs.add(line(ts, host, 'earlyoom', 'low memory! at or below SIGTERM limits: mem  5.00%, swap 100.00%'))
  logs.add(line(ts, host, 'earlyoom', `sending SIGTERM to process 55217 uid 0 "${name}": badness 978, VmRSS 1252 MiB`))
}

describe('a model ended for lack of memory', () => {
  it('finds who was ended, when, and what was left', () => {
    const logs = new LogStore(':memory:')
    guard(logs, 1000, 'spark-02', 'tensorfold-nati')
    guard(logs, 11_000, 'spark-02', 'tensorfold-nati')
    const stop = memoryStop(logs, ['spark-01', 'spark-02'], 500)!
    expect(stop).toMatchObject({ host: 'spark-02', ts: 1000 })
    expect(memoryStopText(stop)).toBe('spark-02 was almost out of memory (6.5 of 131 GB left), so the model was stopped to keep the Spark from freezing')
  })

  it('leaves out other hosts, earlier times, and programs that are no engine', () => {
    const logs = new LogStore(':memory:')
    guard(logs, 1000, 'spark-01', 'tensorfold-nati')
    guard(logs, 3000, 'spark-01', 'pipewire')
    guard(logs, 3000, 'spark-03', 'python3')
    logs.add(line(3000, 'spark-01', 'kernel', 'Out of memory: Killed process 2534 (pipewire) total-vm:125448kB, anon-rss:0kB', 'kernel'))
    expect(memoryStop(logs, ['spark-01'], 2000)).toBeNull()
    expect(memoryStop(logs, [], 0)).toBeNull()
  })

  it('knows when Linux itself had to do it', () => {
    const logs = new LogStore(':memory:')
    logs.add(line(3000, 'spark-01', 'kernel', 'Out of memory: Killed process 991 (pt_main_thread) total-vm:125448kB, anon-rss:0kB', 'kernel'))
    expect(memoryStopText(memoryStop(logs, ['spark-01'], 2000)!)).toBe('spark-01 ran out of memory, so Linux stopped the model')
  })
})
