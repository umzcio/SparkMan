import { useState } from 'react'
import type { HostMode, ModeOption } from '@/host-sessions/protocol'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { cn } from '@/lib/utils'
import { useProvider } from './providers'
import { barSelect } from './session-controls'

/** `own`: what the agent goes by instead, until somebody picks a mode */
export function ModePicker({ mode, own, modes: only, title, disabled, allowBypass, onChange }: { mode: HostMode; own?: string; /** instead of all the agent has */ modes?: ModeOption[]; title?: string; disabled?: boolean; allowBypass: boolean; onChange: (mode: HostMode) => void }) {
  const { modes: all, optInMode, optInConfirm } = useProvider()
  const modes = only ?? all
  const label = own ?? modes.find((m) => m.value === mode)?.label ?? mode
  const [confirmOptIn, setConfirmOptIn] = useState(false)
  return (
    <>
      <Select
        value={own ? '' : mode}
        disabled={disabled}
        onValueChange={(v) => {
          if (v === optInMode) setConfirmOptIn(true)
          else onChange(v as HostMode)
        }}
      >
        <SelectTrigger size="sm" className={cn(barSelect, 'min-w-0 shrink @max-roomy:px-1.5 @max-roomy:[&>svg:last-child]:hidden')} aria-label="Permission mode" title={title}>
          <SelectValue placeholder={own}>
            <span className="truncate">
              {label.replace(/ mode$/, '')}
              {label.endsWith(' mode') && <span className="hidden @roomy:inline"> mode</span>}
            </span>
          </SelectValue>
        </SelectTrigger>
        <SelectContent className="phone-sheet" position="popper" side="top" align="start" collisionPadding={12}>
          {modes.filter((m) => allowBypass || m.value !== optInMode || mode === optInMode).map((m) => (
            <SelectItem key={m.value} value={m.value}>
              <span className="flex flex-col">
                <span>{m.label}</span>
                <span className="text-xs text-muted-foreground">{m.hint}</span>
              </span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {optInMode && optInConfirm && <Dialog open={confirmOptIn} onOpenChange={setConfirmOptIn}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{optInConfirm.title}</DialogTitle>
            <DialogDescription>{optInConfirm.body}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmOptIn(false)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                setConfirmOptIn(false)
                onChange(optInMode)
              }}
            >
              {optInConfirm.action}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>}
    </>
  )
}
