import { ChevronLeft, ChevronRight, ExternalLink, X } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogClose, DialogContent, DialogTitle } from '@/components/ui/dialog'

interface Popup {
  /** goes around a small picture: a click shows the whole one on top of the page, a click for a new tab still gives a new tab */
  link: (name: string, children: ReactNode, className?: string) => ReactNode
  /** the popup itself */
  popup: ReactNode
}

/** Lets a group of pictures be looked at in full without leaving the page. */
export function usePicturePopup(names: string[], fileUrl: (name: string) => string, alt: string): Popup {
  const [open, setOpen] = useState(false)
  const [name, setName] = useState<string | null>(null)
  const at = name === null ? -1 : names.indexOf(name)
  const go = (by: number) => {
    const to = names[at + by]
    if (to !== undefined) setName(to)
  }
  return {
    link: (n, children, className) => (
      <a
        key={n}
        href={fileUrl(n)}
        target="_blank"
        rel="noreferrer"
        className={className}
        onClick={(e) => {
          if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
          e.preventDefault()
          setName(n)
          setOpen(true)
        }}
      >
        {children}
      </a>
    ),
    popup: (
      <Dialog open={open && at >= 0} onOpenChange={setOpen}>
        <DialogContent
          showCloseButton={false}
          aria-describedby={undefined}
          className="w-max max-w-[calc(100%-1rem)] gap-2 p-2 sm:max-w-[calc(100%-2rem)]"
          data-testid="picture-popup"
          onKeyDown={(e) => {
            if (e.key === 'ArrowLeft') go(-1)
            if (e.key === 'ArrowRight') go(1)
          }}
        >
          <DialogTitle className="sr-only">{alt}</DialogTitle>
          {name !== null && <img src={fileUrl(name)} alt={alt} className="mx-auto max-h-[calc(100dvh-6.5rem)] max-w-full rounded-lg bg-surface-2 object-contain" />}
          <div className="flex min-w-56 items-center justify-between gap-2">
            <div className="flex items-center gap-1">
              {names.length > 1 && (
                <>
                  <Button variant="ghost" size="icon-sm" onClick={() => go(-1)} disabled={at <= 0} aria-label="Previous picture">
                    <ChevronLeft />
                  </Button>
                  <span className="text-xs tabular-nums text-muted-foreground">
                    {at + 1} of {names.length}
                  </span>
                  <Button variant="ghost" size="icon-sm" onClick={() => go(1)} disabled={at >= names.length - 1} aria-label="Next picture">
                    <ChevronRight />
                  </Button>
                </>
              )}
            </div>
            <div className="flex items-center gap-1">
              {name !== null && (
                <Button variant="ghost" size="icon-sm" asChild>
                  <a href={fileUrl(name)} target="_blank" rel="noreferrer" aria-label="Open in a new tab" title="Open in a new tab">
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
          </div>
        </DialogContent>
      </Dialog>
    ),
  }
}
