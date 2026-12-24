import { useRouter } from '@tanstack/react-router'
import { useEffect } from 'react'
import { useNoticesHere } from './here'
import { listen } from './listen'

/** Lets SparkMan call somebody who isn't looking: through this browser, or through the Mac app the page is in. */
export function useNotices(): void {
  const router = useRouter()
  const here = useNoticesHere()
  useEffect(() => {
    const open = (path: string) => void router.navigate({ href: path })
    window.sparkman = { open }
    if (here === 'on') return listen(open)
  }, [router, here])
}
