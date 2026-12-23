import { Loader } from 'lucide-react'
import { cn } from '@/lib/utils'
import { stateOf, stateWord, type Up, type UpState } from './data'

const TONE: Record<UpState, string> = {
  deploying: 'text-level-info',
  starting: 'text-level-info',
  serving: 'text-brand',
  down: 'text-level-warn',
  stopping: 'text-level-info',
  failed: 'text-level-error',
}

/** a model's state beside its name; null = it isn't up */
export function DeploymentStatusText({ up }: { up: Up | null }) {
  const state = up && stateOf(up)
  return (
    <span className={cn('inline-flex items-center gap-1.5 text-sm font-medium', state ? TONE[state] : 'text-muted-foreground')} data-testid="deployment-status">
      {(state === 'deploying' || state === 'starting' || state === 'stopping') && <Loader className="size-3.5 motion-safe:animate-spin" />}
      {up ? stateWord(up) : 'Stopped'}
    </span>
  )
}
