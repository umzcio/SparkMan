import { useRouter } from '@tanstack/react-router'
import { useEffect } from 'react'
import { onScreen } from '@/host-sessions/on-screen'
import { useNoticesHere } from './here'
import { listen } from './listen'

/** Lets SparkMan call somebody who isn't looking: through this browser, or through the Mac app the page is in. */
export function useNotices(): void {
  const router = useRouter()
  const here = useNoticesHere()
  useEffect(() => {
    const open = (path: string) => {
      const to = new URL(path, window.location.origin)
      const session = to.searchParams.get('session')
      const page = onScreen()
      // one of two that are open side by side: the other one stays
      if (session && page?.page === to.pathname && page.open.includes(session)) page.look(session)
      else void router.navigate({ href: path })
    }
    window.sparkman = { open }
    if (here === 'on') return listen(open)
  }, [router, here])
}
