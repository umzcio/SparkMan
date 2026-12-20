import { describe, expect, it } from 'vitest'
import { mockLeaderboard } from '@/api/mock/leaderboard'
import { makeBoard } from './data'
import { compareTable, mdxText } from './export'

const board = makeBoard(mockLeaderboard())
const pick = (...ids: string[]) => ids.map((id) => board.buildById(id)!)

/** The table lines between <Tbl …> and </Tbl>, as cells. */
function parse(mdx: string) {
  const lines = mdx.split('\n')
  expect(lines[0]).toMatch(/^<Tbl n="\d+" wide caption="[^"]+">$/)
  expect(lines[1]).toBe('')
  const end = lines.indexOf('</Tbl>')
  expect(lines[end - 1]).toBe('')
  const rows = lines.slice(2, end - 1).map((l) => {
    expect(l.startsWith('| ') && l.endsWith(' |')).toBe(true)
    return l.slice(2, -2).split(' | ')
  })
  return { caption: lines[0], head: rows[0], align: rows[1], body: rows.slice(2) }
}

describe('site table export', () => {
  it('writes the published paper table form: Tbl wrapper, header, right-aligned numbers, one row per shared test', () => {
    const t = parse(compareTable(board, pick('qwen3-235b-4x', 'qwen3-235b-2x')))
    expect(t.head).toEqual(['Test', 'Qwen3 235B A22B 4×', 'Qwen3 235B A22B 2×', 'p'])
    expect(t.align).toEqual(['---', '---:', '---:', '---:'])
    expect(t.body.every((r) => r.length === 4)).toBe(true)
    expect(t.body[0][0]).toBe('GPQA Diamond (198 questions)')
    expect(t.body.some((r) => r[0] === 'ZR Eval overall (8 tests)')).toBe(true)
    expect(t.caption).toMatch(/temperature 0\.6/)
    expect(t.caption).toMatch(/Builds: Qwen3 235B A22B 4×: NVFP4, vLLM, 4 Sparks/)
  })

  it('lists only the tests every build ran and says so; no overall without all 8', () => {
    const t = parse(compareTable(board, pick('qwen3-235b-4x', 'deepseek-v31-4x')))
    expect(t.body.filter((r) => /\(\d/.test(r[0])).length).toBe(5)
    expect(t.body.some((r) => r[0].startsWith('Tier 2 overall'))).toBe(false)
    expect(t.caption).toMatch(/Only the 5 tests every build ran/)
  })

  it('marks a speed lead of 3% or more, and no Tier 2 lead without p < 0.006 (negative control)', () => {
    const mdx = compareTable(board, pick('gpt-oss-120b-2x', 'gpt-oss-120b-1x'))
    const t = parse(mdx)
    const decode = t.body.find((r) => r[0].startsWith('Decode, 1 stream'))!
    expect(decode[1]).toBe('<Best>71.8</Best>')
    for (const r of t.body.filter((x) => /\(\d/.test(x[0]))) {
      const p = Number(r[3])
      if (!(p < 0.006)) expect(r.slice(1, 3).some((c) => c.includes('<Best>'))).toBe(false)
    }
  })

  it('escapes text that would break MDX', () => {
    expect(mdxText('a < b | {c} "d"')).toBe('a &lt; b / &#123;c&#125; ”d”')
  })
})
