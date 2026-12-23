/**
 * Lease-free scheduled wake-up parking (`scheduled_until`).
 *
 * Unlike `waiting_until` (which keeps an active card leased and is capped at
 * 2h), `scheduled_until` parks an unowned card in BACKLOG (preferred) or in
 * BLOCKED with `block_kind: 'scheduled'` for multi-hour / multi-day waits
 * without tying up a claim slot or triggering the reaper.
 *
 * Pure helpers only (no store state, no I/O) so task-fields.js, store.js,
 * and store/leases.js can share them without circular imports.
 */
import { STATUSES } from './state-machine.js';
import { resolveProjectScope, normalizeProject } from './task-identity.js';

// Strict ISO-8601 date / date-time pattern (rejects free-form strings that
// Date.parse happens to accept in V8, e.g. "12345" or "March 1").
const ISO_8601_RE =
  /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})?)?$/;

/**
 * Validates `scheduled_until`:
 *   - `null` or `undefined` clears it -> `{ ok: true, value: null }`
 *   - Otherwise must be a valid ISO-8601 timestamp string strictly in the
 *     future (`ts > nowMs`). Returns canonical UTC ISO-8601 string.
 */
export function validateScheduledUntil(value, nowMs = Date.now()) {
  if (value === null || value === undefined) {
    return { ok: true, value: null };
  }
  if (typeof value !== 'string') {
    return {
      ok: false,
      status: 400,
      message: 'scheduled_until must be an ISO-8601 timestamp string or null',
    };
  }
  const trimmed = value.trim();
  if (trimmed === '' || !ISO_8601_RE.test(trimmed)) {
    return {
      ok: false,
      status: 400,
      message: 'scheduled_until must be a valid ISO-8601 timestamp string or null',
    };
  }
  const ts = Date.parse(trimmed);
  if (!Number.isFinite(ts)) {
    return {
      ok: false,
      status: 400,
      message: 'scheduled_until must be a valid ISO-8601 timestamp string or null',
    };
  }
  if (ts <= nowMs) {
    return {
      ok: false,
      status: 400,
      message: 'scheduled_until must be strictly in the future',
    };
  }
  return { ok: true, value: new Date(ts).toISOString() };
}

/**
 * True ONLY when a task is eligible for lease-free scheduled auto-wake:
 *   - `task.scheduled_until` is set and `Date.parse(task.scheduled_until) <= nowMs`
 *   - task is unowned (`!task.assigned_agent`)
 *   - `task.status === 'BACKLOG'` OR (`task.status === 'BLOCKED'` AND `task.block_kind === 'scheduled'`)
 *
 * Never matches human-only BLOCKED cards (`needs_input`, `capability`,
 * `transient`, `dependency`, or `null`).
 */
export function isScheduledWakeDue(task, nowMs = Date.now()) {
  if (!task || typeof task !== 'object') return false;
  if (typeof task.scheduled_until !== 'string' || task.scheduled_until.trim() === '') return false;
  if (task.assigned_agent) return false;
  const inEligibleState =
    task.status === STATUSES.BACKLOG ||
    (task.status === STATUSES.BLOCKED && task.block_kind === 'scheduled');
  if (!inEligibleState) return false;
  const wakeMs = Date.parse(task.scheduled_until);
  if (!Number.isFinite(wakeMs)) return false;
  return wakeMs <= nowMs;
}

/**
 * Returns the list of unresolved `depends_on` entries for `task` using the
 * supplied same-project lookup (`lookup(shortId, project)`).
 * A dependency is satisfied iff it resolves to a live task in the same project
 * whose status is DONE. Dangling or cross-project entries fail closed.
 */
export function unresolvedDependencies(task, lookup) {
  const deps = Array.isArray(task?.depends_on) ? task.depends_on : [];
  if (deps.length === 0) return [];
  const owner = normalizeProject(task.project);
  const unresolved = [];
  for (const dep of deps) {
    if (typeof dep !== 'string' || dep.trim() === '') {
      unresolved.push(dep);
      continue;
    }
    const { project, shortId } = resolveProjectScope(dep, owner);
    if (project !== owner) {
      unresolved.push(dep);
      continue;
    }
    const depTask = lookup(shortId, owner);
    if (!depTask || depTask.status !== STATUSES.DONE) {
      unresolved.push(dep);
    }
  }
  return unresolved;
}
