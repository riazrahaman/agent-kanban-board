import { useEffect, useState } from 'react'
import { STALL_TICK_MS } from './stall'

/**
 * A coarse wall clock: one shared interval for every subscriber (not one per
 * card), started on the first subscriber and stopped with the last. Re-renders
 * only the components that call it, never per frame.
 */
const listeners = new Set<(now: number) => void>()
let timer: ReturnType<typeof setInterval> | null = null

function subscribe(fn: (now: number) => void): () => void {
  listeners.add(fn)
  if (timer === null) {
    timer = setInterval(() => {
      const now = Date.now()
      for (const l of listeners) l(now)
    }, STALL_TICK_MS)
  }
  return () => {
    listeners.delete(fn)
    if (listeners.size === 0 && timer !== null) {
      clearInterval(timer)
      timer = null
    }
  }
}

export function useNow(): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    setNow(Date.now())
    return subscribe(setNow)
  }, [])
  return now
}
