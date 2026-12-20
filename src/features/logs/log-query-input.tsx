import { Search } from 'lucide-react'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import type { LogFields } from '@/api/types'
import { highlightLogQuery, suggestLogQuery, tokenAt, type HighlightKind, type LogSuggestion as Suggestion } from '@/lib/log-query'
import { cn } from '@/lib/utils'

const TOKEN_CLASS: Record<HighlightKind, string> = {
  key: 'text-level-info',
  value: 'text-foreground',
  negate: 'text-level-error',
  term: 'text-foreground',
  space: '',
}

export function LogQueryInput({ value, onSubmit, prefix, fields }: { value: string; onSubmit: (q: string) => void; prefix?: string; fields?: LogFields }) {
  const [draft, setDraft] = useState(value)
  const [caret, setCaret] = useState(0)
  const [focused, setFocused] = useState(false)
  const [dismissed, setDismissed] = useState(false)
  const [active, setActive] = useState(-1)
  const ref = useRef<HTMLInputElement>(null)
  const pendingCaret = useRef<number | null>(null)
  const listId = useId()

  useEffect(() => setDraft(value), [value])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.metaKey || e.ctrlKey) return
      const t = e.target as HTMLElement | null
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return
      e.preventDefault()
      ref.current?.focus()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // after accepting a suggestion, put the caret at the end of what was inserted
  useEffect(() => {
    if (pendingCaret.current === null || !ref.current) return
    ref.current.setSelectionRange(pendingCaret.current, pendingCaret.current)
    pendingCaret.current = null
  }, [draft])

  const suggestions = useMemo(() => suggestLogQuery(draft, caret, fields), [draft, caret, fields])
  const open = focused && !dismissed && suggestions.length > 0

  const accept = (s: Suggestion) => {
    const tok = tokenAt(draft, caret)
    const next = draft.slice(0, tok.start) + s.insert + draft.slice(tok.end)
    const at = tok.start + s.insert.length
    pendingCaret.current = at
    setCaret(at)
    setDraft(next)
    setActive(-1)
    setDismissed(false)
  }
  const syncCaret = () => setCaret(ref.current?.selectionStart ?? draft.length)

  return (
    <form
      role="search"
      className="relative flex min-w-[18rem] flex-1 items-center rounded-lg border bg-card focus-within:ring-2 focus-within:ring-ring/50"
      onSubmit={(e) => {
        e.preventDefault()
        setDismissed(true)
        onSubmit(draft.trim())
      }}
    >
      <Search className="ml-3 size-4 shrink-0 text-muted-foreground" />
      {prefix && <span className="ml-2 shrink-0 rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-muted-foreground">{prefix}</span>}
      <div className="relative min-w-0 flex-1">
        <div aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden whitespace-pre px-3 py-2 font-mono text-sm">
          {highlightLogQuery(draft).map((t, i) => (
            <span key={i} className={TOKEN_CLASS[t.kind]}>
              {t.text}
            </span>
          ))}
        </div>
        <input
          ref={ref}
          value={draft}
          role="combobox"
          aria-expanded={open}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={open && active >= 0 ? `${listId}-${active}` : undefined}
          onChange={(e) => {
            setDraft(e.target.value)
            setCaret(e.target.selectionStart ?? e.target.value.length)
            setDismissed(false)
            setActive(-1)
          }}
          onSelect={syncCaret}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onKeyDown={(e) => {
            if (!open) return
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault()
              const n = suggestions.length
              setActive((a) => (e.key === 'ArrowDown' ? (a + 1) % n : (a - 1 + n) % n))
            } else if ((e.key === 'Enter' && active >= 0) || e.key === 'Tab') {
              e.preventDefault()
              accept(suggestions[Math.max(active, 0)])
            } else if (e.key === 'Escape') {
              e.preventDefault()
              setDismissed(true)
            }
          }}
          aria-label="Log query"
          placeholder="level:error host:spark-05 -healthcheck"
          spellCheck={false}
          autoComplete="off"
          className="relative w-full bg-transparent px-3 py-2 font-mono text-sm text-transparent caret-foreground outline-none placeholder:text-muted-foreground"
        />
      </div>
      <kbd className="mr-2 rounded border px-1.5 font-mono text-xs text-muted-foreground">/</kbd>
      {open && (
        <ul id={listId} role="listbox" aria-label="Suggestions" data-testid="query-suggestions" className="absolute top-full left-0 z-30 mt-1 w-full max-w-md overflow-hidden rounded-lg bg-popover p-1 shadow-md ring-1 ring-foreground/10">
          {suggestions.map((s, i) => (
            <li
              key={s.label}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === active}
              onMouseDown={(e) => {
                e.preventDefault()
                accept(s)
              }}
              onMouseEnter={() => setActive(i)}
              className={cn('flex cursor-pointer items-center gap-2 rounded-md px-2 py-1 font-mono text-sm', i === active && 'bg-muted')}
            >
              <span className="min-w-0 flex-1 truncate">{s.label}</span>
              <span className="text-xs text-muted-foreground">{s.hint}</span>
            </li>
          ))}
          <li className="px-2 pt-1 pb-0.5 text-[11px] text-muted-foreground" aria-hidden>
            ↑↓ to pick · Tab or Enter to insert · Esc to close
          </li>
        </ul>
      )}
    </form>
  )
}
