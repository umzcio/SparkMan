import { Check, Copy } from 'lucide-react'
import { memo, useLayoutEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { ShowcaseStream } from '@/api/types'
import { cn } from '@/lib/utils'

function CopyText({ text }: { text: string }) {
  const [done, setDone] = useState(false)
  return (
    <button
      type="button"
      aria-label="Copy this stream's text"
      disabled={!text}
      onClick={() =>
        void navigator.clipboard.writeText(text).then(
          () => {
            setDone(true)
            setTimeout(() => setDone(false), 1500)
          },
          () => toast.error('Clipboard unavailable in this browser'),
        )
      }
      className="grid size-6 place-items-center rounded text-zinc-500 outline-none hover:bg-white/10 hover:text-zinc-200 focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-40"
    >
      {done ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
    </button>
  )
}

const DOT: Record<ShowcaseStream['status'], string> = {
  pending: 'bg-muted-foreground/50',
  streaming: 'bg-brand motion-safe:animate-pulse',
  done: 'bg-brand',
  error: 'bg-level-error',
  cancelled: 'bg-muted-foreground',
}
const STATUS: Record<ShowcaseStream['status'], string> = { pending: 'waiting', streaming: 'streaming', done: 'done', error: 'failed', cancelled: 'stopped' }

/** One stream: its prompt, the text as it arrives (reasoning dimmed above the answer) and its own figures. */
export const TerminalCard = memo(function TerminalCard({ stream, index }: { stream: ShowcaseStream; index: number }) {
  const body = useRef<HTMLDivElement>(null)
  // follow the end of the text unless the reader scrolled up
  const pinned = useRef(true)
  const size = stream.content.length + stream.reasoning.length
  useLayoutEffect(() => {
    const el = body.current
    if (el && pinned.current) el.scrollTop = el.scrollHeight
  }, [size])
  const live = stream.status === 'streaming'
  return (
    <div className="flex min-w-0 flex-col overflow-hidden rounded-lg border bg-zinc-950 text-zinc-200" data-testid="showcase-stream" data-status={stream.status}>
      <div className="flex items-center gap-2 border-b border-white/10 px-3 py-1.5">
        <span className={cn('size-2 shrink-0 rounded-full', DOT[stream.status])} aria-hidden />
        <span className="font-mono text-[11px] text-zinc-500 tabular-nums">#{index + 1}</span>
        <span className="min-w-0 flex-1 truncate text-xs text-zinc-400" title={stream.prompt}>
          {stream.prompt}
        </span>
        <span className="sr-only">{STATUS[stream.status]}</span>
      </div>
      <div
        ref={body}
        onScroll={(e) => {
          const el = e.currentTarget
          pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24
        }}
        className="h-44 overflow-y-auto sm:h-52 px-3 py-2 font-mono text-[11.5px] leading-relaxed break-words whitespace-pre-wrap"
        data-testid="showcase-text"
      >
        {stream.reasoning && <span className="text-zinc-500 italic">{stream.reasoning}</span>}
        {stream.reasoning && stream.content && '\n\n'}
        <span>{stream.content}</span>
        {live && <span className="ml-px inline-block h-3.5 w-1.5 translate-y-0.5 bg-brand motion-safe:animate-pulse" aria-hidden />}
        {stream.status === 'pending' && <span className="text-zinc-600">waiting for the first token…</span>}
        {stream.error && <span className="block pt-2 text-level-error">{stream.error}</span>}
      </div>
      <div className="flex items-center gap-3 border-t border-white/10 px-3 py-1 font-mono text-[11px] text-zinc-500 tabular-nums">
        <span title="This stream's decode rate">
          <span className={cn(live ? 'text-brand' : 'text-zinc-300')}>{stream.tokPerSec.toFixed(1)}</span> tok/s
        </span>
        <span title="Generated tokens">{stream.tokens.toLocaleString('en-US')} tok</span>
        <span title="Time to first token">TTFT {stream.ttftMs === null ? '—' : `${(stream.ttftMs / 1000).toFixed(2)} s`}</span>
        <span className="ml-auto">
          <CopyText text={stream.reasoning ? `${stream.reasoning}\n\n${stream.content}` : stream.content} />
        </span>
      </div>
    </div>
  )
})
