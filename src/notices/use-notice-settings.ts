import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { noticesApi } from './api'
import type { NoticeSettings } from './protocol'

const KEY = ['notices', 'settings']

/** What somebody wants to be told: the same on every device. */
export function useNoticeSettings() {
  const qc = useQueryClient()
  const settings = useQuery({ queryKey: KEY, queryFn: noticesApi.settings, staleTime: 60_000, retry: false })
  const change = useMutation({
    mutationFn: noticesApi.change,
    onMutate: (some: Partial<NoticeSettings>) => {
      const was = qc.getQueryData<NoticeSettings>(KEY)
      if (was) qc.setQueryData(KEY, { ...was, ...some })
      return was
    },
    onSuccess: (now) => qc.setQueryData(KEY, now),
    onError: (e: Error, _some, was) => {
      if (was) qc.setQueryData(KEY, was)
      toast.error(e.message)
    },
  })
  return { settings, change: change.mutate }
}
