import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, SquareCheck, Square, SquareTerminal } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { TERMINAL_KEYS, type TerminalAnswerBody, type TerminalKey, type TerminalOption, type TerminalScreen } from '@/host-sessions/protocol'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'

const KEYS: Record<TerminalKey, ReactNode> = { Escape: 'Esc', Up: <ArrowUp />, Down: <ArrowDown />, Left: <ArrowLeft />, Right: <ArrowRight />, Space: 'Space', Tab: 'Tab', Enter: 'Enter' }

/** What a session's tmux window asks, as it stands there, with its answers as buttons. Works for any of Claude Code's own dialogs. */
export function TerminalQuestion({ screen, place, asks, busy, onAnswer }: { screen: TerminalScreen; place: string; asks: boolean; busy: boolean; onAnswer: (body: TerminalAnswerBody) => void }) {
  const [writing, setWriting] = useState<TerminalOption | null>(null)
  const [words, setWords] = useState('')
  const [keys, setKeys] = useState(false)
  const press = (key: string) => onAnswer({ screen: screen.id, key })
  // the options are buttons: no need to read them twice
  const lines = screen.lines.slice(0, screen.asked)
  const option = writing && screen.options.find((o) => o.key === writing.key && o.words)

  return (
    <div className="enter-pop attention-pulse mx-3 mb-3 flex min-h-0 flex-col overflow-y-auto rounded-lg border border-level-warn/50 bg-level-warn/10 px-3 py-2.5 text-sm" data-testid="terminal-question">
      <div className="flex items-center gap-2 font-medium">
        <SquareTerminal className="size-4 shrink-0 text-level-warn" />
        {asks ? `Claude asks in ${place}` : `Open in ${place}`}
      </div>
      {lines.some(Boolean) && (
        <pre className="mt-2 max-h-[min(20rem,40svh)] shrink-0 overflow-auto rounded-md bg-surface-2 px-3 py-2 font-mono text-xs leading-relaxed" tabIndex={0} aria-label={`What ${place} shows`}>
          {lines.join('\n').trim()}
        </pre>
      )}
      {screen.options.length > 0 && (
        <div className="mt-2 flex flex-col gap-1.5 sm:flex-row sm:flex-wrap">
          {screen.options.map((o) => (
            <Button key={o.key} size="sm" variant={o.key === 'next' ? 'default' : 'outline'} className="h-auto min-h-8 max-w-full justify-start py-1.5 text-left whitespace-normal" disabled={busy} aria-pressed={o.checked} onClick={() => (o.words ? setWriting(o) : press(o.key))}>
              {o.key === 'next' || o.key.startsWith('row:') ? null : o.checked === undefined ? <kbd className="font-mono text-xs text-muted-foreground">{o.key}</kbd> : o.checked ? <SquareCheck /> : <Square />}
              <span className="min-w-0">
                {o.label}
                {o.hint && <span className="block text-xs font-normal text-muted-foreground">{o.hint}</span>}
              </span>
            </Button>
          ))}
        </div>
      )}
      {option && (
        <form
          className="enter-fade mt-2 flex gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            if (!words.trim() || busy) return
            onAnswer({ screen: screen.id, key: option.key, words: words.trim() })
            setWriting(null)
            setWords('')
          }}
        >
          <Input autoFocus value={words} onChange={(e) => setWords(e.target.value)} placeholder="Your answer" aria-label="Your answer" maxLength={2000} className="h-8" />
          <Button type="submit" size="sm" disabled={busy || !words.trim()}>
            Answer
          </Button>
        </form>
      )}
      <div className="mt-2 flex flex-wrap gap-1" role="group" aria-label="Keys">
        {(keys || screen.options.length === 0 ? TERMINAL_KEYS : (['Escape'] as const)).map((k) => (
          <Button key={k} size="sm" variant="ghost" className="h-7 px-2 font-mono text-xs text-muted-foreground" disabled={busy} aria-label={k} onClick={() => press(k)}>
            {KEYS[k]}
          </Button>
        ))}
        {!keys && screen.options.length > 0 && (
          <Button size="sm" variant="ghost" className="h-7 px-2 text-xs text-muted-foreground" onClick={() => setKeys(true)}>
            More keys
          </Button>
        )}
      </div>
    </div>
  )
}
