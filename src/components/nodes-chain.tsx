import { Link } from '@tanstack/react-router'
import { Cable } from 'lucide-react'
import { Fragment } from 'react'
import { cn } from '@/lib/utils'

/** The nodes one server runs on, head first, joined by their ConnectX-7 links; `linked` opens each node's page. */
export function NodesChain({ ids, linked = false }: { ids: string[]; linked?: boolean }) {
  const chip = 'rounded bg-muted px-1.5 py-0.5 font-mono text-xs'
  return (
    <span className={cn('inline-flex flex-wrap items-center gap-1 rounded-md', ids.length > 1 && 'border border-brand/30 bg-brand/5 px-1 py-0.5')}>
      {ids.map((id, i) => (
        <Fragment key={id}>
          {i > 0 && <Cable className="size-3 text-brand" aria-label="ConnectX-7 link" />}
          {linked ? (
            <Link to="/nodes/$nodeId" params={{ nodeId: id }} className={cn(chip, 'transition-colors hover:text-brand')}>
              {id}
            </Link>
          ) : (
            <span className={chip}>{id}</span>
          )}
        </Fragment>
      ))}
    </span>
  )
}
