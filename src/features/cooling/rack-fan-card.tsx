import { RotateCcw, Thermometer } from 'lucide-react'
import { Slider as SliderPrimitive } from 'radix-ui'
import { useEffect, useRef, useState } from 'react'
import { useSetRackFan } from '@/api/hooks'
import type { CurvePoint, RackFan, RackMode } from '@/api/types'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { DEFAULT_RACK_POLICY, RACK_TEMP_MAX, RACK_TEMP_MIN, rackReasonText, validateRackPolicy } from '@/lib/cooling'
import { cn } from '@/lib/utils'
import { CurveChart } from './curve-editor'
import { FanSparkline } from './fan-card'

// The rack fan: the fans on the rack's roof, on their own Pico channel. Not a front fan: no zone, no node
// temperatures. A fixed speed, or its own curve over the rack-air probe once one has reported.

const COMMIT_DELAY_MS = 350
const RANGE = { min: RACK_TEMP_MIN, max: RACK_TEMP_MAX }
const TEMP_TICKS = [15, 25, 35, 45]
const sameCurve = (a: CurvePoint[], b: CurvePoint[]) => JSON.stringify(a) === JSON.stringify(b)

export function RackFanCard({ rack, disabled = false, spark }: { rack: RackFan; disabled?: boolean; spark: { t: number; d: number | undefined }[] }) {
  const set = useSetRackFan()
  const off = disabled || !rack.supported
  return (
    <Card className={cn('gap-3 py-4', (rack.stalled || rack.probeLost) && 'border-level-error/50')} data-testid="rack-fan-card">
      <CardHeader className="flex flex-row items-center justify-between gap-3 px-4">
        <CardTitle className="flex flex-wrap items-center gap-2 text-sm font-medium">
          {rack.name}
          {!rack.supported && <Badge variant="outline" className="border-level-warn/40 text-level-warn">Needs firmware 0.2</Badge>}
          {rack.stalled && <Badge variant="destructive">Stalled</Badge>}
          {rack.probeLost && <Badge variant="destructive">Probe lost</Badge>}
        </CardTitle>
        <span className="text-right font-mono text-xs text-muted-foreground">rack roof · whole rack</span>
      </CardHeader>
      <CardContent className="grid gap-4 px-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
        <div className="space-y-3">
          <div className="flex items-baseline justify-between gap-3">
            <span className="text-3xl font-semibold tabular-nums" data-testid="rack-duty">{rack.duty === null ? '—' : `${rack.duty}%`}</span>
            <span className="font-mono text-sm tabular-nums text-muted-foreground" data-testid="rack-rpm">
              {rack.rpm === null ? '—' : rack.rpm.toLocaleString()} <span className="text-xs">/ {rack.maxRpm.toLocaleString()} rpm</span>
            </span>
          </div>
          <p className="truncate text-sm text-muted-foreground" data-testid="rack-reason">{rackReasonText(rack.reason, rack.fixedDuty)}</p>
          <FanSparkline points={spark} />
          <div className="flex items-center justify-between gap-3">
            <span className="text-xs text-muted-foreground">Mode</span>
            <ToggleGroup
              type="single"
              variant="outline"
              size="sm"
              value={rack.mode}
              onValueChange={(v) => v && v !== rack.mode && set.mutate({ mode: v as RackMode })}
              disabled={off || set.isPending}
              aria-label="Rack fan mode"
            >
              <ToggleGroupItem value="fixed" className="px-3 data-[state=on]:text-brand" data-testid="rack-mode-fixed">Fixed</ToggleGroupItem>
              <ToggleGroupItem
                value="temp"
                className="px-3 data-[state=on]:text-brand"
                disabled={!rack.probeSeen}
                title={rack.probeSeen ? 'Follow the rack-air probe on its own curve' : 'Available once a rack-air probe has reported'}
                data-testid="rack-mode-temp"
              >
                Rack air
              </ToggleGroupItem>
            </ToggleGroup>
          </div>
          {rack.mode === 'fixed' && <FixedSpeed rack={rack} disabled={off} />}
        </div>
        <div className="space-y-3">
          <RackAir rack={rack} />
          {rack.mode === 'temp' && <RackCurve rack={rack} />}
        </div>
      </CardContent>
    </Card>
  )
}

/** the fixed speed, a slider like the front fans' override */
function FixedSpeed({ rack, disabled }: { rack: RackFan; disabled: boolean }) {
  const set = useSetRackFan()
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  const [drag, setDrag] = useState<number | null>(null)
  // a saved speed arriving from the server ends the drag (derived-state pattern, no effect)
  const [saved, setSaved] = useState(rack.fixedDuty)
  if (saved !== rack.fixedDuty) {
    setSaved(rack.fixedDuty)
    setDrag(null)
  }
  const commit = (duty: number) => {
    clearTimeout(timer.current)
    timer.current = setTimeout(() => set.mutate({ fixedDuty: duty }, { onError: () => setDrag(null) }), COMMIT_DELAY_MS)
  }
  const value = drag ?? rack.fixedDuty
  return (
    <div className="flex items-center gap-3">
      <SliderPrimitive.Root
        min={0}
        max={100}
        step={5}
        value={[value]}
        onValueChange={([v]) => setDrag(v)}
        onValueCommit={([v]) => commit(v)}
        disabled={disabled}
        className="relative flex h-6 flex-1 touch-none items-center select-none"
      >
        <SliderPrimitive.Track className="relative h-1.5 grow overflow-hidden rounded-full bg-muted">
          <SliderPrimitive.Range className="absolute h-full bg-brand" />
        </SliderPrimitive.Track>
        <SliderPrimitive.Thumb
          aria-label="Rack fan fixed speed"
          className="block size-4 rounded-full border-2 border-brand bg-background shadow-sm outline-none transition-transform duration-150 focus-visible:ring-3 focus-visible:ring-ring/50 active:scale-95"
        />
      </SliderPrimitive.Root>
      <span className="w-10 text-right font-mono text-sm tabular-nums" data-testid="rack-fixed">{value}%</span>
    </div>
  )
}

/** the rack-air reading, or why there is none */
function RackAir({ rack }: { rack: RackFan }) {
  const reading = rack.tempC !== null ? `${rack.tempC.toFixed(1)} °C` : rack.probeLost ? 'probe lost' : !rack.supported ? '—' : rack.probeSeen ? 'no reading' : 'no probe yet'
  // the probe's 1-Wire id once one has reported; before that, what to expect
  const hint = rack.probeSeen ? rack.probeId : rack.supported ? 'A DS18B20 probe on the Pico shows up here once plugged in; Rack air mode unlocks then.' : null
  return (
    <div className="flex items-start gap-3 rounded-md border px-3 py-2.5" data-testid="rack-air">
      <Thermometer className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline justify-between gap-3">
          <span className="text-sm text-muted-foreground">Rack air</span>
          <span className={cn('font-mono text-sm tabular-nums', rack.probeLost && 'text-level-error', rack.tempC === null && !rack.probeLost && 'text-muted-foreground')} data-testid="rack-temp">{reading}</span>
        </div>
        {hint && <p className="truncate font-mono text-xs text-muted-foreground">{hint}</p>}
      </div>
    </div>
  )
}

/** the rack-air curve: the front fans' editor, over rack air instead of GPU temperature */
function RackCurve({ rack }: { rack: RackFan }) {
  const save = useSetRackFan()
  const [draft, setDraft] = useState(rack.curve)
  // a newly saved curve replaces the draft unless the draft holds unsaved edits
  const [saved, setSaved] = useState(rack.curve)
  if (!sameCurve(saved, rack.curve)) {
    setSaved(rack.curve)
    if (sameCurve(draft, saved)) setDraft(rack.curve)
  }
  const dirty = !sameCurve(draft, rack.curve)
  const error = validateRackPolicy({ mode: 'temp', fixedDuty: rack.fixedDuty, curve: draft })
  return (
    <div className="space-y-2" data-testid="rack-curve">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-medium">Rack-air curve</span>
        <div className="flex gap-2">
          <Button size="sm" variant="ghost" onClick={() => setDraft(structuredClone(DEFAULT_RACK_POLICY.curve))} data-testid="rack-curve-reset">
            <RotateCcw /> Default
          </Button>
          <Button size="sm" disabled={!dirty || error !== null || save.isPending} onClick={() => save.mutate({ curve: draft })} data-testid="rack-curve-save">
            Save
          </Button>
        </div>
      </div>
      <CurveChart
        curve={draft}
        onChange={setDraft}
        range={RANGE}
        tempTicks={TEMP_TICKS}
        label="Rack fan speed by rack-air temperature"
        dots={rack.tempC === null ? [] : [{ key: 'rack-air', tempC: rack.tempC, title: `Rack air ${rack.tempC.toFixed(1)} °C` }]}
      />
      {error && <p className="text-sm text-level-error">{error}</p>}
    </div>
  )
}
