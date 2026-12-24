import { Bell, BellOff } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { MAX_MUTED } from '@/notices/protocol'
import { useNoticeSettings } from '@/notices/use-notice-settings'

/** Whether a conversation may call somebody who isn't looking at it. */
export function MuteButton({ sessionId, className }: { sessionId: string; className?: string }) {
  const { settings, change } = useNoticeSettings()
  if (!settings.data) return null
  const { muted } = settings.data
  const silent = muted.includes(sessionId)
  const label = silent ? 'Unmute this conversation' : 'Mute this conversation'
  return (
    <Button
      variant="ghost"
      size="icon"
      className={cn('size-8', silent ? 'text-level-warn' : 'text-muted-foreground', className)}
      aria-label={label}
      title={silent ? 'No notifications from this conversation. Click to allow them again.' : 'No more notifications from this conversation'}
      // the oldest make room
      onClick={() => change({ muted: silent ? muted.filter((id) => id !== sessionId) : [...muted, sessionId].slice(-MAX_MUTED) })}
    >
      {silent ? <BellOff /> : <Bell />}
    </Button>
  )
}
