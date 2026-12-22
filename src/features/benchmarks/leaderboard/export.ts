import type { Board, Build, SpeedId } from './data'
import { P_BEST, SPEED_LEAD, TESTS, fmtP, interval, lowerIsBetter, pairTest } from './data'

/**
 * A comparison as a table for the site's papers (MDX): `<Tbl n="…" caption="…">`, a Markdown table with numbers
 * right-aligned, `<Best>` around a lead that passes our rules (Tier 2: exact sign test against the runner-up,
 * p < 0.006; speed: 3% or more), and a caption that carries the settings. Only tests every build ran are listed.
 */

const SPEED_ROWS: { k: SpeedId; label: string }[] = [
  { k: 'decode1', label: 'Decode, 1 stream (tok/s)' },
  { k: 'decode2', label: 'Decode, 2 streams total (tok/s)' },
  { k: 'decode4', label: 'Decode, 4 streams total (tok/s)' },
  { k: 'prose1', label: 'Decode, prose at T=1, 1 stream (tok/s)' },
  { k: 'prose2', label: 'Decode, prose at T=1, 2 streams total (tok/s)' },
  { k: 'prose4', label: 'Decode, prose at T=1, 4 streams total (tok/s)' },
  { k: 'prefill8k', label: 'Prefill at 8K (tok/s)' },
  { k: 'ttft', label: 'Time to first token at 8K (ms)' },
]

/** Text that sits in MDX: angle brackets and braces escaped, pipes kept out of cells, quotes made typographic. */
export const mdxText = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/[{}]/g, (c) => (c === '{' ? '&#123;' : '&#125;')).replace(/\|/g, '/').replace(/"/g, '”')

const best = (v: string) => `<Best>${v}</Best>`

/** Index of the build that leads a row under our rules, or -1. */
function leader(values: (number | null)[], beats: (a: number, b: number) => boolean): number {
  const idx = values.map((v, i) => ({ v, i })).filter((x): x is { v: number; i: number } => x.v !== null)
  if (idx.length < 2) return -1
  const sorted = [...idx].sort((a, b) => b.v - a.v)
  return beats(sorted[0].i, sorted[1].i) ? sorted[0].i : -1
}

export function compareTable(board: Board, builds: Build[], opts: { n?: string; caption?: string } = {}): string {
  const shared = TESTS.filter((t) => builds.every((b) => b.tier2.tests[t.id]))
  const head = `| Test | ${builds.map((b) => mdxText(b.name)).join(' | ')} |${builds.length === 2 ? ' p |' : ''}`
  const align = `| --- | ${builds.map(() => '---:').join(' | ')} |${builds.length === 2 ? ' ---: |' : ''}`
  const rows: string[] = []

  const scoreRow = (label: string, key: Parameters<typeof interval>[1]) => {
    const ivs = builds.map((b) => interval(b, key))
    if (ivs.some((iv) => !iv)) return
    const means = ivs.map((iv) => iv!.mean)
    const lead = leader(means, (a, b) => {
      const pt = pairTest(board.data.pairs, builds[a].id, builds[b].id, key)
      return pt !== null && pt.p < P_BEST
    })
    const cells = means.map((m, i) => (i === lead ? best((m * 100).toFixed(1)) : (m * 100).toFixed(1)))
    const p = builds.length === 2 ? pairTest(board.data.pairs, builds[0].id, builds[1].id, key) : null
    rows.push(`| ${label} | ${cells.join(' | ')} |${builds.length === 2 ? ` ${p ? fmtP(p.p) : '–'} |` : ''}`)
  }

  for (const t of shared) scoreRow(`${mdxText(t.label)} (${mdxText(t.items)})`, t.id)
  if (shared.length === TESTS.length) scoreRow('ZR Eval overall (8 tests)', 'overall')

  for (const { k, label } of SPEED_ROWS) {
    const vals = builds.map((b) => b.speed[k]?.value ?? null)
    if (vals.some((v) => v === null)) continue
    const lower = lowerIsBetter(k)
    const signed = vals.map((v) => (lower ? -v! : v!))
    const lead = leader(signed, (a, b) => (lower ? vals[b]! / vals[a]! >= SPEED_LEAD : vals[a]! / vals[b]! >= SPEED_LEAD))
    const cells = vals.map((v, i) => {
      const s = k === 'ttft' ? String(Math.round(v!)) : v! >= 100 ? v!.toFixed(0) : v!.toFixed(1)
      return i === lead ? best(s) : s
    })
    rows.push(`| ${label} | ${cells.join(' | ')} |${builds.length === 2 ? ' – |' : ''}`)
  }

  const who = builds.map((b) => `${b.name}: ${b.quant}, ${b.engine}${b.engineCommit ? ` ${b.engineCommit}` : ''}, ${b.sparks} Spark${b.sparks > 1 ? 's' : ''}`).join('; ')
  const speedHow = [...new Set(builds.map((b) => b.speed.decode1?.settings).filter((s): s is string => !!s))]
  const caption =
    opts.caption ??
    [
      `ZR Eval Suite ${board.data.suite} in percent, temperature 0.6, top-p 0.95, 32K output, 4 concurrent requests${builds.length === 2 ? '; p is an exact two-sided sign test over the items where the two builds differ' : ''}.`,
      `Marked: a ZR Eval lead with p < ${P_BEST} against the next build, or a speed lead of 3% or more.`,
      shared.length < TESTS.length ? `Only the ${shared.length} tests every build ran are listed.` : '',
      `Builds: ${who}.`,
      speedHow.length ? `Speed: ${speedHow.join(' / ')}.` : '',
    ]
      .filter(Boolean)
      .join(' ')
  return [`<Tbl n="${mdxText(opts.n ?? '1')}" wide caption="${mdxText(caption)}">`, '', head, align, ...rows, '', '</Tbl>', ''].join('\n')
}
