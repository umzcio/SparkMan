import { Check, RotateCw, ShieldX } from 'lucide-react'
import type { TerminalScreen } from '@/host-sessions/protocol'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

/** `[Unauthorized Access] …`: the rule alone */
const ruleOf = (hint: string) => hint.replace(/^\[([^\]]+)\].*$/, '$1')

const row = 'flex w-full min-w-0 items-start gap-2 rounded-md px-2.5 py-1.5 text-left text-[13px] transition-colors hover:bg-accent disabled:opacity-60 max-md:min-h-11 max-md:items-center'

/** `/permissions` of Claude Code: its pages as tabs, its lists as rows, and its keys by what they do. */
export function PermissionPages({ screen, busy, onPress }: { screen: TerminalScreen; busy: boolean; onPress: (key: string) => void }) {
  const { tabs = [], options, detail, more, acts = [] } = screen
  const blocked = tabs[0]?.here === true
  const last = Number(options.at(-1)?.key.slice('at:'.length))
  return (
    <div className="mt-2 min-w-0">
      <div className="flex gap-0.5 overflow-x-auto rounded-md bg-surface-2 p-0.5" role="tablist" aria-label="Permissions">
        {tabs.map((t, i) => (
          <button key={t.label} type="button" role="tab" aria-selected={t.here === true} disabled={busy} onClick={() => !t.here && onPress(`tab:${i}`)} className={cn('shrink-0 rounded px-2.5 py-1 text-xs text-muted-foreground transition-colors hover:text-foreground max-md:min-h-11 max-md:px-3', t.here && 'bg-background font-medium text-foreground shadow-xs')}>
            {t.label}
          </button>
        ))}
      </div>
      {options.length > 0 && (
        <div className="mt-2 max-h-[min(18rem,34svh)] overflow-y-auto rounded-md border bg-background/60 p-1" data-testid="permission-rows">
          {options.map((o) => (
            <button key={o.key} type="button" disabled={busy} aria-current={o.here === true} onClick={() => !(blocked && o.here) && onPress(o.key)} className={cn(row, blocked && o.here && 'bg-accent')}>
              {blocked && (o.retry ? <RotateCw className="mt-0.5 size-3.5 shrink-0 text-primary" aria-label="Retry" /> : o.checked ? <Check className="mt-0.5 size-3.5 shrink-0 text-primary" aria-label="Approved" /> : <ShieldX className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-label="Blocked" />)}
              <span className={cn('min-w-0', blocked ? 'flex-1 truncate' : 'font-mono text-xs break-words')}>
                <span className={cn('block', blocked && 'truncate')}>{o.label}</span>
                {o.hint && <span className="block truncate text-xs text-muted-foreground md:hidden">{ruleOf(o.hint)}</span>}
              </span>
              {o.hint && <span className="max-w-[40%] shrink-0 truncate pl-3 text-xs text-muted-foreground max-md:hidden">{ruleOf(o.hint)}</span>}
            </button>
          ))}
          {more !== undefined && (
            <button type="button" disabled={busy} onClick={() => onPress(`at:${last + 1}`)} className={cn(row, 'text-xs text-muted-foreground')}>
              {more} more
            </button>
          )}
        </div>
      )}
      {blocked && detail && (
        <pre className="mt-2 max-h-[min(14rem,28svh)] overflow-auto rounded-md bg-surface-2 px-3 py-2 font-mono text-xs leading-relaxed break-words whitespace-pre-wrap" tabIndex={0} data-testid="permission-detail">{detail}</pre>
      )}
      {blocked && <p className="mt-2 text-xs text-muted-foreground">Retry: Claude tries it as soon as you close this. Approve: with your next message. Auto mode checks it again either way.</p>}
      <div className="mt-2 flex flex-wrap gap-1.5">
        {acts.map((a) => (
          <Button key={a.key} size="sm" variant={a.key === 'Escape' && a.label !== 'Close' ? 'default' : a.key === 'Escape' ? 'ghost' : 'outline'} className={cn('max-md:h-11 max-md:px-4', a.key === 'Escape' && 'ml-auto')} disabled={busy} onClick={() => onPress(a.key)}>
            {a.label}
          </Button>
        ))}
      </div>
    </div>
  )
}
