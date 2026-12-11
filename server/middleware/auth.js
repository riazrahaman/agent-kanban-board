/**
 * Authentication middleware for Agent Kanban API (spec Sec 6.3 A07, KB-04).
 *
 * Protects every mutating endpoint with the configured shared token. A missing
 * token is a configuration failure, not permission to run an open write API.
 *
 * §2.3 adds optional per-project isolation. When `KANBAN_PROJECT_TOKENS` is
 * configured, a token only authorizes the project(s) it was issued for, so an
 * agent compromised in one project cannot mutate another project's board. With
 * no per-project config the behaviour is exactly as before: one global
 * `KANBAN_AUTH_TOKEN` for every project.
 */
import { referencedProjects } from './projectScope.js';
import { isValidProjectId, defaultProjectName, emitAudit, isPrivilegedRole, getProjectSummaries } from '../store.js';
import { authSecret, verifySessionToken } from '../sessionAuth.js';
import { verifyStreamTicket } from '../streamTicket.js';
import { authFailuresExceeded, authHardCapExceeded, recordAuthFailure, rejectFailedAuth, sendAuthThrottled } from './rateLimit.js';
import { noteRolePresentation } from '../utils/roleCrossing.js';
import { masterPasswordConfigured, requestUnlock } from '../masterUnlock.js';

export const VALID_ROLES = new Set([
  'planner',
  'builder',
  'reviewer',
  'tester',
  'validator',
  'releaser',
  'runner',
  'system',
  'human',
  'admin',
]);

/**
 * Parses `KANBAN_PROJECT_TOKENS`, a JSON object mapping project id -> credential.
 *
 * Accepted value shapes (v3.8.0 role binding; v3.12.8 identity binding):
 *   "tok-a"                                      → legacy unbound credential
 *   {"token":"tok-a"}                            → unbound credential
 *   {"token":"tok-b","role":"builder"}           → ROLE-BOUND credential: the
 *                                                  role is conferred by the
 *                                                  credential itself, never by
 *                                                  the caller-declared header.
 *   {"token":"tok-e","agent_id":"agent-7"}       → IDENTITY-BOUND credential:
 *                                                  the agent id is conferred by
 *                                                  the credential, never by
 *                                                  X-Agent-Id / body agent_id.
 *   {"token":"tok-f","role":"tester",
 *    "agent_id":"agent-9"}                       → both bindings at once
 *   {"credentials":[{"token":"tok-c","role":"reviewer"},
 *                   {"token":"tok-d","role":"tester","agent_id":"agent-2"}]}
 *                                                → several credentials per project
 *
 * `agent_id`, when present, is a non-empty string (trimmed) of at most 64
 * characters drawn from `[A-Za-z0-9._@:/-]` — the same printable-ASCII shape the
 * X-Agent-Id header has always carried, with the separators agent ids use in
 * practice (`build.agent@lane:3`, `agent/7`). Anything else is a configuration
 * failure, never a silently ignored field.
 *
 * A token may authorize several projects by appearing under each. Roles that
 * confer privilege (runner/system/human/admin) must never be bound to a shared
 * map credential — privileged access belongs to KANBAN_ADMIN_TOKEN or a
 * server-issued session, the same rule §2.3b (SEC-02) set for destructive ops.
 * A token bound to DIFFERENT roles under different projects is ambiguous at
 * resolution time (roles resolve per referenced project) and is rejected; the
 * same rule applies to `agent_id` — one token bound to two different agent ids
 * across projects would change identity with scope, so it is rejected. A token
 * bound in one project and unbound in another is fine and resolves by first
 * referenced project.
 *
 * v3.22.0: a credential may also bind `"harness":"codex"`. The parser checks
 * only its FORMAT (lowercase `[a-z0-9._-]`, at most 32 chars) — allowlist
 * membership is a per-request check — and one token bound to different
 * harnesses across projects is rejected exactly like `agent_id`.
 *
 * Malformed JSON (or any invalid entry — empty token, unknown role, privileged
 * role, invalid agent_id, empty credentials array, a value carrying both
 * `token` and `credentials`, or one token bound to conflicting roles/agent ids
 * across projects) is a configuration failure and returns a sentinel rather
 * than silently falling back to the global token — quietly
 * degrading to "one token opens every project" is precisely the isolation
 * failure this exists to stop.
 */
export const AGENT_ID_MAX_LENGTH = 64;
/** Identity charset: ASCII letters/digits plus `. _ @ : / -`. */
export const AGENT_ID_PATTERN = /^[A-Za-z0-9._@:/-]+$/;

/**
 * Validates a credential-bound agent id. Returns the trimmed value, or null
 * when the value is absent/invalid. Callers distinguish "absent" (undefined or
 * null) from "invalid" themselves — this helper only answers "is this a usable
 * identity".
 */
export function normalizeAgentId(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed === '' || trimmed.length > AGENT_ID_MAX_LENGTH) return null;
  if (!AGENT_ID_PATTERN.test(trimmed)) return null;
  return trimmed;
}

/**
 * v3.22.0 — declared and validated harness attribution.
 *
 * Which agent harness (Claude Code, Codex CLI, Antigravity, ...) performed a
 * write is recorded separately from the role. A caller declares it in
 * `X-Agent-Harness`; the value is lowercased, trimmed and checked against an
 * allowlist. The default list can be replaced with `KANBAN_AGENT_HARNESSES`
 * (comma-separated). A credential in KANBAN_PROJECT_TOKENS may bind one
 * (`"harness":"codex"`), and the bound value then wins over the header.
 */
export const DEFAULT_AGENT_HARNESSES = Object.freeze([
  'claude', 'codex', 'agy', 'hermes', 'devin', 'pi', 'opencode',
]);
/** Format every harness name must have (allowlist entries and bindings alike). */
export const HARNESS_PATTERN = /^[a-z0-9][a-z0-9._-]{0,31}$/;

/**
 * The allowed harness names. Read per call (never cached at module load) so a
 * changed env applies without a restart in tests; a blank or entirely invalid
 * value falls back to the default list rather than locking every writer out.
 */
export function allowedHarnesses(raw = process.env.KANBAN_AGENT_HARNESSES) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return [...DEFAULT_AGENT_HARNESSES];
  const list = [];
  for (const part of String(raw).split(',')) {
    const name = part.trim().toLowerCase();
    if (name !== '' && HARNESS_PATTERN.test(name) && !list.includes(name)) list.push(name);
  }
  return list.length > 0 ? list : [...DEFAULT_AGENT_HARNESSES];
}

/** Lowercases + trims a harness name and checks its FORMAT only. */
export function normalizeHarnessFormat(value) {
  if (typeof value !== 'string') return null;
  const name = value.trim().toLowerCase();
  return HARNESS_PATTERN.test(name) ? name : null;
}

/**
 * Reads `X-Agent-Harness`. Returns `{ harness: null }` when absent/blank,
 * `{ harness }` when it names an allowed harness, and `{ invalid: true }`
 * otherwise. Only mutations act on `invalid`; reads ignore it.
 *
 * v3.22.1: a header sent more than once reaches us comma-joined (Node folds
 * repeated header lines into "codex, codex"). That is accepted when EVERY
 * comma-separated part normalises to the same allowed name; differing parts,
 * an empty part or an off-allowlist part stay invalid. An array value (an
 * embedder passing raw header lists) is joined and judged by the same rule.
 */
export function readDeclaredHarness(req) {
  const value = req.headers?.['x-agent-harness'];
  if (value === undefined || value === null) return { harness: null };
  const parts = Array.isArray(value) ? value : [value];
  if (parts.some((p) => typeof p !== 'string')) return { invalid: true };
  const joined = parts.join(',');
  if (joined.trim() === '') return { harness: null };
  const names = joined.split(',').map((p) => p.trim().toLowerCase());
  const name = names[0];
  if (names.some((n) => n !== name)) return { invalid: true };
  if (!allowedHarnesses().includes(name)) return { invalid: true };
  return { harness: name };
}

/**
 * A caller-declared `X-Agent-Harness` disagreed with the harness the
 * credential binds. Served with the bound value; audited like
 * `identity_binding_mismatch`. Never an auth failure.
 */
export function emitHarnessBindingMismatch(req, declared, bound, scope) {
  const scopeName = scope || defaultProjectName();
  const agentId = req.caller?.agent_id || 'anonymous';
  const declaredLabel = sanitizeDeclaredLabel(declared);
  const boundLabel = sanitizeDeclaredLabel(bound);
  console.warn(
    `[kanban auth] harness_binding_mismatch on ${req.method} ${req.originalUrl} ` +
    `(project: ${scopeName}, agent: ${sanitizeDeclaredLabel(agentId)}) ` +
    `declared: '${declaredLabel}' — serving with credential-bound harness '${boundLabel}'`
  );
  emitAudit({
    ts: new Date().toISOString(),
    kind: 'harness_binding_mismatch',
    project: scopeName,
    task: null,
    actor: agentId,
    reason: `declared '${declaredLabel}' conflicts with credential-bound harness '${boundLabel}'`,
  });
}

/** The plain 400 an off-allowlist harness gets on a mutation (never an auth failure). */
function rejectInvalidHarness(res, detail = 'X-Agent-Harness header') {
  return res.status(400).json({
    error: `Invalid ${detail}. Allowed values: ${allowedHarnesses().join(', ')}`,
    allowed_harnesses: allowedHarnesses(),
  });
}

/**
 * Settles `req.caller.harness` at a successful mutation exit: a bound harness
 * (credential or session) wins; otherwise the validated header; otherwise null.
 *
 * A bound harness passed only a FORMAT check at parse time; it is checked
 * against the allowlist here, per request. Returns false when it is not on
 * the list, and the caller answers a plain 400 for that one credential
 * instead of recording an unlisted harness (the token map stays valid).
 */
function bindCallerHarness(req, declaredHarness, boundHarness = null, scope = null) {
  if (boundHarness && !allowedHarnesses().includes(boundHarness)) return false;
  if (boundHarness) {
    if (declaredHarness && declaredHarness !== boundHarness) {
      emitHarnessBindingMismatch(req, declaredHarness, boundHarness, scope);
    }
    req.caller.harness = boundHarness;
    req.caller.harnessSource = 'credential';
    return true;
  }
  req.caller.harness = declaredHarness || null;
  req.caller.harnessSource = declaredHarness ? 'header' : null;
  return true;
}

function parseProjectTokensUncached(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return null;
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { malformed: true };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { malformed: true };
  }
  const normalizeCredential = (token, role, agentId, harness) => {
    if (typeof token !== 'string' || token === '') return null;
    let normalizedRole = null;
    if (role !== undefined && role !== null) {
      if (typeof role !== 'string') return null;
      normalizedRole = role.toLowerCase();
      // Only functional roles may be bound to a credential. Privileged roles in
      // the map would let a leaked shared token become a superuser credential.
      if (!VALID_ROLES.has(normalizedRole) || isPrivilegedRole(normalizedRole)) return null;
    }
    // A7 (v3.12.8): optional credential-bound agent identity. Reject an
    // invalid value outright — a typo silently ignored here would leave the
    // deployment believing identity is bound when it is not.
    let boundAgentId = null;
    if (agentId !== undefined && agentId !== null) {
      boundAgentId = normalizeAgentId(agentId);
      if (!boundAgentId) return null;
    }
    // v3.22.0: optional credential-bound harness. FORMAT only — allowlist
    // membership is checked per request, so editing KANBAN_AGENT_HARNESSES can
    // never turn the whole token map malformed (which would 503 every write).
    let boundHarness = null;
    if (harness !== undefined && harness !== null) {
      boundHarness = normalizeHarnessFormat(harness);
      if (!boundHarness) return null;
    }
    const cred = { token, role: normalizedRole };
    if (boundAgentId) cred.agent_id = boundAgentId;
    if (boundHarness) cred.harness = boundHarness;
    return cred;
  };
  const map = new Map();
  for (const [project, value] of Object.entries(parsed)) {
    if (!isValidProjectId(project)) return { malformed: true };
    let creds;
    if (typeof value === 'string') {
      if (value === '') return { malformed: true };
      creds = [{ token: value, role: null }];
    } else if (value && typeof value === 'object' && !Array.isArray(value)) {
      if (typeof value.token === 'string' && Array.isArray(value.credentials)) {
        // A value carrying BOTH key shapes is two configurations in one — the
        // silent winner would be whichever branch ran first. Fail closed.
        return { malformed: true };
      }
      if (typeof value.token === 'string') {
        const cred = normalizeCredential(value.token, value.role, value.agent_id, value.harness);
        if (!cred) return { malformed: true };
        creds = [cred];
      } else if (Array.isArray(value.credentials)) {
        if (value.credentials.length === 0) return { malformed: true };
        creds = [];
        for (const entry of value.credentials) {
          const cred = entry && typeof entry === 'object' && !Array.isArray(entry)
            ? normalizeCredential(entry.token, entry.role, entry.agent_id, entry.harness)
            : null;
          if (!cred) return { malformed: true };
          creds.push(cred);
        }
      } else {
        return { malformed: true };
      }
    } else {
      return { malformed: true };
    }
    // The same token twice under one project is ambiguous — which role wins?
    // Fail closed instead of guessing.
    const seen = new Set();
    for (const cred of creds) {
      if (seen.has(cred.token)) return { malformed: true };
      seen.add(cred.token);
    }
    map.set(project, creds);
  }
  if (map.size === 0) return { malformed: true };
  // (M2, review of 5d2d4bc) One token bound to DIFFERENT roles under different
  // projects: the effective role would depend on which referenced project a
  // request names — an identity that changes with scope is exactly the kind of
  // ambiguity this parser exists to reject. Bound-vs-unbound mixing stays
  // legal (the unbound side keeps legacy header semantics, documented).
  const boundRolesByToken = new Map();
  for (const creds of map.values()) {
    for (const cred of creds) {
      if (!cred.role) continue;
      const roles = boundRolesByToken.get(cred.token) || new Set();
      roles.add(cred.role);
      boundRolesByToken.set(cred.token, roles);
    }
  }
  for (const roles of boundRolesByToken.values()) {
    if (roles.size > 1) return { malformed: true };
  }
  // A7 (v3.12.8) — same rule for identity: one token bound to DIFFERENT agent
  // ids under different projects would let its identity depend on which
  // project the request names. Absent/unbound entries are skipped, exactly like
  // the role check above (bound-vs-unbound mixing stays legal).
  const boundAgentsByToken = new Map();
  for (const creds of map.values()) {
    for (const cred of creds) {
      if (!cred.agent_id) continue;
      const agents = boundAgentsByToken.get(cred.token) || new Set();
      agents.add(cred.agent_id);
      boundAgentsByToken.set(cred.token, agents);
    }
  }
  for (const agents of boundAgentsByToken.values()) {
    if (agents.size > 1) return { malformed: true };
  }
  // v3.22.0 — same rule for a bound harness: one token, one harness.
  const boundHarnessesByToken = new Map();
  for (const creds of map.values()) {
    for (const cred of creds) {
      if (!cred.harness) continue;
      const harnesses = boundHarnessesByToken.get(cred.token) || new Set();
      harnesses.add(cred.harness);
      boundHarnessesByToken.set(cred.token, harnesses);
    }
  }
  for (const harnesses of boundHarnessesByToken.values()) {
    if (harnesses.size > 1) return { malformed: true };
  }
  return { map };
}

// B4 (v3.12.2): parseProjectTokens used to JSON.parse and re-validate the raw
// env string on EVERY call — per request on the hot paths (getAuthorizedProjects,
// the mutation guard, /api/health, the handshake). The result is memoized
// keyed on the RAW string, so a changed KANBAN_PROJECT_TOKENS (tests, config
// reload) invalidates the cache automatically via string inequality. The
// malformed sentinel is memoized too, preserving the exact error semantics.
let cachedRaw;
let cachedResult;

/** A7: opt-in strict mode — `KANBAN_REQUIRE_BOUND_CREDENTIALS=1` rejects writes from identity-unbound credentials. */
export function requireBoundCredentials() {
  return process.env.KANBAN_REQUIRE_BOUND_CREDENTIALS === '1';
}

/**
 * A7: how many configured credentials take their identity from the caller's
 * X-Agent-Id (no `agent_id` binding). Counts only — never token values. The
 * legacy single `KANBAN_AUTH_TOKEN` counts as one unbound credential.
 * @returns {{ total: number, unbound: number }}
 */
export function countUnboundCredentials(
  parsed = parseProjectTokens(),
  singleToken = process.env.KANBAN_AUTH_TOKEN
) {
  let total = 0;
  let unbound = 0;
  if (parsed && !parsed.malformed) {
    for (const creds of parsed.map.values()) {
      for (const cred of creds) {
        total += 1;
        if (!cred.agent_id) unbound += 1;
      }
    }
  }
  if (singleToken) {
    total += 1;
    unbound += 1;
  }
  return { total, unbound };
}

/** A7: one startup line (counts only) when unbound credentials exist. */
export function reportUnboundCredentials(log = console, parsed = parseProjectTokens()) {
  const { total, unbound } = countUnboundCredentials(parsed);
  if (unbound === 0) return { total, unbound };
  const strict = requireBoundCredentials();
  log.warn(
    `[kanban auth] ${unbound} of ${total} credential(s) have no agent_id binding; their writes take ` +
    `identity from the caller-declared X-Agent-Id. ` +
    (strict
      ? 'KANBAN_REQUIRE_BOUND_CREDENTIALS=1: writes from them are rejected with 403.'
      : 'Bind agent ids in KANBAN_PROJECT_TOKENS, or set KANBAN_REQUIRE_BOUND_CREDENTIALS=1 to reject them.')
  );
  return { total, unbound };
}

export function parseProjectTokens(raw = process.env.KANBAN_PROJECT_TOKENS) {
  if (raw === cachedRaw) return cachedResult;
  const result = parseProjectTokensUncached(raw);
  cachedRaw = raw;
  cachedResult = result;
  return result;
}

// D3 (v3.12.6 round 2): the idempotency namespace must key on the SAME
// credential the middleware accepted. Exporting the canonical extractor keeps
// `Authorization: Bearer <tok>` and `x-api-token: <tok>` one caller instead of
// two, and prevents every project-token caller collapsing into one bucket.
export function extractToken(req) {
  const authHeader = req.headers['authorization'];
  const apiTokenHeader = req.headers['x-api-token'];
  if (authHeader && authHeader.startsWith('Bearer ')) return authHeader.slice(7).trim();
  if (apiTokenHeader) return String(apiTokenHeader).trim();
  return null;
}

export { tokensMatch } from '../utils/constantTime.js';
import { tokensMatch } from '../utils/constantTime.js';

/**
 * Truthy `KANBAN_AUTH_LOG` enables redacted auth-failure logging. Unset/empty
 * (or the common "0"/"false") keeps the original silent behaviour.
 */
export function authLogEnabled() {
  const flag = process.env.KANBAN_AUTH_LOG;
  if (flag === undefined || flag === '') return false;
  return flag !== '0' && flag.toLowerCase() !== 'false';
}

/**
 * Emits a REDACTED auth-failure line: method, path, caller agent_id, and the
 * reason — never the token, the Authorization header, or any secret bytes.
 */
function logAuthFailure(req, status, reason) {
  if (!authLogEnabled()) return;
  const agentId = req.caller?.agent_id || 'anonymous';
  console.warn(
    `[kanban auth failure] ${status} on ${req.method} ${req.originalUrl} ` +
    `(agent: ${agentId}) reason: ${reason}`
  );
}

/**
 * §2.3c (ENH-01) — optional read authentication.
 *
 * Reads (GET/SSE) are open by design: the board is a public-read observability
 * viewport. `KANBAN_READ_AUTH=token` closes that: every read must then present
 * either the usual bearer token OR a short-lived single-use stream ticket (the
 * latter exists because EventSource cannot set headers). Unset/empty/"off"/"0"/
 * "false" keeps reads open, so existing deployments are unaffected.
 */
export function readAuthEnabled(raw = process.env.KANBAN_READ_AUTH) {
  if (raw === undefined || raw === null) return false;
  const value = String(raw).trim().toLowerCase();
  if (value === '' || value === 'off' || value === '0' || value === 'false') return false;
  return true;
}

/**
 * Paths that must stay readable even when KANBAN_READ_AUTH=token: liveness
 * probes are consumed by the platform's healthcheck and by the client's version
 * chip, neither of which can hold a write token. The auth handshake router is
 * mounted before this middleware already.
 */
function isProbePath(req) {
  const p = req.path || '';
  return p === '/api/health' || p === '/healthz' ||
    p.startsWith('/api/health/') || p.startsWith('/healthz/');
}

/**
 * §2.11 — Returns authorized project scope for a caller:
 *   - '*' if caller presents admin token (KANBAN_ADMIN_TOKEN) or global board token (KANBAN_AUTH_TOKEN)
 *   - Set<string> of project names if caller presents a project-scoped token or session token
 *   - null if unauthenticated or invalid token
 */
export function getAuthorizedProjects(req) {
  // Deep-review: must be computed at most ONCE per request — the stream-ticket
  // path CONSUMES a single-use ticket on its first verification, so a second
  // call (e.g. middleware-stash + authorizeRead) would discard it.
  if (req._authorizedProjects !== undefined) return req._authorizedProjects;
  const computed = computeAuthorizedProjects(req);
  req._authorizedProjects = computed;
  return computed;
}

function computeAuthorizedProjects(req) {
  // A stream ticket only authorises the SSE read it was minted for: ignore it
  // on any other method or route, so it can never override a credential's role.
  const ticketRoute = (req.path || '').replace(/\/+$/, '').toLowerCase() === '/api/events';
  const ticketAllowed = ticketRoute && (req.method === 'GET' || req.method === 'HEAD');
  const ticket = ticketAllowed && typeof req.query?.ticket === 'string' ? req.query.ticket : null;
  if (ticket) {
    const scope = verifyStreamTicket(ticket);
    if (scope && scope.master_until !== null) {
      // A master ticket proves the unlock, not a board credential: it opens
      // card details on this one stream and confers no project scope or role.
      req._masterTicket = { exp: scope.master_until };
      return null;
    }
    if (scope) {
      // NOTE: this REPLACES req.caller. Any caller writing the result onto
      // req.caller must evaluate this function into a local first (see the
      // read path in createAuthMiddleware).
      req.caller = {
        ...req.caller,
        role: scope.role ?? req.caller.role,
        ...(scope.agent_id ? { agent_id: scope.agent_id } : {}),
      };
      // A multi-project ticket reads exactly its set (checked FIRST: its
      // `project` is null, which must never fall through to '*').
      if (Array.isArray(scope.projects)) return new Set(scope.projects);
      if (scope.project) return new Set([scope.project]);
      return '*';
    }
  }

  const providedToken = extractToken(req);
  if (!providedToken) return null;

  const adminToken = process.env.KANBAN_ADMIN_TOKEN;
  if (adminToken && tokensMatch(providedToken, adminToken)) {
    return '*';
  }

  const session = verifySessionToken(providedToken);
  if (session) {
    if (session.role === 'admin') return '*';
    if (session.project) return new Set([session.project]);
    return new Set();
  }

  const projectTokens = parseProjectTokens();
  if (projectTokens?.map) {
    const authorized = new Set();
    for (const [project, creds] of projectTokens.map.entries()) {
      if (creds.some((cred) => tokensMatch(providedToken, cred.token))) {
        authorized.add(project);
      }
    }
    if (authorized.size > 0) return authorized;
  }

  const requiredToken = process.env.KANBAN_AUTH_TOKEN;
  if (requiredToken && tokensMatch(providedToken, requiredToken)) {
    return '*';
  }

  return null;
}

/**
 * Authorizes a read when read-auth is on: either a valid bearer token (session,
 * per-project, admin or global) or a single-use stream ticket in `?ticket=`.
 */
function authorizeRead(req) {
  return getAuthorizedProjects(req) !== null;
}

/**
 * §2.10 — does this request present a credential the board accepts?
 *
 * `isProbePath` deliberately exempts `/api/health` from read auth, so an
 * anonymous caller reaches that route even when `KANBAN_READ_AUTH=token` is on.
 * The route needs to tell an identified caller from an anonymous one on its own,
 * because the middleware has already waved it through: this is that check.
 *
 * It only *identifies*; it never rejects. A `false` result must not be treated
 * as an auth failure anywhere — callers use it to decide how much of a response
 * to disclose, not whether to serve one.
 *
 * Side effect matches the middleware's: on success `req.caller.role` may be
 * refined from a stream ticket. No failure is recorded here; a route that must
 * count a wrong token as a strike calls `chargeInvalidReadToken` as well.
 */
export function hasReadCredential(req) {
  return authorizeRead(req);
}

/**
 * 3.18.1 — failed-auth strikes for the identify-only routes that sit outside
 * the read check (`GET /api/auth/details`, mounted before this middleware, and
 * `GET /api/health`, a probe path). Both answer a valid and an invalid token
 * differently by design, so on a board that gates reads
 * (`KANBAN_READ_AUTH=token`) they would let a caller test token guesses that an
 * ordinary read counts as strikes. This charges exactly what such a read would:
 *
 *   - read auth off, or no bearer / `x-api-token` presented: nothing (an
 *     anonymous caller and every health probe that sends no token are
 *     untouched; on an open board an invalid token is just an anonymous read).
 *   - past the hard cap: 429, as the middleware refuses any credential-checked
 *     read up front.
 *   - a token that is not a board credential, with no valid unlock: one strike,
 *     and the failed-auth 429 once the address is over budget. Below the
 *     budget the route still answers normally (its documented body).
 *   - a valid token, or a valid `X-Kanban-Unlock` (which opens reads on its
 *     own): nothing.
 *
 * Returns true when it has answered the request (429); the caller then stops.
 */
export function chargeInvalidReadToken(req, res) {
  if (!readAuthEnabled()) return false;
  if (!extractToken(req)) return false;
  const hardCapRetry = authHardCapExceeded(req);
  if (hardCapRetry !== null) {
    sendAuthThrottled(res, hardCapRetry);
    return true;
  }
  if (getAuthorizedProjects(req) !== null) return false;
  if (requestUnlock(req) !== null) return false;
  logAuthFailure(req, 401, 'invalid-token');
  const retryAfter = authFailuresExceeded(req);
  recordAuthFailure(req);
  if (retryAfter !== null) {
    sendAuthThrottled(res, retryAfter);
    return true;
  }
  return false;
}

/**
 * Is `token` a credential this board accepts (session, per-project, admin or
 * shared)? Identifies only: never rejects, never records an auth failure. The
 * unlock endpoint uses it to tell "an API token typed into the header box"
 * from "a wrong master password", so the former is not counted as a guess.
 */
export function isKnownCredential(token) {
  if (typeof token !== 'string' || token === '') return false;
  const adminToken = process.env.KANBAN_ADMIN_TOKEN;
  if (adminToken && tokensMatch(token, adminToken)) return true;
  if (verifySessionToken(token)) return true;
  const projectTokens = parseProjectTokens();
  if (projectTokens?.map) {
    for (const creds of projectTokens.map.values()) {
      if (creds.some((cred) => tokensMatch(token, cred.token))) return true;
    }
  }
  const requiredToken = process.env.KANBAN_AUTH_TOKEN;
  return Boolean(requiredToken) && tokensMatch(token, requiredToken);
}

/**
 * Card-detail access for a READ. With no master password configured, details
 * are open to every reader, exactly as before. With one, a reader needs either
 * a board credential (which already authorises full reads) or the master
 * unlock. Returns `{ access, until }`; `until` is the epoch-ms at which a
 * master-only access lapses (null when it does not), for long-lived streams.
 */
export function resolveDetailAccess(req) {
  if (!masterPasswordConfigured()) return { access: true, until: null };
  if (getAuthorizedProjects(req) !== null) return { access: true, until: null };
  const unlock = requestUnlock(req);
  if (unlock) return { access: true, until: unlock.exp };
  return { access: false, until: null };
}

/**
 * The unlock saves colours for the board-wide palette (no project named) or
 * for a project that already EXISTS. It must not be a way to create settings
 * rows under arbitrary new project names, through any channel the request can
 * name a project in (query, header, body).
 */
function unlockMaySaveColours(req) {
  const referenced = referencedProjects(req);
  if (referenced.length === 0) return true;
  const existing = new Set(getProjectSummaries().map((s) => s.project));
  return referenced.every((p) => typeof p === 'string' && (p === defaultProjectName() || existing.has(p)));
}

/** PUT /api/settings (any casing, trailing slashes): the one master write. */
function isColourSaveRoute(req) {
  if (req.method !== 'PUT') return false;
  return (req.path || '').replace(/\/+$/, '').toLowerCase() === '/api/settings';
}

/** Upper bound on a caller-declared value echoed into a log/audit line. */
export const DECLARED_LABEL_MAX_LENGTH = 64;

/**
 * Renders a caller-declared value (agent id, role) for interpolation into a
 * console line and an audit `reason`. Control characters are removed first —
 * a newline or CR in `X-Agent-Id` / a body `agent_id` would otherwise let the
 * caller forge an extra log line (e.g. a fake `[kanban audit]` entry) — then the
 * value is capped at 64 characters, and backslashes/quotes are escaped so the
 * surrounding quoting cannot be broken. Never returns an empty string.
 */
export function sanitizeDeclaredLabel(value) {
  const raw = typeof value === 'string' ? value : '';
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
    .slice(0, DECLARED_LABEL_MAX_LENGTH)
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'");
  return cleaned === '' ? 'none' : cleaned;
}

/**
 * v3.8.0 — a caller-declared `X-Agent-Role` header disagreed with the role the
 * presented credential carries. The request is served with the CREDENTIAL's
 * role (the header cannot win), and the disagreement is made observable: one
 * redacted console line and a `role_binding_mismatch` audit entry. This is not
 * an auth failure — the caller proved identity — so it never touches the
 * failed-auth rate limiter.
 */
export function emitRoleBindingMismatch(req, declared, bound, scope) {
  const agentId = req.caller?.agent_id || 'anonymous';
  const declaredLabel = sanitizeDeclaredLabel(declared);
  console.warn(
    `[kanban auth] role_binding_mismatch on ${req.method} ${req.originalUrl} ` +
    `(project: ${scope || defaultProjectName()}, agent: ${agentId}) ` +
    `declared: '${declaredLabel}' — serving with credential-bound role '${bound}'`
  );
  emitAudit({
    ts: new Date().toISOString(),
    kind: 'role_binding_mismatch',
    project: scope || defaultProjectName(),
    task: null,
    actor: agentId,
    reason: `declared '${declaredLabel}' conflicts with credential-bound role '${bound}'`,
  });
}

/**
 * ADR-006 — one agent presented BOUND credentials for more than one role on
 * this project. The request is served normally: the signal is a REVIEW PROMPT,
 * not a violation, and the server cannot judge intent (an orchestrator, a CI
 * runner, or an agent doing planner+builder work all cross legitimately).
 *
 * Emitted only when `KANBAN_ROLE_CROSSING_AUDIT` is enabled — the default is
 * OFF, so a deployment that has not opted in behaves exactly as before.
 * Never an auth failure, so it never touches the failed-auth rate limiter.
 */
export function emitRoleCrossing(req, roles, scope) {
  const agentId = req.caller?.agent_id || 'anonymous';
  const roleList = Array.from(roles).sort().join(', ');
  console.warn(
    `[kanban auth] role_crossing on ${req.method} ${req.originalUrl} ` +
    `(project: ${scope || defaultProjectName()}, agent: ${agentId}) ` +
    `agent presented bound credentials for roles: ${roleList}`
  );
  emitAudit({
    ts: new Date().toISOString(),
    kind: 'role_crossing',
    project: scope || defaultProjectName(),
    task: null,
    actor: agentId,
    reason: `agent presented bound credentials for roles: ${roleList}`,
  });
}

/**
 * A7 (v3.12.8) — a caller-declared `X-Agent-Id` (or, for privileged callers, a
 * body `agent_id`) disagreed with the agent identity the presented credential
 * carries. Mirrors `role_binding_mismatch`: the request is SERVED with the
 * credential-bound identity (the declaration can never win), and the
 * disagreement becomes observable — one redacted console line plus an
 * `identity_binding_mismatch` audit entry. Never an auth failure, so it never
 * touches the failed-auth rate limiter. Never echoes a token value.
 */
export function emitIdentityBindingMismatch(req, declared, bound, scope, channel = 'header') {
  const scopeName = scope || defaultProjectName();
  // A caller can put ANYTHING in the declared channel (the header for an
  // unprivileged caller, header or body for a privileged one). Sanitize before
  // interpolation so a newline cannot forge a second log line and a >64-char
  // value cannot flood the audit reason. The bound id is credential-validated
  // but is rendered through the same helper for one consistent shape.
  const declaredLabel = sanitizeDeclaredLabel(declared);
  const boundLabel = sanitizeDeclaredLabel(bound);
  console.warn(
    `[kanban auth] identity_binding_mismatch on ${req.method} ${req.originalUrl} ` +
    `(project: ${scopeName}, agent: ${boundLabel}) ` +
    `declared ${channel}: '${declaredLabel}' — serving with credential-bound agent_id '${boundLabel}'`
  );
  emitAudit({
    ts: new Date().toISOString(),
    kind: 'identity_binding_mismatch',
    project: scopeName,
    task: null,
    actor: bound,
    reason: `declared ${channel} '${declaredLabel}' conflicts with credential-bound agent_id '${boundLabel}'`,
  });
}

/** The caller-declared X-Agent-Id header, trimmed, or null. Never the body. */
function declaredHeaderIdentity(req) {
  const value = req.headers?.['x-agent-id'];
  const first = Array.isArray(value) ? value[0] : value;
  if (typeof first !== 'string') return null;
  const trimmed = first.trim();
  return trimmed === '' ? null : trimmed;
}

/** A body-declared `agent_id`, trimmed, or null. Advisory only (see A7). */
function declaredBodyIdentity(req) {
  const value = req.body?.agent_id;
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

/**
 * Resolves `req.caller.agent_id` / `req.caller.agentSource` from the credential
 * that proved the request and the identity the caller declared.
 *
 * A7 (v3.12.8) precedence:
 *   1. credential-bound agent_id (project credential or session) ALWAYS wins;
 *      a conflicting header/body declaration is audited, never honored.
 *   2. an UNBOUND credential keeps the documented legacy header semantics, but
 *      for a NON-privileged caller the body `agent_id` is no longer identity —
 *      that fallback was the spoofing path. Only X-Agent-Id is accepted.
 *   3. privileged callers (admin token / privileged session / legacy global
 *      token with a privileged header role) may still assert via header or body.
 *
 * `audit` is false on reads: binding is silent there so a misconfigured reader
 * cannot flood the audit log on every poll.
 */
function bindCallerIdentity(req, {
  boundAgentId = null,
  privileged = false,
  source = 'header',
  scope = null,
  audit = true,
} = {}) {
  const headerId = declaredHeaderIdentity(req);
  const bodyId = declaredBodyIdentity(req);

  if (boundAgentId) {
    if (audit && headerId && headerId !== boundAgentId) {
      emitIdentityBindingMismatch(req, headerId, boundAgentId, scope, 'header');
    }
    if (audit && bodyId && bodyId !== boundAgentId) {
      emitIdentityBindingMismatch(req, bodyId, boundAgentId, scope, 'body');
    }
    req.caller.agent_id = boundAgentId;
    req.caller.agentSource = source; // 'credential' | 'session'
    return boundAgentId;
  }

  if (privileged) {
    req.caller.agent_id = headerId ?? bodyId ?? null;
    req.caller.agentSource = source; // 'admin_token' | 'session' | 'header'
    return req.caller.agent_id;
  }

  // A7: the body is never identity for a non-privileged caller.
  req.caller.agent_id = headerId;
  req.caller.agentSource = headerId ? 'header' : null;
  return req.caller.agent_id;
}

/**
 * Read-path credential resolution, used only to bind identity. Mirrors the
 * middleware's precedence (admin, session, per-project, global). Returns null
 * when no token is presented (anonymous reads have no identity to bind).
 */
function resolveReadCredential(req) {
  const providedToken = extractToken(req);
  if (!providedToken) return null;

  const adminToken = process.env.KANBAN_ADMIN_TOKEN;
  if (adminToken && tokensMatch(providedToken, adminToken)) {
    return { boundAgentId: null, privileged: true, source: 'admin_token' };
  }
  const session = verifySessionToken(providedToken);
  if (session) {
    return {
      boundAgentId: session.agent_id || null,
      privileged: isPrivilegedRole(session.role),
      source: 'session',
    };
  }
  const projectTokens = parseProjectTokens();
  if (projectTokens?.map) {
    for (const creds of projectTokens.map.values()) {
      const match = creds.find((cred) => tokensMatch(providedToken, cred.token));
      if (match) {
        return {
          boundAgentId: match.agent_id || null,
          privileged: false,
          source: 'credential',
        };
      }
    }
  }
  return { boundAgentId: null, privileged: false, source: 'header' };
}

function rejectUnboundCredential(req, res) {
  logAuthFailure(req, 403, 'unbound-credential');
  return res.status(403).json({
    error: 'Forbidden: this deployment requires credentials bound to an agent_id for writes',
  });
}

export function createAuthMiddleware() {
  return (req, res, next) => {
    // ENH-09: failed auth attempts are rate-limited per client IP at each
    // failure point (rejectFailedAuth), not up front: while an address is over
    // budget a request whose credential validates is still served, and only
    // requests that would fail authentication get the 429. Past the hard cap
    // (AUTH_HARD_CAP_MULTIPLIER x limit) every credential-checked request from
    // the address is refused up front until the window ends. Open reads carry
    // no credential check and are never refused here.
    const credentialChecked =
      ['POST', 'PATCH', 'PUT', 'DELETE'].includes(req.method) ||
      (readAuthEnabled() && !isProbePath(req));
    if (credentialChecked) {
      const hardCapRetry = authHardCapExceeded(req);
      if (hardCapRetry !== null) return sendAuthThrottled(res, hardCapRetry);
    }

    // Extract the CALLER-DECLARED assertions only. They are advisory: a
    // credential-bound role/identity always overrides them, and a body role is
    // rejected downstream (v3.8.0 Phase 2). The provisional agent_id is
    // header-only so an anonymous/legacy failure log can never echo a body-
    // supplied spoof as if it were identity.
    const declaredAgentId = declaredHeaderIdentity(req);
    const rawRole = req.headers['x-agent-role'] || null;
    const role = typeof rawRole === 'string' ? rawRole.toLowerCase() : null;
    // v3.22.0: the declared harness. On a read an invalid value is silently
    // dropped (a read never 400s on it); on a mutation it is a client error.
    const declaredHarness = readDeclaredHarness(req);
    req.caller = { agent_id: declaredAgentId, role, harness: declaredHarness.harness ?? null };

    const isMutation = ['POST', 'PATCH', 'PUT', 'DELETE'].includes(req.method);
    if (isMutation && declaredHarness.invalid) {
      // A plain validation error, NOT an auth failure: no rejectFailedAuth, no
      // failed-auth strike. Answered before any branch below runs, so nothing
      // can be written with an invalid declaration on any path.
      return rejectInvalidHarness(res);
    }
    if (!isMutation) {
      // Deep-review (auth P2): attach the caller's AUTHORIZED PROJECTS to every
      // read, not only when read-auth is on — item reads, metrics, milestones,
      // audit and SSE clamp against it. getAuthorizedProjects returns null for
      // anonymous/admin/global/unscoped credentials (reads stay open).
      //
      // 3.18.1: resolve into a local FIRST. On `/api/events` with `?ticket=`,
      // getAuthorizedProjects REPLACES req.caller (the ticket's role/agent), and
      // `req.caller.authorizedProjects = getAuthorizedProjects(req)` evaluates
      // `req.caller` before the call — the scope landed on the discarded object
      // and a project-scoped ticket streamed every project.
      const scope = getAuthorizedProjects(req);
      req.caller.authorizedProjects = scope;
      // Master password: decide ONCE per read whether this caller may see card
      // details. Routes and the SSE stream only consult these two fields.
      const detail = resolveDetailAccess(req);
      req.caller.detailAccess = detail.access;
      req.caller.detailUntil = detail.until;
      // A7: identify the reader from the credential too (silently — a read has
      // no attribution consequence, and auditing every poll would flood).
      const readCred = resolveReadCredential(req);
      if (readCred) bindCallerIdentity(req, { ...readCred, audit: false });
      if (!readAuthEnabled() || isProbePath(req)) return next();
      // The master unlock is a read credential in its own right: on a board
      // that gates reads, the owner's password still opens the (read-only) view.
      if (!authorizeRead(req) && requestUnlock(req) === null) {
        logAuthFailure(req, 401, 'read-auth-required');
        return rejectFailedAuth(req, res, 401, {
          error: 'Unauthorized: read access requires a valid token or stream ticket',
        });
      }
      return next();
    }

    // The ONE write the master unlock may perform: saving column colours. The
    // match is on method + exact route, so the unlock can never reach a task
    // mutation, a claim, a delete/purge or an admin operation. The caller gets
    // no functional or privileged role and no agent identity; the payload is
    // still validated by the store's colour validation.
    if (isColourSaveRoute(req) && requestUnlock(req) !== null && unlockMaySaveColours(req)) {
      req.caller = {
        agent_id: null,
        role: 'master',
        roleSource: 'master_unlock',
        privileged: false,
        adminCredential: false,
        masterUnlock: true,
        harness: null,
      };
      return next();
    }

    const projectTokens = parseProjectTokens();
    if (projectTokens?.malformed) {
      console.error('[kanban auth] KANBAN_PROJECT_TOKENS is malformed; refusing mutation');
      return res.status(503).json({
        error: 'Mutating API is unavailable until KANBAN_PROJECT_TOKENS is valid JSON',
      });
    }

    const requiredToken = process.env.KANBAN_AUTH_TOKEN;
    const sessionEnabled = authSecret() !== null;
    if (!projectTokens && !requiredToken && !sessionEnabled && !process.env.KANBAN_ADMIN_TOKEN) {
      console.error('[kanban auth] no auth mechanism is configured; refusing mutation');
      return res.status(503).json({
        error: 'Mutating API is unavailable until an auth token is configured',
      });
    }

    const providedToken = extractToken(req);
    const unauthorized = () => {
      logAuthFailure(req, 401, 'invalid-token');
      return rejectFailedAuth(req, res, 401, {
        error: 'Unauthorized: valid token required for mutating operations',
      });
    };
    if (!providedToken) return unauthorized();

    /**
     * §2.3b (SEC-02, v2.5.2): the asserted `X-Agent-Role` is caller-declared and
     * must NEVER confer a destructive privilege on its own. Destructive
     * operations (task delete / purge) additionally require `caller.privileged`,
     * which is DERIVED from the credential that proved the request, not from
     * the header: the admin token, or a session token whose server-issued role
     * is privileged. A8: this holds in every mode — in legacy single-token
     * mode a declared header role still drives the non-destructive role gates
     * (stage transitions etc.), but delete/purge/trash restore/hard-delete
     * require `caller.adminCredential`, which only the admin token or a
     * privileged session sets. Project tokens never confer privileged ops.
     */
    const adminToken = process.env.KANBAN_ADMIN_TOKEN;

    /**
     * The admin token (KANBAN_ADMIN_TOKEN) spans every project and derives role
     * 'admin'. Shared by the per-project and the single-token configurations.
     * A8: `adminCredential` marks a credential-derived destructive privilege —
     * the only thing delete/purge/trash restore/hard-delete accept.
     */
    const serveAsAdmin = (scopes) => {
      req.caller.adminCredential = true;
      req.caller.privileged = true;
      // v3.8.0: the admin token DERIVES its role from the credential — 'admin'
      // is what the credential says, never what the header asserts.
      if (role && role !== 'admin') {
        emitRoleBindingMismatch(req, role, 'admin', scopes[0] || undefined);
      }
      req.caller.role = 'admin';
      req.caller.roleSource = 'admin_token';
      // A7: privileged — may assert identity via header or body.
      const adminAgentId = bindCallerIdentity(req, {
        boundAgentId: null,
        privileged: true,
        source: 'admin_token',
        scope: scopes[0],
      });
      // Admin token spans every project — intended superuser behaviour, but
      // kept observable. Emit a distinct audit entry so admin usage is
      // distinguishable from ordinary per-project writes in the audit log.
      const scopesStr = scopes.length > 0 ? scopes.join(',') : defaultProjectName();
      console.warn(
        `[kanban auth] ADMIN write on ${req.method} ${req.originalUrl} ` +
        `(project: ${scopesStr}, agent: ${adminAgentId || 'anonymous'}) role: admin`
      );
      emitAudit({
        ts: new Date().toISOString(),
        kind: 'admin_write',
        project: scopes.length > 0 ? scopes[0] : defaultProjectName(),
        task: null,
        actor: adminAgentId || 'admin',
        reason: 'admin_token',
      });
    };

    // Session-token path. A valid HMAC session token carries its own role and
    // project; authenticate against those without consulting a server-side
    // session table. Falls through to the static-token paths below on failure,
    // so the legacy KANBAN_AUTH_TOKEN / KANBAN_PROJECT_TOKENS path is unchanged.
    const session = verifySessionToken(providedToken);
    if (session) {
      req.caller.role = session.role;
      req.caller.roleSource = 'session';
      const sessionPrivileged = isPrivilegedRole(session.role);
      req.caller.privileged = sessionPrivileged;
      // A8: a session's server-issued privileged role is credential-derived.
      req.caller.adminCredential = sessionPrivileged;
      const referenced = referencedProjects(req);
      const scopes = referenced.length > 0 ? referenced : [defaultProjectName()];
      for (const scope of scopes) {
        if (scope !== session.project) {
          logAuthFailure(req, 403, `session-token not valid for project '${scope}'`);
          return rejectFailedAuth(req, res, 403, {
            error: `Forbidden: token is not authorized for project '${scope}'`,
          });
        }
      }
      // A7: a session minted from an identity-bound credential carries that
      // identity; it outranks anything the caller declares now.
      if (requireBoundCredentials() && !sessionPrivileged && !session.agent_id) {
        return rejectUnboundCredential(req, res);
      }
      bindCallerIdentity(req, {
        boundAgentId: session.agent_id || null,
        privileged: sessionPrivileged,
        source: 'session',
        scope: scopes[0],
      });
      // v3.22.0: a session minted from a harness-bound credential carries it.
      if (!bindCallerHarness(req, declaredHarness.harness, session.harness || null, scopes[0])) {
        return rejectInvalidHarness(res, 'credential-bound harness');
      }
      return next();
    }

    // v3.22.0: the harness a project credential binds (if any), settled at the
    // final successful exit below.
    let credentialHarness = null;
    let harnessScope = null;

    if (projectTokens) {
      // §2.3 per-project isolation. Authorize against EVERY project the request
      // references, not one resolved "effective" value: the store lets a body
      // `project` outrank `?project=`, so checking a single channel would let a
      // token for project A create a task in project B.
      const referenced = referencedProjects(req);
      const scopes = referenced.length > 0 ? referenced : [defaultProjectName()];

      // An admin token, when configured, spans every project.
      const isAdmin = adminToken ? tokensMatch(providedToken, adminToken) : false;

      if (!isAdmin) {
        // First token match wins for binding resolution; v3.8.0 map values are
        // credential arrays, so the same token under two projects resolves its
        // role from the first referenced project — document in operator manual.
        let binding = null;
        let bindingScope = null;
        for (const scope of scopes) {
          const expected = projectTokens.map.get(scope);
          const matched = expected?.find((cred) => tokensMatch(providedToken, cred.token));
          if (!matched) {
            logAuthFailure(req, 403, `token not valid for project '${scope}'`);
            return rejectFailedAuth(req, res, 403, {
              error: `Forbidden: token is not authorized for project '${scope}'`,
            });
          }
          if (!binding) {
            binding = matched;
            bindingScope = scope;
          }
        }
        if (requireBoundCredentials() && !binding.agent_id) {
          return rejectUnboundCredential(req, res);
        }
        credentialHarness = binding.harness || null;
        harnessScope = bindingScope;
        // A per-project token is by-convention a worker credential: functional
        // roles (builder/reviewer/tester) stay assertable, privileged ops do not.
        req.caller.privileged = false;
        req.caller.adminCredential = false;
        // A7 (v3.12.8): bind identity BEFORE the role-mismatch emission. Both
        // audits interpolate req.caller.agent_id as their actor, and identity
        // binding is what settles it — running it afterwards left the
        // role_binding_mismatch entry attributed to whatever the caller had
        // declared instead of the credential-bound id that actually served the
        // request. Identity binding is independent of role binding: a
        // credential may bind a role, an agent id, both, or neither.
        bindCallerIdentity(req, {
          boundAgentId: binding.agent_id || null,
          privileged: false,
          source: 'credential',
          scope: bindingScope,
        });
        if (binding.role) {
          // v3.8.0: the role comes from the credential. A conflicting header is
          // ignored and audited — it can neither escalate nor downgrade.
          if (role && role !== binding.role) {
            emitRoleBindingMismatch(req, role, binding.role, bindingScope);
          }
          req.caller.role = binding.role;
          req.caller.roleSource = 'credential';
          // ADR-006: note the bound role this agent presented. When the same
          // agent presents a DIFFERENT bound role on this project, the signal
          // fires — a review prompt, never a rejection. Disabled by default.
          // A7: prefer the credential-bound identity; the declared header is the
          // fallback for identity-unbound (legacy) credentials.
          const crossingAgentId = binding.agent_id || declaredAgentId;
          const crossing = noteRolePresentation(bindingScope, crossingAgentId, binding.role);
          if (crossing?.crossing) {
            emitRoleCrossing(req, crossing.roles, bindingScope);
          }
        } else if (role) {
          // Legacy unbound credential keeps the historical header semantics.
          req.caller.roleSource = 'header';
        }
      } else {
        serveAsAdmin(scopes);
      }
    } else if (adminToken && tokensMatch(providedToken, adminToken)) {
      // A8: the admin token is honoured in single-token mode too, so a
      // single-token deployment has a credential for destructive operations.
      const referenced = referencedProjects(req);
      serveAsAdmin(referenced.length > 0 ? referenced : [defaultProjectName()]);
    } else if (!tokensMatch(providedToken, requiredToken)) {
      return unauthorized();
    } else {
      // Legacy single-token (KANBAN_AUTH_TOKEN) deployment: no credential map,
      // so identity stays caller-asserted. A privileged header role keeps the
      // historical body fallback; everyone else is header-only (A7). A8: a
      // declared role never confers DESTRUCTIVE privilege — that needs the
      // admin token or a privileged session — but it still drives stage
      // transitions and the other non-destructive role gates here.
      req.caller.adminCredential = false;
      if (requireBoundCredentials()) return rejectUnboundCredential(req, res);
      const referenced = referencedProjects(req);
      bindCallerIdentity(req, {
        boundAgentId: null,
        privileged: isPrivilegedRole(req.caller.role),
        source: 'header',
        scope: referenced[0],
      });
    }

    // Validate the RESOLVED role (credential-bound or header-declared), not the
    // raw declaration — a bound credential is valid even when the header is
    // absent or garbled, because the credential is the authority.
    const effectiveRole = req.caller.role;
    if (!effectiveRole || !VALID_ROLES.has(effectiveRole)) {
      logAuthFailure(req, 403, `invalid-role (role: ${effectiveRole || 'missing'})`);
      return rejectFailedAuth(req, res, 403, {
        error: 'A valid agent role is required for mutating operations',
      });
    }

    if (!bindCallerHarness(req, declaredHarness.harness, credentialHarness, harnessScope)) {
      return rejectInvalidHarness(res, 'credential-bound harness');
    }
    next();
  };
}
