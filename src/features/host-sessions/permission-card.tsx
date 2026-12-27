import { Check, MessageCircleQuestion, NotebookPen, ShieldAlert, X } from 'lucide-react'
import { useId, useState } from 'react'
import { ELICITATION, ON_SCREEN, type AlwaysAllow } from '@/host-sessions/protocol'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { cn } from '@/lib/utils'
import { DiffView, fileEdits } from './diff-view'
import { ElicitationCard } from './elicitation-card'
import { Markdown } from './markdown'
import { iconCls, Shell, type CardProps } from './permission-shell'
import { useProvider } from './providers'
import { SANDBOX_NETWORK, toolSummary } from './tool-info'

const LASTS: Record<AlwaysAllow['lasts'], string> = { session: 'until this session ends', folder: 'in this folder from now on', host: 'everywhere on this host from now on' }

/** What "don't ask again" would allow, in words. */
function Always({ always }: { always: AlwaysAllow }) {
  if (always.edits && always.directories.length === 0) {
    return (
      <p className="mt-1.5 text-xs text-muted-foreground" data-testid="always">
        Allow all edits{always.within ? <> in <code className="rounded bg-surface-2 px-1 font-mono wrap-anywhere">{always.within}</code></> : null}: none is asked about again {LASTS[always.lasts]}.
      </p>
    )
  }
  const parts = [
    ...always.rules.map((r) => <code key={`r${r}`} className="rounded bg-surface-2 px-1 font-mono wrap-anywhere">{r}</code>),
    ...(always.edits ? [<span key="edits">all edits</span>] : []),
    ...always.directories.map((d) => (
      <span key={`d${d}`}>
        work in <code className="rounded bg-surface-2 px-1 font-mono wrap-anywhere">{d}</code>
      </span>
    )),
  ]
  return (
    <p className="mt-1.5 text-xs text-muted-foreground" data-testid="always">
      {always.edits ? 'Allow all edits' : 'Don’t ask again'}: allows {parts.map((p, i) => [i === 0 ? '' : i === parts.length - 1 ? ' and ' : ', ', p])} {LASTS[always.lasts]}.
    </p>
  )
}

function ToolPermission({ toolName, input, reason, always, onlyThere, remembered, subagent, resolution, pending, busy, onDecide }: CardProps) {
  const { name, features } = useProvider()
  const edits = fileEdits(toolName, input)
  return (
    <Shell
      icon={<ShieldAlert className={iconCls(pending)} />}
      title={`${subagent ? `Subagent “${subagent}”` : name} ${toolName === ON_SCREEN ? 'asks something in its window' : `wants to ${toolName === SANDBOX_NETWORK ? 'reach a website from the sandbox' : `use ${toolName}`}`}`}
      pending={pending}
      resolution={resolution}
      labels={remembered ? ['Approved, won’t ask again', 'Denied'] : undefined}
      actions={onlyThere ? <p className="text-xs">Answer this one in the window in tmux. {name} takes no answer from here for it.</p> : (
        <>
          <Button size="sm" onClick={() => onDecide({ behavior: 'allow' })} disabled={busy || !pending}>
            <Check />
            Approve
          </Button>
          {always && (
            <Button size="sm" variant="outline" onClick={() => onDecide({ behavior: 'allow', always: true })} disabled={busy || !pending}>
              {always.edits ? 'Allow all edits' : 'Don’t ask again'}
            </Button>
          )}
          {features.approveForSession && (
            <Button size="sm" variant="outline" onClick={() => onDecide({ behavior: 'allow', forSession: true })} disabled={busy || !pending}>
              Always allow this session
            </Button>
          )}
          <Button size="sm" variant="outline" onClick={() => onDecide({ behavior: 'deny' })} disabled={busy || !pending}>
            <X />
            Deny
          </Button>
        </>
      )}
    >
      {edits ? (
        <DiffView className="mt-1.5" path={edits.path} lines={edits.lines} />
      ) : (
        <code className="mt-1.5 block overflow-x-auto whitespace-pre rounded bg-surface-2 px-2 py-1.5 font-mono text-xs">{toolSummary(toolName, input)}</code>
      )}
      {reason && <p className="mt-1 text-xs text-muted-foreground">{reason}</p>}
      {pending && always && <Always always={always} />}
    </Shell>
  )
}

interface Question {
  question: string
  header?: string
  multiSelect?: boolean
  options: { label: string; description?: string }[]
}

const OTHER = '__other__'

function QuestionPermission({ input, resolution, pending, busy, onDecide }: CardProps) {
  const { name } = useProvider()
  const questions = (Array.isArray(input.questions) ? input.questions : []) as Question[]
  const [picked, setPicked] = useState<Record<string, string[]>>({})
  const [other, setOther] = useState<Record<string, string>>({})
  const answerFor = (q: Question) =>
    (picked[q.question] ?? [])
      .map((p) => (p === OTHER ? other[q.question]?.trim() ?? '' : p))
      .filter(Boolean)
      .join(', ')
  const complete = questions.every((q) => answerFor(q))
  const toggle = (q: Question, label: string, on: boolean) =>
    setPicked((p) => {
      const cur = p[q.question] ?? []
      return { ...p, [q.question]: q.multiSelect ? (on ? [...cur, label] : cur.filter((x) => x !== label)) : [label] }
    })

  return (
    <Shell
      icon={<MessageCircleQuestion className={cn('size-4 shrink-0', pending ? 'text-claude' : 'text-muted-foreground')} />}
      title={`${name} has a question`}
      pending={pending}
      resolution={resolution}
      labels={['Answered', 'Skipped']}
      actions={
        <>
          <Button size="sm" disabled={busy || !pending || !complete} onClick={() => onDecide({ behavior: 'allow', updatedInput: { ...input, answers: Object.fromEntries(questions.map((q) => [q.question, answerFor(q)])) } })}>
            <Check />
            Submit answers
          </Button>
          <Button size="sm" variant="outline" disabled={busy || !pending} onClick={() => onDecide({ behavior: 'deny', message: 'The operator skipped this question; use your best judgement.' })}>
            Skip
          </Button>
        </>
      }
    >
      <div className="mt-2 space-y-3" data-testid="question-card">
        {questions.map((q, qi) => {
          const id = (o: string) => `q${qi}-${o}`
          const options = [...q.options, { label: OTHER, description: undefined }]
          const sel = picked[q.question] ?? []
          return (
            <fieldset key={q.question} disabled={!pending} className="space-y-1.5">
              <legend className="mb-1 text-sm">
                {q.header && <span className="mr-2 rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">{q.header}</span>}
                {q.question}
              </legend>
              {q.multiSelect ? (
                options.map((o) => (
                  <div key={o.label} className="flex items-start gap-2">
                    <Checkbox id={id(o.label)} checked={sel.includes(o.label)} onCheckedChange={(c) => toggle(q, o.label, c === true)} className="mt-0.5" />
                    <OptionLabel htmlFor={id(o.label)} label={o.label} description={o.description} />
                  </div>
                ))
              ) : (
                <RadioGroup value={sel[0] ?? ''} onValueChange={(v) => toggle(q, v, true)} aria-label={q.question}>
                  {options.map((o) => (
                    <div key={o.label} className="flex items-start gap-2">
                      <RadioGroupItem id={id(o.label)} value={o.label} className="mt-0.5" />
                      <OptionLabel htmlFor={id(o.label)} label={o.label} description={o.description} />
                    </div>
                  ))}
                </RadioGroup>
              )}
              {sel.includes(OTHER) && (
                <Input autoFocus value={other[q.question] ?? ''} onChange={(e) => setOther((o) => ({ ...o, [q.question]: e.target.value }))} placeholder="Your answer" aria-label={`Other answer for: ${q.question}`} className="h-8" />
              )}
            </fieldset>
          )
        })}
      </div>
    </Shell>
  )
}

function OptionLabel({ htmlFor, label, description }: { htmlFor: string; label: string; description?: string }) {
  return (
    <Label htmlFor={htmlFor} className="flex flex-col items-start gap-0 font-normal">
      <span>{label === OTHER ? 'Other…' : label}</span>
      {description && <span className="text-xs text-muted-foreground">{description}</span>}
    </Label>
  )
}

/** What a plan can go on in: the first is the one that asks about less. */
const AFTER_PLAN = {
  claude: [{ mode: 'acceptEdits', label: 'Approve & auto-accept edits' }, { mode: 'default', label: 'Approve' }],
  kimi: [{ mode: 'yolo', label: 'Approve & ask when needed' }, { mode: 'manual', label: 'Approve' }],
  grok: [{ mode: 'auto-review', label: 'Approve & ask when needed' }, { mode: 'default', label: 'Approve' }],
} as const

function PlanPermission({ input, resolution, pending, busy, onDecide }: CardProps) {
  const { id, name } = useProvider()
  const plan = typeof input.plan === 'string' ? input.plan : ''
  const ways = (Array.isArray(input.options) ? input.options : []) as { label: string; description?: string }[]
  const [way, setWay] = useState('')
  const field = useId()
  const choice = ways.length > 0 ? { choice: way } : {}
  return (
    <Shell
      icon={<NotebookPen className={cn('size-4 shrink-0', pending ? 'text-claude' : 'text-muted-foreground')} />}
      title={`${name}’s plan`}
      pending={pending}
      resolution={resolution}
      labels={['Approved', 'Kept planning']}
      actions={
        <>
          {AFTER_PLAN[id === 'kimi' || id === 'grok' ? id : 'claude'].map(({ mode, label }, i) => (
            <Button key={mode} size="sm" variant={i === 0 ? 'default' : 'outline'} disabled={busy || !pending || (ways.length > 0 && !way)} onClick={() => onDecide({ behavior: 'allow', mode, ...choice })}>
              {i === 0 && <Check />}
              {label}
            </Button>
          ))}
          <Button size="sm" variant="ghost" disabled={busy || !pending} onClick={() => onDecide({ behavior: 'deny', message: 'The operator wants to keep planning. Refine the plan before making changes.' })}>
            Keep planning
          </Button>
        </>
      }
    >
      <div className="mt-2 max-h-96 overflow-y-auto rounded-md border bg-card px-3 py-2" data-testid="plan-card">
        <Markdown text={plan} />
      </div>
      {ways.length > 0 && (
        <fieldset disabled={!pending} className="mt-3">
          <legend className="mb-1 text-sm">Which way?</legend>
          <RadioGroup value={way} onValueChange={setWay} aria-label="Which way?">
            {ways.map((w, i) => (
              <div key={w.label} className="flex items-start gap-2">
                <RadioGroupItem id={`${field}-${i}`} value={w.label} className="mt-0.5" />
                <OptionLabel htmlFor={`${field}-${i}`} label={w.label} description={w.description} />
              </div>
            ))}
          </RadioGroup>
        </fieldset>
      )}
    </Shell>
  )
}

export function PermissionCard(props: CardProps) {
  if (props.toolName === 'AskUserQuestion') return <QuestionPermission {...props} />
  if (props.toolName === ELICITATION) return <ElicitationCard {...props} />
  if (props.toolName === 'ExitPlanMode') return <PlanPermission {...props} />
  return <ToolPermission {...props} />
}
