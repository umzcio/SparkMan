import { useEffect, useRef } from 'react'
import { useLauncherLog } from '@/api/hooks'
import type { Launcher } from '@/api/types'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'

/** what a launcher's scripts printed on the head, polled while open */
export function LauncherLogSheet({ launcher, onClose }: { launcher: Launcher | null; onClose: () => void }) {
  const log = useLauncherLog(launcher?.id ?? null)
  const pre = useRef<HTMLPreElement>(null)
  // follow the tail unless the reader scrolled up
  useEffect(() => {
    const el = pre.current
    if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 80) el.scrollTop = el.scrollHeight
  }, [log.data])
  return (
    <Sheet open={launcher !== null} onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="w-full sm:max-w-[760px]">
        <SheetHeader>
          <SheetTitle>{launcher?.name} log</SheetTitle>
          <SheetDescription className="font-mono text-xs break-all">
            {launcher?.nodeIds[0]}: ~/.cache/sparkman/launch/{launcher?.id}.log
          </SheetDescription>
        </SheetHeader>
        <pre ref={pre} data-testid="launcher-log" className="mx-4 mb-4 min-h-0 flex-1 overflow-auto rounded-lg border bg-surface-2 p-3 font-mono text-xs break-all whitespace-pre-wrap">
          {log.isError ? (log.error instanceof Error ? log.error.message : 'Could not read the log') : log.data || (log.isLoading ? 'Loading…' : 'Nothing yet. The log starts when the launcher does.')}
        </pre>
      </SheetContent>
    </Sheet>
  )
}
