import { createContext, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react'
import { splitPaths } from '@/host-sessions/file-names'
import type { FileRef } from '@/host-sessions/session-api'
import { cn } from '@/lib/utils'
import { FileViewer } from './file-viewer'
import { Finder } from './finder'
import { useProvider } from './providers'

interface Files {
  finder: Finder
  url: (ref: FileRef) => string
  open: (ref: FileRef, line?: number) => void
}

const Context = createContext<Files | null>(null)

/** Around a conversation: the files it names can be opened from there, on top of the page. */
export function ChatFiles({ sessionId, agent, children }: { sessionId: string; agent?: string; children: ReactNode }) {
  const { api } = useProvider()
  const [shown, setShown] = useState<{ ref: FileRef; line?: number } | null>(null)
  const [open, setOpen] = useState(false)
  const files = useMemo<Files>(
    () => ({
      finder: new Finder((names) => api.findFiles(sessionId, names, agent)),
      url: (ref) => api.rawFileUrl(sessionId, ref, agent),
      open: (ref, line) => {
        setShown({ ref, line })
        setOpen(true)
      },
    }),
    [api, sessionId, agent],
  )
  return (
    <>
      <Context value={files}>{children}</Context>
      {/* outside: what a file names is meant from its own folder, not from the conversation's */}
      {shown && <FileViewer sessionId={sessionId} agent={agent} file={shown.ref} line={shown.line} open={open} onOpenChange={setOpen} />}
    </>
  )
}

/** What is still being said isn't looked at. */
export function NoFilesYet({ until, children }: { until: boolean; children: ReactNode }) {
  const files = useContext(Context)
  return <Context value={until ? files : null}>{children}</Context>
}

interface FileLinkProps {
  /** as it was said */
  name: string
  line?: number
  /** changes when the file may have come */
  after?: unknown
  /** what it is when there is no such file; as a rule the same words */
  otherwise?: ReactNode
  className?: string
  children: ReactNode
}

/** The name of a file, which opens it. As long as nobody knows of such a file it is only words. */
export function FileLink({ name, line, after, otherwise, className, children }: FileLinkProps) {
  const files = useContext(Context)
  useEffect(() => files?.finder.look(name), [files, name, after])
  const path = useSyncExternalStore(files?.finder.subscribe ?? never, () => files?.finder.path(name))
  if (!files || !path) return <>{otherwise ?? children}</>
  return (
    <Opens files={files} file={{ name }} line={line} title={path} className={className}>
      {children}
    </Opens>
  )
}
const never = () => () => undefined

/** A file that came with a message. */
export function AttachedLink({ name, className }: { name: string; className?: string }) {
  const files = useContext(Context)
  if (!files) return <span className={className}>{name}</span>
  return (
    <Opens files={files} file={{ attached: name }} title={name} className={className}>
      {name}
    </Opens>
  )
}

function Opens({ files, file, line, title, className, children }: { files: Files; file: FileRef; line?: number; title: string; className?: string; children: ReactNode }) {
  return (
    <a
      href={files.url(file)}
      target="_blank"
      rel="noreferrer"
      title={title}
      data-file={'name' in file ? title : ''}
      className={cn('cursor-pointer underline decoration-foreground/40 decoration-dotted underline-offset-[3px] transition-colors duration-150 hover:text-brand hover:decoration-brand hover:decoration-solid', className)}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
        e.preventDefault()
        files.open(file, line)
      }}
    >
      {children}
    </a>
  )
}

/** A text as it is, where the whole paths in it open their files. */
export function WithPaths({ text }: { text: string }) {
  return splitPaths(text).map((p, i) =>
    typeof p === 'string' ? (
      p
    ) : (
      <FileLink key={i} name={p.name} line={p.line}>
        {p.text}
      </FileLink>
    ),
  )
}
