import { useQuery } from '@tanstack/react-query'
import { Check, ChevronDown } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import type { ContextUsage, Effort, ModelOption } from '@/host-sessions/protocol'
import { Label } from '@/components/ui/label'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { formatCompact } from '@/lib/format'
import { useCoarsePointer } from '@/lib/use-coarse-pointer'
import { cn } from '@/lib/utils'
import { effortName, LevelPicker, levelOf, ModelList } from './model-picker'
import { usePhone } from './phone'
import { useProvider } from './providers'
import { Ring } from './ring'

/** One of the small buttons in the row below the message box. */
export const barButton = 'inline-flex h-8 min-w-0 shrink-0 items-center gap-1.5 rounded-lg px-2 text-[13px] text-muted-foreground transition-colors max-md:h-11 duration-150 outline-none hover:bg-muted/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-60'

/** The same for a list to choose from. */
export const barSelect = 'border-0 bg-transparent px-2 text-[13px] text-muted-foreground hover:bg-muted/60 hover:text-foreground data-[size=sm]:h-8 max-md:data-[size=sm]:h-11 data-[size=sm]:rounded-lg dark:bg-transparent dark:hover:bg-muted/60'

const same = (a: ModelOption, b: ModelOption) => a.resolved !== undefined && a.resolved === b.resolved

/** The entry of the list a session runs with; one with a name of its own rather than the one that says "Default". */
export function currentModel(models: ModelOption[], model: string | null): ModelOption | undefined {
  const hit = models.find((m) => m.value === (model ?? 'default')) ?? models.find((m) => m.resolved === model)
  return hit?.value === 'default' ? (models.find((m) => m !== hit && same(m, hit)) ?? hit) : hit
}

/** The models to show first, and the older ones, which only have their full name. */
function byAge(models: ModelOption[]): { now: ModelOption[]; older: ModelOption[] } {
  const named = models.filter((m) => m.value !== 'default' || !models.some((o) => o !== m && same(o, m)))
  const old = (m: ModelOption) => m.resolved !== undefined && m.value === m.resolved
  const now = named.filter((m) => !old(m))
  return now.length > 0 ? { now, older: named.filter(old) } : { now: named, older: [] }
}

/** Model and effort, where they can't be changed. */
export function ModelText({ label, effort }: { label: string; effort: string | null }) {
  return (
    <span className="flex h-8 min-w-0 items-center gap-1.5 px-2 text-[13px] text-muted-foreground max-md:h-11" data-testid="model-text">
      <span className="truncate text-foreground">{label}</span>
      {effort && <span>{effortName(effort)}</span>}
    </span>
  )
}

/** Model and effort as Claude's own apps show them, with a menu that changes them. */
export function ModelMenu({
  label, effort, models, problem, current, disabled, busy, hint, thinking, modal, onModel, onEffort,
}: {
  label: string
  effort: string | null
  /** left out until the host has said which there are */
  models?: ModelOption[]
  /** why it couldn't */
  problem?: string
  current: ModelOption | undefined
  /** a list in a dialog only scrolls when it is modal, too */
  modal?: boolean
  /** why nothing can be changed right now */
  disabled?: string
  /** a change is on its way */
  busy: boolean
  hint?: string
  thinking?: { on: boolean; onChange: (on: boolean) => void; busy: boolean }
  onModel: (model: ModelOption) => void
  onEffort: (effort: Effort) => void
}) {
  const [open, setOpen] = useState(false)
  const coarse = useCoarsePointer()
  const phone = usePhone()
  /** they are served here */
  const own = models?.some((m) => m.from) ?? false
  const level = current?.from ? levelOf(current, effort) : effort
  const { now, older } = byAge(models ?? [])
  const [all, setAll] = useState(false)
  const unfolded = all || (current !== undefined && older.includes(current))
  const efforts = current ? (current.supportedEffortLevels ?? []) : []
  const row = (m: ModelOption) => (
    <button
      key={m.value}
      type="button"
      role="radio"
      aria-checked={m === current}
      disabled={busy}
      onClick={() => {
        setOpen(false)
        if (m !== current) onModel(m)
      }}
      className="flex w-full items-center gap-3 rounded-md px-2.5 py-1.5 text-left transition-colors duration-100 outline-none hover:bg-accent focus-visible:bg-accent disabled:opacity-60"
    >
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm">{m.displayName}</span>
        {m.description && <span className="block truncate text-xs text-muted-foreground">{m.description}</span>}
      </span>
      {m === current && <Check className="size-4 shrink-0" />}
    </button>
  )
  return (
    <Popover open={open} onOpenChange={setOpen} modal={modal || phone}>
      <PopoverTrigger asChild>
        <button type="button" className={cn(barButton, own && 'shrink', busy && 'animate-pulse')} aria-label="Model and effort" data-testid="model-menu" disabled={disabled !== undefined} title={disabled}>
          <span className="truncate text-foreground">{label}</span>
          {level && <span className="shrink-0">{effortName(level)}</span>}
          <ChevronDown className="size-3.5 shrink-0" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" collisionPadding={12} className={cn('phone-sheet max-w-[calc(100vw-1.5rem)] gap-0 p-1.5', own ? 'max-h-(--radix-popover-content-available-height) w-96' : 'w-80')} data-testid="model-choices" onOpenAutoFocus={(e) => own && coarse && e.preventDefault()}>
        {!models?.length ? (
          <p className="px-2.5 py-2 text-sm text-muted-foreground">{problem ?? (models ? 'The host didn’t say which models there are.' : 'Looking up the models…')}</p>
        ) : own ? (
          <ModelList
            models={models}
            current={current}
            busy={busy}
            onPick={(m) => {
              setOpen(false)
              if (m !== current) onModel(m)
            }}
          />
        ) : (
          <div role="radiogroup" aria-label="Model" className="max-h-[min(24rem,50vh)] overflow-y-auto">
            {now.map(row)}
            {older.length > 0 && !unfolded && (
              <button type="button" onClick={() => setAll(true)} className="flex w-full items-center justify-between gap-3 rounded-md px-2.5 py-1.5 text-left text-sm text-muted-foreground transition-colors duration-100 outline-none hover:bg-accent focus-visible:bg-accent">
                More models
                <ChevronDown className="size-4 shrink-0" />
              </button>
            )}
            {unfolded && older.map(row)}
          </div>
        )}
        {efforts.length > 0 && (
          <div className={cn('shrink-0 border-t px-2.5 pt-2.5 pb-1.5', !own && 'mt-1.5')}>
            <LevelPicker name={own ? 'Thinking' : 'Effort'} levels={efforts} value={level} disabled={busy} onChange={onEffort} />
          </div>
        )}
        {thinking && (
          <div className="mt-1.5 flex shrink-0 items-center justify-between gap-3 border-t px-2.5 pt-2.5 pb-1.5 max-md:py-1">
            <Label htmlFor="show-thinking" className="text-sm font-normal max-md:min-h-11 max-md:flex-1 max-md:text-base">
              Show thinking
            </Label>
            <Switch id="show-thinking" size="sm" checked={thinking.on} disabled={thinking.busy} onCheckedChange={thinking.onChange} />
          </div>
        )}
        {hint && <p className="mt-1.5 border-t px-2.5 pt-2 pb-1 text-xs text-muted-foreground">{hint}</p>}
      </PopoverContent>
    </Popover>
  )
}

/** Tailwind-ish swatches for the CLI's context category colour names. */
const SWATCH: Record<string, string> = {
  promptBorder: 'bg-muted-foreground',
  inactive: 'bg-muted-foreground/50',
  claude: 'bg-claude',
  permission: 'bg-level-info',
  warning: 'bg-level-warn',
  error: 'bg-level-error',
  success: 'bg-brand',
}
const swatch = (color: string, i: number) => SWATCH[color] ?? ['bg-level-info', 'bg-brand', 'bg-claude', 'bg-level-warn', 'bg-chart-5'][i % 5]

const contextStroke = (pct: number) => (pct > 85 ? 'stroke-level-error' : pct > 65 ? 'stroke-level-warn' : 'stroke-claude')

function ContextBreakdown({ usage }: { usage: ContextUsage }) {
  return (
    <div className="space-y-3 text-sm" data-testid="context-breakdown">
      <div className="flex items-baseline justify-between">
        <span className="font-medium">Context window</span>
        <span className="font-mono text-xs tabular-nums text-muted-foreground">
          {formatCompact(usage.totalTokens)} / {formatCompact(usage.maxTokens)}
        </span>
      </div>
      <div className="flex h-2 overflow-hidden rounded-full bg-muted">
        {usage.categories.map((c, i) => (
          <span key={c.name} className={cn('h-full', swatch(c.color, i))} style={{ width: `${(c.tokens / usage.maxTokens) * 100}%` }} />
        ))}
      </div>
      <ul className="space-y-1">
        {usage.categories.map((c, i) => (
          <li key={c.name} className="flex items-center gap-2 text-xs">
            <span className={cn('size-2 rounded-sm', swatch(c.color, i))} />
            <span className="flex-1">{c.name}</span>
            <span className="font-mono tabular-nums text-muted-foreground">{formatCompact(c.tokens)}</span>
          </li>
        ))}
      </ul>
      {usage.memoryFiles.length > 0 && (
        <div className="space-y-1 border-t pt-2">
          <div className="text-xs font-medium text-muted-foreground">Memory files</div>
          {usage.memoryFiles.map((f) => (
            <div key={f.path} className="flex gap-2 font-mono text-xs">
              <span className="min-w-0 flex-1 truncate">{f.path}</span>
              <span className="tabular-nums text-muted-foreground">{formatCompact(f.tokens)}</span>
            </div>
          ))}
        </div>
      )}
      {usage.categories.length === 0 && <p className="text-xs text-muted-foreground">No usage reported yet — send a message first.</p>}
    </div>
  )
}

/** The ring with what is behind it. */
function ContextButton({ pct, label, children }: { pct: number; label: string; children: ReactNode }) {
  const phone = usePhone()
  return (
    <Popover modal={phone}>
      <PopoverTrigger asChild>
        <button type="button" className={cn(barButton, 'tabular-nums')} aria-label="Context usage" data-testid="context-meter">
          <Ring pct={pct} color={contextStroke(pct)} />
          {label}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" collisionPadding={12} className="phone-sheet w-80 max-w-[calc(100vw-1.5rem)] max-md:[--sheet-x:1rem]">
        {children}
      </PopoverContent>
    </Popover>
  )
}

/** How full the context of a session in a terminal is: as much of it as its transcript says. */
export function TerminalContext({ sessionId, model, tokens }: { sessionId: string; model: string; tokens: number | null }) {
  const { api, scope, name } = useProvider()
  const window = useQuery({ queryKey: [scope, 'context-window', sessionId, model], queryFn: () => api.contextWindow(sessionId), retry: false, staleTime: (q) => (q.state.data?.maxTokens ? Infinity : 60_000) })
  const max = window.data?.maxTokens ?? null
  const pct = tokens !== null && max ? (tokens / max) * 100 : 0
  return (
    <ContextButton pct={pct} label={tokens === null ? '–' : max ? `${Math.round(pct)}%` : formatCompact(tokens)}>
      <div className="space-y-3 text-sm" data-testid="context-breakdown">
        <div className="flex items-baseline justify-between">
          <span className="font-medium">Context window</span>
          <span className="font-mono text-xs tabular-nums text-muted-foreground">
            {tokens === null ? '–' : formatCompact(tokens)}
            {max ? ` / ${formatCompact(max)}` : ''}
          </span>
        </div>
        {max !== null && (
          <div className="h-2 overflow-hidden rounded-full bg-muted">
            <span className="block h-full bg-claude" style={{ width: `${Math.min(100, pct)}%` }} />
          </div>
        )}
        <p className="text-xs text-muted-foreground">{tokens === null ? `It was just compacted. ${name}’s next answer says how full it is now.` : `As of ${name}’s last answer.`}</p>
      </div>
    </ContextButton>
  )
}

export function ContextMeter({ sessionId, turns }: { sessionId: string; turns: number }) {
  const { api, scope } = useProvider()
  const ctx = useQuery({ queryKey: [scope, sessionId, 'context', turns], queryFn: () => api.context(sessionId), retry: false, staleTime: 60_000 })
  const pct = ctx.data?.percentage ?? 0
  return (
    <ContextButton pct={pct} label={ctx.data ? `${Math.round(pct)}%` : '–'}>
      {ctx.data ? <ContextBreakdown usage={ctx.data} /> : ctx.isError ? <p className="text-sm text-muted-foreground">{ctx.error.message}</p> : <Skeleton className="h-32" />}
    </ContextButton>
  )
}
