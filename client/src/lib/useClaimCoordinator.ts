import { useEffect, useRef, useState } from 'react'
import type { Task } from '../types'
import { heartbeatTask, nextClaim } from '../api'
import { canonicalAgentId } from './authToken'
import {
  dropHeldLease,
  effectiveTasks,
  heartbeatTargets,
  isLostLeaseError,
  observedLeaseWindowMs,
  reconcileHeldLeases,
  recordHeldLease,
  shouldAutoClaimNow,
  type HeldLease,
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

const EMPTY_RESULT: CoordinatorResult = {
  lastHeartbeatCount: 0,
  lastClaimedId: null,
  lastError: null,
}

type ClaimPause = {
  agentId: string
  message: string
  /**
   * Every pause also resets on a project or credential change. That includes an
   * identity mismatch: the credential decides the server-side identity, and a
   * token may be agent-bound in one project and unbound in another
   * (server/middleware/auth.js), so a new token or a new scope can fix it.
   */
  requestConfig: { project: string | undefined; authEpoch: number }
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === 'AbortError'
}

export function useClaimCoordinator({
  agentId: rawAgentId,
  tasks,
  ready,
  intervalMs = 5000,
  projects,
  streamUp,
  authEpoch = 0,
}: ClaimCoordinatorOptions): CoordinatorResult {
  const [result, setResult] = useState(EMPTY_RESULT)
  // Coordinate as the identity the server will see (the X-Agent-Id form). App
  // already binds this form; normalising here too covers an id stored before
  // that, which otherwise mismatched the server's owner on every claim.
  const agentId = canonicalAgentId(rawAgentId) || null

  // Keep one polling loop while the snapshot and board configuration change.
  const tasksRef = useRef(tasks)
  tasksRef.current = tasks

  const optionsRef = useRef({ agentId, project: projects?.[0], authEpoch, ready, streamUp })
  optionsRef.current = { agentId, project: projects?.[0], authEpoch, ready, streamUp }

  // Keep live leases across project snapshots and stream outages.
  const heldRef = useRef(new Map<string, HeldLease>())
  const leaseMsRef = useRef<number | undefined>(undefined)
  const pauseRef = useRef<ClaimPause | null>(null)
  const bindingEpochRef = useRef(0)

  useEffect(() => {
    bindingEpochRef.current += 1
    leaseMsRef.current = undefined
    pauseRef.current = null
    setResult(EMPTY_RESULT)
  }, [agentId])

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    let stop = false
    let timer: ReturnType<typeof setTimeout> | null = null

    async function runOnce() {
      const { agentId: who, project, authEpoch } = optionsRef.current
      const bindingEpoch = bindingEpochRef.current
      const isCurrent = () => !stop && optionsRef.current.agentId === who && bindingEpochRef.current === bindingEpoch
      const pause = pauseRef.current
      if (pause && (pause.agentId !== who
        || pause.requestConfig.project !== project || pause.requestConfig.authEpoch !== authEpoch)) {
        pauseRef.current = null
      }
      if (!who || stop) return

      const nowMs = Date.now()
      heldRef.current = reconcileHeldLeases(heldRef.current, tasksRef.current, who, nowMs)
      const known = effectiveTasks(tasksRef.current, heldRef.current)
      leaseMsRef.current = observedLeaseWindowMs(known, who, nowMs, leaseMsRef.current)

      const toBeat = heartbeatTargets(known, who, nowMs, { leaseMs: leaseMsRef.current })
      let beat = 0
      let heartbeatError: string | null = null
      for (const task of toBeat) {
        if (!isCurrent()) return
        try {
          // Renew each lease in the task's own project.
          const renewed = await heartbeatTask(task.id, who, { project: task.project, signal })
          if (!isCurrent()) return
          beat += 1
          heldRef.current = recordHeldLease(heldRef.current, renewed, who, Date.now(), leaseMsRef.current)
        } catch (err) {
          if (!isCurrent()) return
          if (isAbortError(err)) continue
          const msg = err instanceof Error ? err.message : String(err)
          const lost = isLostLeaseError(msg)
          if (lost || /\(404\)/.test(msg)) {
            heldRef.current = dropHeldLease(heldRef.current, task.project, task.id)
          }
          if (!lost) heartbeatError = msg
        }
      }

      let claimedId: string | null = null
      let claimError = pauseRef.current?.message ?? null
      const current = optionsRef.current
      // A configuration change during a heartbeat belongs to the next tick.
      if (isCurrent() && !pauseRef.current
        && current.project === project && current.authEpoch === authEpoch
        && shouldAutoClaimNow(tasksRef.current, who, Date.now(), {
          held: heldRef.current,
          ready: current.ready,
          streamUp: current.streamUp,
        })) {
        try {
          const claimed = await nextClaim(who, { project, role: 'builder', signal })
          if (!isCurrent()) return
          if (claimed && claimed.assigned_agent !== who) {
            // Keep this latch: without it a mismatch claims a new card on every
            // tick, because the card it got never reads as this agent's.
            claimError = `Auto-claim paused: the server assigned the task to "${claimed.assigned_agent ?? 'unknown'}". Update the bound agent ID or board token to resume.`
            pauseRef.current = { agentId: who, message: claimError, requestConfig: { project, authEpoch } }
          } else if (claimed) {
            claimedId = claimed.id
            heldRef.current = recordHeldLease(heldRef.current, claimed, who, Date.now(), leaseMsRef.current)
          }
        } catch (err) {
          if (!isCurrent()) return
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

      if (!isCurrent()) return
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
