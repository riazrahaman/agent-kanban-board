/**
 * Additive per-claim run history ledger.
 *
 * Whenever an active `claim_id` closes (hand-off, demotion/release, reaper
 * reclaim including circuit-breaker trips, or transition to DONE), one compact
 * summary row is appended to `task.runs` (bounded inline, older rows spilled to
 * `<datadir>/spill/<project>/<taskId>.runs.jsonl`).
 *
 * Purely additive: never modifies `agent_logs`, `comments`, their `<id>.jsonl`
 * spill sidecars, `stage_owners`, `stage_harnesses`, `last_actor`,
 * `reclaim_count`, or `claim_id`.
 */
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { spillDir } from './store/core.js';

export const RUN_OUTCOMES = Object.freeze(['handed_off', 'reclaimed', 'released', 'done']);
const RUN_OUTCOME_SET = new Set(RUN_OUTCOMES);

export const RUNS_INLINE_CAP = 50;

/**
 * Sidecar path for spilled run rows of a task. Uses a distinct `.runs.jsonl`
 * suffix so the existing `<taskId>.jsonl` log/comment sidecar is untouched.
 */
export function runsSpillFile(project, taskId) {
  return path.join(spillDir(project), `${taskId}.runs.jsonl`);
}

/**
 * Appends one run row as a JSON line to the task's `.runs.jsonl` sidecar.
 */
export async function appendRunSpill(project, taskId, row) {
  const dir = spillDir(project);
  await mkdir(dir, { recursive: true });
  const line = JSON.stringify(row) + '\n';
  await writeFile(runsSpillFile(project, taskId), line, { encoding: 'utf-8', flag: 'a' });
}

/**
 * Reads all spilled run rows for a task (oldest-first). Returns [] if none.
 */
export async function readRunSpill(project, taskId) {
  const fp = runsSpillFile(project, taskId);
  if (!existsSync(fp)) return [];
  try {
    const raw = await readFile(fp, 'utf-8');
    return raw
      .split('\n')
      .filter((l) => l.trim())
      .map((l) => JSON.parse(l));
  } catch {
    return [];
  }
}

/**
 * Counts lines in the task's `.runs.jsonl` sidecar without parsing JSON.
 */
export async function countRunSpill(project, taskId) {
  const fp = runsSpillFile(project, taskId);
  if (!existsSync(fp)) return 0;
  try {
    const raw = await readFile(fp, 'utf-8');
    return raw.split('\n').filter((l) => l.trim()).length;
  } catch {
    return 0;
  }
}

/**
 * Trims an inline `runs` array to `cap`, spilling the oldest overflow rows to
 * `<datadir>/spill/<project>/<taskId>.runs.jsonl`. `cap <= 0` means unbounded.
 */
export async function spillRunOverflow(project, taskId, arr, cap = RUNS_INLINE_CAP) {
  if (!Array.isArray(arr) || cap <= 0 || arr.length <= cap) return arr;
  const overflow = arr.slice(0, arr.length - cap);
  const trimmed = arr.slice(arr.length - cap);
  for (const row of overflow) {
    await appendRunSpill(project, taskId, row);
  }
  return trimmed;
}

function parseMs(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value !== '') {
    const ms = Date.parse(value);
    if (Number.isFinite(ms)) return ms;
  }
  return null;
}

function resolveStartedAt(prevTask, endedMs) {
  const candidates = [
    prevTask.claim_started_at,
    prevTask.claimed_at,
    prevTask.last_progress_at,
    prevTask.updated,
    prevTask.created_at,
  ];
  for (const c of candidates) {
    const ms = parseMs(c);
    if (ms !== null) return { iso: new Date(ms).toISOString(), ms };
  }
  return { iso: new Date(endedMs).toISOString(), ms: endedMs };
}

/**
 * Builds one compact run row for a closing `claim_id`, or returns `null` when
 * `prevTask` had no active `claim_id` or `outcome` is invalid.
 */
export function buildClosedRunRow(prevTask, {
  outcome,
  to = null,
  endedAtMs = Date.now(),
  agentId = undefined,
  role = undefined,
  harness = undefined,
  error = null,
} = {}) {
  if (!prevTask || typeof prevTask !== 'object') return null;
  if (typeof prevTask.claim_id !== 'string' || prevTask.claim_id === '') return null;
  if (!RUN_OUTCOME_SET.has(outcome)) return null;

  const endedMs = typeof endedAtMs === 'number' && Number.isFinite(endedAtMs)
    ? endedAtMs
    : Date.now();
  const { iso: startedAt, ms: startedMs } = resolveStartedAt(prevTask, endedMs);
  const endedAt = new Date(endedMs).toISOString();
  const durationMs = Math.max(0, endedMs - startedMs);

  const resolvedAgentId = agentId !== undefined ? agentId : (prevTask.assigned_agent ?? null);
  const lastActor = prevTask.last_actor && typeof prevTask.last_actor === 'object'
    ? prevTask.last_actor
    : null;
  const resolvedRole = role !== undefined
    ? role
    : (lastActor && resolvedAgentId && lastActor.agent_id === resolvedAgentId
      ? (lastActor.role ?? null)
      : null);
  const stageHarness = prevTask.stage_harnesses && typeof prevTask.stage_harnesses === 'object'
    ? (prevTask.stage_harnesses[prevTask.status] ?? null)
    : null;
  const resolvedHarness = harness !== undefined
    ? harness
    : (stageHarness ?? (lastActor && resolvedAgentId && lastActor.agent_id === resolvedAgentId
      ? (lastActor.harness ?? null)
      : null));
  const resolvedError = typeof error === 'string' && error.length > 0
    ? error
    : (error === null || error === undefined ? null : String(error));

  return {
    claim_id: prevTask.claim_id,
    agent_id: resolvedAgentId ?? null,
    role: resolvedRole ?? null,
    harness: resolvedHarness ?? null,
    from: prevTask.status ?? null,
    to: to ?? null,
    outcome,
    started_at: startedAt,
    ended_at: endedAt,
    duration_ms: durationMs,
    error: resolvedError,
  };
}

/**
 * Appends a closed run row onto `candidate.runs` if `prevTask` held a `claim_id`
 * and `(claim_id, outcome)` has not already been recorded on `candidate.runs`.
 * Leaves `candidate.runs` completely untouched when no `claim_id` was held.
 */
export function recordClosedRun(candidate, prevTask, opts = {}) {
  const row = buildClosedRunRow(prevTask, opts);
  if (!row || !candidate || typeof candidate !== 'object') return null;
  const existing = Array.isArray(candidate.runs) ? candidate.runs : [];
  if (existing.some((r) => r && r.claim_id === row.claim_id && r.outcome === row.outcome)) {
    return null;
  }
  candidate.runs = [...existing, row];
  return row;
}

/**
 * Ensures `candidate.runs` stays bounded at `cap`, spilling overflow rows to
 * the task's `.runs.jsonl` sidecar before the caller persists `candidate`.
 */
export async function finalizeCandidateRuns(candidate, { cap = RUNS_INLINE_CAP } = {}) {
  if (!candidate || !Array.isArray(candidate.runs) || candidate.runs.length === 0) {
    return candidate?.runs;
  }
  if (cap > 0 && candidate.runs.length > cap) {
    candidate.runs = await spillRunOverflow(candidate.project, candidate.id, candidate.runs, cap);
  }
  return candidate.runs;
}

/**
 * Strips free-text `error` from a run row for master-unlock summary responses.
 */
export function redactRunRow(row) {
  if (!row || typeof row !== 'object') return row;
  const out = {};
  for (const key of [
    'claim_id',
    'agent_id',
    'role',
    'harness',
    'from',
    'to',
    'outcome',
    'started_at',
    'ended_at',
    'duration_ms',
  ]) {
    if (key in row) out[key] = row[key];
  }
  return out;
}

function medianOf(values) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.ceil(0.5 * sorted.length) - 1);
  return sorted[Math.max(0, idx)];
}

/**
 * Pure additive metrics helper: aggregates `task.runs` rows across `taskList`
 * by harness, returning outcome counts and median `duration_ms`.
 */
export function summarizeRunsByHarness(taskList) {
  const buckets = new Map();
  if (!Array.isArray(taskList)) return {};
  for (const task of taskList) {
    if (!task || !Array.isArray(task.runs)) continue;
    for (const row of task.runs) {
      if (!row || typeof row !== 'object') continue;
      const harness = typeof row.harness === 'string' && row.harness.trim() !== ''
        ? row.harness.trim().toLowerCase()
        : 'unknown';
      let b = buckets.get(harness);
      if (!b) {
        b = {
          total: 0,
          handed_off: 0,
          reclaimed: 0,
          released: 0,
          done: 0,
          durations: [],
        };
        buckets.set(harness, b);
      }
      b.total += 1;
      if (RUN_OUTCOME_SET.has(row.outcome)) {
        b[row.outcome] += 1;
      }
      if (typeof row.duration_ms === 'number' && Number.isFinite(row.duration_ms) && row.duration_ms >= 0) {
        b.durations.push(row.duration_ms);
      }
    }
  }
  const out = {};
  for (const key of [...buckets.keys()].sort()) {
    const b = buckets.get(key);
    out[key] = {
      total: b.total,
      handed_off: b.handed_off,
      reclaimed: b.reclaimed,
      released: b.released,
      done: b.done,
      median_duration_ms: medianOf(b.durations),
    };
  }
  return out;
}
