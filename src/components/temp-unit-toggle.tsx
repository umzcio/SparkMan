import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { isTempUnit } from '@/lib/temp'
import { useTempUnit } from '@/lib/use-temp-unit'
import { cn } from '@/lib/utils'

/** °C / °F for this browser; every temperature on screen follows it at once */
export function TempUnitToggle({ labels = 'short', className }: { labels?: 'short' | 'long'; className?: string }) {
  const [unit, setUnit] = useTempUnit()
  return (
    <ToggleGroup
      type="single"
      variant="outline"
      size="sm"
      value={unit}
      onValueChange={(v) => isTempUnit(v) && setUnit(v)}
      aria-label="Temperature unit"
      className={className}
      data-testid="temp-unit-toggle"
    >
      <ToggleGroupItem value="C" className={cn('gap-1.5', labels === 'short' ? 'px-3 font-mono text-xs data-[state=on]:text-brand' : 'px-3')} data-testid="temp-unit-c">
        {labels === 'short' ? '°C' : <><span className="font-mono text-xs">°C</span>Celsius</>}
      </ToggleGroupItem>
      <ToggleGroupItem value="F" className={cn('gap-1.5', labels === 'short' ? 'px-3 font-mono text-xs data-[state=on]:text-brand' : 'px-3')} data-testid="temp-unit-f">
        {labels === 'short' ? '°F' : <><span className="font-mono text-xs">°F</span>Fahrenheit</>}
      </ToggleGroupItem>
    </ToggleGroup>
  )
}
