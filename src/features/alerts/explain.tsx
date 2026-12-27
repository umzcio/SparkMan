import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import type { ComponentProps } from 'react'
import { toast } from 'sonner'
import type { Incident } from '@/api/types'
import { ClaudeMark } from '@/components/claude-mark'
import { Button } from '@/components/ui/button'
import { claudeApi } from '@/host-sessions/session-api'
import { explainText } from './explain-text'

/** Starts a Claude session that looks up what was behind an incident, and goes there. Not there when Claude can't look anything up here. */
export function ExplainButton({ incident, ...button }: { incident: Incident } & Omit<ComponentProps<typeof Button>, 'onClick'>) {
  const qc = useQueryClient()
  const navigate = useNavigate()
  const health = useQuery({ queryKey: ['claude', 'health'], queryFn: claudeApi.health, retry: false })
  const explain = useMutation({
    mutationFn: async () => {
      const { id } = await claudeApi.createSession({ options: { lookupOnly: true } })
      await claudeApi.sendMessage(id, explainText(incident))
      return id
    },
    onSuccess: (session) => navigate({ to: '/sparkcode', search: { session } }),
    onError: (e) => toast.error(`Claude couldn’t be asked: ${e.message}`),
    onSettled: () => qc.invalidateQueries({ queryKey: ['claude', 'sessions'] }),
  })
  if (!health.data?.lookups) return null
  return (
    <Button
      variant="outline"
      {...button}
      disabled={explain.isPending || explain.isSuccess}
      title="Claude looks up what happened. It can’t change anything."
      aria-label={`Explain ${incident.title}`}
      // it stands in a row that opens the incident
      onClick={(e) => {
        e.stopPropagation()
        explain.mutate()
      }}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <ClaudeMark className="size-3.5" label={null} />
      Explain
    </Button>
  )
}
