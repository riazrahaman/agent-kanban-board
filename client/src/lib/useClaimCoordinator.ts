import { useEffect, useRef, useState } from 'react'
import type { Task } from '../types'
import { heartbeatTask, nextClaim } from '../api'
import { canonicalAgentId } from './authToken'
import {
  claimBackoffTicks,
  dropHeldLease,
  effectiveTasks,
  hasActiveClaim,
  heartbeatTargets,
  isClaimBackoffError,
  isLostLeaseError,
  leaseKey,
  observedLeaseWindowMs,
  pruneDroppedLeases,
  reconcileHeldLeases,
  recordDroppedLease,
  recordHeldLease,
  shouldAutoClaimNow,
  withoutDroppedLeases,
  type DroppedLeases,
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

/** Heartbeats rejected for credentials stop until the board token changes. */
type HeartbeatPause = { agentId: string; authEpoch: number; message: string }

/**
 * Exponential claim backoff for `409 claim_limit` / `429`. `key` is the
 * binding, project and credential it was earned under; any change resets it.
 */
type ClaimBackoff = { key: string; failures: number; skipTicks: number; message: string | null }

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === 'AbortError'
}

function errorField(err: unknown, field: 'status' | 'reason' | 'retryAfterMs'): unknown {
  return err && typeof err === 'object' && field in err ? (err as Record<string, unknown>)[field] : undefined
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
  // Leases the server said we lost, so a stale stream copy is not re-absorbed.
  const droppedRef = useRef<DroppedLeases>(new Map())
  const leaseMsRef = useRef<number | undefined>(undefined)
  const pauseRef = useRef<ClaimPause | null>(null)
  const heartbeatPauseRef = useRef<HeartbeatPause | null>(null)
  const backoffRef = useRef<ClaimBackoff | null>(null)
  const bindingEpochRef = useRef(0)
  // One AbortController per binding: every request a tick makes carries the
  // signal of the binding it started under (see the loop comment below).
  const bindingAbortRef = useRef<AbortController | null>(null)

  useEffect(() => {
    bindingEpochRef.current += 1
    // Rebinding cancels whatever the previous binding still has in flight.
    bindingAbortRef.current?.abort()
    bindingAbortRef.current = new AbortController()
    leaseMsRef.current = undefined
    pauseRef.current = null
    heartbeatPauseRef.current = null
    backoffRef.current = null
    droppedRef.current = new Map()
    setResult(EMPTY_RESULT)
  }, [agentId])

  useEffect(() => {
    let stop = false
    let timer: ReturnType<typeof setTimeout> | null = null

    async function runOnce() {
      const { agentId: who, project, authEpoch } = optionsRef.current
      const bindingEpoch = bindingEpochRef.current
      bindingAbortRef.current ??= new AbortController()
      const { signal } = bindingAbortRef.current
      const isCurrent = () => !stop && optionsRef.current.agentId === who && bindingEpochRef.current === bindingEpoch
      const pause = pauseRef.current
      if (pause && (pause.agentId !== who
        || pause.requestConfig.project !== project || pause.requestConfig.authEpoch !== authEpoch)) {
        pauseRef.current = null
      }
      const heartbeatPause = heartbeatPauseRef.current
      if (heartbeatPause && (heartbeatPause.agentId !== who || heartbeatPause.authEpoch !== authEpoch)) {
        heartbeatPauseRef.current = null
      }
      if (!who || stop) return

      const nowMs = Date.now()
      droppedRef.current = pruneDroppedLeases(droppedRef.current, tasksRef.current, who)
      const visible = withoutDroppedLeases(tasksRef.current, droppedRef.current)
      heldRef.current = reconcileHeldLeases(heldRef.current, visible, who, nowMs)
      const known = effectiveTasks(visible, heldRef.current)
      leaseMsRef.current = observedLeaseWindowMs(known, who, nowMs, leaseMsRef.current)

      // While credentials are rejected, every heartbeat would 401/403 again.
      const toBeat = heartbeatPauseRef.current
        ? []
        : heartbeatTargets(known, who, nowMs, { leaseMs: leaseMsRef.current })
      let beat = 0
      let heartbeatError: string | null = heartbeatPauseRef.current?.message ?? null
      for (const task of toBeat) {
        if (!isCurrent()) return
        try {
          // Renew each lease in the task's own project.
          const renewed = await heartbeatTask(task.id, who, { project: task.project, signal })
          if (!isCurrent()) return
          beat += 1
          heldRef.current = recordHeldLease(heldRef.current, renewed, who, Date.now(), leaseMsRef.current)
          // Renewed, but no longer an active claim (moved to DONE/READY by a
          // privileged caller): the lease was released above, and the stream's
          // older copy, which still reads as ours (and is all there is while the
          // stream is down), must not be picked up again on the next tick.
          if (renewed && !heldRef.current.has(leaseKey(task.project, task.id))) {
            droppedRef.current = recordDroppedLease(droppedRef.current, task.project, task.id, renewed.version)
          }
        } catch (err) {
          if (!isCurrent()) return
          if (isAbortError(err)) continue
          const msg = err instanceof Error ? err.message : String(err)
          const lost = isLostLeaseError(msg)
          if (lost || /\(404\)/.test(msg)) {
            heldRef.current = dropHeldLease(heldRef.current, task.project, task.id)
            const copy = known.find((t) => t.project === task.project && t.id === task.id)
            droppedRef.current = recordDroppedLease(droppedRef.current, task.project, task.id, copy?.version)
          }
          const status = errorField(err, 'status')
          if (!lost && (status === 401 || status === 403)) {
            heartbeatError = `Heartbeats paused: ${msg}. Update the board token to retry.`
            heartbeatPauseRef.current = { agentId: who, authEpoch, message: heartbeatError }
            break
          }
          if (!lost) heartbeatError = msg
        }
      }

      let claimedId: string | null = null
      let claimError = pauseRef.current?.message ?? null
      const backoffKey = `${who}\0${project ?? ''}\0${authEpoch}`
      // Holding an active card means the agent is working, not waiting on the
      // limit: drop the streak and its "retrying" message, so the header does
      // not count down over a working agent and the next limit starts from the
      // first step. Deliberately independent of streamUp/ready, which pause
      // the claim without meaning the agent has work.
      const holdingNow = hasActiveClaim(
        effectiveTasks(withoutDroppedLeases(tasksRef.current, droppedRef.current), heldRef.current),
        who,
        Date.now(),
      )
      if (backoffRef.current?.key !== backoffKey || (holdingNow && backoffRef.current.failures > 0)) {
        backoffRef.current = { key: backoffKey, failures: 0, skipTicks: 0, message: null }
      }
      const backoff = backoffRef.current
      const backingOff = backoff.skipTicks > 0
      if (backingOff) {
        backoffRef.current = { ...backoff, skipTicks: backoff.skipTicks - 1 }
        claimError ??= backoff.message
      }
      const current = optionsRef.current
      // A configuration change during a heartbeat belongs to the next tick.
      if (isCurrent() && !pauseRef.current && !backingOff
        && current.project === project && current.authEpoch === authEpoch
        && shouldAutoClaimNow(withoutDroppedLeases(tasksRef.current, droppedRef.current), who, Date.now(), {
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
          // Any answer (a card or 204) means the limit has cleared.
          backoffRef.current = { key: backoffKey, failures: 0, skipTicks: 0, message: null }
        } catch (err) {
          if (!isCurrent()) return
          if (!isAbortError(err)) {
            claimError = err instanceof Error ? err.message : 'next-claim failed'
            const status = errorField(err, 'status')
            if (status === 400 || status === 401 || status === 403) {
              claimError = `Auto-claim paused: ${claimError}. Update the agent ID, project, or board token to retry.`
              pauseRef.current = { agentId: who, message: claimError, requestConfig: { project, authEpoch } }
            } else if (isClaimBackoffError(status, errorField(err, 'reason'))) {
              const failures = backoff.failures + 1
              const retryAfter = errorField(err, 'retryAfterMs')
              const skipTicks = claimBackoffTicks(failures, intervalMs, typeof retryAfter === 'number' ? retryAfter : undefined)
              const waitS = Math.max(1, Math.round(((skipTicks + 1) * intervalMs) / 1000))
              claimError = `${claimError}. Retrying auto-claim in ~${waitS}s.`
              backoffRef.current = { key: backoffKey, failures, skipTicks, message: claimError }
            }
          }
        }
      }

      if (!isCurrent()) return
      setResult((previous) => {
        const nextClaimedId = claimedId ?? previous.lastClaimedId
        const nextError = [claimError, heartbeatError].filter(Boolean).join(' · ') || null
        if (
          previous.lastHeartbeatCount === beat
          && previous.lastClaimedId === nextClaimedId
          && previous.lastError === nextError
        ) {
          return previous
        }
        return {
          lastHeartbeatCount: beat,
          lastClaimedId: nextClaimedId,
          lastError: nextError,
        }
      })
    }

    async function loop() {
      await runOnce()
      if (!stop) timer = setTimeout(loop, intervalMs)
    }
    loop()

    return () => {
      stop = true
      // Unmount or an interval change: cancel this loop's in-flight request,
      // and give the next loop (same binding) a fresh, unaborted signal.
      bindingAbortRef.current?.abort()
      bindingAbortRef.current = new AbortController()
      if (timer) clearTimeout(timer)
    }
    // `agentId` is deliberately NOT a dependency. runOnce reads optionsRef,
    // which every render keeps current, so the loop does not need rebuilding
    // when the binding changes, and rebuilding it was harmful: a teardown cannot
    // un-claim a nextClaim the server has already granted, so rebinding from
    // 'builder-1' to 'builder-2' could let the old agent's claim land on a board
    // that is no longer watching it; nothing would heartbeat that card and it
    // sat claimed until the reaper took it back a full TTL later. One stable
    // loop for the component's life; the next tick simply reads the new binding.
    //
    // The rebind path is the [agentId] effect above instead: it bumps the
    // binding epoch (so isCurrent() discards anything the old binding returns)
    // and aborts the old binding's AbortController, so its claim/heartbeat
    // requests stop early rather than running to completion for nothing. The
    // abort is a resource and publication guard only; like the epoch it cannot
    // undo a claim the server already processed.
  }, [intervalMs])

  return result
}
