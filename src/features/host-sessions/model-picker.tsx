import { ChevronDown } from 'lucide-react'
import { useState, type ComponentType } from 'react'
import type { Effort, ModelOption } from '@/host-sessions/protocol'
import { AntigravityMark } from '@/components/antigravity-mark'
import { BrandMark } from '@/components/brand-mark'
import { ClaudeMark } from '@/components/claude-mark'
import { GeminiMark } from '@/components/gemini-mark'
import { OllamaMark } from '@/components/ollama-mark'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useCoarsePointer } from '@/lib/use-coarse-pointer'
import { cn } from '@/lib/utils'

const EFFORT_NAMES: Record<Effort, string> = { low: 'Low', medium: 'Medium', high: 'High', xhigh: 'xHigh', max: 'Max' }
export const effortName = (effort: string): string => EFFORT_NAMES[effort as Effort] ?? effort

const FROM = { sparkman: 'SparkMan', ollama: 'Ollama', gemini: 'Gemini', claude: 'Claude', other: 'Others' } as const
const GROUPS = Object.keys(FROM) as (keyof typeof FROM)[]
const MARKS: Record<keyof typeof FROM, ComponentType<{ className?: string; label?: string | null }>> = { sparkman: BrandMark, ollama: OllamaMark, gemini: GeminiMark, claude: ClaudeMark, other: AntigravityMark }
/** those are only there while a machine serves them */
const served = (models: ModelOption[] | undefined) => models?.some((m) => m.from === 'sparkman' || m.from === 'ollama') ?? false

/** Every word has to be in it somewhere; what fits stays in its order. */
const fits = (_: string, search: string, words: string[] = []) => {
  const all = words.join(' ').toLowerCase()
  return search.toLowerCase().split(/\s+/).every((w) => all.includes(w)) ? 1 : 0
}

/** The models by where they come from, with a field to find one. */
export function ModelList({ models, current, busy = false, onPick }: { models: ModelOption[]; current: ModelOption | undefined; busy?: boolean; onPick: (model: ModelOption) => void }) {
  return (
    <Command filter={fits} defaultValue={current?.value} className="h-auto min-h-0 flex-1 bg-transparent p-0" label="Find a model">
      <CommandInput placeholder="Find a model" />
      {/* it fades where it goes on */}
      <CommandList label="Models" className="mt-1 max-h-[min(26rem,45dvh)] min-h-16 flex-1 scroll-pb-6 mask-b-from-[calc(100%-1.75rem)] pb-5">
        <CommandEmpty className="py-4 text-muted-foreground">No model by that name{served(models) ? ' is being served right now' : ''}.</CommandEmpty>
        {GROUPS.map((from) => {
          const of = models.filter((m) => m.from === from)
          const Icon = MARKS[from]
          return (
            of.length > 0 && (
              <CommandGroup key={from} heading={FROM[from]}>
                {of.map((m) => (
                  <CommandItem key={m.value} value={m.value} keywords={[m.displayName, m.id ?? '', FROM[from]]} data-checked={m === current} disabled={busy} className="min-h-11 gap-3 rounded-md" onSelect={() => onPick(m)}>
                    {/* in a span, a mark keeps its own color on the row under the pointer */}
                    <span className="shrink-0">
                      <Icon className="size-6" label={null} />
                    </span>
                    <span className="min-w-0">
                      <span className="block wrap-anywhere">{m.displayName}</span>
                      {m.id && <span className="block text-xs wrap-anywhere text-muted-foreground">{m.id}</span>}
                    </span>
                  </CommandItem>
                ))}
              </CommandGroup>
            )
          )
        })}
      </CommandList>
    </Command>
  )
}

/** How hard a model thinks. */
export function LevelPicker({ name, levels, value, disabled = false, onChange }: { name: string; levels: Effort[]; value: string | null; disabled?: boolean; onChange: (effort: Effort) => void }) {
  return (
    <div>
      <div className="mb-1.5 flex justify-between text-xs text-muted-foreground">
        <span>{name}</span>
        <span>higher is slower and thinks more</span>
      </div>
      <div role="radiogroup" aria-label={name} className="flex gap-0.5 rounded-lg bg-foreground/5 p-0.5">
        {levels.map((e) => (
          <button
            key={e}
            type="button"
            role="radio"
            aria-checked={e === value}
            disabled={disabled}
            onClick={() => e !== value && onChange(e)}
            className={cn('h-7 flex-1 rounded-md px-1 text-xs text-muted-foreground transition-colors duration-150 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50', e === value && 'bg-foreground/15 text-foreground')}
          >
            {effortName(e)}
          </button>
        ))}
      </div>
    </div>
  )
}

/** What it thinks with: as picked, or as it does by itself. */
export const levelOf = (model: ModelOption, picked: string | null) => (model.supportedEffortLevels?.length ? (picked ?? model.defaultEffort ?? null) : null)

/** The field in a form that opens the same list. */
export function ModelField({ id, models, problem, model, effort, onModel, onEffort }: { id: string; /** left out while they are looked up */ models?: ModelOption[]; /** why they can't be */ problem?: string; model: ModelOption | undefined; effort: Effort | null; onModel: (model: string) => void; onEffort: (effort: Effort) => void }) {
  const [open, setOpen] = useState(false)
  const coarse = useCoarsePointer()
  const levels = model?.supportedEffortLevels ?? []
  const level = model && levelOf(model, effort)
  return (
    // a list in a dialog only scrolls when it is modal, too
    <Popover open={open} onOpenChange={setOpen} modal>
      <PopoverTrigger asChild>
        <button
          id={id}
          type="button"
          role="combobox"
          aria-expanded={open}
          disabled={!models?.length}
          className="flex w-full items-center gap-3 rounded-lg border border-input bg-transparent px-3 py-2 text-left text-sm transition-colors outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-input/30 dark:hover:bg-input/50"
        >
          <span className="min-w-0 flex-1">
            <span className="block wrap-anywhere">{model?.displayName ?? (problem ?? (models ? 'No model is being served right now' : 'Looking up the models…'))}</span>
            {model?.from && <span className="block text-xs text-muted-foreground">{[FROM[model.from], ...(level ? [`Thinking: ${effortName(level)}`] : [])].join(' · ')}</span>}
          </span>
          <ChevronDown className="size-4 shrink-0 text-muted-foreground" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" collisionPadding={12} className="max-h-(--radix-popover-content-available-height) w-(--radix-popover-trigger-width) gap-0 p-1.5" data-testid="model-choices" onOpenAutoFocus={(e) => coarse && e.preventDefault()}>
        <ModelList
          models={models ?? []}
          current={model}
          onPick={(m) => {
            setOpen(false)
            onModel(m.value)
          }}
        />
        {levels.length > 0 && (
          <div className="shrink-0 border-t px-2.5 pt-2.5 pb-1.5">
            <LevelPicker name="Thinking" levels={levels} value={level ?? null} onChange={onEffort} />
          </div>
        )}
      </PopoverContent>
    </Popover>
  )
}
