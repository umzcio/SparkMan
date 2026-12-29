import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { BookmarkPlus, MessageSquareText, Pencil, Plus } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { MAX_PROMPT_TEXT, MAX_PROMPT_TITLE, type Prompt, type PromptBody } from '@/host-sessions/protocol'
import { promptsApi } from '@/host-sessions/prompts-api'
import { Button } from '@/components/ui/button'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { TOUCH } from '@/lib/use-coarse-pointer'
import { cn } from '@/lib/utils'
import type { MessageBox } from './message-box'
import { usePhone } from './phone'

const KEYS = 9
const mac = /Mac|iPhone|iPad/.test(navigator.platform)
const keyName = (key: string | number) => (mac ? `⌥${key}` : `Alt+${key}`)
const onError = (e: Error) => toast.error(e.message)

/** Which of the page's keys was pressed: `P` for the list, or a digit for a prompt. */
export function promptKey(e: Pick<KeyboardEvent, 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'code' | 'key'>): 'P' | number | null {
  if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return null
  const key = /^(?:Key(P)|Digit([1-9]))$/.exec(e.code)
  if (!key) return null
  // on some keyboards this is how a bracket or an @ is typed
  if (e.key.length === 1 && e.key <= '~' && e.key.toUpperCase() !== (key[1] ?? key[2])) return null
  return key[1] ? 'P' : Number(key[2])
}

export const firstLine = (text: string, most = MAX_PROMPT_TITLE) => {
  const line = text.trim().split('\n')[0].trim()
  return line.length > most ? `${line.slice(0, most - 1).trimEnd()}…` : line
}

/** Every word somebody looks for is in there; the list keeps its order. */
const says = (_id: string, search: string, words: string[] = []) => (search.toLowerCase().split(/\s+/).every((w) => words.join(' ').toLowerCase().includes(w)) ? 1 : 0)

type Draft = Partial<Prompt> & { text: string }

function PromptDialog({ draft, all, onClose, onSaved }: { draft: Draft; all: Prompt[]; onClose: () => void; onSaved: (all: Prompt[]) => void }) {
  const was = draft.id === undefined ? -1 : all.findIndex((p) => p.id === draft.id)
  const places = was < 0 ? all.length + 1 : all.length
  const last = Math.min(KEYS, places)
  const [title, setTitle] = useState(draft.title ?? '')
  const [text, setText] = useState(draft.text)
  const [at, setAt] = useState(was < 0 ? all.length : was)
  const [sure, setSure] = useState(false)
  const done = {
    onSuccess: (now: Prompt[]) => {
      onSaved(now)
      onClose()
    },
    onError,
  }
  const save = useMutation({ mutationFn: (body: PromptBody) => promptsApi.save({ ...body, id: draft.id }), ...done })
  const remove = useMutation({ mutationFn: (id: string) => promptsApi.remove(id), ...done })
  const busy = save.isPending || remove.isPending
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-xl">
        <form
          className="contents"
          onSubmit={(e) => {
            e.preventDefault()
            save.mutate({ title: title.trim() || firstLine(text), text, ...(at === was ? {} : { at }) })
          }}
        >
          <DialogHeader>
            <DialogTitle>{was < 0 ? 'New prompt' : 'Edit prompt'}</DialogTitle>
            <DialogDescription>One click or its key puts it into the message box. You can still change it there before you send it.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-4">
            <div className="grid gap-1.5">
              <Label htmlFor="prompt-text">Prompt</Label>
              <Textarea id="prompt-text" value={text} onChange={(e) => setText(e.target.value)} maxLength={MAX_PROMPT_TEXT} className="max-h-[40dvh] min-h-32" autoFocus />
            </div>
            <div className="flex gap-3">
              <div className="grid min-w-0 flex-1 gap-1.5">
                <Label htmlFor="prompt-title">Name</Label>
                <Input id="prompt-title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={MAX_PROMPT_TITLE} placeholder={firstLine(text, 40) || 'What the list shows'} autoComplete="off" />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="prompt-key">Key</Label>
                <Select value={String(Math.min(at, KEYS))} onValueChange={(v) => setAt(Number(v) < KEYS ? Number(v) : Math.max(KEYS, was))}>
                  <SelectTrigger id="prompt-key" className="w-24">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {Array.from({ length: last }, (_, i) => (
                      <SelectItem key={i} value={String(i)}>
                        {keyName(i + 1)}
                      </SelectItem>
                    ))}
                    {places > KEYS && <SelectItem value={String(KEYS)}>None</SelectItem>}
                  </SelectContent>
                </Select>
              </div>
            </div>
          </div>
          <DialogFooter>
            {draft.id !== undefined && (
              <Button type="button" variant={sure ? 'destructive' : 'ghost'} className="sm:mr-auto" disabled={busy} onClick={() => (sure ? remove.mutate(draft.id!) : setSure(true))}>
                {sure ? 'Delete it for good' : 'Delete'}
              </Button>
            )}
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={!text.trim() || busy}>
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export const usePrompts = () => useQuery({ queryKey: ['prompts'], queryFn: promptsApi.list, retry: false, staleTime: 30_000 })

/** Makes a prompt of a text from elsewhere on the page. */
export function NewPrompt({ text, onClose }: { text: string; onClose: () => void }) {
  const qc = useQueryClient()
  const { data: all } = usePrompts()
  return all && <PromptDialog draft={{ text }} all={all} onClose={onClose} onSaved={(now) => qc.setQueryData(['prompts'], now)} />
}

/** Texts one writes often: a click, or a key, puts them into the message box. */
export function Prompts({ box, inDialog = false, off = false, menu }: { box: MessageBox | null; /** it opens from elsewhere, and has no button here */ menu?: { open: boolean; onOpenChange: (open: boolean) => void }; /** among the buttons of a message box there */ inDialog?: boolean; /** such a dialog is open, and has the keys */ off?: boolean }) {
  const qc = useQueryClient()
  const { data: all } = usePrompts()
  const [own, setOwn] = useState(false)
  const { open, onOpenChange: setOpen } = menu ?? { open: own, onOpenChange: setOwn }
  const phone = usePhone()
  const [draft, setDraft] = useState<Draft | null>(null)
  // the box gets the keyboard then, not the button that opened the list
  const picked = useRef(false)

  const pick = (p: Prompt) => {
    if (!box) return void toast.info('Open a session you can write to first.')
    picked.current = true
    setOpen(false)
    box.insert(p.text)
  }
  const edit = (d: Draft) => {
    picked.current = true
    setOpen(false)
    setDraft(d)
  }

  const onKey = useRef<(e: KeyboardEvent) => void>(() => undefined)
  onKey.current = (e) => {
    const key = promptKey(e)
    if (key === null || !all || draft || off) return
    if (key === 'P') setOpen(!open)
    else if (all[key - 1]) pick(all[key - 1])
    else return
    e.preventDefault()
  }
  useEffect(() => {
    const listen = (e: KeyboardEvent) => onKey.current(e)
    window.addEventListener('keydown', listen)
    return () => window.removeEventListener('keydown', listen)
  }, [])

  if (!all) return null
  const written = open ? (box?.text().trim() ?? '') : ''
  return (
    <>
      <Popover open={open} onOpenChange={setOpen} modal={inDialog || phone}>
        <PopoverTrigger asChild>
          <Button type="button" size={inDialog ? 'icon' : 'sm'} variant={inDialog ? 'ghost' : 'outline'} className={cn(inDialog && 'rounded-lg', menu && 'hidden')} aria-label="Prompts" title={`Prompts (${keyName('P')})`}>
            <MessageSquareText />
            {!inDialog && <span className="hidden sm:inline">Prompts</span>}
          </Button>
        </PopoverTrigger>
        <PopoverContent
          align={inDialog ? 'start' : 'end'}
          collisionPadding={12}
          className="phone-sheet w-[26rem] max-w-[calc(100vw-1.5rem)] gap-0 p-0"
          onOpenAutoFocus={(e) => {
            picked.current = false
            // on a phone the keyboard would cover the list
            if (matchMedia(TOUCH).matches) e.preventDefault()
          }}
          onCloseAutoFocus={(e) => picked.current && e.preventDefault()}
        >
          <Command filter={says}>
            {all.length > 0 && <CommandInput placeholder="Find a prompt…" />}
            <CommandList className="max-h-[min(26rem,60dvh)]">
              {all.length > 0 ? <CommandEmpty>No prompt says that.</CommandEmpty> : <p className="px-3 pt-4 pb-3 text-sm text-muted-foreground">Save what you write often. After that, one click puts it into the message box.</p>}
              {all.length > 0 && (
                <CommandGroup>
                  {!box && <p className="px-2 pt-1 pb-2 text-xs text-muted-foreground">Open a session you can write to, then pick one.</p>}
                  {all.map((p, i) => (
                    <CommandItem key={p.id} value={p.id} keywords={[p.title, p.text]} onSelect={() => pick(p)} className="gap-2 py-1.5 pr-1 [&>svg:last-child]:hidden" data-testid="prompt">
                      <span className="min-w-0 flex-1">
                        <span className="block truncate">{p.title}</span>
                        {firstLine(p.text, 200) !== p.title && <span className="block truncate text-xs text-muted-foreground">{firstLine(p.text, 200)}</span>}
                      </span>
                      {i < KEYS && <kbd className="hidden rounded border px-1 font-mono text-[10px] text-muted-foreground md:inline pointer-coarse:hidden">{keyName(i + 1)}</kbd>}
                      <Button
                        size="icon"
                        variant="ghost"
                        className="size-8 shrink-0 text-muted-foreground max-md:size-11"
                        aria-label={`Edit ${p.title}`}
                        title="Edit"
                        onClick={(e) => {
                          e.stopPropagation()
                          edit(p)
                        }}
                      >
                        <Pencil />
                      </Button>
                    </CommandItem>
                  ))}
                </CommandGroup>
              )}
            </CommandList>
          </Command>
          <div className="flex flex-wrap gap-1 border-t p-1.5 max-md:[&>button]:h-11 max-md:[&>button]:text-[15px]">
            <Button size="sm" variant="ghost" onClick={() => edit({ text: '' })}>
              <Plus />
              New prompt
            </Button>
            {written && (
              <Button size="sm" variant="ghost" onClick={() => edit({ text: written })}>
                <BookmarkPlus />
                Save what I’ve written
              </Button>
            )}
          </div>
        </PopoverContent>
      </Popover>
      {draft && <PromptDialog draft={draft} all={all} onClose={() => setDraft(null)} onSaved={(now) => qc.setQueryData(['prompts'], now)} />}
    </>
  )
}
