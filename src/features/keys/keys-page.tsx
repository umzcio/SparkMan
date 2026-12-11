import { Plus } from 'lucide-react'
import { useState } from 'react'
import { useKeys, useRevokeKey, useUpdateKey } from '@/api/hooks'
import type { ApiKey } from '@/api/types'
import { PageBody, PageHeader } from '@/components/page-header'
import { QueryState } from '@/components/query-state'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { formatNumber, formatRelative } from '@/lib/format'
import { cn } from '@/lib/utils'
import { CreateKeyDialog } from './create-key-dialog'
import { ModelScope } from './model-scope'
import { parseRpm, RateLimitField } from './rate-limit-field'
import { stagger } from '@/lib/motion'
import { StatusLine } from '@/components/status-line'
import { useKeysStatus } from '@/features/status/page-status'

export function KeysPage() {
  const status = useKeysStatus()
  const keys = useKeys()
  const revoke = useRevokeKey()
  const [createOpen, setCreateOpen] = useState(false)
  const [revoking, setRevoking] = useState<ApiKey | null>(null)
  const [editing, setEditing] = useState<ApiKey | null>(null)
  const now = Date.now()

  return (
    <>
      <PageHeader fleetData="keys"
        crumbs={[{ label: 'AI Gateway', to: '/gateway' }, { label: 'API Keys' }]}
        title="API Keys"
        description={<StatusLine items={status} />}
        actions={
          <Button onClick={() => setCreateOpen(true)}>
            <Plus />
            Create key
          </Button>
        }
      />
      <PageBody>
        <QueryState query={keys}>
          {(list) => (
            <Card className="py-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Name</TableHead>
                    <TableHead>Key</TableHead>
                    <TableHead>Created</TableHead>
                    <TableHead>Last used</TableHead>
                    <TableHead>Models</TableHead>
                    <TableHead className="text-right">Rate limit</TableHead>
                    <TableHead className="text-right">Requests 24h</TableHead>
                    <TableHead />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {list.map((k, i) => {
                    const revoked = k.revokedAt !== null
                    return (
                      <TableRow key={k.id} data-testid="key-row" style={stagger(i)} className={cn('enter-fade-up transition-opacity duration-300', revoked && 'opacity-60')}>
                        <TableCell className="font-medium">{k.name}</TableCell>
                        <TableCell className="font-mono text-xs">{k.prefix}••••••••</TableCell>
                        <TableCell className="text-muted-foreground">{formatRelative(k.createdAt, now)}</TableCell>
                        <TableCell className="text-muted-foreground">{k.lastUsedAt ? formatRelative(k.lastUsedAt, now) : 'never'}</TableCell>
                        <TableCell className="max-w-56" data-testid="key-models">
                          {k.models === null ? (
                            <span className="text-muted-foreground">All</span>
                          ) : (
                            <span className="block truncate font-mono text-xs" title={k.models.join('\n')}>
                              {k.models.join(', ')}
                            </span>
                          )}
                        </TableCell>
                        <TableCell className="text-right font-mono tabular-nums">{k.rateLimitRpm === null ? <span className="font-sans text-muted-foreground">none</span> : `${k.rateLimitRpm}/min`}</TableCell>
                        <TableCell className="text-right font-mono tabular-nums">{formatNumber(k.requests24h)}</TableCell>
                        <TableCell className="text-right">
                          {revoked ? (
                            <Badge variant="outline" className="text-muted-foreground">
                              Revoked
                            </Badge>
                          ) : (
                            <div className="flex justify-end gap-1">
                              <Button size="sm" variant="ghost" onClick={() => setEditing(k)}>
                                Edit
                              </Button>
                              <Button size="sm" variant="ghost" onClick={() => setRevoking(k)}>
                                Revoke
                              </Button>
                            </div>
                          )}
                        </TableCell>
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
            </Card>
          )}
        </QueryState>
      </PageBody>
      <CreateKeyDialog open={createOpen} onOpenChange={setCreateOpen} />
      <EditKeyDialog key={editing?.id ?? 'none'} apiKey={editing} onClose={() => setEditing(null)} />
      <Dialog open={revoking !== null} onOpenChange={(o) => !o && setRevoking(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Revoke {revoking?.name}?</DialogTitle>
            <DialogDescription>Agents using this key will get 401 immediately. This can’t be undone.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRevoking(null)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                if (revoking) revoke.mutate(revoking.id)
                setRevoking(null)
              }}
            >
              Revoke key
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

function EditKeyDialog({ apiKey, onClose }: { apiKey: ApiKey | null; onClose: () => void }) {
  const save = useUpdateKey()
  const [models, setModels] = useState<string[] | null>(apiKey?.models ?? null)
  const [limit, setLimit] = useState({ limited: apiKey?.rateLimitRpm != null, text: apiKey?.rateLimitRpm != null ? String(apiKey.rateLimitRpm) : '' })
  return (
    <Dialog open={apiKey !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault()
            if (apiKey) save.mutate({ id: apiKey.id, input: { models, rateLimitRpm: limit.limited ? parseRpm(limit.text) : null } }, { onSuccess: onClose })
          }}
        >
          <DialogHeader>
            <DialogTitle>Edit {apiKey?.name}</DialogTitle>
            <DialogDescription>Takes effect on the key’s next request. The key itself doesn’t change.</DialogDescription>
          </DialogHeader>
          <ModelScope value={models} onChange={setModels} />
          <RateLimitField limited={limit.limited} text={limit.text} onChange={setLimit} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={models?.length === 0 || (limit.limited && parseRpm(limit.text) === null) || save.isPending}>
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
