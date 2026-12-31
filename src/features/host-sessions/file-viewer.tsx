import { useQuery } from '@tanstack/react-query'
import { Check, Copy, Download, ExternalLink, FileText, Link2, LoaderCircle, X, type LucideIcon } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { EmptyState } from '@/components/query-state'
import { Button } from '@/components/ui/button'
import { Dialog, DialogClose, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { Skeleton } from '@/components/ui/skeleton'
import type { FileView } from '@/host-sessions/protocol'
import type { FileRef } from '@/host-sessions/session-api'
import { formatBytes, formatRelative } from '@/lib/format'
import { cn } from '@/lib/utils'
import { copyPlain, toClipboard, type Copied } from './copying'
import { download, useDownload } from './downloads'
import { Markdown } from './markdown'
import { plainHtml } from './plain-html'
import { useProvider } from './providers'

/** longer than this it takes a browser too long to give it a form */
const MOST_FORMATTED = 300_000
/** px, as `leading-5` has it */
const LINE = 20

/** Asked for once it is worth it: a button that says for a moment that it worked. */
function CopyButton({ label, icon: Icon, what }: { label: string; icon: LucideIcon; what: () => Copied }) {
  const [done, setDone] = useState(false)
  useEffect(() => {
    if (!done) return
    const over = setTimeout(() => setDone(false), 1500)
    return () => clearTimeout(over)
  }, [done])
  const Shown = done ? Check : Icon
  return (
    <Button variant="ghost" size="sm" className={cn('px-2', done && 'text-brand hover:text-brand')} title={label} onClick={() => void toClipboard(what()).then(() => setDone(true), () => toast.error('Clipboard unavailable in this browser'))}>
      <Shown />
      <span className="max-md:sr-only">{label}</span>
    </Button>
  )
}

/** A link, for all a browser can do with one. A click says how far it is. */
function DownloadButton({ url, name }: { url: string; name: string }) {
  const state = useDownload(url)
  const Shown = state === 'going' ? LoaderCircle : state === 'done' ? Check : Download
  return (
    // as wide as its longest word, so that nothing beside it moves
    <Button variant="ghost" size="sm" className={cn('justify-start px-2 md:w-31', state === 'done' && 'text-brand hover:text-brand')} asChild>
      <a
        href={url}
        download={name}
        title="Download"
        aria-disabled={state === 'going'}
        onClick={(e) => {
          if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
          e.preventDefault()
          void download(url, name)
        }}
      >
        <Shown className={cn(state === 'going' && 'animate-spin')} />
        <span className="max-md:sr-only">{state === 'going' ? 'Downloading…' : state === 'done' ? 'Downloaded' : 'Download'}</span>
      </a>
    </Button>
  )
}

/** Text with its lines numbered; `line` is in sight and marked. */
function Lines({ text, line }: { text: string; line?: number }) {
  const mark = useRef<HTMLDivElement>(null)
  useEffect(() => {
    // newer browsers return a promise, which an effect mustn't
    mark.current?.scrollIntoView({ block: 'center' })
  }, [line])
  const lines = text.replace(/\n$/, '').split('\n').length
  return (
    <div className="relative flex w-max min-w-full py-3 font-mono text-xs leading-5 [font-variant-ligatures:none]">
      {line !== undefined && line >= 1 && line <= lines && <div ref={mark} className="absolute inset-x-0 h-5 bg-brand/15" style={{ top: 12 + (line - 1) * LINE }} data-testid="marked-line" />}
      <pre className="sticky left-0 shrink-0 border-r bg-popover px-3 text-right text-muted-foreground/70 select-none" aria-hidden>
        {Array.from({ length: lines }, (_, i) => i + 1).join('\n')}
      </pre>
      <pre className="relative px-3" data-testid="file-text">
        {text}
      </pre>
    </div>
  )
}

/** What some Markdown files say about themselves before they begin. */
const HEAD = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/

function Body({ view, url, line, shown }: { view: FileView; url: string; line?: number; shown: React.RefObject<HTMLDivElement | null> }) {
  const { kind, text, name } = view
  if (kind === 'page') return <iframe src={url} title={name} sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox" className="block size-full bg-white" />
  if (kind === 'pdf') return <iframe src={url} title={name} className="block size-full" />
  if (kind === 'picture') return <img src={url} alt={name} className="mx-auto h-full max-w-full object-scale-down p-3" />
  if (text === undefined) return <EmptyState title="A browser can’t show this kind of file" description="You can download it." />
  if (text === '') return <EmptyState title="This file is empty" />
  if (kind === 'markdown' && line === undefined && text.length <= MOST_FORMATTED) {
    const head = HEAD.exec(text)
    return (
      <div ref={shown} className="mx-auto max-w-3xl px-4 py-5 sm:px-8 sm:py-7">
        {head && <pre className="mb-5 overflow-x-auto rounded-lg border bg-surface-2 p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap text-muted-foreground">{head[1]}</pre>}
        <Markdown text={head ? text.slice(head[0].length) : text} document />
      </div>
    )
  }
  if (/\.txt$/i.test(name) && line === undefined) return <pre className="px-4 py-3 font-mono text-xs leading-5 whitespace-pre-wrap wrap-anywhere" data-testid="file-text">{text}</pre>
  return <Lines text={text} line={line} />
}

/** A file on top of the page: as it looks when it is a document, a page or a picture, and otherwise its text. It is only read. */
export function FileViewer({ sessionId, agent, file, line, open, onOpenChange }: { sessionId: string; agent?: string; file: FileRef; line?: number; open: boolean; onOpenChange: (open: boolean) => void }) {
  const { api, scope } = useProvider()
  const { data: view, error } = useQuery({ queryKey: [scope, 'file', sessionId, agent, file], queryFn: () => api.viewFile(sessionId, file, agent), enabled: open, retry: false, staleTime: 0, gcTime: 0, refetchOnWindowFocus: false })
  const body = useRef<HTMLDivElement>(null)
  const shown = useRef<HTMLDivElement>(null)
  const before = useRef<Element | null>(null)
  const url = api.rawFileUrl(sessionId, file, agent)
  const name = view?.name ?? (file.attached ?? file.name ?? '').replace(/^.*\//, '')
  const folder = file.attached === undefined ? view?.path.slice(0, -name.length) : undefined
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        aria-describedby={undefined}
        className="flex h-[calc(100dvh-1rem)] max-w-[calc(100%-1rem)] flex-col gap-0 overflow-hidden p-0 sm:h-[calc(100dvh-4rem)] sm:max-w-[min(64rem,calc(100%-3rem))]"
        data-testid="file-viewer"
        // the arrow keys move the text, not from button to button
        onOpenAutoFocus={(e) => {
          e.preventDefault()
          before.current = document.activeElement
          body.current?.focus()
        }}
        onCloseAutoFocus={(e) => {
          e.preventDefault()
          if (before.current instanceof HTMLElement) before.current.focus({ preventScroll: true })
        }}
      >
        <header className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b py-2 pr-2 pl-3 sm:pl-4">
          <FileText className="size-4 shrink-0 text-muted-foreground" />
          <div className="min-w-0 flex-1">
            <DialogTitle className="truncate text-sm leading-tight font-medium">{name}</DialogTitle>
            <p className="flex min-w-0 text-xs text-muted-foreground">
              {folder && (
                // too long for a phone, it is the end that says which one
                <span className="truncate font-mono" dir="rtl" title={view?.path}>
                  <bdi>{folder}</bdi>
                </span>
              )}
              {view && (
                <span className="shrink-0 whitespace-pre">
                  {folder && ' · '}
                  {formatBytes(view.size)}
                  <span className="max-sm:hidden"> · changed {formatRelative(view.modified, Date.now())}</span>
                </span>
              )}
            </p>
          </div>
          <div className="flex items-center gap-0.5">
            {view?.text && <CopyButton label={view.cut ? 'Copy this part' : 'Copy'} icon={Copy} what={() => ({ text: view.text!, html: shown.current ? plainHtml(shown.current) : undefined })} />}
            {view && file.attached === undefined && <CopyButton label="Copy path" icon={Link2} what={() => ({ text: view.path })} />}
            {view && <DownloadButton url={api.rawFileUrl(sessionId, file, agent, true)} name={name} />}
            {view && view.kind !== 'other' && (
              <Button variant="ghost" size="icon-sm" asChild>
                <a href={url} target="_blank" rel="noreferrer" aria-label="Open in a new tab" title="Open in a new tab">
                  <ExternalLink />
                </a>
              </Button>
            )}
            <DialogClose asChild>
              <Button variant="ghost" size="icon-sm" aria-label="Close">
                <X />
              </Button>
            </DialogClose>
          </div>
        </header>
        {view?.cut && (
          <p className="shrink-0 border-b bg-surface-2 px-4 py-1.5 text-xs text-muted-foreground">
            The first {formatBytes(new Blob([view.text ?? '']).size)} of {formatBytes(view.size)}. Download it to get all of it.
          </p>
        )}
        <div ref={body} tabIndex={-1} className="min-h-0 flex-1 overflow-auto outline-none" onCopy={(e) => copyPlain(e, shown.current)} data-testid="file-body">
          {error ? (
            <EmptyState title="Couldn’t open this file" description={error.message} />
          ) : view ? (
            <Body view={view} url={url} line={line} shown={shown} />
          ) : (
            <div className="space-y-3 p-6">
              <Skeleton className="h-5 w-1/3" />
              <Skeleton className="h-24 w-full" />
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
