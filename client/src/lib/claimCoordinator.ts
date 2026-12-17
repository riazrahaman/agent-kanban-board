import type { Task } from '../types'
import { ACTIVE_STATUSES, normalizeStatus } from './status'

const DEFAULT_LEASE_MS = 600000

/**
 * Phase 2.2: client-side claim coordination.
 *
 * A browser (or agent-driven client) must keep its held tasks' leases alive
 * with periodic heartbeats, and pull the next eligible task when it has nothing
 * to do or its lease was reaped. This module holds the *pure* decision logic so
 * it can be unit-tested without a browser or timers; the React hook
 * `useClaimCoordinator` wires these decisions into `setTimeout` callbacks and
 * calls `heartbeatTask` / `nextClaim` from `api.ts`.
 *
 * Server contract (path B):
 * - lease deadline field: `claim_expires_at` (server-persisted ISO-8601).
 * - `renewLease` / `applyClaim({renew:true})` reset `claim_expires_at` to a
 *   fresh TTL on every heartbeat, so the client window self-baselines: fire a
 *   heartbeat when the remaining time drops to `renewAtFraction` of the lease
 *   window, and the server hands back a fresh window. No per-task renewal
 *   timestamp is needed on the client.
 * - `heartbeatTask` throws on any non-2xx; the hook matches `err.message` for a
 *   "not a lease holder" / "not claimed" hint and drops that lease so the
 *   auto-claim pass can pick up the orphaned task.
 */

export type CoordinatorConfig = {
     /** How often heartbeats fire, in ms. Default 5000. */
  heartbeatIntervalMs?: number
     /**
     * Renew a lease when its remaining time is less than this fraction of the
     * total lease window. Default 0.5 (renew at the halfway point).
     */
  renewAtFraction?: number
  /**
   * Total lease window requested on every heartbeat / new claim, in ms.
   * Fallback when a card has no per-task `claim_lease_ms`; should match the
   * server's `KANBAN_CLAIM_TTL_MS` (default 600000 = 10 min).
   */
  leaseMs?: number
  /**
   * Which projects this agent should participate in. Empty/undefined = all
   * projects.
   */
  projects?: string[]
}

/**
 * Lease time remaining, in ms. Returns `null` when the task has no usable lease
 * to reason about (unclaimed, or `claim_expires_at` unset/invalid). Returns a
 * negative number once the lease has lapsed.
 */
export function leaseRemainingMs(task: Task, nowMs: number): number | null {
  if (!task || !task.assigned_agent || !task.claim_expires_at) return null
  const expiry = Date.parse(task.claim_expires_at)
  if (Number.isNaN(expiry)) return null
  return expiry - nowMs
}

const ACTIVE_STATUS_SET: ReadonlySet<string> = new Set(ACTIVE_STATUSES)

/**
 * Whether `status` is a working stage a claim lives in. Mirrors the server's
 * `ACTIVE_STATUS_SET` (`server/state-machine.js`, via `lib/status.ts`, whose
 * list a server test pins), with legacy v2 names (`BUILDING`, `IN_TEST`)
 * normalised first.
 */
export function isActiveStatus(status: unknown): boolean {
  return ACTIVE_STATUS_SET.has(normalizeStatus(status))
}

/**
 * Whether this agent actively holds `task` right now: assigned to it, in an
 * active stage, AND the lease has not lapsed. A held-but-lapsed task is treated
 * as unheld so the coordinator immediately goes back to auto-claim.
 *
 * The status check matters because a privileged move (to DONE, or back to
 * READY) keeps `assigned_agent` and `claim_expires_at`, and the server's
 * `renewLease` has no status check: without it a finished card stayed "mine",
 * was heartbeated forever, and blocked this agent from ever claiming again.
 */
export function isMineHeld(task: Task, agentId: string, nowMs: number): boolean {
  if (task.assigned_agent !== agentId) return false
  if (!isActiveStatus(task.status)) return false
  const remaining = leaseRemainingMs(task, nowMs)
  if (remaining === null) return false
  return remaining > 0
}

/**
 * Whether the coordinator should heartbeat this task on this tick. True only
 * when the task is held by this agent AND its remaining lease time is ≤
 * `renewAtFraction` of the lease window. Because the server resets the window on
 * every renewal, measuring against a fixed `leaseMs` is correct and
 * self-baselining — no per-task timestamps are required.
 *
 * Stall detection lives on the server (KANBAN_PROGRESS_STALL_MS /
 * KANBAN_STAGE_STALL_MS): the reaper clears stalled ownership to READY, so the
 * client keeps heartbeating and relies on the server's `not_claimed` /
 * `not_lease_holder` rejection via `isLostLeaseError`.
 */
export function needsHeartbeat(
  task: Task,
  agentId: string,
  nowMs: number,
  config: CoordinatorConfig = {}
): boolean {
  if (!isMineHeld(task, agentId, nowMs)) return false

  const remaining = leaseRemainingMs(task, nowMs)
  // No usable window → nothing to renew against.
  if (remaining === null) return false

  const fraction = config.renewAtFraction ?? 0.5
  // v2.12.0: a card may carry its own lease window (`claim_lease_ms`), chosen at
  // claim time; prefer it over the configured global default so a long-window
  // claim is not under-heartbeated.
  const windowMs = task.claim_lease_ms ?? config.leaseMs ?? DEFAULT_LEASE_MS
  return remaining <= fraction * windowMs
}

/**
 * The subset of tasks this agent should heartbeat on this tick.
 */
export function selectTasksToHeartbeat(
  tasks: Task[],
  agentId: string,
  nowMs: number,
  config: CoordinatorConfig = {}
): Task[] {
  return tasks.filter((t) => needsHeartbeat(t, agentId, nowMs, config))
}

/**
 * The heartbeat requests to issue this tick: each is the task id plus **its own**
 * project.
 *
 * Task ids are unique only within a project, so a heartbeat that omits the scope
 * resolves against `default` and 404s for every task living anywhere else. The
 * scope must therefore come from the task, never from whichever project the
 * operator happens to be viewing — gating it on the UI filter meant that with the
 * board unscoped (the default view) no lease in a named project was ever renewed,
 * so every one of them silently lapsed and was reclaimed by the reaper.
 */
export function heartbeatTargets(
  tasks: Task[],
  agentId: string,
  nowMs: number,
  config: CoordinatorConfig = {}
): Array<{ id: string; project: string }> {
  return selectTasksToHeartbeat(tasks, agentId, nowMs, config).map((t) => ({
    id: t.id,
    project: t.project,
  }))
}

/**
 * Whether this agent is currently holding any task (i.e. NOT idle). Used to
 * decide whether to go ask for the next claim.
 */
export function hasActiveClaim(tasks: Task[], agentId: string, nowMs: number): boolean {
  return tasks.some((t) => isMineHeld(t, agentId, nowMs))
}

/**
 * Auto-claim decision: the agent should pull the next eligible task when it is
 * not currently holding anything actively.
 */
export function shouldAutoClaim(tasks: Task[], agentId: string, nowMs: number): boolean {
  return !hasActiveClaim(tasks, agentId, nowMs)
}

/**
 * A heartbeat rejection meaning "this lease is no longer yours". `renewLease`
 * reports these as `not_lease_holder` / `not_claimed` (a stall reclaim clears
 * ownership so the next heartbeat gets `not_claimed`), and `api.ts` formats
 * them into the thrown message as `heartbeat failed (409) (not_lease_holder)`.
 * Both the underscored wire form and a spaced prose form (plus
 * `progress_stalled` defensively) are matched, so a reworded server message
 * does not silently turn the recovery path back into dead code.
 */
export const LOST_LEASE_PATTERN =
  /not[ _]?(a[ _])?lease[ _]?holder|not[ _]?claimed|no[ _]?active[ _]?lease|progress[ _]?stalled/i

export function isLostLeaseError(message: string): boolean {
  return LOST_LEASE_PATTERN.test(message)
}

/**
 * Estimates the server's lease TTL by observation, since `KANBAN_CLAIM_TTL_MS`
 * is configurable and is not published to the client. Right after a claim or a
 * renewal a held task's remaining lease IS the full window, and remaining can
 * never exceed it, so the largest value ever seen converges on the true TTL.
 *
 * Assuming the 300000 default instead meant a server on a 60s TTL had
 * `remaining <= 0.5 * 300000` true on every tick, so every held task
 * heartbeated every 5s — and each heartbeat is a full persisted store mutation.
 *
 * `previous` is the running estimate; pass undefined on the first call.
 */
export function observedLeaseWindowMs(
  tasks: Task[],
  agentId: string,
  nowMs: number,
  previous?: number
): number | undefined {
  let maxRemaining = previous ?? 0
  for (const task of tasks) {
    if (task.assigned_agent !== agentId) continue
    // A DONE/READY card can still carry an old owner + lease; it is not a claim.
    if (!isActiveStatus(task.status)) continue
    // Deep-review: a card with its own claim_lease_ms follows ITS OWN window
    // — never fold it into the shared estimate, or a 2h custom lease poisons
    // the observed window and the other (default-TTL) leases never renew.
    if (task.claim_lease_ms) continue
    const remaining = leaseRemainingMs(task, nowMs)
    if (remaining !== null && remaining > maxRemaining) maxRemaining = remaining
  }
  return maxRemaining > 0 ? maxRemaining : previous
}

/** A live lease tracked independently of the project-scoped stream snapshot. */
export type HeldLease = {
  project: string
  id: string
  expiresAtMs: number
  version: number
  task: Task
}

function heldLeaseFromTask(task: Task, agentId: string, nowMs: number, fallbackMs?: number): HeldLease | null {
  if (task.assigned_agent !== agentId) return null
  // A response or snapshot in a non-active stage is not a claim to keep alive.
  if (!isActiveStatus(task.status)) return null
  const remaining = leaseRemainingMs(task, nowMs)
  const hasLiveExpiry = remaining !== null && remaining > 0
  const duration = hasLiveExpiry ? remaining : fallbackMs
  if (duration === undefined) return null
  const expiresAtMs = nowMs + duration
  return {
    project: task.project,
    id: task.id,
    expiresAtMs,
    version: typeof task.version === 'number' ? task.version : 0,
    // Heartbeat scheduling reads the deadline on the task copy too.
    task: hasLiveExpiry ? task : { ...task, claim_expires_at: new Date(expiresAtMs).toISOString() },
  }
}

/** Composite key for tracking held leases across project-scoped task lists. */
export function leaseKey(project: string, id: string): string {
  return `${project}\0${id}`
}

/**
 * Records or refreshes a held lease from a `nextClaim` or `heartbeatTask`
 * response. A successful response establishes a lease even if its deadline is
 * missing; one whose card is not this agent's active claim drops it. Stream snapshots use their actual deadlines during reconciliation.
 */
export function recordHeldLease(
  held: ReadonlyMap<string, HeldLease>,
  task: Task | null | undefined,
  agentId: string,
  nowMs: number,
  observedLeaseMs?: number,
): Map<string, HeldLease> {
  const next = new Map(held)
  if (!task) return next
  const fallbackMs = task.claim_lease_ms ?? observedLeaseMs ?? DEFAULT_LEASE_MS
  const entry = heldLeaseFromTask(task, agentId, nowMs, fallbackMs)
  if (entry) next.set(leaseKey(entry.project, entry.id), entry)
  // A response that is no longer a claim (a heartbeat answered with the card
  // already moved to DONE/READY) releases the entry. Leaving the old copy in
  // place kept heartbeating it and blocked claiming until it expired, and
  // with the stream down nothing else would ever correct it.
  else next.delete(leaseKey(task.project, task.id))
  return next
}

/** Drops a held lease by composite `(project, id)` key. */
export function dropHeldLease(
  held: ReadonlyMap<string, HeldLease>,
  project: string,
  id: string,
): Map<string, HeldLease> {
  const next = new Map(held)
  next.delete(leaseKey(project, id))
  return next
}

/**
 * Reconciles the coordinator's held leases against the current `tasks` view:
 * - entries belonging to a different agent, in a non-active stage (DONE keeps
 *   the owner + lease for attribution; READY never has one since v3.24.0, but
 *   older data may), or whose lease has lapsed are
 *   dropped;
 * - if `tasks` shows a newer revision (`version > entry.version`), the stream is
 *   authoritative (updated if still held, dropped if stolen/reclaimed/unheld);
 * - if `tasks` shows the same revision (renewals do not bump `version` on the
 *   server), the entry is dropped only if ownership or the active stage changed,
 *   and otherwise keeps
 *   whichever copy has the later `claim_expires_at`;
 * - if a card is absent from `tasks` (project switch or stream outage/lag), the
 *   unexpired entry is KEPT so heartbeats continue and auto-claim stays blocked;
 * - any actively held task visible in `tasks` is also absorbed so pre-existing
 *   held cards survive a subsequent project switch before their first heartbeat.
 */
export function reconcileHeldLeases(
  held: ReadonlyMap<string, HeldLease>,
  tasks: Task[],
  agentId: string,
  nowMs: number,
): Map<string, HeldLease> {
  const byKey = new Map<string, Task>()
  for (const t of tasks) {
    byKey.set(leaseKey(t.project, t.id), t)
  }

  const next = new Map<string, HeldLease>()
  for (const [key, entry] of held) {
    if (entry.task.assigned_agent !== agentId) continue
    if (!isActiveStatus(entry.task.status)) continue
    if (nowMs >= entry.expiresAtMs) continue

    const seen = byKey.get(key)
    if (!seen) {
      next.set(key, entry)
      continue
    }

    const seenVer = typeof seen.version === 'number' ? seen.version : 0
    if (seenVer < entry.version) {
      next.set(key, entry)
    } else if (seenVer > entry.version) {
      if (isMineHeld(seen, agentId, nowMs)) {
        const updated = heldLeaseFromTask(seen, agentId, nowMs)
        if (updated) next.set(key, updated)
      }
    } else if (seen.assigned_agent === agentId && isActiveStatus(seen.status)) {
      const seenRemaining = leaseRemainingMs(seen, nowMs)
      const seenExpiresAtMs = seenRemaining !== null ? nowMs + seenRemaining : NaN
      if (!Number.isNaN(seenExpiresAtMs) && seenExpiresAtMs > entry.expiresAtMs) {
        const updated = heldLeaseFromTask(seen, agentId, nowMs)
        if (updated) next.set(key, updated)
      } else {
        next.set(key, entry)
      }
    }
  }

  for (const t of tasks) {
    const key = leaseKey(t.project, t.id)
    if (!next.has(key) && isMineHeld(t, agentId, nowMs)) {
      const entry = heldLeaseFromTask(t, agentId, nowMs)
      if (entry) next.set(key, entry)
    }
  }

  return next
}

/**
 * Use the held copies when the scoped snapshot is missing a card or carries an
 * older lease deadline.
 */
export function effectiveTasks(tasks: Task[], held: ReadonlyMap<string, HeldLease>): Task[] {
  if (held.size === 0) return tasks
  const rest = tasks.filter((task) => !held.has(leaseKey(task.project, task.id)))
  return [...rest, ...Array.from(held.values(), (entry) => entry.task)]
}

/** Auto-claim requires a ready snapshot and an idle agent with a usable stream. */
export function shouldAutoClaimNow(
  tasks: Task[],
  agentId: string,
  nowMs: number,
  opts: { held?: ReadonlyMap<string, HeldLease>; streamUp?: boolean; ready?: boolean } = {},
): boolean {
  if (opts.ready !== true || opts.streamUp === false) return false
  if (opts.held && reconcileHeldLeases(opts.held, tasks, agentId, nowMs).size > 0) return false
  return shouldAutoClaim(tasks, agentId, nowMs)
}

/** Longest exponential claim backoff, in ms. */
export const CLAIM_BACKOFF_CAP_MS = 60000
/** Ceiling on an honoured server `Retry-After`, so a bad value cannot park the agent. */
export const MAX_RETRY_AFTER_MS = 600000

/**
 * Claim failures that will keep failing if retried every tick: the agent is at
 * its claim cap (`409 claim_limit`, until one of its cards leaves an active
 * stage) or the board is rate-limiting it (`429`).
 */
export function isClaimBackoffError(status: unknown, reason: unknown): boolean {
  return status === 429 || (status === 409 && reason === 'claim_limit')
}

/**
 * How many coordinator ticks to skip after the `failures`-th consecutive
 * backoff failure. Counted in ticks rather than wall-clock time so the delay
 * follows the loop's own cadence (and tests need no clock): the first failure
 * retries on the next tick as before, then 2, 4, 8... intervals, capped at
 * ~`CLAIM_BACKOFF_CAP_MS`. A server `Retry-After` is honoured when longer.
 */
export function claimBackoffTicks(failures: number, intervalMs: number, retryAfterMs?: number): number {
  const interval = Math.max(1, intervalMs)
  const capTicks = Math.max(0, Math.ceil(CLAIM_BACKOFF_CAP_MS / interval) - 1)
  const exponent = Math.min(Math.max(0, failures - 1), 30)
  const backoff = Math.min(capTicks, 2 ** exponent - 1)
  const honoured = typeof retryAfterMs === 'number' && retryAfterMs > 0
    ? Math.ceil(Math.min(retryAfterMs, MAX_RETRY_AFTER_MS) / interval) - 1
    : 0
  return Math.max(backoff, honoured)
}

/**
 * Leases the server told us we lost (`not_lease_holder` / `not_claimed` /
 * `progress_stalled` / 404), keyed by `leaseKey` with the card version we held.
 *
 * Dropping the held entry alone was not enough: the stream's copy of the card
 * still read as ours (same version, live-looking `claim_expires_at`), so the
 * next tick re-absorbed it and heartbeated it again, a failing heartbeat on
 * every tick. A tombstoned copy is ignored until the stream shows a newer
 * version or the card stops being this agent's active claim.
 */
export type DroppedLeases = ReadonlyMap<string, number>

/** Remembers a lost lease at the version of the copy we were holding. */
export function recordDroppedLease(
  dropped: DroppedLeases,
  project: string,
  id: string,
  version: number | undefined,
): Map<string, number> {
  const next = new Map(dropped)
  const key = leaseKey(project, id)
  const v = typeof version === 'number' ? version : 0
  next.set(key, Math.max(v, next.get(key) ?? v))
  return next
}

/**
 * Forgets tombstones the stream has moved past: a newer version, or a copy
 * that is no longer assigned to this agent in an active stage. A card absent
 * from `tasks` (another project in view) keeps its tombstone.
 */
export function pruneDroppedLeases(dropped: DroppedLeases, tasks: Task[], agentId: string): Map<string, number> {
  const next = new Map(dropped)
  if (next.size === 0) return next
  for (const t of tasks) {
    const key = leaseKey(t.project, t.id)
    const at = next.get(key)
    if (at === undefined) continue
    const version = typeof t.version === 'number' ? t.version : 0
    if (version > at || t.assigned_agent !== agentId || !isActiveStatus(t.status)) next.delete(key)
  }
  return next
}

/** The stream snapshot without the stale copies of leases we know we lost. */
export function withoutDroppedLeases(tasks: Task[], dropped: DroppedLeases): Task[] {
  if (dropped.size === 0) return tasks
  return tasks.filter((t) => {
    const at = dropped.get(leaseKey(t.project, t.id))
    if (at === undefined) return true
    return (typeof t.version === 'number' ? t.version : 0) > at
  })
}
