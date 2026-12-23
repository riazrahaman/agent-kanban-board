/**
 * Pure task-field validation & ranking (ENH-11, v2.10.0) — extracted verbatim
 * from store.js. No state, no I/O: these are the shape/bounds rules the create
 * and patch paths both apply.
 *
 * Not extracted: `dependencyGate` and `validateDependencyGraph` — they resolve
 * tasks through `getTask()`, so they stay in the stateful store core. store.js
 * re-exports the symbols below so existing importers are unaffected.
 */

export { validateScheduledUntil } from './scheduledWake.js';

export const PRIVILEGED_ROLE_SET = new Set(['runner', 'system', 'human', 'admin']);

export function isPrivilegedRole(role) {
  return typeof role === 'string' && PRIVILEGED_ROLE_SET.has(role.toLowerCase());
}

/**
 * BUG-02 (v2.5.4): priority must be a string in {low, medium, high}
 * (case-insensitive). Absent/null defaults to medium; anything else is a 400.
 * Returns an error message or null when valid.
 */
export function validatePriority(priority) {
  if (priority === undefined || priority === null || priority === '') return null;
  if (typeof priority !== 'string') return 'priority must be a string (low, medium, or high)';
  if (!['low', 'medium', 'high'].includes(priority.toLowerCase())) {
    return 'priority must be one of: low, medium, high';
  }
  return null;
}

/**
 * Typed reason a task is parked in BLOCKED. Keeping `'scheduled'` in the enum
 * lets scheduled-wakeup parking reuse the same validation path without a
 * second schema change.
 */
export const BLOCK_KINDS = Object.freeze([
  'dependency',
  'needs_input',
  'capability',
  'transient',
  'scheduled',
]);
export const BLOCK_KIND_SET = new Set(BLOCK_KINDS);

/**
 * Validates `block_kind`: absent/null/empty is valid (means null); any other
 * value must be one of BLOCK_KINDS (case-insensitive).
 * Returns an error message or null when valid.
 */
export function validateBlockKind(blockKind) {
  if (blockKind === undefined || blockKind === null || blockKind === '') return null;
  if (typeof blockKind !== 'string') {
    return `block_kind must be one of: ${BLOCK_KINDS.join(', ')} or null`;
  }
  if (!BLOCK_KIND_SET.has(blockKind.trim().toLowerCase())) {
    return `block_kind must be one of: ${BLOCK_KINDS.join(', ')} or null`;
  }
  return null;
}

/**
 * Validates per-card `max_retries`: absent/null uses global KANBAN_MAX_RECLAIMS;
 * 0 disables the circuit breaker for that card; positive integers override it.
 * Returns an error message or null when valid.
 */
export function validateMaxRetries(maxRetries) {
  if (maxRetries === undefined || maxRetries === null) return null;
  if (typeof maxRetries !== 'number' || !Number.isInteger(maxRetries) || maxRetries < 0) {
    return 'max_retries must be a non-negative integer or null';
  }
  return null;
}

// BUG-05 (v2.5.8) input bounds. Live data peaks at ~108-char titles and
// ~2.5k descriptions, and a metadata blob under 1 KB; these caps are generous
// yet stop an unbounded payload from being copied into every partition rewrite
// and every SSE snapshot.
export const MAX_TITLE_LEN = 200;
export const MAX_DESCRIPTION_LEN = 20000;
export const MAX_METADATA_BYTES = 8000;

// COR-09 (v3.12.11) bounds for the remaining free-form fields. Up to 50 inline
// logs and 50 inline comments ride on every card, so a log/comment message is
// capped at half a description; branch and milestone are short labels; a
// depends_on entry is at most `project:id`; issues are short ids, bounded in
// count as well as length.
export const MAX_MESSAGE_LEN = 10000;
export const MAX_BRANCH_LEN = 255;
export const MAX_MILESTONE_LEN = MAX_TITLE_LEN;
export const MAX_DEPENDS_ON_ENTRY_LEN = MAX_TITLE_LEN;
export const MAX_ISSUES = 100;
export const MAX_ISSUE_LEN = MAX_TITLE_LEN;

/**
 * BUG-05 (v2.5.8): `depends_on` must be an array of non-empty strings. A bare
 * string (a common typo) used to be silently coerced to `[]`, hiding the
 * caller's intent; reject it instead. Returns an error message or null.
 */
export function validateDependsOn(dependsOn) {
  if (dependsOn === undefined || dependsOn === null) return null;
  if (!Array.isArray(dependsOn)) return 'depends_on must be an array of task ids';
  for (const dep of dependsOn) {
    if (typeof dep !== 'string' || dep.trim() === '') {
      return 'depends_on must contain only non-empty task ids';
    }
    if (dep.length > MAX_DEPENDS_ON_ENTRY_LEN) {
      return `depends_on entries must be at most ${MAX_DEPENDS_ON_ENTRY_LEN} characters`;
    }
  }
  return null;
}

/**
 * COR-09 (v3.12.11): `round` must be a positive integer — the rule createTask
 * has always applied, now shared with PATCH. Returns an error message or null.
 */
export function validateRound(round) {
  if (!Number.isInteger(round) || round < 1) return 'round must be a positive integer';
  return null;
}

/**
 * COR-09 (v3.12.11): `issues` must be a bounded array of short non-empty
 * strings. Absent/null is accepted (callers decide the default). Returns an
 * error message or null.
 */
export function validateIssues(issues) {
  if (issues === undefined || issues === null) return null;
  if (!Array.isArray(issues)) return 'issues must be an array of strings';
  if (issues.length > MAX_ISSUES) return `issues must contain at most ${MAX_ISSUES} entries`;
  for (const issue of issues) {
    if (typeof issue !== 'string' || issue.trim() === '') {
      return 'issues must contain only non-empty strings';
    }
    if (issue.length > MAX_ISSUE_LEN) {
      return `issues entries must be at most ${MAX_ISSUE_LEN} characters`;
    }
  }
  return null;
}

/**
 * COR-09 (v3.12.11): length cap for the nullable label fields (branch,
 * milestone). Non-strings are left to the shared toBranch/toMilestone
 * normalisers (they become null). Returns an error message or null.
 */
export function validateLabelLength(field, value, max) {
  if (typeof value === 'string' && value.length > max) {
    return `${field} must be at most ${max} characters`;
  }
  return null;
}

/**
 * BUG-05 (v2.5.8): `metadata` must be a plain object small enough to persist.
 * A string/array/number silently became `{}` before, discarding the caller's
 * data without a word; a huge blob bloated every rewrite. Returns an error
 * message or null.
 */
export function validateMetadata(metadata) {
  if (metadata === undefined || metadata === null) return null;
  if (typeof metadata !== 'object' || Array.isArray(metadata)) {
    return 'metadata must be a JSON object';
  }
  let serialized;
  try {
    serialized = JSON.stringify(metadata);
  } catch {
    return 'metadata must be JSON-serializable';
  }
  if (serialized === undefined) return 'metadata must be a JSON object';
  if (Buffer.byteLength(serialized, 'utf8') > MAX_METADATA_BYTES) {
    return `metadata must be at most ${MAX_METADATA_BYTES} bytes`;
  }
  return null;
}

/**
 * §2.7 priority rank for the fair claim queue: high < medium < low (ascending).
 * Unknown / absent priority defaults to medium (matching create-time default).
 */
export function priorityRank(priority) {
  if (priority === 'high' || priority === 'HIGH') return 0;
  if (priority === 'low' || priority === 'LOW') return 2;
  return 1;
}

/**
 * SEC-02 (v2.5.2): destructive operations are gated on a privilege flag the
 * auth middleware DERIVES from the credential, never on the caller-asserted
 * `X-Agent-Role` header alone. When the middleware stamped a flag, it wins;
 * direct store callers (unit tests, legacy middleware) fall back to the role
 * check so single-token deployments keep their historical semantics.
 */
export function destructivePrivilege(caller) {
  return callerIsPrivileged(caller);
}

/**
 * A8: privilege for DESTRUCTIVE operations (task delete, bulk purge incl.
 * hard, trash restore and hard-delete). The auth middleware stamps
 * `caller.adminCredential` on every mutation: true only for the admin token
 * (KANBAN_ADMIN_TOKEN) or a session whose server-issued role is privileged. A
 * caller-declared role never sets it, in any auth mode. Direct store callers
 * that never passed through the middleware (unit tests, internal callers)
 * carry no stamp and fall back to callerIsPrivileged.
 */
export function adminCredentialPrivilege(caller) {
  if (typeof caller.adminCredential === 'boolean') return caller.adminCredential;
  return callerIsPrivileged(caller);
}

/** A8: the 403 body for a refused destructive operation. */
export function destructiveForbidden(action) {
  return {
    error:
      `Forbidden: admin role required to ${action} — use the admin credential ` +
      '(KANBAN_ADMIN_TOKEN) or a privileged session token',
    status: 403,
  };
}

/**
 * v2.12.1 (I-4): shared credential-derived privilege check, extracted from
 * `destructivePrivilege` so the bulk-heartbeat route (and any other caller)
 * can use the SAME rule instead of trusting the self-asserted `X-Agent-Role`
 * header directly. A per-project token cannot send itself `X-Agent-Role:
 * admin` and pass this check — the auth middleware sets `caller.privileged`
 * from the credential itself (see middleware/auth.js), and that flag wins
 * whenever it is present.
 *
 * C1 (v3.12.5): moved here from store.js so ./store/trash.js can gate restore
 * and hard-delete without importing the store facade back (a cycle). Pure, no
 * state; store.js re-exports `callerIsPrivileged` unchanged.
 */
export function callerIsPrivileged(caller) {
  return caller.privileged === undefined || caller.privileged === null
    ? isPrivilegedRole(caller.role)
    : caller.privileged === true;
}

export {
  validateCompletionContract,
  validatePublishedPr,
} from './prCompletionContract.js';
