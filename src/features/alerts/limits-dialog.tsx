import { useState } from 'react'
import { useSetRuleLimits } from '@/api/hooks'
import type { AlertRule } from '@/api/types'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { limitFromText, limitProblem, limitText, limitUnit } from '@/lib/alert-limits'
import { useTempUnit } from '@/lib/use-temp-unit'
import { RuleCondition } from './rule-condition'

/** Edit a rule's numbers. Fields are kept as text, so a half-typed value isn't rewritten. */
export function LimitsDialog({ rule, onClose }: { rule: AlertRule; onClose: () => void }) {
  const [unit] = useTempUnit()
  const save = useSetRuleLimits()
  const texts = (which: 'value' | 'default') => Object.fromEntries(rule.limits.map((l) => [l.key, limitText(l, l[which], unit)]))
  const [text, setText] = useState(() => texts('value'))
  const fields = rule.limits.map((l) => {
    const value = limitFromText(l, text[l.key], unit)
    return { l, value, problem: limitProblem(l, value, unit), changed: text[l.key].trim() !== limitText(l, l.value, unit) }
  })
  const ok = fields.every((f) => !f.problem)
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <form
          className="flex flex-col gap-5"
          onSubmit={(e) => {
            e.preventDefault()
            if (!ok) return
            // an untouched field isn't sent: a temperature set in the other unit would come back rounded
            const changed = fields.filter((f) => f.changed)
            if (changed.length) save.mutate({ id: rule.id, limits: Object.fromEntries(changed.map((f) => [f.l.key, f.value])) }, { onSuccess: onClose })
            else onClose()
          }}
        >
          <DialogHeader>
            <DialogTitle>{rule.name}: limits</DialogTitle>
            <DialogDescription className="font-mono text-xs" data-testid="limits-condition">
              <RuleCondition rule={rule} values={Object.fromEntries(fields.filter((f) => !f.problem).map((f) => [f.l.key, f.value]))} />
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-4 sm:grid-cols-2">
            {fields.map(({ l, problem }) => (
              <div key={l.key} className="flex flex-col gap-1.5">
                <Label htmlFor={`limit-${l.key}`}>{l.label}</Label>
                <div className="flex items-center gap-2">
                  <Input
                    id={`limit-${l.key}`}
                    inputMode="decimal"
                    autoComplete="off"
                    value={text[l.key]}
                    onChange={(e) => setText({ ...text, [l.key]: e.target.value })}
                    aria-invalid={problem ? true : undefined}
                    aria-describedby={`limit-${l.key}-hint`}
                    className="h-8 w-24 font-mono tabular-nums"
                  />
                  <span className="text-sm text-muted-foreground">{limitUnit(l, unit)}</span>
                </div>
                <p id={`limit-${l.key}-hint`} className={problem ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'}>
                  {problem ?? `${limitText(l, l.min, unit)} to ${limitText(l, l.max, unit)}, default ${limitText(l, l.default, unit)}`}
                </p>
              </div>
            ))}
          </div>
          {rule.note && <p className="text-xs text-muted-foreground">{rule.note}</p>}
          <DialogFooter>
            <Button type="button" variant="ghost" className="sm:mr-auto" onClick={() => setText(texts('default'))} disabled={rule.limits.every((l) => text[l.key] === limitText(l, l.default, unit))}>
              Use defaults
            </Button>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={!ok || save.isPending}>
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
