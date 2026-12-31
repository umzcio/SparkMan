import { Box } from 'lucide-react'
import type { ComponentType } from 'react'
import type { Effort, ModelOption } from '@/host-sessions/protocol'
import { BrandMark } from '@/components/brand-mark'
import { ClaudeMark } from '@/components/claude-mark'
import { CodexMark } from '@/components/codex-mark'
import { GeminiMark } from '@/components/gemini-mark'
import { GrokMark } from '@/components/grok-mark'
import { KimiMark } from '@/components/kimi-mark'
import { OllamaMark } from '@/components/ollama-mark'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { cn } from '@/lib/utils'
import { useProvider } from './providers'

const EFFORT_NAMES: Record<Effort, string> = { low: 'Low', medium: 'Medium', high: 'High', xhigh: 'xHigh', max: 'Max' }
export const effortName = (effort: string): string => EFFORT_NAMES[effort as Effort] ?? effort

const FROM = { sparkman: 'SparkMan', ollama: 'Ollama', gemini: 'Gemini', claude: 'Claude', openai: 'OpenAI', kimi: 'Kimi', grok: 'Grok', other: 'Others' } as const
const GROUPS = Object.keys(FROM) as (keyof typeof FROM)[]
const MARKS: Record<Exclude<keyof typeof FROM, 'other'>, ComponentType<{ className?: string; label?: string | null }>> = { sparkman: BrandMark, ollama: OllamaMark, gemini: GeminiMark, claude: ClaudeMark, openai: CodexMark, kimi: KimiMark, grok: GrokMark }
/** those are only there while a machine serves them */
const served = (models: ModelOption[] | undefined) => models?.some((m) => m.from === 'sparkman' || m.from === 'ollama') ?? false

/** Every word has to be in it somewhere; what fits stays in its order. */
const fits = (_: string, search: string, words: string[] = []) => {
  const all = words.join(' ').toLowerCase()
  return search.toLowerCase().split(/\s+/).every((w) => all.includes(w)) ? 1 : 0
}

/** The models by where they come from, with a field to find one. */
export function ModelList({ models, current, busy = false, onPick }: { models: ModelOption[]; current: ModelOption | undefined; busy?: boolean; onPick: (model: ModelOption) => void }) {
  // an agent's own come first
  const { id } = useProvider()
  return (
    <Command filter={fits} defaultValue={current?.value} className="h-auto min-h-0 flex-1 bg-transparent p-0" label="Find a model">
      <CommandInput placeholder="Find a model" />
      {/* it fades where it goes on */}
      <CommandList label="Models" className="mt-1 max-h-[min(26rem,45dvh)] min-h-16 flex-1 scroll-pb-6 mask-b-from-[calc(100%-1.75rem)] pb-5">
        <CommandEmpty className="py-4 text-muted-foreground">No model by that name{served(models) ? ' is being served right now' : ''}.</CommandEmpty>
        {GROUPS.toSorted((a, b) => Number(b === id) - Number(a === id)).map((from) => {
          const of = models.filter((m) => m.from === from)
          const Icon = from === 'other' ? null : MARKS[from]
          return (
            of.length > 0 && (
              <CommandGroup key={from} heading={FROM[from]}>
                {of.map((m) => (
                  <CommandItem key={m.value} value={m.value} keywords={[m.displayName, m.id ?? '', FROM[from]]} data-checked={m === current} disabled={busy} className="min-h-11 gap-3 rounded-md" onSelect={() => onPick(m)}>
                    {/* in a span, a mark keeps its own color on the row under the pointer */}
                    <span className="shrink-0">
                      {Icon ? <Icon className="size-6" label={null} /> : <Box className="size-6 p-0.5 text-muted-foreground" strokeWidth={1.5} aria-hidden />}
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
