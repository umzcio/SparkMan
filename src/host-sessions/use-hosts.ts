import { useQuery } from '@tanstack/react-query'
import type { OtherHost } from './protocol'
import { hostsApi } from './session-api'

const NONE: OtherHost[] = []

/** The other machines whose agents are shown here; `known` once this one has said which there are. */
export function useHosts(): { hosts: OtherHost[]; known: boolean } {
  const { data, isPending } = useQuery({ queryKey: ['hosts'], queryFn: hostsApi.list, refetchInterval: 5000, retry: false })
  return { hosts: data ?? NONE, known: !isPending }
}
