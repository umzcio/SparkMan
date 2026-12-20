import { CalendarClock } from 'lucide-react'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'

const pad = (n: number) => String(n).padStart(2, '0')
/** a timestamp as the local time a datetime-local input takes */
const toLocal = (ts: number) => {
  const d = new Date(ts)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** Any start and end time; spans older than the stored week are read from the archive. */
export function LogWindowPicker({ from, to, active, onApply }: { from: number; to: number; active: boolean; onApply: (w: { from: number; to: number }) => void }) {
  const [open, setOpen] = useState(false)
  const [a, setA] = useState('')
  const [b, setB] = useState('')
  const fromTs = a ? new Date(a).getTime() : NaN
  const toTs = b ? new Date(b).getTime() : NaN
  const bad = !Number.isFinite(fromTs) || !Number.isFinite(toTs) || toTs <= fromTs
  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        if (o) {
          setA(toLocal(from))
          setB(toLocal(to))
        }
        setOpen(o)
      }}
    >
      <PopoverTrigger asChild>
        <Button size="sm" variant="outline" data-testid="window-trigger" className={active ? 'text-brand' : undefined}>
          <CalendarClock />
          Custom
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72">
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault()
            if (bad) return
            setOpen(false)
            onApply({ from: fromTs, to: Math.min(toTs, Date.now()) })
          }}
        >
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="log-window-from">From</Label>
            <Input id="log-window-from" type="datetime-local" value={a} onChange={(e) => setA(e.target.value)} />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="log-window-to">To</Label>
            <Input id="log-window-to" type="datetime-local" value={b} onChange={(e) => setB(e.target.value)} />
          </div>
          {bad && a && b && <p className="text-xs text-destructive">The end must be after the start.</p>}
          <p className="text-xs text-muted-foreground">Lines older than a week come from the archive, at most 7 days of it per search.</p>
          <Button type="submit" size="sm" disabled={bad}>
            Show this window
          </Button>
        </form>
      </PopoverContent>
    </Popover>
  )
}
