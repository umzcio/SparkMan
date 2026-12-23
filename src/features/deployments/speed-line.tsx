import { useId, useState, type PointerEvent } from 'react'
import { formatClock } from '@/lib/format'
import { cn } from '@/lib/utils'

const W = 150
const H = 38
const MINUTE = 60_000

/** Tokens per second over the last hour, a value a minute; point at it to read one. */
export function SpeedLine({ line, now, className }: { line: (number | null)[]; now: number; className?: string }) {
  const id = useId()
  const [at, setAt] = useState<number | null>(null)
  const last = line.length - 1
  const top = Math.max(1, ...line.map((v) => v ?? 0))
  const x = (i: number) => (i / Math.max(1, last)) * W
  const y = (v: number) => H - 2 - (v / top) * (H - 6)
  // a minute without a reading is a gap in the line
  const parts: [number, number][][] = []
  line.forEach((v, i) => {
    if (v === null) return
    if (i === 0 || line[i - 1] === null) parts.push([])
    parts[parts.length - 1].push([x(i), y(v)])
  })
  const path = (p: [number, number][]) => p.map(([a, b], i) => `${i ? 'L' : 'M'}${a.toFixed(1)},${b.toFixed(1)}`).join('')
  const value = at === null ? null : (line[at] ?? null)
  const point = (e: PointerEvent<HTMLElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    setAt(Math.max(0, Math.min(last, Math.round(((e.clientX - r.left) / r.width) * last))))
  }
  return (
    <span className={cn('relative block', className)} onPointerMove={point} onPointerDown={point} onPointerLeave={() => setAt(null)} data-testid="speed-line">
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="block h-[38px] w-full overflow-visible" role="img" aria-label="Tokens per second over the last hour">
        <defs>
          <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="var(--gpu)" stopOpacity="0.22" />
            <stop offset="1" stopColor="var(--gpu)" stopOpacity="0" />
          </linearGradient>
        </defs>
        <line x1="0" x2={W} y1={H - 2} y2={H - 2} stroke="var(--border)" vectorEffect="non-scaling-stroke" />
        {parts.map((p, i) => (
          <g key={i}>
            <path d={`${path(p)}L${p[p.length - 1][0].toFixed(1)},${H - 2}L${p[0][0].toFixed(1)},${H - 2}Z`} fill={`url(#${id})`} />
            <path d={path(p)} fill="none" stroke="var(--gpu)" strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
          </g>
        ))}
        {at !== null && value !== null && <line x1={x(at)} x2={x(at)} y1="0" y2={H - 2} stroke="var(--muted-foreground)" strokeOpacity="0.5" vectorEffect="non-scaling-stroke" />}
      </svg>
      {at !== null && value !== null && (
        // slides from its left to its right edge along the line, so it never leaves the row
        <span
          className="pointer-events-none absolute -top-7 z-10 rounded-md border bg-popover px-1.5 py-0.5 font-mono text-[11px] whitespace-nowrap shadow-md"
          style={{ left: `${(at / last) * 100}%`, transform: `translateX(-${(at / last) * 100}%)` }}
        >
          {formatClock(now - (last - at) * MINUTE, false).slice(0, 5)} · {value.toFixed(value < 10 ? 1 : 0)} tok/s
        </span>
      )}
    </span>
  )
}
