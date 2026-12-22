import type { RdmaError } from '../../src/api/types.ts'

/**
 * The RDMA error counters read on each ConnectX-7 port (the mlx5 driver's hw_counters), by what a rise means:
 * `loss` is the path (packets that got lost or damaged on the way), `pressure` the receiving software (nobody
 * had posted a buffer for them).
 */
const COUNTERS: Record<string, { kind: RdmaError['kind']; label: string }> = {
  packet_seq_err: { kind: 'loss', label: 'sequence errors' },
  implied_nak_seq_err: { kind: 'loss', label: 'skipped ACKs' },
  local_ack_timeout_err: { kind: 'loss', label: 'ACK timeouts' },
  rx_icrc_encapsulated: { kind: 'loss', label: 'bad checksums' },
  req_transport_retries_exceeded: { kind: 'loss', label: 'transfers given up' },
  out_of_buffer: { kind: 'pressure', label: 'messages without a buffer' },
  rnr_nak_retry_err: { kind: 'pressure', label: 'receiver-not-ready retries' },
  req_rnr_retries_exceeded: { kind: 'pressure', label: 'transfers given up waiting for the receiver' },
}
export const ROCE_COUNTERS = Object.keys(COUNTERS)

/** ConnectX-7 netdev → counter → total since boot; null when the port doesn't report that counter */
export type RoceReading = Record<string, Record<string, number | null>>

/** rises are kept this long: the longest window an alert may look back */
export const ROCE_KEEP_MS = 60 * 60_000

const errors = (iface: string, by: Record<string, number>): RdmaError[] =>
  ROCE_COUNTERS.filter((k) => by[k]).map((k) => ({ iface, ...COUNTERS[k], count: by[k] }))

export const describeErrors = (list: RdmaError[]): string => {
  const ports = [...new Set(list.map((e) => e.iface))]
  return ports.map((p) => `${p}: ${list.filter((e) => e.iface === p).map((e) => `${e.count.toLocaleString('en-US')} ${e.label}`).join(', ')}`).join('; ')
}

interface Port {
  last: Record<string, number | null>
  /** counters that went up between two readings, oldest first */
  rises: { t: number; by: Record<string, number> }[]
}

/** Each node's RDMA error counters: their totals, and how much they went up lately. In memory only. */
export class RoceErrors {
  private nodes = new Map<string, Map<string, Port>>()

  record(nodeId: string, t: number, reading: RoceReading): void {
    const before = this.nodes.get(nodeId)
    this.nodes.set(nodeId, new Map(Object.entries(reading).map(([iface, now]) => {
      const p = before?.get(iface)
      const by: Record<string, number> = {}
      for (const [k, v] of Object.entries(now)) {
        const was = p?.last[k]
        // the first reading, one that is missing, or a counter that fell (a reboot): nothing to compare with
        if (v !== null && was != null && v > was) by[k] = v - was
      }
      const rises = (p?.rises ?? []).filter((r) => r.t > t - ROCE_KEEP_MS)
      if (Object.keys(by).length) rises.push({ t, by })
      return [iface, { last: now, rises }]
    })))
  }

  /** What went up since `from`, on each port where it adds up to `atLeast` or more. */
  risen(nodeId: string, kind: RdmaError['kind'], from: number, atLeast: number): RdmaError[] {
    return [...(this.nodes.get(nodeId) ?? [])].flatMap(([iface, p]) => {
      const by: Record<string, number> = {}
      for (const r of p.rises) if (r.t >= from) for (const [k, n] of Object.entries(r.by)) by[k] = (by[k] ?? 0) + n
      const list = errors(iface, by).filter((e) => e.kind === kind)
      return list.reduce((a, e) => a + e.count, 0) >= atLeast ? list : []
    })
  }

  /** The non-zero counters since the node booted; null when it reports none at all, which is not the same as zero. */
  totals(nodeId: string): RdmaError[] | null {
    const ports = [...(this.nodes.get(nodeId) ?? [])].filter(([, p]) => Object.values(p.last).some((v) => v !== null))
    return ports.length ? ports.flatMap(([iface, p]) => errors(iface, Object.fromEntries(Object.entries(p.last).map(([k, v]) => [k, v ?? 0])))) : null
  }

  /** Forget the rises so far: an operator closed the incident they opened. */
  settle(nodeId: string): void {
    for (const p of this.nodes.get(nodeId)?.values() ?? []) p.rises = []
  }
}
