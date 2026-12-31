import { useCallback, useEffect, useState } from 'react'

/**
 * Listens for a waiting Service Worker (with VitePWA registerType: 'prompt')
 * so the user can apply updates only when no recording is in progress.
 */
export function usePWAUpdate() {
  const [waitingWorker, setWaitingWorker] = useState<ServiceWorker | null>(null)

  useEffect(() => {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return
    let mounted = true
    let registration: ServiceWorkerRegistration | undefined

    const track = (reg: ServiceWorkerRegistration) => {
      if (reg.waiting && mounted) setWaitingWorker(reg.waiting)
      reg.addEventListener('updatefound', () => {
        const installing = reg.installing
        if (!installing) return
        installing.addEventListener('statechange', () => {
          if (installing.state === 'installed' && navigator.serviceWorker.controller && mounted) {
            setWaitingWorker(installing)
          }
        })
      })
    }

    navigator.serviceWorker
      .getRegistration()
      .then((reg) => {
        if (!reg || !mounted) return
        registration = reg
        track(reg)
      })
      .catch(() => {})

    const onControllerChange = () => {
      if (mounted) window.location.reload()
    }
    navigator.serviceWorker.addEventListener('controllerchange', onControllerChange)

    return () => {
      mounted = false
      navigator.serviceWorker.removeEventListener('controllerchange', onControllerChange)
      void registration
    }
  }, [])

  const applyUpdate = useCallback(() => {
    if (!waitingWorker) return
    waitingWorker.postMessage({ type: 'SKIP_WAITING' })
  }, [waitingWorker])

  const dismissUpdate = useCallback(() => {
    setWaitingWorker(null)
  }, [])

  return {
    updateAvailable: waitingWorker !== null,
    applyUpdate,
    dismissUpdate,
  }
}
