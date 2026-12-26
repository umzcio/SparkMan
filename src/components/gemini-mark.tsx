import { siGooglegemini } from 'simple-icons'
import { cn } from '@/lib/utils'

/** Gemini's star (from simple-icons) in its blue. */
export function GeminiMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden className={cn('size-5 shrink-0 text-[#4285f4]', className)} fill="currentColor">
      <path d={siGooglegemini.path} />
    </svg>
  )
}
