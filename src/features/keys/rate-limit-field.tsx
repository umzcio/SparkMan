import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'

export const MAX_RPM = 100_000

/** The typed limit: a whole number of requests per minute, 1–100000; null when the text isn't one. */
export function parseRpm(text: string): number | null {
  const n = Number(text)
  return text.trim() !== '' && Number.isInteger(n) && n >= 1 && n <= MAX_RPM ? n : null
}

/**
 * No limit, or at most N requests per minute. `text` is the typed number, kept as text so a half-typed value
 * isn't rewritten; `limited` says which option is picked.
 */
export function RateLimitField({ limited, text, onChange }: { limited: boolean; text: string; onChange: (v: { limited: boolean; text: string }) => void }) {
  const bad = limited && parseRpm(text) === null
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-2 text-sm font-medium">Rate limit</legend>
      <RadioGroup value={limited ? 'limit' : 'none'} onValueChange={(v) => onChange({ limited: v === 'limit', text })} aria-label="Rate limit">
        <div className="flex items-center gap-2">
          <RadioGroupItem id="rpm-none" value="none" />
          <Label htmlFor="rpm-none" className="font-normal">
            No limit
          </Label>
        </div>
        <div className="flex items-center gap-2">
          <RadioGroupItem id="rpm-limit" value="limit" />
          <Label htmlFor="rpm-limit" className="font-normal">
            At most
          </Label>
          <Input
            aria-label="Requests per minute"
            inputMode="numeric"
            value={text}
            onChange={(e) => onChange({ limited: true, text: e.target.value.replace(/[^\d]/g, '') })}
            onFocus={() => !limited && onChange({ limited: true, text })}
            aria-invalid={bad || undefined}
            className="h-8 w-24 font-mono tabular-nums"
            placeholder="300"
          />
          <span className="text-sm text-muted-foreground">requests / minute</span>
        </div>
      </RadioGroup>
      {bad && <p className="text-xs text-destructive">Enter a whole number from 1 to {MAX_RPM.toLocaleString('en-US')}.</p>}
    </fieldset>
  )
}
