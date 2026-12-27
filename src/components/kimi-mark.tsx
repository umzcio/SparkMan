import { cn } from '@/lib/utils'

// From Kimi Code (MIT), github.com/MoonshotAI/kimi-code: apps/desktop/src/renderer/ui/icons/kimi/kimi.svg, without its tile
/** Kimi's K in currentColor with its blue dot; `mono` leaves the blue out. */
export function KimiMark({ className, label = 'Kimi', mono = false }: { className?: string; label?: string | null; mono?: boolean }) {
  const a11y = label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true }
  return (
    <svg viewBox="1.4 -2 24 24" fill="currentColor" {...a11y} className={cn('size-5 shrink-0', className)}>
      <path d="M11.065 11.199l7.257-7.2c.137-.136.06-.41-.116-.41H14.3a.164.164 0 00-.117.051l-7.82 7.756c-.122.12-.302.013-.302-.179V3.82c0-.127-.083-.23-.185-.23H3.186c-.103 0-.186.103-.186.23V19.77c0 .128.083.23.186.23h2.69c.103 0 .186-.102.186-.23v-3.25c0-.069.025-.135.069-.178l2.424-2.406a.158.158 0 01.205-.023l6.484 4.772a7.677 7.677 0 003.453 1.283c.108.012.2-.095.2-.23v-3.06c0-.117-.07-.212-.164-.227a5.028 5.028 0 01-2.027-.807l-5.613-4.064c-.117-.078-.132-.279-.028-.381z" />
      <path fill={mono ? undefined : '#1783ff'} d="M21.846 0a1.923 1.923 0 110 3.846H20.15a.226.226 0 01-.227-.226V1.923C19.923.861 20.784 0 21.846 0z" />
    </svg>
  )
}
