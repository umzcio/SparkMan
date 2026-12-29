import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, ExternalLink, SquareCheck, Square, SquareTerminal } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { TERMINAL_KEYS, TERMINAL_WRITE, type TerminalAnswerBody, type TerminalKey, type TerminalOption, type TerminalScreen } from '@/host-sessions/protocol'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { PermissionPages } from './permission-pages'

const KEYS: Record<TerminalKey, ReactNode> = { Escape: 'Esc', Up: <ArrowUp />, Down: <ArrowDown />, Left: <ArrowLeft />, Right: <ArrowRight />, Space: 'Space', Tab: 'Tab', Enter: 'Enter' }

/** The line of a dialog that wants something pasted, such as the code of a sign-in. It is sent with Enter behind it. */
function Field({ label, busy, onWrite }: { label: string; busy: boolean; onWrite: (words: string) => void }) {
  const [words, setWords] = useState('')
  return (
    <form
      className="flex min-w-0 flex-1 basis-72 gap-2"
      onSubmit={(e) => {
        e.preventDefault()
        if (words.trim() && !busy) onWrite(words.trim())
      }}
    >
      <Input value={words} onChange={(e) => setWords(e.target.value)} placeholder={label} aria-label={label} maxLength={2000} autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} className="h-8 min-w-0 font-mono placeholder:font-sans max-md:h-11 max-md:text-base" />
      <Button type="submit" size="sm" className="max-md:h-11 max-md:px-4" disabled={busy || !words.trim()}>
        Send
      </Button>
    </form>
  )
}

/** What a session's tmux window asks, as it stands there, with its answers as buttons. Works for any of Claude Code's own dialogs. */
export function TerminalQuestion({ screen, place, asks, busy, onAnswer }: { screen: TerminalScreen; place: string; asks: boolean; busy: boolean; onAnswer: (body: TerminalAnswerBody) => void }) {
  const [writing, setWriting] = useState<TerminalOption | null>(null)
  const [words, setWords] = useState('')
  const [keys, setKeys] = useState(false)
  const press = (key: string) => onAnswer({ screen: screen.id, key })
  // the options are buttons: no need to read them twice
  const lines = screen.lines.slice(0, screen.asked)
  const pages = screen.tabs !== undefined
  const few = screen.options.length > 0 || screen.field !== undefined || pages
  const option = writing && screen.options.find((o) => o.key === writing.key && o.words)

  return (
    <div className="enter-pop attention-pulse relative z-20 mx-3 mb-3 flex min-h-0 max-md:mx-2 max-md:mb-2 flex-col overflow-y-auto rounded-lg border border-level-warn/50 bg-background bg-linear-to-r from-level-warn/10 to-level-warn/10 px-3 py-2.5 text-sm" data-testid="terminal-question">
      <div className="flex items-center gap-2 font-medium">
        <SquareTerminal className="size-4 shrink-0 text-level-warn" />
        {screen.title ? `${screen.title} in ${place}` : asks ? `Claude asks in ${place}` : `Open in ${place}`}
      </div>
      {pages && <PermissionPages screen={screen} busy={busy} onPress={press} />}
      {!pages && lines.some(Boolean) && (
        <pre className="mt-2 max-h-[min(20rem,40svh)] shrink-0 overflow-auto rounded-md bg-surface-2 px-3 py-2 font-mono text-xs leading-relaxed" tabIndex={0} aria-label={`What ${place} shows`}>
          {lines.join('\n').trim()}
        </pre>
      )}
      {!pages && screen.options.length > 0 && (
        <div className="mt-2 flex flex-col gap-1.5 sm:flex-row sm:flex-wrap">
          {screen.options.map((o) => (
            <Button key={o.key} size="sm" variant={o.key === 'next' ? 'default' : 'outline'} className="h-auto min-h-8 max-w-full justify-start py-1.5 max-md:min-h-12 max-md:rounded-xl max-md:px-3.5 max-md:text-[15px] text-left whitespace-normal" disabled={busy} aria-pressed={o.checked} onClick={() => (o.words ? setWriting(o) : press(o.key))}>
              {o.key === 'next' || o.key.startsWith('row:') ? null : o.checked === undefined ? <kbd className="font-mono text-xs text-muted-foreground">{o.key}</kbd> : o.checked ? <SquareCheck /> : <Square />}
              <span className="min-w-0">
                {o.label}
                {o.hint && <span className="block text-xs font-normal text-muted-foreground">{o.hint}</span>}
              </span>
            </Button>
          ))}
        </div>
      )}
      {screen.field !== undefined && (
        <div className="mt-2 flex flex-wrap gap-2">
          {screen.link && (
            <Button size="sm" variant="outline" asChild>
              <a href={screen.link} target="_blank" rel="noreferrer noopener">
                <ExternalLink />
                Open {new URL(screen.link).hostname}
              </a>
            </Button>
          )}
          <Field key={screen.field} label={screen.field} busy={busy} onWrite={(text) => onAnswer({ screen: screen.id, key: TERMINAL_WRITE, words: text })} />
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
          <Button type="submit" size="sm" className="max-md:h-11 max-md:px-4" disabled={busy || !words.trim()}>
            Answer
          </Button>
        </form>
      )}
      <div className="mt-2 flex flex-wrap gap-1" role="group" aria-label="Keys">
        {(keys || !few ? TERMINAL_KEYS : pages ? [] : (['Escape'] as const)).map((k) => (
          <Button key={k} size="sm" variant="ghost" className="h-7 px-2 font-mono text-xs text-muted-foreground max-md:h-11 max-md:min-w-11" disabled={busy} aria-label={k} onClick={() => press(k)}>
            {KEYS[k]}
          </Button>
        ))}
        {!keys && few && (
          <Button size="sm" variant="ghost" className="h-7 px-2 text-xs text-muted-foreground max-md:h-11" onClick={() => setKeys(true)}>
            More keys
          </Button>
        )}
      </div>
    </div>
  )
}
