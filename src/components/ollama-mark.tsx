import { siOllama } from 'simple-icons'
import { cn } from '@/lib/utils'

/** Ollama's llama (from simple-icons); inherits currentColor. */
export function OllamaMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden className={cn('size-5 shrink-0', className)} fill="currentColor">
      <path d={siOllama.path} />
    </svg>
  )
}
