/**
 * Optional handoff evidence guard and created_cards existence verifier.
 *
 * Prevents silent empty handoffs on key stage transitions and rejects phantom
 * follow-up card IDs declared in `created_cards` that do not exist in the
 * same project.
 *
 * `KANBAN_REQUIRE_HANDOFF_EVIDENCE` is read literally off `process.env` so
 * `scripts/gen-config-reference.mjs` and `kanban.config.test.js` discover it.
 */

const TRUTHY_VALUES = new Set(['1', 'true', 'yes', 'on']);

export const HANDOFF_TRANSITIONS = Object.freeze([
  Object.freeze({ from: 'IN_PROGRESS', to: 'IN_REVIEW' }),
  Object.freeze({ from: 'READY_TO_SHIP', to: 'DONE' }),
]);

const HANDOFF_TRANSITION_SET = new Set(
  HANDOFF_TRANSITIONS.map(({ from, to }) => `${from}->${to}`),
);

/**
 * Returns true when the given env value enables mandatory handoff evidence.
 * Default is false (off). Truthy values: '1', 'true', 'yes', 'on' (case-insensitive).
 */
export function isHandoffEvidenceRequired(raw = process.env.KANBAN_REQUIRE_HANDOFF_EVIDENCE) {
  if (typeof raw === 'boolean') return raw;
  if (typeof raw !== 'string') return false;
  return TRUTHY_VALUES.has(raw.trim().toLowerCase());
}

/**
 * Returns true when `from -> to` is a guarded handoff transition.
 */
export function isHandoffTransition(from, to) {
  return HANDOFF_TRANSITION_SET.has(`${from}->${to}`);
}

function hasNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function findPatchEvidence(patch) {
  if (!patch || typeof patch !== 'object') return false;
  return (
    hasNonEmptyString(patch.handoff_summary) ||
    hasNonEmptyString(patch.summary) ||
    hasNonEmptyString(patch.evidence)
  );
}

function isAutoClaimLog(message) {
  return /^\S+\s+claimed this task\.?$/i.test(message.trim());
}

function findLogEvidenceSinceClaim(task) {
  const logs = Array.isArray(task?.agent_logs) ? task.agent_logs : [];
  if (logs.length === 0) return false;

  const claimAnchor = task?.claimed_at ?? task?.claim_started_at ?? null;
  const claimStartMs = typeof claimAnchor === 'string' ? Date.parse(claimAnchor) : NaN;
  const hasClaimAnchor = Number.isFinite(claimStartMs);

  for (let i = logs.length - 1; i >= 0; i -= 1) {
    const entry = logs[i];
    if (!entry || typeof entry !== 'object') continue;
    if (!hasNonEmptyString(entry.message)) continue;
    if (isAutoClaimLog(entry.message)) {
      // Without an explicit claim timestamp, the latest auto-claim entry
      // marks the boundary of the current claim; ignore anything older.
      if (!hasClaimAnchor) return false;
      continue;
    }

    if (hasClaimAnchor) {
      const entryMs = typeof entry.timestamp === 'string' ? Date.parse(entry.timestamp) : NaN;
      if (!Number.isFinite(entryMs) || entryMs <= claimStartMs) continue;
    }

    return true;
  }

  return false;
}

/**
 * Validates that a handoff transition carries non-empty evidence when required.
 *
 * Evidence is required when `from -> to` is in `HANDOFF_TRANSITIONS` AND either:
 *   - `requireEvidence` (defaults to `isHandoffEvidenceRequired()`) is true, OR
 *   - `patch.require_handoff_evidence === true`.
 *
 * Returns `{ ok: true }` (with optional `source`) or
 * `{ ok: false, status: 400, code: 'missing_handoff_evidence', message }`.
 */
export function checkHandoffEvidence({
  task,
  from,
  to,
  patch = {},
  requireEvidence,
} = {}) {
  if (!isHandoffTransition(from, to)) {
    return { ok: true };
  }

  const globalRequired =
    typeof requireEvidence === 'boolean' ? requireEvidence : isHandoffEvidenceRequired();
  const perTransitionRequired = patch?.require_handoff_evidence === true;

  if (!globalRequired && !perTransitionRequired) {
    return { ok: true };
  }

  if (findPatchEvidence(patch)) {
    return { ok: true, source: 'patch' };
  }

  if (findLogEvidenceSinceClaim(task)) {
    return { ok: true, source: 'agent_logs' };
  }

  return {
    ok: false,
    status: 400,
    code: 'missing_handoff_evidence',
    message: `Handoff transition ${from} -> ${to} requires a non-empty handoff_summary (or summary/evidence) or a non-empty agent_logs entry since the current claim`,
  };
}

/**
 * Validates optional `created_cards` array and confirms every declared task ID
 * exists in the same project.
 *
 * Returns:
 *   - `{ ok: true }` when `createdCards === undefined`
 *   - `{ ok: true, checked: string[] }` when all IDs exist in `project`
 *   - `{ ok: false, status: 400, code: 'invalid_created_cards', message }` on malformed input
 *   - `{ ok: false, status: 409, code: 'phantom_created_cards', missing: string[], message }`
 *     naming every missing/phantom ID
 */
export function checkCreatedCards({ project, createdCards, taskExists } = {}) {
  if (createdCards === undefined) {
    return { ok: true };
  }

  if (!Array.isArray(createdCards)) {
    return {
      ok: false,
      status: 400,
      code: 'invalid_created_cards',
      message: 'created_cards must be an array of non-empty strings',
    };
  }

  const uniqueIds = [];
  const seen = new Set();
  for (const rawId of createdCards) {
    if (!hasNonEmptyString(rawId)) {
      return {
        ok: false,
        status: 400,
        code: 'invalid_created_cards',
        message: 'created_cards must be an array of non-empty strings',
      };
    }
    const id = rawId.trim();
    if (!seen.has(id)) {
      seen.add(id);
      uniqueIds.push(id);
    }
  }

  const missing = [];
  for (const id of uniqueIds) {
    const exists = typeof taskExists === 'function' ? Boolean(taskExists(project, id)) : false;
    if (!exists) missing.push(id);
  }

  if (missing.length > 0) {
    return {
      ok: false,
      status: 409,
      code: 'phantom_created_cards',
      missing,
      message: `created_cards references missing task(s) in project '${project}': ${missing.join(', ')}`,
    };
  }

  return { ok: true, checked: uniqueIds };
}
