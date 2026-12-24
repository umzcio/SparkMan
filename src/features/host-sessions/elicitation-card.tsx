import { Check, ExternalLink, Plug, X } from 'lucide-react'
import { useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { complete, fieldsOf, startValues, toContent, webPage, type Field, type FormValues } from '@/host-sessions/elicitation'
import { iconCls, Shell, type CardProps } from './permission-shell'

const text = (v: unknown) => (typeof v === 'string' ? v : '')

function FieldInput({ field, value, onChange }: { field: Field; value: FormValues[string]; onChange: (v: FormValues[string]) => void }) {
  const id = useId()
  const hint = field.description && <span className="text-xs font-normal text-muted-foreground">{field.description}</span>
  if (field.kind === 'boolean') {
    return (
      <div className="flex items-start gap-2">
        <Checkbox id={id} checked={value === true} onCheckedChange={(c) => onChange(c === true)} className="mt-0.5" />
        <Label htmlFor={id} className="flex flex-col items-start gap-0 font-normal">
          {field.label}
          {hint}
        </Label>
      </div>
    )
  }
  if (field.kind === 'several') {
    const picked = Array.isArray(value) ? value : []
    return (
      <fieldset className="space-y-1.5">
        <legend className="mb-1 text-sm font-medium">{field.label}</legend>
        {hint}
        {field.choices.map((c) => (
          <Label key={c.value} className="font-normal">
            <Checkbox checked={picked.includes(c.value)} onCheckedChange={(on) => onChange(on === true ? [...picked, c.value] : picked.filter((v) => v !== c.value))} />
            {c.label}
          </Label>
        ))}
      </fieldset>
    )
  }
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id} className="flex flex-col items-start gap-0">
        <span>
          {field.label}
          {!field.required && <span className="font-normal text-muted-foreground"> (optional)</span>}
        </span>
        {hint}
      </Label>
      {field.kind === 'choice' ? (
        <Select value={text(value)} onValueChange={onChange}>
          <SelectTrigger id={id} className="w-full">
            <SelectValue placeholder="Pick one" />
          </SelectTrigger>
          <SelectContent>
            {field.choices.map((c) => (
              <SelectItem key={c.value} value={c.value}>
                {c.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : (
        <Input
          id={id}
          type={field.kind === 'number' ? 'number' : field.format}
          step={field.kind === 'number' ? 'any' : undefined}
          value={text(value)}
          onChange={(e) => onChange(e.target.value)}
          className="h-8"
        />
      )}
    </div>
  )
}

/** What an MCP server needs from the person in the middle of its work. Its words are its own: they are shown as text, and only web pages open. */
export function ElicitationCard({ input, resolution, pending, busy, onDecide }: CardProps) {
  const fields = fieldsOf(input.schema)
  const [values, setValues] = useState<FormValues>(() => startValues(fields))
  const page = input.mode === 'url' ? webPage(input.url) : null
  const off = busy || !pending
  const decline = (
    <Button size="sm" variant="outline" onClick={() => onDecide({ behavior: 'deny' })} disabled={off}>
      <X />
      Decline
    </Button>
  )
  return (
    <Shell
      icon={<Plug className={iconCls(pending)} />}
      title={`The MCP server “${text(input.serverName)}” ${input.mode === 'url' ? 'wants to open a page' : 'needs something from you'}`}
      pending={pending}
      resolution={resolution}
      labels={[input.mode === 'url' ? 'Opened' : 'Answered', 'Declined']}
      actions={
        <>
          {input.mode === 'url' ? (
            page && (
              <Button size="sm" asChild>
                <a href={page} target="_blank" rel="noreferrer noopener" onClick={() => !off && onDecide({ behavior: 'allow' })}>
                  <ExternalLink />
                  Open the page
                </a>
              </Button>
            )
          ) : (
            <Button size="sm" onClick={() => onDecide({ behavior: 'allow', updatedInput: { content: toContent(fields, values) } })} disabled={off || !complete(fields, values)}>
              <Check />
              Send
            </Button>
          )}
          {decline}
        </>
      }
    >
      <p className="mt-1.5 whitespace-pre-wrap">{text(input.message)}</p>
      {input.mode === 'url' && <code className="mt-1.5 block rounded bg-surface-2 px-2 py-1.5 font-mono text-xs wrap-anywhere">{text(input.url)}</code>}
      {pending && fields.length > 0 && (
        <div className="mt-2.5 max-w-md space-y-3" data-testid="elicitation-form">
          {fields.map((f) => (
            <FieldInput key={f.name} field={f} value={values[f.name]} onChange={(v) => setValues((was) => ({ ...was, [f.name]: v }))} />
          ))}
        </div>
      )}
    </Shell>
  )
}
