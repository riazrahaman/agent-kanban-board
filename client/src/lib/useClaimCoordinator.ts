import { useEffect, useRef, useState } from 'react'
import type { Task } from '../types'
import { heartbeatTask, nextClaim } from '../api'
import {
  effectiveTasks,
  heartbeatTargets,
  isLostLeaseError,
  observedLeaseWindowMs,
  pendingClaimFromTask,
  reconcilePendingClaim,
  shouldAutoClaimNow,
  type PendingClaim,
} from './claimCoordinator'

export type ClaimCoordinatorOptions = {
  agentId: string | null
  tasks: Task[]
  /** Whether the board has loaded a usable task snapshot. */
  ready?: boolean
  /** How often the tick fires. Default 5s. */
  intervalMs?: number
  /** Which projects to participate in. Empty/undefined = all projects. */
  projects?: string[]
  /** Whether the live stream is delivering. An explicit false pauses auto-claim. */
  streamUp?: boolean
  /** Changes when the board credentials change. */
  authEpoch?: number
}

export type CoordinatorResult = {
  lastHeartbeatCount: number
  lastClaimedId: string | null
  lastError: string | null
}

type ClaimPause = {
  agentId: string
  message: string
  /** Request failures also reset on a project or credential change. */
  requestConfig?: { project: string | undefined; authEpoch: number }
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === 'AbortError'
}

export function useClaimCoordinator({
  agentId,
  tasks,
  ready,
  intervalMs = 5000,
  projects,
  streamUp,
  authEpoch = 0,
}: ClaimCoordinatorOptions): CoordinatorResult {
  const [result, setResult] = useState<CoordinatorResult>({
    lastHeartbeatCount: 0,
    lastClaimedId: null,
    lastError: null,
  })

  // Keep one polling loop while the snapshot and board configuration change.
  const tasksRef = useRef(tasks)
  tasksRef.current = tasks

  const optionsRef = useRef({ agentId, project: projects?.[0], authEpoch, ready, streamUp })
  optionsRef.current = { agentId, project: projects?.[0], authEpoch, ready, streamUp }

  // Hold a newly claimed lease until the stream catches up or the lease is lost.
  const pendingRef = useRef<PendingClaim | null>(null)
  const leaseMsRef = useRef<number | undefined>(undefined)
  const pauseRef = useRef<ClaimPause | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    let stop = false
    let timer: ReturnType<typeof setTimeout> | null = null

    async function runOnce() {
      const { agentId: who, project, authEpoch } = optionsRef.current
      const pause = pauseRef.current
      const config = pause?.requestConfig
      if (pause && (pause.agentId !== who || (config && (config.project !== project || config.authEpoch !== authEpoch)))) {
        pauseRef.current = null
      }
      if (!who || stop) return

      const nowMs = Date.now()
      if (pendingRef.current && pendingRef.current.task.assigned_agent !== who) {
        pendingRef.current = null
      }
      pendingRef.current = reconcilePendingClaim(pendingRef.current, tasksRef.current, nowMs)
      const known = effectiveTasks(tasksRef.current, pendingRef.current)
      leaseMsRef.current = observedLeaseWindowMs(known, who, nowMs, leaseMsRef.current)

      const toBeat = heartbeatTargets(known, who, nowMs, { leaseMs: leaseMsRef.current })
      let beat = 0
      let heartbeatError: string | null = null
      for (const task of toBeat) {
        if (stop) return
        try {
          // Renew each lease in the task's own project.
          const renewed = await heartbeatTask(task.id, who, { project: task.project, signal })
          if (stop) return
          beat += 1
          const pending = pendingRef.current
          if (pending && pending.id === task.id && pending.project === task.project) {
            pendingRef.current = pendingClaimFromTask(renewed, who, Date.now()) ?? pending
          }
        } catch (err) {
          if (stop) return
          if (isAbortError(err)) continue
          const msg = err instanceof Error ? err.message : String(err)
          if (isLostLeaseError(msg)) {
            const pending = pendingRef.current
            if (pending && pending.id === task.id && pending.project === task.project) {
              pendingRef.current = null
            }
          } else {
            heartbeatError = msg
          }
        }
      }

      let claimedId: string | null = null
      let claimError = pauseRef.current?.message ?? null
      const current = optionsRef.current
      // A configuration change during a heartbeat belongs to the next tick.
      if (!stop && !pauseRef.current
        && current.agentId === who && current.project === project && current.authEpoch === authEpoch
        && shouldAutoClaimNow(tasksRef.current, who, Date.now(), {
          pending: pendingRef.current,
          ready: current.ready,
          streamUp: current.streamUp,
        })) {
        try {
          const claimed = await nextClaim(who, { project, role: 'builder', signal })
          if (stop) return
          if (claimed && claimed.assigned_agent !== who) {
            claimError = `Auto-claim paused: the server assigned the task to "${claimed.assigned_agent ?? 'unknown'}". Update the bound agent ID to resume.`
            pauseRef.current = { agentId: who, message: claimError }
          } else if (claimed) {
            claimedId = claimed.id
            pendingRef.current = pendingClaimFromTask(claimed, who, Date.now())
          }
        } catch (err) {
          if (stop) return
          if (!isAbortError(err)) {
            claimError = err instanceof Error ? err.message : 'next-claim failed'
            const status = err instanceof Error && 'status' in err ? err.status : undefined
            if (status === 400 || status === 401 || status === 403) {
              claimError = `Auto-claim paused: ${claimError}. Update the agent ID, project, or board token to retry.`
              pauseRef.current = { agentId: who, message: claimError, requestConfig: { project, authEpoch } }
            }
          }
        }
      }

      if (stop) return
      setResult((previous) => ({
        lastHeartbeatCount: beat,
        lastClaimedId: claimedId ?? previous.lastClaimedId,
        lastError: [claimError, heartbeatError].filter(Boolean).join(' · ') || null,
      }))
    }

    async function loop() {
      await runOnce()
      if (!stop) timer = setTimeout(loop, intervalMs)
    }
    loop()

    return () => {
      stop = true
      controller.abort()
      if (timer) clearTimeout(timer)
    }
  }, [intervalMs])

  return result
}
