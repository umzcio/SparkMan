import { useRouter } from '@tanstack/react-router'
import { useEffect } from 'react'
import { downloaded } from '@/features/host-sessions/downloads'
import { pageOf } from '@/host-sessions/old-pages'
import { onScreen } from '@/host-sessions/on-screen'
import { setNoticesHere, useNoticesHere } from './here'
import { listen, shows } from './listen'
import { answerCalls, isPhone } from './phone'

/** Lets SparkMan call somebody who isn't looking: through this browser, or through the Mac app the page is in. */
export function useNotices(): void {
  const router = useRouter()
  const here = useNoticesHere()
  useEffect(() => {
    const open = (path: string) => {
      const to = new URL(path, window.location.origin)
      const session = to.searchParams.get('session')
      const page = onScreen()
      // as from the list there: the others that are open stay
      if (session && page?.page === pageOf(to.pathname)) page.go(session)
      else void router.navigate({ href: path })
    }
    window.sparkman = { open, shows, downloaded }
    if (here !== 'on') return
    if (!isPhone()) return listen(open)
    const off = [answerCalls(open, () => void setNoticesHere(false)), listen(null)]
    return () => off.forEach((f) => f())
  }, [router, here])
}
