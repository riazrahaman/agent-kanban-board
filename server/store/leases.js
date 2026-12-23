/**
 * C1 (v3.12.5) — leases: the injectable clock, every KANBAN_* lease/stall
 * window, the claim-cap helpers, the reclaim path and the background reaper.
 *
 * The reaper and its reclaim body moved together because they are one unit of
 * behaviour (the timer calls reapExpiredClaims, which calls the UNLOCKED
 * reclaimTaskInner). The claim path itself stays in store.js: it shares the
 * legal-transition walk with PATCH, and moving it would have meant re-exporting
 * half of that logic back. Extracted verbatim apart from imports; the state it
 * mutates lives in ./core.js and the events it emits go through ./listeners.js.
 */
import {
  tasks,
  getTask,
  getStorage,
  projectBucket,
  updateInMemoryTask,
  compositeKey,
  withMutationLock,
  persistApplied,
  nextVersionFor,
} from './core.js';
import { notify, emitTaskSignal } from './listeners.js';
import { ACTIVE_STATUS_SET, STATUSES } from '../state-machine.js';
import { isScheduledWakeDue, unresolvedDependencies } from '../scheduledWake.js';
import { createLogger } from '../logger.js';
import { randomUUID } from 'node:crypto';
import { recordClosedRun, finalizeCandidateRuns } from '../runLedger.js';

const log = createLogger('reaper');

// ============================================================================
// Injectable clock (§2.4) — all lease math goes through nowFn() so tests can
// force expiry deterministically. Pass undefined to restore the wall clock.
// ============================================================================
export let nowFn = () => Date.now();

export function setNowFn(fn) {
  nowFn = typeof fn === 'function' ? fn : () => Date.now();
}

// ============================================================================
// Lease / reaper / auto-promote config (§2.4 / §2.5) — read at call time so a
// test suite can override per-suite via env. (Minor deviation from the plan's
// "cache at load": call-time reads are correct for env-toggle tests.)
// ============================================================================
function getClaimTtlMs() {
  const raw = process.env.KANBAN_CLAIM_TTL_MS;
  // Default raised 300000 -> 600000 (v2.3.11): headless builders only POST /logs
  // (which extends the lease since v2.3.4) and the browser heartbeats every 5s,
  // but measured log gaps on the production board showed median 46s / p95 315s,
  // so a 5-minute TTL reaped live work 6% of the time; 10 minutes cuts that to
  // ~2.6% without meaningfully delaying recovery of genuinely dead agents.
  if (raw === undefined || raw === '') return 600000;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : 600000;
}

export function getMinLeaseMs() {
  const raw = process.env.KANBAN_MIN_LEASE_MS;
  if (raw === undefined || raw === '') return 60000;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : 60000;
}

export function getMaxLeaseMs() {
  const raw = process.env.KANBAN_MAX_LEASE_MS;
  if (raw === undefined || raw === '') return 7200000;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : 7200000;
}

export function getProgressStallMs() {
  const raw = process.env.KANBAN_PROGRESS_STALL_MS;
  if (raw === undefined || raw === '') return 1800000;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : 1800000;
}

/**
 * Reclaim circuit-breaker threshold (KANBAN_MAX_RECLAIMS, default 3).
 * Once `consecutive_reclaims` reaches this limit, the reaper parks the card in
 * BLOCKED instead of returning it to READY. `0` disables the circuit breaker.
 * Invalid, negative, or non-integer values fall back to the default (3).
 */
export function getMaxReclaims() {
  const raw = process.env.KANBAN_MAX_RECLAIMS;
  if (raw === undefined || raw === null) return 3;
  const trimmed = String(raw).trim();
  if (trimmed === '') return 3;
  const n = Number(trimmed);
  return Number.isInteger(n) && n >= 0 ? n : 3;
}

/**
 * Stage-decision stall window (docs/BOARD-LEASE-STALL-DEFECT.md, option 6.1).
 * IN_REVIEW and VALIDATION mean "work is committed, a decision is pending" —
 * the same category as READY_TO_SHIP, which the sweep already exempts. The
 * activity clock (KANBAN_PROGRESS_STALL_MS, default 30 min) is shorter than
 * the maximum lease, so a reviewer or tester going quiet mid-stage tripped a
 * reclaim while the holder's lease was still live. Those two statuses get
 * their own, much longer window instead; IN_PROGRESS/PLANNING keep the short
 * one so alive-but-wedged detection is preserved where silence is anomalous.
 * `0` disables the stall reclaim for the decision stages entirely.
 */
export function getStageStallMs() {
  const raw = process.env.KANBAN_STAGE_STALL_MS;
  if (raw === undefined || raw === '') return 86400000;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : 86400000;
}

function stallWindowForStatus(status, stallMs, stageStallMs) {
  return status === STATUSES.IN_REVIEW || status === STATUSES.VALIDATION
    ? stageStallMs
    : stallMs;
}

/**
 * The progress-stall window that applies to THIS card right now, or `null` when
 * the reaper's stall check does not cover it. This is the single predicate the
 * sweep in reapExpiredClaims uses, exported so the API (`stall_window_ms` /
 * `stall_deadline_at`) and the stall_warning sweep can never disagree with the
 * reclaim itself. Covered means: an active status other than READY_TO_SHIP,
 * owned AND leased (an ownerless card takes the orphan-grace path instead), and
 * a positive window for its status (IN_PROGRESS/PLANNING use
 * KANBAN_PROGRESS_STALL_MS; IN_REVIEW/VALIDATION use KANBAN_STAGE_STALL_MS;
 * `0` disables either).
 */
export function stallWindowMsFor(task, { stallMs = getProgressStallMs(), stageStallMs = getStageStallMs() } = {}) {
  if (!task || !ACTIVE_STATUS_SET.has(task.status)) return null;
  if (task.status === STATUSES.READY_TO_SHIP) return null;
  if (task.assigned_agent === null || task.claim_expires_at === null || task.claim_expires_at === undefined) return null;
  const windowMs = stallWindowForStatus(task.status, stallMs, stageStallMs);
  return windowMs > 0 ? windowMs : null;
}

/**
 * v3.29.0 holder-declared bounded wait: the ceiling on `wait.for_ms` in
 * POST /tasks/:id/logs (KANBAN_MAX_WAIT_MS, default 2 h). A longer request is
 * clamped, not refused. `0` disables declared waits (any `wait` is refused).
 */
export function getMaxWaitMs() {
  const raw = process.env.KANBAN_MAX_WAIT_MS;
  if (raw === undefined || raw === '') return 7200000;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : 7200000;
}

/** Wait reasons are short labels, not prose. */
export const MAX_WAIT_REASON_LEN = 200;

/**
 * Epoch ms of the card's ACTIVE declared wait, or `null`. A wait is active only
 * while nothing has happened to the card since it was declared: the stored
 * `waiting_since` must still equal `last_progress_at` (any later write - a
 * plain log, a PATCH, a claim, an assignment - moves that stamp) and
 * `waiting_by` must still be the holder (release, reclaim and owner changes
 * null or replace `assigned_agent`). The write paths also clear the fields
 * physically (clearWait); this check makes a stale copy harmless anyway.
 * Expiry is not checked here: a past `waiting_until` simply loses the max().
 */
export function activeWaitUntilMs(task) {
  if (!task || !task.waiting_until || !task.waiting_since || !task.assigned_agent) return null;
  if (task.waiting_since !== task.last_progress_at) return null;
  if (task.waiting_by !== task.assigned_agent) return null;
  const ms = Date.parse(task.waiting_until);
  return Number.isNaN(ms) ? null : ms;
}

/** Remove a declared wait from a candidate card (any non-wait holder write). */
export function clearWait(candidate) {
  if (!candidate || typeof candidate !== 'object') return candidate;
  for (const k of WAIT_FIELDS) {
    if (k in candidate) candidate[k] = null;
  }
  return candidate;
}

/** The persisted wait fields (waiting_by / waiting_since / waiting_chain_since are bookkeeping). */
export const WAIT_FIELDS = Object.freeze(['waiting_until', 'waiting_reason', 'waiting_by', 'waiting_since', 'waiting_chain_since']);

/**
 * Epoch ms at which the stall sweep reclaims this card (`last_progress_at` +
 * its window), or `null` when it is not covered or has no progress stamp.
 * Heartbeats never move it: they renew `claim_expires_at` only, never
 * `last_progress_at`. v3.29.0: an active holder-declared wait
 * (activeWaitUntilMs) pushes it out to `waiting_until` when that is later, so
 * the API's `stall_deadline_at`, the stall_warning sweep and the reaper keep
 * sharing this one predicate. The lease is NOT affected by a wait.
 */
export function stallDeadlineMsFor(task, windows) {
  const windowMs = stallWindowMsFor(task, windows);
  if (windowMs === null || !task.last_progress_at) return null;
  const lastProgMs = Date.parse(task.last_progress_at);
  if (Number.isNaN(lastProgMs)) return null;
  const normalMs = lastProgMs + windowMs;
  const waitMs = activeWaitUntilMs(task);
  return waitMs !== null && waitMs > normalMs ? waitMs : normalMs;
}

/**
 * API decoration: a shallow copy of `task` carrying the derived, never-persisted
 * `stall_deadline_at` (ISO-8601) and `stall_window_ms`. Both are ALWAYS present
 * and are `null` together whenever the stall check does not cover the card, so
 * the client contract is stable.
 */
export function withStallFields(task) {
  if (!task || typeof task !== 'object') return task;
  const deadlineMs = stallDeadlineMsFor(task);
  const waitMs = activeWaitUntilMs(task);
  const out = {
    ...task,
    stall_deadline_at: deadlineMs === null ? null : isoFromMs(deadlineMs),
    stall_window_ms: deadlineMs === null ? null : stallWindowMsFor(task),
    // v3.29.0: the declared wait, as the API sees it. Always present; null
    // unless the wait is still active (a stale stored copy reads as null).
    waiting_until: waitMs === null ? null : isoFromMs(waitMs),
    waiting_reason: waitMs === null ? null : (task.waiting_reason ?? null),
    // v3.29.0: the EFFECTIVE lease window behind claim_expires_at (the pinned
    // claim_lease_ms, else the live KANBAN_CLAIM_TTL_MS default), so a client
    // can place the lease_warning point (80%) without knowing server config.
    lease_window_ms: task.assigned_agent && task.claim_expires_at ? leaseWindowFor(task) : null,
    // v3.29.1: the current claim's identifier (see newClaimId). Always present;
    // null when nobody holds the card (or for a legacy card held before 3.29.1).
    claim_id: task.assigned_agent ? (task.claim_id ?? null) : null,
  };
  delete out.waiting_by;
  delete out.waiting_since;
  delete out.waiting_chain_since;
  return out;
}

export function withStallFieldsAll(list) {
  return Array.isArray(list) ? list.map(withStallFields) : list;
}

// ---------------------------------------------------------------------------
// stall_warning: one early-warning event per card per stall window, emitted by
// the reaper sweep when a covered card reaches STALL_WARNING_FRACTION of its
// window without progress. It is a SIGNAL, not a mutation: the card is not
// written, its version and last_progress_at do not move, and it travels the
// reclaim's channel (diff listeners -> SSE `task.stall_warning`, the Telegram
// notifier, webhooks, the audit bus) via emitTaskSignal.
//
// Dedupe is in-memory, keyed by card and by the last_progress_at value the
// warning was issued for: later sweeps in the same window stay silent, and any
// progress (a new last_progress_at) re-arms it for the next window. A restart
// forgets it, so a card already past 80% may warn once more after a reboot.
// ---------------------------------------------------------------------------
export const STALL_WARNING_FRACTION = 0.8;
const stallWarned = new Map(); // compositeKey -> `${last_progress_at}|${active waiting_until}` warned for

/** Test hook: forget which cards have been warned. */
export function resetStallWarnings() {
  stallWarned.clear();
}

/** Epoch ms at which the card's stall_warning becomes due, or null. */
export function stallWarningAtMsFor(task, windows) {
  const deadlineMs = stallDeadlineMsFor(task, windows);
  if (deadlineMs === null) return null;
  const windowMs = stallWindowMsFor(task, windows);
  return deadlineMs - windowMs + windowMs * STALL_WARNING_FRACTION;
}

function sweepStallWarnings(nowMs, windows) {
  const covered = new Set();
  const warned = [];
  for (const t of tasks) {
    const warnAtMs = stallWarningAtMsFor(t, windows);
    if (warnAtMs === null) continue;
    const key = compositeKey(t.project, t.id);
    covered.add(key);
    // v3.29.0: keyed by progress AND the active wait, so declaring (or
    // extending) a wait re-arms the warning for the new deadline.
    const armKey = `${t.last_progress_at}|${activeWaitUntilMs(t) ?? ''}`;
    if (stallWarned.get(key) === armKey) continue;
    // Past the deadline the reclaim itself is the signal (it ran just before).
    if (nowMs < warnAtMs || nowMs >= stallDeadlineMsFor(t, windows)) continue;
    stallWarned.set(key, armKey);
    emitTaskSignal({ kind: 'stall_warning', task: t, actor: 'system', reason: 'stall_warning', ts: nowMs });
    warned.push(key);
  }
  // A card that left coverage (reclaimed, moved to a non-covered status,
  // deleted) drops its entry so the map cannot grow without bound.
  for (const key of stallWarned.keys()) {
    if (!covered.has(key)) stallWarned.delete(key);
  }
  return warned;
}

// ---------------------------------------------------------------------------
// lease_warning: the lease-expiry twin of stall_warning. When a held card
// reaches LEASE_WARNING_FRACTION of its lease window (claim_lease_ms, else the
// KANBAN_CLAIM_TTL_MS default) without the lease being renewed, the sweep emits
// ONE `lease_warning` through the same channel (SSE `task.lease_warning`, the
// Telegram notifier, webhooks, audit). Like stall_warning it is a SIGNAL: no
// card write, no version/updated/last_progress_at change.
//
// Covered means exactly what the reaper's lease_expired branch covers: an
// active status other than READY_TO_SHIP, owned and leased. Dedupe is in
// memory, keyed by card and by the claim_expires_at value warned for, so any
// renewal (heartbeat, holder write, re-claim) re-arms it for the next window
// and progress that does not renew the lease (a log by another agent id) does
// not. A restart forgets it, so a card past 80% may warn once more.
// ---------------------------------------------------------------------------
export const LEASE_WARNING_FRACTION = 0.8;
const leaseWarned = new Map(); // compositeKey -> claim_expires_at warned for

/** Test hook: forget which cards have had a lease warning. */
export function resetLeaseWarnings() {
  leaseWarned.clear();
}

/** Epoch ms at which the card's lease expires, when the lease sweep covers it. */
export function leaseExpiryMsFor(task) {
  if (!task || !ACTIVE_STATUS_SET.has(task.status)) return null;
  if (task.status === STATUSES.READY_TO_SHIP) return null;
  if (task.assigned_agent === null || task.assigned_agent === undefined) return null;
  if (task.claim_expires_at === null || task.claim_expires_at === undefined) return null;
  const expiresMs = Date.parse(task.claim_expires_at);
  return Number.isNaN(expiresMs) ? null : expiresMs;
}

/** Epoch ms at which the card's lease_warning becomes due, or null. */
export function leaseWarningAtMsFor(task) {
  const expiresMs = leaseExpiryMsFor(task);
  if (expiresMs === null) return null;
  const windowMs = leaseWindowFor(task);
  if (!(windowMs > 0)) return null;
  return expiresMs - windowMs * (1 - LEASE_WARNING_FRACTION);
}

function sweepLeaseWarnings(nowMs) {
  const covered = new Set();
  const warned = [];
  for (const t of tasks) {
    const warnAtMs = leaseWarningAtMsFor(t);
    if (warnAtMs === null) continue;
    const key = compositeKey(t.project, t.id);
    covered.add(key);
    if (leaseWarned.get(key) === t.claim_expires_at) continue;
    // At or past expiry the reclaim itself is the signal (it ran just before).
    if (nowMs < warnAtMs || nowMs >= leaseExpiryMsFor(t)) continue;
    leaseWarned.set(key, t.claim_expires_at);
    emitTaskSignal({ kind: 'lease_warning', task: t, actor: 'system', reason: 'lease_warning', ts: nowMs });
    warned.push(key);
  }
  for (const key of leaseWarned.keys()) {
    if (!covered.has(key)) leaseWarned.delete(key);
  }
  return warned;
}

// v3.29.1: a server-issued claim identifier. Set FRESH on every grant of a
// card to an agent (claim, re-claim, operator /assign, custody handed to a
// different worker), kept across renewals and the holder's own transitions,
// and cleared (null) wherever ownership is released (release, demotion to
// READY, reclaim, unblock-to-READY, trash restore). Clients such as
// agent-watch use it to tell one claim from the next even when the agent and
// reclaim_count are unchanged (a same-agent /assign, a release + re-claim).
export function newClaimId() {
  return randomUUID();
}

export function leaseWindowFor(task) {
  return task.claim_lease_ms ?? getClaimTtlMs();
}

// v3.29.1: true when the card carries a lease that has already expired at
// `nowMs` (claim_expires_at <= now), whether or not the reaper has swept it
// yet. Holder writes (PATCH, heartbeat, log) use it under the mutation lock so
// a lapsed lease is never renewed back to life. A card with no lease is not
// "lapsed" (there is nothing to resurrect).
export function leaseLapsedAt(task, nowMs) {
  if (!task || task.claim_expires_at === null || task.claim_expires_at === undefined) return false;
  const expiresMs = Date.parse(task.claim_expires_at);
  return !Number.isFinite(expiresMs) || expiresMs <= nowMs;
}

export function resolveLeaseMs(requested) {
  if (requested === undefined || requested === null || requested === '') {
    // No explicit request (including an empty `?lease_ms=`): the lease keeps
    // the global default, and we do NOT pin it — the caller stores `null` so a
    // later config change still applies.
    return { ok: true, ms: getClaimTtlMs(), explicit: false };
  }
  // v2.12.1 (I-8): accept only an actual number or a numeric string. Before
  // this guard, `Number(requested)` coerced `true` -> 1 and `[5]` -> 5, so a
  // malformed request silently got clamped up to the SHORTEST possible lease
  // (KANBAN_MIN_LEASE_MS) instead of being rejected — the exact failure mode
  // this feature exists to prevent.
  const isNumericType = typeof requested === 'number';
  const isNumericString = typeof requested === 'string' && /^\d+(\.\d+)?$/.test(requested.trim());
  if (!isNumericType && !isNumericString) {
    return { ok: false, status: 400, error: 'lease_ms must be a positive number of milliseconds' };
  }
  const n = Number(requested);
  if (!Number.isFinite(n) || n <= 0) {
    return { ok: false, status: 400, error: 'lease_ms must be a positive number of milliseconds' };
  }
  const min = getMinLeaseMs();
  const max = getMaxLeaseMs();
  return { ok: true, ms: Math.min(Math.max(n, min), max), explicit: true };
}

// E-2: cap how many active leases one agent may hold at once. 0/unset =
// unlimited (unchanged default behavior). Privileged roles are exempt (they
// administer the board, e.g. an orchestrator batch-assigning via /assign).
export function getMaxClaimsPerAgent() {
  const raw = process.env.KANBAN_MAX_CLAIMS_PER_AGENT;
  if (raw === undefined || raw === '') return 0;
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : 0;
}

export function countActiveClaims(agentId) {
  let count = 0;
  for (const t of tasks) {
    if (t.assigned_agent !== agentId) continue;
    if (ACTIVE_STATUS_SET.has(t.status)) {
      count += 1;
    }
  }
  return count;
}

/**
 * §2.4b Fix 3 (v2.12.0). When a task holder writes to any one card, renew the
 * leases on every OTHER card they also hold, in the same lock — otherwise an
 * orchestrator busy on one card silently loses its siblings to the reaper even
 * though it was demonstrably active. Default ON; set KANBAN_HOLDER_WRITE_RENEWS_ALL=0
 * (or false) to disable.
 */
export function holderWriteRenewsAll() {
  const raw = process.env.KANBAN_HOLDER_WRITE_RENEWS_ALL;
  if (raw === undefined || raw === '') return true;
  return raw !== '0' && raw.toLowerCase() !== 'false';
}

function getReapIntervalMs() {
  const raw = process.env.KANBAN_REAP_INTERVAL_MS;
  if (raw === undefined || raw === '') return 30000;
  const n = Number(raw);
  // A non-positive value is a deliberate "disabled", not a bad value to
  // replace with the default: startReaper() and isReaperEnabled() both treat it
  // that way (D9, v3.12.6).
  return Number.isFinite(n) ? n : 30000;
}

/**
 * §2.4 orphan grace — how long an ownerless ACTIVE task may sit untouched before
 * the reaper treats it as structurally stuck.
 *
 * An active task with no owner/lease is normally created by a status-only PATCH
 * (the documented orchestrator flow: `PATCH {status:'IN_PROGRESS', role:'admin'}`).
 * That is a *legitimate* intermediate state — per-stage ownership deliberately
 * keeps `assigned_agent` as the lease holder rather than reassigning it — so
 * reaping it on the very next sweep destroys a card that was just written to.
 * The grace window is anchored on `updated`, so any later write (a log, a
 * transition) resets it. Defaults to a FIXED 5-minute window, deliberately
 * DECOUPLED from the claim TTL (v2.3.11): deriving it from `getClaimTtlMs()`
 * meant raising the TTL (300s -> 600s) silently doubled how long an ownerless
 * active card could sit unowned before being normalized. The two knobs answer
 * different questions — "how long may a lease run idle" vs "how long may a
 * nobody-owned card sit untouched" — so they no longer share a default.
 * `0` disables the grace (reap orphans immediately).
 */
function getOrphanGraceMs() {
  const raw = process.env.KANBAN_ORPHAN_GRACE_MS;
  if (raw === undefined || raw === '') return 300000;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : 300000;
}

export function isReaperEnabled() {
  const raw = process.env.KANBAN_REAP_ENABLED;
  if (raw !== undefined && raw !== '' && (raw === 'false' || raw === '0')) return false;
  // D9 (v3.12.6): `KANBAN_REAP_INTERVAL_MS <= 0` is documented as "no sweep"
  // (the deploy-drift monitor uses the same convention). The old interval
  // reader silently substituted 30000 for a non-positive value, so a
  // deliberately disabled reaper looked healthy in /api/health while the boot
  // path still started the timer. Treat it as disabled so both the health probe
  // and startServer agree, and no timer is scheduled.
  const interval = process.env.KANBAN_REAP_INTERVAL_MS;
  if (interval !== undefined && interval !== '') {
    const n = Number(interval);
    if (Number.isFinite(n) && n <= 0) return false;
  }
  return true;
}

export function isAutoPromoteEnabled() {
  const raw = process.env.KANBAN_AUTO_PROMOTE;
  if (raw === undefined || raw === '') return true;
  return raw !== 'false' && raw !== '0';
}

export function isoFromMs(ms) {
  return new Date(ms).toISOString();
}

       // ---------------------------------------------------------------------------
       // §2.4 stale-task reaper
       // ---------------------------------------------------------------------------

       /**
       * reclaimTask inner — a DOCUMENTED SYSTEM OVERRIDE (like the §2.5 unlock). It
       * forces an active claim (PLANNING / IN_PROGRESS / IN_REVIEW / VALIDATION) back
       * to READY, which is NOT a legal agent transition per canTransition (only
       * PLANNING has a → READY edge). The reaper is ownerless and exempt from the agent state
       * machine; this is the single sanctioned place that exemption exists. Clears
       * owner + lease, bumps reclaim_count, and logs the reclaim. Persist-first →
       * in-memory → notify (KB-05 fail-closed): a storage failure leaves the active
       * claim untouched.
       *
       * UNLOCKED: the caller must already hold the mutation lock. This is required
       * because reapExpiredClaims (a single locked sweep) calls it per-task; a
       * promise-queue lock cannot safely re-enter itself, so the reclaim body is
       * kept out of withMutationLock and the public reclaimTask wrapper supplies the
       * one lock.
       */
  async function reclaimTaskInner(task, { reason = 'lease_expired', nowMs } = {}) {
    const activeStatus = ACTIVE_STATUS_SET.has(task.status);
    if (!task.assigned_agent && !activeStatus) {
      // Not currently held and not active — nothing to reclaim. Idempotent.
      return { task, status: 200, reclaimed: false };
    }
    const fromAgent = task.assigned_agent;
    const candidate = structuredClone(task);
    candidate.assigned_agent = null;
    candidate.claim_id = null; // v3.29.1
    candidate.claim_expires_at = null;
    candidate.claim_lease_ms = null;
    clearWait(candidate);
    candidate.reclaim_count = (Number.isInteger(task.reclaim_count) ? task.reclaim_count : 0) + 1;
    const nextConsecutive = (Number.isInteger(task.consecutive_reclaims) && task.consecutive_reclaims >= 0
      ? task.consecutive_reclaims
      : 0) + 1;
    candidate.consecutive_reclaims = nextConsecutive;

    // Circuit breaker: per-card max_retries overrides global KANBAN_MAX_RECLAIMS.
    // A limit of 0 disables the breaker. At limit, park in BLOCKED instead of READY.
    const hasCardLimit = Number.isInteger(task.max_retries) && task.max_retries >= 0;
    const effectiveLimit = hasCardLimit ? task.max_retries : getMaxReclaims();
    const tripped = effectiveLimit > 0 && nextConsecutive >= effectiveLimit;

    if (tripped) {
      candidate.status = STATUSES.BLOCKED;
      // Repeated progress stalls typically need human input/clarification;
      // repeated lease expirations or orphan normalizations are treated as transient.
      candidate.block_kind = reason === 'progress_stalled' ? 'needs_input' : 'transient';
      const nextRecurrences = (Number.isInteger(task.block_recurrences) && task.block_recurrences >= 0
        ? task.block_recurrences
        : 0) + 1;
      candidate.block_recurrences = nextRecurrences;
      candidate.block_escalated = nextRecurrences >= 2;
    } else {
      candidate.status = STATUSES.READY;
    }

    candidate.updated = isoFromMs(nowMs);
    candidate.version = nextVersionFor(task);
    if (!Array.isArray(candidate.agent_logs)) candidate.agent_logs = [];
    if (tripped) {
      candidate.agent_logs.push({
        timestamp: candidate.updated,
        message:
          `CIRCUIT BREAKER TRIPPED (${nextConsecutive}/${effectiveLimit} consecutive reclaims, ` +
          `recurrence #${candidate.block_recurrences}${candidate.block_escalated ? ', ESCALATED' : ''}) — ` +
          `task parked in BLOCKED (block_kind=${candidate.block_kind}) after ${reason}.`,
        agent_id: 'system',
        reason: 'circuit_breaker_tripped',
        reclaim_reason: !fromAgent ? reason : (reason || 'lease_expired'),
        block_kind: candidate.block_kind,
        consecutive_reclaims: nextConsecutive,
        block_recurrences: candidate.block_recurrences,
        block_escalated: candidate.block_escalated,
        reclaimed_from: fromAgent,
        claim_expires_at: task.claim_expires_at ?? null,
        last_progress_at: task.last_progress_at ?? null,
      });
    } else {
      candidate.agent_logs.push({
        timestamp: candidate.updated,
        message: !fromAgent
          ? 'Task had no owner — reclaimed to READY by system normalizer.'
          : (reason === 'progress_stalled'
            ? 'PROGRESS STALLED — task reclaimed to READY by system reaper.'
            : (reason === 'lease_expired'
              ? 'LEASE EXPIRED — task reclaimed to READY by system reaper.'
              : `Task reclaimed to READY by system (${reason}).`)),
        agent_id: 'system',
        reason: !fromAgent ? reason : (reason || 'lease_expired'),
        reclaimed_from: fromAgent,
        // Lease state at reclaim time: a progress_stalled reclaim can fire while
        // the lease is still live, and without these fields the log cannot show
        // that (docs/BOARD-LEASE-STALL-DEFECT.md section 7).
        claim_expires_at: task.claim_expires_at ?? null,
        last_progress_at: task.last_progress_at ?? null,
      });
    }

    // Additive per-claim run history ledger: record reclaim / circuit-breaker close.
    if (task.claim_id) {
      recordClosedRun(candidate, task, {
        outcome: 'reclaimed',
        to: candidate.status,
        endedAtMs: nowMs,
        agentId: fromAgent,
        error: tripped ? `circuit_breaker_tripped:${reason}` : reason,
      });
      await finalizeCandidateRuns(candidate);
    }

    // KB-05: persist first, then mutate memory, then notify.
    await persistApplied(getStorage(candidate.project).saveTask(candidate, projectBucket(candidate.project, candidate)), candidate,
      { kind: 'reclaimed', actor: 'system', reason, prevTask: task });
    updateInMemoryTask(candidate);
    // §2.2/§2.9: surface a semantic 'reclaimed' event + audit who/why.
    notify({
      actor: 'system',
      reason: reason,
      semantic: new Map([[
        compositeKey(candidate.project, candidate.id),
        // v3.29.0: carry the sweep's decision time, so the reclaim event (and
        // the notifier's "Reclaimed at" / lease classification) uses it rather
        // than the moment the diff was dispatched.
        { kind: 'reclaimed', actor: 'system', reason, prevTask: task, ts: nowMs },
      ]]),
    });
    if (tripped) {
      emitTaskSignal({
        kind: 'circuit_breaker_tripped',
        task: candidate,
        actor: 'system',
        reason: `${candidate.block_kind}:${reason}`,
        ts: nowMs,
      });
    }
    return {
      task: candidate,
      status: 200,
      reclaimed: true,
      reclaimed_from: fromAgent,
      ...(tripped ? { tripped: true, block_kind: candidate.block_kind } : {}),
    };
  }

  /**
   * reclaimTask(id, { reason, now }) — public, lock-wrapped reclaim. Delegates
   * to the unlocked inner so a caller that is already inside the lock
   * (reapExpiredClaims) does not deadlock on the promise-queue lock.
   */
  export async function reclaimTask(id, { reason = 'lease_expired', now, project } = {}) {
    return withMutationLock(async () => {
      const task = getTask(id, project);
      if (!task) return { error: 'Task not found', status: 404 };
      const nowMs = typeof now === 'number' ? now : nowFn();
      return reclaimTaskInner(task, { reason, nowMs });
    });
  }

  /**
   * reapExpiredClaims — sweep active claims whose lease has expired and reclaim
   * them. Runs in the mutation lock so it is serialized with every other writer
   * (a heartbeat that lands first commits before the sweep sees a fresh expiry).
   * `now` is injectable so tests can force expiry. Returns the reclaimed ids.
   * Calls the UNLOCKED reclaimTaskInner directly (it already holds the lock).
   */
  export async function reapExpiredClaims({ now } = {}) {
    return withMutationLock(async () => {
      const nowMs = typeof now === 'number' ? now : nowFn();
      const stallMs = getProgressStallMs();
      const stageStallMs = getStageStallMs();
      const candidateReasons = new Map();
      const candidates = tasks.filter((t) => {
        const active = ACTIVE_STATUS_SET.has(t.status);
        if (!active) {
          // READY is not an active status, so the sweep below never sees it —
          // but a card can be READY WITH an owner in data written before v3.24.0:
          // a planner claimed READY→PLANNING (owner + lease set), then a privileged
          // PATCH dropped it back to READY, which used to keep the lease (since
          // v3.24.0 patchTask releases on every demotion into READY). Once that lease
          // lapses the card is permanently unclaimable (contention 409, and
          // nextClaim skips owned cards). Reclaim it the moment its lease dies.
          if (
            t.status === STATUSES.READY &&
            t.assigned_agent !== null &&
            t.claim_expires_at != null
          ) {
            const rdyExpires = Date.parse(t.claim_expires_at);
            if (!Number.isNaN(rdyExpires) && rdyExpires <= nowMs) {
              candidateReasons.set(t, 'lease_expired');
              return true;
            }
          }
          return false;
        }
        // Deep-review P1: a card in READY_TO_SHIP is DONE with its working
        // stages — the tester's job is finished; nothing legitimately advances
        // last_progress_at, so the stall sweep would reclaim approved work to
        // READY mid-release. Never reclaim a card awaiting release.
        if (t.status === STATUSES.READY_TO_SHIP) return false;
        if (t.assigned_agent === null || t.claim_expires_at === null || t.claim_expires_at === undefined) {
          // Orphan: active with no owner/lease. Normally this is a status-only
          // PATCH that has not yet been claimed — a legitimate intermediate state,
          // not a stuck card. Only reclaim once it has been untouched for the
          // grace window, so a freshly-written card survives the next sweep.
          const graceMs = getOrphanGraceMs();
          if (graceMs <= 0) {
            candidateReasons.set(t, 'orphan_normalized');
            return true;
          }
          const touchedMs = Date.parse(t.updated);
          if (Number.isNaN(touchedMs)) {
            candidateReasons.set(t, 'orphan_normalized');
            return true;
          }
          if (nowMs - touchedMs >= graceMs) {
            candidateReasons.set(t, 'orphan_normalized');
            return true;
          }
          return false;
        }

        // Same predicate the API's stall_deadline_at is derived from.
        const stallDeadlineMs = stallDeadlineMsFor(t, { stallMs, stageStallMs });
        if (stallDeadlineMs !== null && nowMs >= stallDeadlineMs) {
          candidateReasons.set(t, 'progress_stalled');
          return true;
        }

        const expiresMs = Date.parse(t.claim_expires_at);
        if (Number.isNaN(expiresMs)) return false;
        if (expiresMs <= nowMs) {
          candidateReasons.set(t, 'lease_expired');
          return true;
        }
        return false;
      });
      let reclaimed = 0;
      const ids = [];
      for (const t of candidates) {
        // getTask MUST be given the candidate's own project: task ids are unique
        // only within a project, so the 1-arg form resolves against `default` and
        // either returns null (throwing, aborting the whole sweep) or — when the
        // same short id exists in `default` — reclaims the wrong task.
        const task = getTask(t.id, t.project);
        const reason = candidateReasons.get(t) || (
          (task.assigned_agent === null || task.claim_expires_at == null)
            ? 'orphan_normalized'
            : 'lease_expired'
        );
        // COR-17: isolate each item so one failing save cannot abort the sweep.
        let r;
        try {
          r = await reclaimTaskInner(task, { reason, nowMs });
        } catch (err) {
          // COR-103: an unknown persistence outcome must reach the lock wrapper.
          if (err && err.outcomeUnknown) throw err;
          log.error('sweep item failed', { project: t.project, task_id: t.id, error: err && err.message });
          continue;
        }
        if (r && r.reclaimed) {
          reclaimed += 1;
          ids.push(compositeKey(t.project, t.id));
        }
      }
      if (reclaimed > 0) notify();
      // Lease-free scheduled wake-ups: unowned BACKLOG or BLOCKED
      // (block_kind === 'scheduled') cards whose scheduled_until <= nowMs.
      // Human-only BLOCKED kinds never match isScheduledWakeDue.
      const wakeCandidates = tasks.filter((t) => isScheduledWakeDue(t, nowMs));
      const woken = [];
      let wakeChanged = 0;
      for (const t of wakeCandidates) {
        const task = getTask(t.id, t.project);
        if (!task || !isScheduledWakeDue(task, nowMs)) continue;
        const candidate = structuredClone(task);
        const priorScheduledUntil = task.scheduled_until;
        candidate.scheduled_until = null;
        candidate.updated = isoFromMs(nowMs);
        candidate.version = nextVersionFor(task);
        if (!Array.isArray(candidate.agent_logs)) candidate.agent_logs = [];
        const unresolved = unresolvedDependencies(candidate, getTask);
        if (unresolved.length === 0) {
          candidate.status = STATUSES.READY;
          if (candidate.block_kind === 'scheduled') candidate.block_kind = null;
          candidate.agent_logs.push({
            timestamp: candidate.updated,
            message: `SCHEDULED WAKE — scheduled_until (${priorScheduledUntil}) elapsed; promoted to READY by system reaper.`,
            agent_id: 'system',
            reason: 'scheduled_wake',
            scheduled_until: priorScheduledUntil,
          });
          try {
            await persistApplied(
              getStorage(candidate.project).saveTask(candidate, projectBucket(candidate.project, candidate)),
              candidate,
              { kind: 'scheduled_wake', actor: 'system', reason: 'scheduled_wake', prevTask: task },
            );
            updateInMemoryTask(candidate);
            emitTaskSignal({
              kind: 'scheduled_wake',
              task: candidate,
              actor: 'system',
              reason: 'scheduled_wake',
              ts: nowMs,
            });
            woken.push(compositeKey(candidate.project, candidate.id));
            wakeChanged += 1;
          } catch (err) {
            if (err && err.outcomeUnknown) throw err;
            log.error('scheduled wake failed', { project: t.project, task_id: t.id, error: err && err.message });
          }
        } else {
          candidate.agent_logs.push({
            timestamp: candidate.updated,
            message: `SCHEDULED WAKE DEFERRED — scheduled_until (${priorScheduledUntil}) elapsed, but dependencies remain open (${unresolved.join(', ')}); cleared scheduled_until and kept waiting.`,
            agent_id: 'system',
            reason: 'scheduled_wake_waiting_dependency',
            scheduled_until: priorScheduledUntil,
            unresolved_dependencies: unresolved,
          });
          try {
            await persistApplied(
              getStorage(candidate.project).saveTask(candidate, projectBucket(candidate.project, candidate)),
              candidate,
              { kind: 'scheduled_wake_deferred', actor: 'system', reason: 'dependency_unsatisfied', prevTask: task },
            );
            updateInMemoryTask(candidate);
            wakeChanged += 1;
          } catch (err) {
            if (err && err.outcomeUnknown) throw err;
            log.error('scheduled wake defer failed', { project: t.project, task_id: t.id, error: err && err.message });
          }
        }
      }
      if (wakeChanged > 0) notify();
      // After the reclaims, so a card reclaimed in this sweep is no longer
      // covered and cannot also warn.
      const stallWarnings = sweepStallWarnings(nowMs, { stallMs, stageStallMs });
      const leaseWarnings = sweepLeaseWarnings(nowMs);
      return {
        reclaimed: ids,
        scheduled_wakes: woken,
        stall_warnings: stallWarnings,
        lease_warnings: leaseWarnings,
        now: nowMs,
      };
    });
  }

// ---------------------------------------------------------------------------
// §2.4 reaper timer — started ONLY in startServer (never in createApp, so the
// HTTP-contract tests never spawn a timer). The timer is unref()'d so an idle
// process can still exit, and startReaper/stopReaper let a caller control it.
// ---------------------------------------------------------------------------
let reapTimer = null;

export function startReaper() {
  if (reapTimer) return reapTimer;
  const intervalMs = getReapIntervalMs();
  // Defence in depth (A18): the boot path already gates on isReaperEnabled(),
  // but a direct caller must not schedule an interval from a non-positive
  // value (which setInterval would turn into a tight ~1ms loop).
  if (!(intervalMs > 0)) {
    log.info('disabled', { interval_ms: intervalMs });
    return null;
  }
  reapTimer = setInterval(() => {
     // Fire-and-forget; the lock serializes it with the other writers. Swallow
     // so a sweep throw can never kill the interval or the process.
    reapExpiredClaims().catch((err) => {
      log.error('sweep failed', { error: err && err.message });
     });
   }, intervalMs);
      // An unref'd timer must not keep a (possibly test-driven) process alive.
    reapTimer.unref();
    log.info('started', { interval_ms: intervalMs });
    return reapTimer;
   }

export function stopReaper() {
  if (reapTimer) {
    clearInterval(reapTimer);
    reapTimer = null;
    return true;
   }
  return false;
}

export function isReaperRunning() {
  return reapTimer !== null;
}
