import type { AlertRule } from '@/api/types'
import { conditionParts, formatLimit } from '@/lib/alert-limits'
import { useTempUnit } from '@/lib/use-temp-unit'

/** A rule's condition with its limits filled in (`values` stands in for the stored ones while they are edited). */
export function RuleCondition({ rule, values }: { rule: AlertRule; values?: Record<string, number> }) {
  const [unit] = useTempUnit()
  return (
    <>
      {conditionParts(rule).map((p, i) =>
        typeof p === 'string' ? (
          p
        ) : (
          <span key={i} className="whitespace-nowrap text-foreground">
            {formatLimit(p, values?.[p.key] ?? p.value, unit)}
          </span>
        ),
      )}
    </>
  )
}

/** The defaults of the limits an operator changed: "default 2 GB, 5 min"; nothing when none was. */
export function ChangedFrom({ rule }: { rule: AlertRule }) {
  const [unit] = useTempUnit()
  const changed = rule.limits.filter((l) => l.value !== l.default)
  return changed.length ? <span className="font-sans">default {changed.map((l) => formatLimit(l, l.default, unit)).join(', ')}</span> : null
}
