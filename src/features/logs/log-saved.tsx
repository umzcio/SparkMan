import { Bookmark, X } from 'lucide-react'
import { useState } from 'react'
import { useSavedLogSearches, useSetSavedLogSearches } from '@/api/hooks'
import type { SavedLogSearch, TimeRange } from '@/api/types'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'

/** Named searches, shared by everyone who signs in to this SparkMan. */
export function SavedSearches({ query, range, onApply, compact = false }: { query: string; range: TimeRange; onApply: (s: SavedLogSearch) => void; compact?: boolean }) {
  const saved = useSavedLogSearches()
  const set = useSetSavedLogSearches()
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const list = saved.data ?? []
  const current = list.find((s) => s.query === query.trim())
  const save = () => {
    const n = name.trim()
    if (!n || !query.trim()) return
    set.mutate([...list.filter((s) => s.name !== n), { id: `s-${Date.now().toString(36)}`, name: n, query: query.trim(), range }], { onSuccess: () => setName('') })
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button size={compact ? 'icon-sm' : 'sm'} variant="outline" data-testid="saved-trigger" aria-label="Saved searches" className={current ? 'text-brand' : undefined}>
          <Bookmark className={current ? 'fill-current' : undefined} />
          {!compact && <span className="max-w-32 truncate">{current ? current.name : 'Saved'}</span>}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 gap-2 p-1.5" data-testid="saved-list">
        {list.length === 0 ? (
          <p className="px-2 py-1 text-xs text-muted-foreground">No saved searches yet.</p>
        ) : (
          <ul>
            {list.map((s) => (
              <li key={s.id} className="group flex items-center rounded-md hover:bg-muted">
                <button
                  type="button"
                  data-testid="saved-item"
                  className="min-w-0 flex-1 px-2 py-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                  onClick={() => {
                    setOpen(false)
                    onApply(s)
                  }}
                >
                  <span className="block truncate text-sm font-medium">{s.name}</span>
                  <span className="block truncate font-mono text-xs text-muted-foreground">
                    {s.query || '(everything)'} · {s.range}
                  </span>
                </button>
                <button
                  type="button"
                  aria-label={`Delete saved search ${s.name}`}
                  className="mr-1 grid size-6 shrink-0 place-items-center rounded text-muted-foreground opacity-0 group-hover:opacity-100 hover:bg-background hover:text-foreground focus-visible:opacity-100"
                  onClick={() => set.mutate(list.filter((x) => x.id !== s.id))}
                >
                  <X className="size-3.5" />
                </button>
              </li>
            ))}
          </ul>
        )}
        <form
          className="flex items-center gap-1.5 border-t px-1 pt-2"
          onSubmit={(e) => {
            e.preventDefault()
            save()
          }}
        >
          <Input value={name} onChange={(e) => setName(e.target.value.slice(0, 60))} placeholder={query.trim() ? 'Name this search' : 'Type a search first'} disabled={!query.trim()} aria-label="Saved search name" className="h-8" />
          <Button type="submit" size="sm" disabled={!name.trim() || !query.trim() || set.isPending}>
            Save
          </Button>
        </form>
        <p className="px-2 pb-1 text-[11px] text-muted-foreground">Saves the search and the time range. Everyone who signs in sees these.</p>
      </PopoverContent>
    </Popover>
  )
}
