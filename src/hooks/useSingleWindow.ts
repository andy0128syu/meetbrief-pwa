import { useCallback, useEffect, useState } from 'react'

const LOCK = 'meetbrief-window'
const TAKE_OVER = 'meetbrief_take_over'

/**
 * Two open windows would each write whole meetings and undo the other's work,
 * so only the one holding the lock may be used.
 */
export function useSingleWindow() {
  const [state, setState] = useState<'checking' | 'active' | 'blocked'>(() =>
    navigator.locks ? 'checking' : 'active'
  )

  useEffect(() => {
    if (!navigator.locks) return
    let disposed = false
    let release = () => {}
    const abort = new AbortController()
    const steal = sessionStorage.getItem(TAKE_OVER) !== null
    sessionStorage.removeItem(TAKE_OVER)
    const hold = () => {
      if (disposed) return
      setState('active')
      return new Promise<void>((resolve) => {
        release = resolve
      })
    }
    navigator.locks.request(LOCK, steal ? { steal } : { signal: abort.signal }, hold).catch(() => {
      // Another window took over
      if (!disposed) setState('blocked')
    })
    // A reload can briefly overlap with the page it replaces
    const timer = setTimeout(() => setState((s) => (s === 'checking' ? 'blocked' : s)), 800)
    return () => {
      disposed = true
      clearTimeout(timer)
      release()
      if (!steal) abort.abort()
    }
  }, [])

  /** Reloads, so that work saved by the other window is read first. */
  const takeOver = useCallback(() => {
    sessionStorage.setItem(TAKE_OVER, '1')
    location.reload()
  }, [])

  return { state, takeOver }
}
