import { Brain, ChevronRight, CircleDashed, Loader } from 'lucide-react'
import { memo, useEffect, useId, useState, type ReactNode } from 'react'
import { baseName, labelOf, shortTime, sumUp, timeOf, type Step, type ToolItem } from '@/host-sessions/steps'
import { cn } from '@/lib/utils'
import { FileLink } from './chat-files'
import { useHold } from './chat-scroll'
import { WithCopy } from './copy-action'
import { DiffView, fileEdits } from './diff-view'
import { Markdown } from './markdown'
import { usePicturePopup } from './picture-popup'
import { toolIcon } from './tool-info'

/** so long something runs before there is a point in not waiting for it */
const WORTH_IT_MS = 3000

/** Lets a command go on in the background, once it takes long enough for that to matter. */
function ToBackground({ since, onClick }: { since?: number; onClick: () => void }) {
  const [due, setDue] = useState(false)
  const [asked, setAsked] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setDue(true), Math.max(0, WORTH_IT_MS - (since === undefined ? 0 : Date.now() - since)))
    return () => clearTimeout(timer)
  }, [since])
  if (!due) return null
  return (
    <button
      type="button"
      disabled={asked}
      onClick={() => {
        setAsked(true)
        onClick()
      }}
      title="Let it run on its own while the conversation goes on"
      className="enter-fade shrink-0 rounded-md px-1.5 py-0.5 text-xs text-muted-foreground transition-colors duration-150 hover:bg-muted/60 hover:text-foreground disabled:opacity-50"
    >
      To background
    </button>
  )
}

/** what can go on by itself */
const canGoOn = (step: ToolItem) => ['Bash', 'Agent', 'Task'].includes(step.name) && step.input.run_in_background !== true

/** "2m 13s", counting. */
export function Elapsed({ since, className }: { since: number; className?: string }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const s = Math.max(0, Math.floor((now - since) / 1000))
  return <span className={cn('font-mono text-xs tabular-nums text-muted-foreground', className)}>{s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`}</span>
}

const str = (v: unknown) => (typeof v === 'string' ? v : undefined)
const box = 'overflow-auto rounded-md bg-surface-2 p-2.5 font-mono text-xs'

/** so many are shown at once */
const MOST_PICTURES = 6

/** What the agent looked at, small; a click opens the whole picture. */
function Pictures({ names, fileUrl }: { names: string[]; fileUrl: (name: string) => string }) {
  const [all, setAll] = useState(false)
  const [gone, setGone] = useState<ReadonlySet<string>>(() => new Set())
  const there = names.filter((n) => !gone.has(n))
  const shown = all ? there : there.slice(0, MOST_PICTURES)
  const { link, popup } = usePicturePopup(there, fileUrl, 'Picture the agent looked at')
  if (shown.length === 0) return null
  return (
    <div className="no-scrollbar flex gap-2 overflow-x-auto py-1.5 sm:flex-wrap" data-testid="pictures">
      {shown.map((n) =>
        link(
          n,
          <img src={fileUrl(n)} alt="Picture the agent looked at" loading="lazy" onError={() => setGone((was) => new Set([...was, n]))} className="h-24 max-w-52 min-w-12 sm:h-28 sm:max-w-60 bg-surface-2 object-cover object-top" />,
          'shrink-0 overflow-hidden rounded-md border transition-colors duration-150 hover:border-foreground/40',
        ),
      )}
      {popup}
      {there.length > shown.length && (
        <button type="button" onClick={() => setAll(true)} className="min-w-14 shrink-0 rounded-md border border-dashed px-3 text-muted-foreground transition-colors duration-150 hover:text-foreground" aria-label={`Show ${there.length - shown.length} more pictures`}>
          +{there.length - shown.length}
        </button>
      )}
    </div>
  )
}

/** The whole of a step: what was asked for, and what came back. */
function Detail({ step }: { step: ToolItem }) {
  const { name, input, result } = step
  const edits = fileEdits(name, input)
  const asked = str(input.command) ?? JSON.stringify(input, null, 2)
  return (
    <div className="space-y-2 pt-1 pb-2" data-testid="step-detail">
      {edits ? (
        <DiffView path={edits.path} lines={edits.lines} />
      ) : (
        <WithCopy label="Copy" what={() => ({ text: asked })}>
          <pre className={cn(box, 'max-h-80 whitespace-pre-wrap wrap-anywhere')}>{asked}</pre>
        </WithCopy>
      )}
      {result?.content ? (
        <WithCopy label="Copy output" what={() => ({ text: result.content })}>
          <pre className={cn(box, 'max-h-80', result.isError && 'text-level-error')}>{result.content}</pre>
        </WithCopy>
      ) : (
        result && !result.pictures && <pre className={cn(box, 'max-h-80', result.isError && 'text-level-error')}>(no output)</pre>
      )}
    </div>
  )
}

/** Drawn once somebody opens it, and kept from then on, so that it can close again as it opened. */
export function Unfold({ open, children }: { open: boolean; children: () => ReactNode }) {
  const [drawn, setDrawn] = useState(open)
  const [shown, setShown] = useState(open)
  if (open && !drawn) setDrawn(true)
  // one frame closed first: without it there is nothing to open from
  useEffect(() => {
    const frame = requestAnimationFrame(() => setShown(open))
    return () => cancelAnimationFrame(frame)
  }, [open])
  if (!drawn) return null
  return (
    <div className="collapsible" data-open={open && shown} inert={!open}>
      <div>{children()}</div>
    </div>
  )
}

function Words({ step }: { step: Step }) {
  if (step.type === 'thinking') return <>Thought about it</>
  const { code, text, file } = labelOf(step)
  if (file && text) {
    const name = baseName(file)
    return (
      <>
        {text.slice(0, -name.length)}
        <FileLink name={file} after={step.result !== undefined} className="relative">
          {name}
        </FileLink>
      </>
    )
  }
  return (
    <>
      {code && <code className="font-mono text-[0.8em]">{code}</code>}
      {code && text && ' '}
      {text}
    </>
  )
}

/** One step: its name, how long it took, and everything about it one click away. */
function StepRow({ step, running = false, bare = false, onOpen, onBackground, onToggle }: { step: Step; running?: boolean; /** stands for a whole group: drawn like its line */ bare?: boolean; /** a subagent's step leads to what it says */ onOpen?: () => void; onBackground?: (toolUseId: string) => void; onToggle?: (open: boolean) => void }) {
  const [open, setOpen] = useState(false)
  const words = useId()
  const hold = useHold()
  const toggle = () => {
    hold()
    setOpen(!open)
    onToggle?.(!open)
  }
  const tool = step.type === 'tool' ? step : null
  const failed = tool?.result?.isError === true
  const time = shortTime(timeOf([step]))
  const Icon = tool ? toolIcon(tool.name) : Brain
  return (
    <div data-testid={tool ? 'step' : 'thinking'}>
      <div className="flex max-w-2xl items-center gap-1">
      {/* the button is under the words, so that the name of a file among them can be one of its own */}
      <div className={cn('relative flex min-w-0 flex-1 items-center py-1 text-muted-foreground transition-colors duration-150 hover:text-foreground', bare ? 'gap-1.5' : 'gap-2', open && 'text-foreground')}>
        <button type="button" onClick={onOpen ?? toggle} aria-expanded={onOpen ? undefined : open} aria-labelledby={words} className="absolute inset-0 rounded-sm" />
        {running ? (
          <Loader className="size-3.5 shrink-0 text-level-info motion-safe:animate-spin" aria-label="running" />
        ) : bare ? null : tool && !tool.result ? (
          <CircleDashed className="size-3.5 shrink-0" aria-label="not finished" />
        ) : (
          <Icon className="size-3.5 shrink-0 opacity-70" />
        )}
        <span id={words} className={cn('min-w-0 truncate', running && 'text-foreground/90')}>
          <Words step={step} />
        </span>
        {bare && time && <span className="shrink-0">· {time}</span>}
        {failed && <span className="shrink-0 text-xs text-level-error">failed</span>}
        {bare && <Chevron open={open} />}
        {onOpen && <span className="shrink-0 text-xs opacity-80">{tool?.result ? 'Open' : 'Read along'}</span>}
        {!bare && <span className="ml-auto shrink-0 pl-2 font-mono text-xs tabular-nums opacity-80">{running && tool?.at ? <Elapsed since={tool.at} className="text-inherit" /> : time}</span>}
      </div>
      {running && tool && onBackground && canGoOn(tool) && <ToBackground since={tool.at} onClick={() => onBackground(tool.toolUseId)} />}
      </div>
      {!onOpen && (
        <Unfold open={open}>
          {() =>
            step.type === 'thinking' ? (
              <div className="mb-2 border-l-2 border-claude/30 pl-3 text-muted-foreground italic">
                <Markdown text={step.text} />
              </div>
            ) : (
              <Detail step={step} />
            )
          }
        </Unfold>
      )}
    </div>
  )
}

export const Chevron = ({ open }: { open: boolean }) => <ChevronRight className={cn('size-3.5 shrink-0 transition-transform duration-200 ease-(--ease-out-strong)', open && 'rotate-90')} />

interface StepsProps {
  steps: Step[]
  /** those without a result that can still get one */
  open: ReadonlySet<string>
  /** the agent is at work */
  working: boolean
  /** nothing has been said after them yet */
  last: boolean
  /** by tool call: the subagent it started */
  agents?: ReadonlyMap<string, string>
  /** where the pictures it looked at are */
  fileUrl?: (name: string) => string
  onOpenAgent?: (id: string) => void
  /** let a tool call go on in the background */
  onBackground?: (toolUseId: string) => void
}

const same = <T,>(a: Iterable<T>, b: Iterable<T>) => {
  const [x, y] = [[...a], [...b]]
  return x.length === y.length && x.every((v, i) => v === y[i])
}

/**
 * What an agent did between two things it said: one line for all of it, and the steps behind that. What runs right now
 * stays in sight; between two steps that is the one that ended last, so the chat doesn't jump with every short one.
 */
export const Steps = memo(
  function Steps({ steps, open, working, last, agents, fileUrl, onOpenAgent, onBackground }: StepsProps) {
    const [unfolded, setUnfolded] = useState(false)
    /** opened while they were in sight: they don't go away under the reader's eyes */
    const [kept, setKept] = useState<ReadonlySet<string>>(() => new Set())
    const hold = useHold()
    const latest = working && last && open.size === 0 ? steps.findLast((s) => s.type === 'tool') : undefined
    const shown = steps.filter((s) => open.has(s.key) || kept.has(s.key) || s === latest)
    const rest = steps.filter((s) => !shown.includes(s))
    const keep = (key: string) => (on: boolean) => setKept((was) => new Set(on ? [...was, key] : [...was].filter((k) => k !== key)))
    const row = (s: Step, how: { running?: boolean; bare?: boolean; onToggle?: (open: boolean) => void } = {}) => {
      const agent = s.type === 'tool' ? agents?.get(s.toolUseId) : undefined
      return <StepRow key={s.key} step={s} {...how} onBackground={onBackground} onOpen={agent !== undefined && onOpenAgent ? () => onOpenAgent(agent) : undefined} />
    }
    const pictures = steps.flatMap((s) => (s.type === 'tool' ? (s.result?.pictures ?? []) : []))
    const failed = rest.filter((s) => s.type === 'tool' && s.result?.isError).length
    const time = shortTime(timeOf(rest))
    return (
      <div className="text-sm md:ml-7" data-testid="steps">
        {rest.length > 1 && (
          <>
            <button
              type="button"
              onClick={() => {
                hold()
                setUnfolded(!unfolded)
              }}
              aria-expanded={unfolded}
              className={cn('flex max-w-full items-center gap-1.5 py-1 text-left text-muted-foreground transition-colors duration-150 hover:text-foreground', unfolded && 'text-foreground')}
              data-testid="steps-line"
            >
              <span className="min-w-0">
                {sumUp(rest)}
                {failed > 0 && <span className="text-level-error"> · {failed} failed</span>}
                {time && ` · ${time}`}
              </span>
              <Chevron open={unfolded} />
            </button>
            <Unfold open={unfolded}>{() => <div className="mb-1 ml-1.5 border-l pl-3">{rest.map((s) => row(s))}</div>}</Unfold>
          </>
        )}
        {/* in one list, so that a step that ends stays the same row */}
        {steps.map((s) => (shown.includes(s) ? row(s, { running: working && open.has(s.key), bare: steps.length === 1 && !working, onToggle: keep(s.key) }) : rest.length === 1 ? row(s, { bare: true, onToggle: keep(s.key) }) : null))}
        {fileUrl && pictures.length > 0 && <Pictures names={pictures} fileUrl={fileUrl} />}
      </div>
    )
  },
  (a, b) => a.working === b.working && a.last === b.last && a.agents === b.agents && a.fileUrl === b.fileUrl && a.onOpenAgent === b.onOpenAgent && a.onBackground === b.onBackground && same(a.steps, b.steps) && same(a.open, b.open),
)
