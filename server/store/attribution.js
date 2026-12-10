/**
 * v3.22.0 — harness attribution helpers.
 *
 * Every write a caller makes records WHO (agent_id), in WHICH ROLE and from
 * WHICH HARNESS (Claude Code, Codex CLI, Antigravity, ...). The harness is the
 * value the auth middleware validated into `caller.harness` (credential-bound
 * or a validated `X-Agent-Harness` header), or null.
 *
 * These fields are SERVER-OWNED, exactly like `stage_owners` / `agent_logs`:
 * createTask builds its record from an explicit literal and patchTask applies
 * an allowlist, so a request body can never set them. Only the store's own
 * write paths call into this module.
 */
import { escapeHtml } from '../utils/sanitize.js';

/** The caller's role/harness as recorded on a card (null when absent). */
export function callerRole(caller) {
  const role = caller && typeof caller.role === 'string' ? caller.role.toLowerCase() : null;
  return role || null;
}

export function callerHarness(caller) {
  const harness = caller && typeof caller.harness === 'string' ? caller.harness : null;
  return harness || null;
}

/**
 * Records the acting agent AND harness for a stage. `stage_owners` and
 * `stage_harnesses` are always written as a pair: a transition by a caller
 * with no harness DELETES that stage's harness, so an earlier actor's harness
 * can never be left standing next to a new owner.
 */
export function recordStageActor(candidate, status, agentId, harness) {
  const owners = candidate.stage_owners && typeof candidate.stage_owners === 'object'
    ? candidate.stage_owners
    : {};
  candidate.stage_owners = { ...owners, [status]: agentId };
  const harnesses = candidate.stage_harnesses && typeof candidate.stage_harnesses === 'object'
    ? { ...candidate.stage_harnesses }
    : {};
  if (harness) harnesses[status] = harness;
  else delete harnesses[status];
  candidate.stage_harnesses = harnesses;
}

/** `last_actor`: the most recent caller-attributed write on the card. */
export function setLastActor(candidate, caller, agentId = null) {
  const id = agentId ?? (caller && typeof caller.agent_id === 'string' ? caller.agent_id : null);
  candidate.last_actor = {
    agent_id: id ? escapeHtml(id) : null,
    role: callerRole(caller),
    harness: callerHarness(caller),
  };
}

/** The attribution keys a caller-written `agent_logs` entry carries. */
export function logAttribution(caller) {
  return { role: callerRole(caller), harness: callerHarness(caller) };
}

/** Migrates legacy status keys of `stage_harnesses` (BUILDING -> IN_PROGRESS ...). */
export function migrateStageHarnessKeys(t, normalizeStatus) {
  if (!t.stage_harnesses || typeof t.stage_harnesses !== 'object') return;
  const migrated = {};
  for (const [k, v] of Object.entries(t.stage_harnesses)) {
    migrated[normalizeStatus(k) || k] = v;
  }
  t.stage_harnesses = migrated;
}

/**
 * Does a card involve `harness`? True when any stage was entered from it or
 * the last actor used it. Shared by `GET /api/tasks?harness=`.
 */
export function taskMatchesHarness(task, harness) {
  if (!task || typeof harness !== 'string' || harness === '') return false;
  const wanted = harness.trim().toLowerCase();
  if (task.last_actor && task.last_actor.harness === wanted) return true;
  const map = task.stage_harnesses;
  if (map && typeof map === 'object') {
    for (const value of Object.values(map)) {
      if (value === wanted) return true;
    }
  }
  return false;
}
