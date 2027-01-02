import { Boxes } from 'lucide-react'
import { useState } from 'react'
import { useFleetDataSource } from '@/lib/data-source'
import { cn } from '@/lib/utils'

const SIZE = { sm: ['size-5 rounded-[5px]', 'size-3'], md: ['size-9 rounded-lg', 'size-4'], lg: ['size-10 rounded-xl', 'size-5'] } as const

/** The logo of who made a model, as SparkMan keeps it for the leaderboard; a plain mark when there is none. */
export function MakerLogo({ maker, size = 'md', className }: { maker: string | null; size?: keyof typeof SIZE; className?: string }) {
  const live = useFleetDataSource('deployments') === 'live'
  const [failed, setFailed] = useState<string | null>(null)
  const [box, icon] = SIZE[size]
  return maker && live && failed !== maker ? (
    <img
      src={`/api/fleet/leaderboard/logos/${encodeURIComponent(maker)}`}
      alt=""
      title={maker}
      onError={() => setFailed(maker)}
      data-testid="maker-logo"
      className={cn('shrink-0 bg-white object-contain ring-1 ring-foreground/10', box, className)}
    />
  ) : (
    <span className={cn('grid shrink-0 place-items-center border bg-card text-muted-foreground', box, className)} aria-hidden>
      <Boxes className={icon} />
    </span>
  )
}
