// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { describeErrors, ROCE_COUNTERS, ROCE_KEEP_MS, RoceErrors, type RoceReading } from './roce.ts'

const MIN = 60_000
const zero = Object.fromEntries(ROCE_COUNTERS.map((k) => [k, 0]))
const port = (over: Record<string, number | null> = {}) => ({ ...zero, ...over })
const read = (over: Record<string, number | null> = {}): RoceReading => ({ enp1s0f0np0: port(over), enP2p1s0f0np0: port() })

describe('RoceErrors', () => {
  it('counts what went up inside the window, per port and by kind', () => {
    const r = new RoceErrors()
    r.record('a', 0, read({ packet_seq_err: 500 }))
    // the first reading is where counting starts
    expect(r.risen('a', 'loss', 0, 1)).toEqual([])
    r.record('a', MIN, read({ packet_seq_err: 504 }))
    r.record('a', 2 * MIN, read({ packet_seq_err: 510, local_ack_timeout_err: 2, out_of_buffer: 7 }))
    expect(r.risen('a', 'loss', 0, 12)).toEqual([
      { iface: 'enp1s0f0np0', kind: 'loss', label: 'sequence errors', count: 10 },
      { iface: 'enp1s0f0np0', kind: 'loss', label: 'ACK timeouts', count: 2 },
    ])
    expect(r.risen('a', 'loss', 0, 13)).toEqual([])
    expect(r.risen('a', 'loss', 2 * MIN, 1).map((e) => e.count)).toEqual([6, 2])
    expect(r.risen('a', 'pressure', 0, 1)).toEqual([{ iface: 'enp1s0f0np0', kind: 'pressure', label: 'messages without a buffer', count: 7 }])
    expect(r.risen('b', 'loss', 0, 1)).toEqual([])
    r.settle('a')
    expect(r.risen('a', 'loss', 0, 1)).toEqual([])
  })

  it('does not add up ports: ten errors spread over two is not ten on one', () => {
    const r = new RoceErrors()
    r.record('a', 0, read())
    r.record('a', MIN, { enp1s0f0np0: port({ packet_seq_err: 5 }), enP2p1s0f0np0: port({ packet_seq_err: 5 }) })
    expect(r.risen('a', 'loss', 0, 6)).toEqual([])
    expect(r.risen('a', 'loss', 0, 5)).toHaveLength(2)
  })

  it('starts over when a counter falls or was missing, instead of counting its total', () => {
    const r = new RoceErrors()
    r.record('a', 0, read({ packet_seq_err: 900 }))
    r.record('a', MIN, read({ packet_seq_err: 40 })) // rebooted
    r.record('a', 2 * MIN, read({ packet_seq_err: null }))
    r.record('a', 3 * MIN, read({ packet_seq_err: 45 }))
    expect(r.risen('a', 'loss', 0, 1)).toEqual([])
    r.record('a', 4 * MIN, read({ packet_seq_err: 46 }))
    expect(r.risen('a', 'loss', 0, 1)).toMatchObject([{ count: 1 }])
  })

  it('drops rises older than the longest window', () => {
    const r = new RoceErrors()
    r.record('a', 0, read())
    r.record('a', MIN, read({ packet_seq_err: 9 }))
    r.record('a', MIN + ROCE_KEEP_MS, read({ packet_seq_err: 9 }))
    expect(r.risen('a', 'loss', 0, 1)).toEqual([])
  })

  it('tells zero from not reported', () => {
    const r = new RoceErrors()
    expect(r.totals('a')).toBeNull()
    r.record('a', 0, {})
    expect(r.totals('a')).toBeNull()
    r.record('a', 0, { enp1s0f0np0: Object.fromEntries(ROCE_COUNTERS.map((k) => [k, null])) })
    expect(r.totals('a')).toBeNull()
    r.record('a', 0, read())
    expect(r.totals('a')).toEqual([])
    r.record('a', 0, read({ rx_icrc_encapsulated: 1200, req_rnr_retries_exceeded: 1 }))
    expect(describeErrors(r.totals('a')!)).toBe('enp1s0f0np0: 1,200 bad checksums, 1 transfers given up waiting for the receiver')
  })
})
