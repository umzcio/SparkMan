import { useCallback, useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import { draftOf, moveDraft, watchDrafts, type Draft } from '@/host-sessions/drafts'

/** What is written in this conversation and not sent yet; `changeDraft` changes it. */
export function useDraft(sessionId: string): Draft {
  // a terminal goes on with another conversation after /clear: what stands in its box goes along
  const was = useRef(sessionId)
  useLayoutEffect(() => {
    if (was.current !== sessionId) moveDraft(was.current, sessionId)
    was.current = sessionId
  }, [sessionId])
  return useSyncExternalStore(watchDrafts, useCallback(() => draftOf(sessionId), [sessionId]))
}
