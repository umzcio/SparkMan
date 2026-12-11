import { useGatewayInfo } from '@/api/hooks'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'

/**
 * Which models a key may use: every model (null) or only the ones ticked. The list is what the gateway
 * serves now, plus any already-chosen model that isn't served at the moment.
 */
export function ModelScope({ value, onChange }: { value: string[] | null; onChange: (v: string[] | null) => void }) {
  const info = useGatewayInfo()
  const served = info.data?.models ?? []
  const options = [...new Set([...served, ...(value ?? [])])].sort((a, b) => a.localeCompare(b))
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-2 text-sm font-medium">Models</legend>
      <RadioGroup value={value === null ? 'all' : 'some'} onValueChange={(v) => onChange(v === 'all' ? null : (value ?? []))} aria-label="Models">
        <div className="flex items-center gap-2">
          <RadioGroupItem id="scope-all" value="all" />
          <Label htmlFor="scope-all" className="font-normal">
            Every model the gateway serves
          </Label>
        </div>
        <div className="flex items-center gap-2">
          <RadioGroupItem id="scope-some" value="some" />
          <Label htmlFor="scope-some" className="font-normal">
            Only the models I choose
          </Label>
        </div>
      </RadioGroup>
      {value !== null && (
        <div className="ml-6 flex max-h-48 flex-col gap-2 overflow-y-auto rounded-lg border bg-surface-2 px-3 py-2" data-testid="key-model-list">
          {options.length === 0 && <p className="text-xs text-muted-foreground">{info.isPending ? 'Loading models…' : 'The gateway serves no models right now.'}</p>}
          {options.map((m) => (
            <div key={m} className="flex items-center gap-2">
              <Checkbox
                id={`scope-${m}`}
                checked={value.includes(m)}
                onCheckedChange={(c) => onChange(c === true ? [...value, m] : value.filter((x) => x !== m))}
              />
              <Label htmlFor={`scope-${m}`} className="min-w-0 truncate font-mono text-xs font-normal">
                {m}
                {!served.includes(m) && <span className="ml-2 font-sans text-muted-foreground">not served now</span>}
              </Label>
            </div>
          ))}
        </div>
      )}
      <p className="text-xs text-muted-foreground">
        {value === null ? 'New models are included automatically.' : 'Other models are hidden from this key and answer “not served”.'}
      </p>
    </fieldset>
  )
}
