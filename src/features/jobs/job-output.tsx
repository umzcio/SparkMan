import { ArrowDown, Unplug } from 'lucide-react'
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useClient } from '@/api/client'
import type { JobInfo, JobSource } from '@/api/types'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { formatBytes } from '@/lib/format'
import { FULL_TAIL } from './format'
import { Terminal } from './terminal'

export interface JobOutput {
  term: Terminal
  /** bumps whenever `term` changes */
  version: number
  /** the record as the stream last sent it: on connecting, and when the job ends */
  job: JobInfo | null
  /** where the text is from; null while loading */
  source: JobSource | null
  /** byte offsets the loaded output starts (0: from the beginning) and ends at */
  start: number
  end: number
  /** false while the stream is reconnecting */
  connected: boolean
  error: string | null
}

/** how soon output that couldn't be read is asked for again */
const RETRY_MS = 10_000

/** A job's log or output, whichever tells more unless `want` says: its tail first, then what is added until the job ends. */
export function useJobOutput(id: string, tail: number, want?: JobSource): JobOutput {
  const client = useClient()
  const term = useRef<Terminal>(null)
  term.current ??= new Terminal()
  const [version, setVersion] = useState(0)
  const [job, setJob] = useState<JobInfo | null>(null)
  const [source, setSource] = useState<JobSource | null>(null)
  const [start, setStart] = useState(0)
  const [end, setEnd] = useState(0)
  const [connected, setConnected] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const t = term.current!
    t.reset()
    setVersion((v) => v + 1)
    setJob(null)
    setSource(null)
    setStart(0)
    setEnd(0)
    setError(null)
    setConnected(true)
    let stopped = false
    let stopStream = () => {}
    let retry: ReturnType<typeof setTimeout> | undefined
    // at most one render per frame however fast output arrives
    let frame = 0
    const changed = () => {
      if (!frame) frame = requestAnimationFrame(() => {
        frame = 0
        setVersion((v) => v + 1)
      })
    }
    const load = () => client.getJob(id, { tail, source: want }).then(
      (d) => {
        if (stopped) return
        setError(null)
        if (!d) {
          setError('No such job (it may have been removed).')
          return
        }
        setJob(d.job)
        setSource(d.source)
        setStart(d.start)
        setEnd(d.offset)
        t.write(d.output)
        changed()
        if (d.job.state !== 'running') return
        stopStream = client.streamJob(id, d.offset, d.source, {
          onOutput: (data, offset) => {
            setConnected(true)
            setEnd(offset)
            t.write(data)
            changed()
          },
          onReset: (offset) => {
            t.reset()
            setStart(offset)
            setEnd(offset)
            changed()
          },
          onState: (j) => {
            setConnected(true)
            setJob(j)
          },
          onDisconnect: () => setConnected(false),
        })
      },
      (e: unknown) => {
        if (stopped) return
        setError(e instanceof Error ? e.message : String(e))
        // a log on a network mount can come back
        retry = setTimeout(() => void load(), RETRY_MS)
      },
    )
    void load()
    return () => {
      stopped = true
      clearTimeout(retry)
      stopStream()
      if (frame) cancelAnimationFrame(frame)
    }
  }, [client, id, tail, want])

  return { term: term.current, version, job, source, start, end, connected, error }
}

const BLOCK = 256

/** a run of finished lines; never re-rendered once written */
const Block = memo(function Block({ text }: { text: string }) {
  return <span>{text}</span>
})

/**
 * The output as a terminal shows it: follows the end while you're at the bottom, stops following when you scroll
 * up, and offers a jump back. Finished lines render in fixed blocks so new output re-renders only the last one.
 */
export function TerminalView({ output, onLoadMore }: { output: JobOutput; onLoadMore?: () => void }) {
  const { term, version, start, end, job, source, connected } = output
  const scroller = useRef<HTMLDivElement>(null)
  const following = useRef(true)
  const [atEnd, setAtEnd] = useState(true)
  const cache = useRef(new Map<string, string>())

  const blocks = useMemo(() => {
    void version
    const first = term.dropped
    const total = first + term.lines.length
    const next = new Map<string, string>()
    const out: { key: number; text: string }[] = []
    for (let k = Math.floor(first / BLOCK); k * BLOCK < total; k++) {
      const a = Math.max(k * BLOCK, first)
      const b = Math.min((k + 1) * BLOCK, total)
      const key = `${term.resets}:${k}:${a}:${b}`
      const text = cache.current.get(key) ?? `${term.lines.slice(a - first, b - first).join('\n')}\n`
      next.set(key, text)
      out.push({ key: k, text })
    }
    cache.current = next
    return out
  }, [term, version])

  // another job, or its other log, starts at the bottom
  useEffect(() => {
    following.current = true
    setAtEnd(true)
    cache.current = new Map()
  }, [job?.id, source])

  useLayoutEffect(() => {
    const el = scroller.current
    if (el && following.current) el.scrollTop = el.scrollHeight
  }, [version])

  const onScroll = () => {
    const el = scroller.current
    if (!el) return
    const bottom = el.scrollHeight - el.scrollTop - el.clientHeight < 24
    following.current = bottom
    if (bottom !== atEnd) setAtEnd(bottom)
  }

  const jump = () => {
    const el = scroller.current
    following.current = true
    setAtEnd(true)
    if (el) el.scrollTop = el.scrollHeight
  }

  const empty = blocks.length === 0 && term.current === ''
  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border bg-surface-2">
      {(start > 0 || term.dropped > 0) && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b px-3 py-1.5 text-xs text-muted-foreground">
          {term.dropped > 0 ? (
            <span>{term.dropped.toLocaleString()} older lines dropped to keep this view light.</span>
          ) : (
            <span>Showing the last {formatBytes(end - start)}; {formatBytes(start)} before it.</span>
          )}
          {onLoadMore && term.dropped === 0 && (
            <button type="button" className="font-medium text-foreground underline-offset-4 hover:underline" onClick={onLoadMore}>
              Load up to {formatBytes(FULL_TAIL)}
            </button>
          )}
        </div>
      )}
      {!connected && (
        <Badge variant="outline" className="absolute top-2 right-3 z-10 gap-1.5 bg-background/90 text-level-warn">
          <Unplug className="size-3" /> Reconnecting…
        </Badge>
      )}
      <div ref={scroller} onScroll={onScroll} className="min-h-0 flex-1 overflow-auto overscroll-contain" data-testid="job-output" tabIndex={0} aria-label="Job output">
        <pre className="min-w-0 p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">
          {empty ? (
            <span className="text-muted-foreground">{output.error ?? (job ? (source === 'log' ? 'The log is empty.' : job.state === 'running' ? 'No output yet.' : 'This job printed nothing.') : 'Loading…')}</span>
          ) : (
            <>
              {blocks.map((b) => (
                <Block key={b.key} text={b.text} />
              ))}
              <span>{term.current}</span>
              {job?.state === 'running' && <span className="ml-px inline-block h-[1.1em] w-[0.55em] translate-y-[0.2em] bg-foreground/60 motion-safe:animate-pulse" aria-hidden />}
            </>
          )}
        </pre>
      </div>
      {!atEnd && (
        <Button size="sm" variant="secondary" className="absolute right-4 bottom-4 z-10 shadow-md" onClick={jump} data-testid="job-jump">
          <ArrowDown />
          Jump to latest
        </Button>
      )}
    </div>
  )
}
