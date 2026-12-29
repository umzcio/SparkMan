import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'

/** Where somebody clicked; `n` tells one click from the next. */
export interface Point {
  n: number
  x: number
  y: number
}

/** A menu where a right click was made. */
export function PointMenu({ at, open, onOpenChange, label, children }: { at: Point; open: boolean; onOpenChange: (open: boolean) => void; label: string; children: ReactNode }) {
  return (
    <DropdownMenu key={at.n} open={open} onOpenChange={onOpenChange} modal={false}>
      {/* outside: what moves in would take it along */}
      {createPortal(
        <DropdownMenuTrigger asChild>
          <span aria-hidden className="pointer-events-none fixed" style={{ left: at.x, top: at.y }} />
        </DropdownMenuTrigger>,
        document.body,
      )}
      <DropdownMenuContent
        side="right"
        // not under the pointer: letting go there would already pick something
        sideOffset={2}
        collisionPadding={8}
        className="w-auto min-w-40 max-md:min-w-52 max-md:[&>[role=menuitem]]:min-h-11 max-md:[&>[role=menuitem]]:px-3 max-md:[&>[role=menuitem]]:text-base"
        aria-labelledby={undefined}
        aria-label={label}
        onCloseAutoFocus={(e) => e.preventDefault()}
        onContextMenu={(e) => e.preventDefault()}
        onMouseDown={(e) => e.preventDefault()}
      >
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
