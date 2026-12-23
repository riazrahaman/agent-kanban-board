/**
 * Additive per-claim run history ledger (`server/runLedger.js`).
 *
 * Covers:
 * - Every claim lifecycle close appends exactly one run row with matching claim_id:
 *   hand-off (patchTask & assignTask), release/demotion (patchTask, assignTask null,
 *   unblockTask), reaper reclaim, circuit-breaker reclaim, and DONE.
 * - Same-holder stage progression keeps claim_id open (no closed row).
 * - Dedupe on (claim_id, outcome) and no-op when no claim_id is held.
 * - Duration clamping (>= 0).
 * - JSONL spill past RUNS_INLINE_CAP into <datadir>/spill/<project>/<id>.runs.jsonl
 *   without touching the existing <id>.jsonl log/comment sidecar.
 * - summarizeRunsByHarness() accuracy and additive getMetrics().runs_by_harness.
 * - masterUnlock redactTaskDetails() / redactRunRow() omitting free-text error strings.
 */
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as store from '../store.js';
import { redactTaskDetails } from '../masterUnlock.js';
import {
  RUNS_INLINE_CAP,
  runsSpillFile,
  readRunSpill,
  countRunSpill,
  spillRunOverflow,
  recordClosedRun,
  redactRunRow,
  summarizeRunsByHarness,
} from '../runLedger.js';

describe('claim run history ledger', () => {
  let tmpDir;
  let clockMs;
  const savedEnv = {};
  const ENV_KEYS = [
    'KANBAN_DATA_DIR',
    'KANBAN_DATA_FILE',
    'KANBAN_STORAGE_BACKEND',
    'KANBAN_DEFAULT_PROJECT',
    'KANBAN_CLAIM_TTL_MS',
    'KANBAN_MAX_RECLAIMS',
    'KANBAN_PROGRESS_STALL_MS',
    'KANBAN_STAGE_STALL_MS',
    'KANBAN_AUTO_PROMOTE',
  ];

  beforeEach(async () => {
    for (const k of ENV_KEYS) savedEnv[k] = process.env[k];
    tmpDir = await mkdtemp(path.join(os.tmpdir(), 'kanban-runledger-'));
    process.env.KANBAN_DATA_DIR = tmpDir;
    process.env.KANBAN_DATA_FILE = path.join(tmpDir, 'tasks.json');
    process.env.KANBAN_STORAGE_BACKEND = 'json';
    process.env.KANBAN_DEFAULT_PROJECT = 'default';
    process.env.KANBAN_CLAIM_TTL_MS = '60000';
    process.env.KANBAN_MAX_RECLAIMS = '3';
    process.env.KANBAN_PROGRESS_STALL_MS = '0';
    process.env.KANBAN_STAGE_STALL_MS = '0';
    process.env.KANBAN_AUTO_PROMOTE = 'false';

    clockMs = Date.parse('2026-12-23T00:00:00.000Z');
    store.setNowFn(() => clockMs);
    store.setStorage(null);
    await store.loadStore();
  });

  afterEach(async () => {
    store.setNowFn(undefined);
    store.setStorage(null);
    for (const k of ENV_KEYS) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
    await rm(tmpDir, { recursive: true, force: true });
  });

  async function createReadyTask(id, extra = {}) {
    const r = await store.createTask(
      { id, title: `Task ${id}`, status: 'READY', round: 1, ...extra },
      'default',
      { caller: { agent_id: 'admin-1', role: 'admin', harness: 'agy', privileged: true } },
    );
    assert.equal(r.status, 201, JSON.stringify(r));
    return r.task;
  }

  it('records handed_off, keeps same-holder open, and records done', async () => {
    await createReadyTask('rl-flow');

    // Builder claims READY -> IN_PROGRESS.
    const claimed = await store.claimTask('rl-flow', 'builder-1', 'default', {
      caller: { agent_id: 'builder-1', role: 'builder', harness: 'claude' },
    });
    assert.equal(claimed.status, 200);
    const builderClaimId = claimed.task.claim_id;
    assert.ok(builderClaimId);
    assert.equal(claimed.task.runs, undefined);

    // Same holder moves IN_PROGRESS -> IN_REVIEW: claim_id stays open, no closed row.
    clockMs += 15_000;
    const toReview = await store.patchTask(
      'rl-flow',
      { status: 'IN_REVIEW', expected_version: claimed.task.version },
      {
        project: 'default',
        caller: { agent_id: 'builder-1', role: 'builder', harness: 'claude' },
      },
    );
    assert.equal(toReview.status, 200);
    assert.equal(toReview.task.claim_id, builderClaimId);
    assert.equal(toReview.task.runs, undefined);

    // Reviewer moves IN_REVIEW -> VALIDATION: hands off custody -> closes builder's claim.
    clockMs += 25_000;
    const toValidation = await store.patchTask(
      'rl-flow',
      { status: 'VALIDATION', expected_version: toReview.task.version },
      {
        project: 'default',
        caller: { agent_id: 'reviewer-1', role: 'reviewer', harness: 'codex' },
      },
    );
    assert.equal(toValidation.status, 200);
    const reviewerClaimId = toValidation.task.claim_id;
    assert.notEqual(reviewerClaimId, builderClaimId);
    assert.equal(toValidation.task.runs.length, 1);
    assert.equal(toValidation.task.runs[0].claim_id, builderClaimId);
    assert.equal(toValidation.task.runs[0].agent_id, 'builder-1');
    assert.equal(toValidation.task.runs[0].harness, 'claude');
    assert.equal(toValidation.task.runs[0].from, 'IN_REVIEW');
    assert.equal(toValidation.task.runs[0].to, 'VALIDATION');
    assert.equal(toValidation.task.runs[0].outcome, 'handed_off');
    assert.equal(toValidation.task.runs[0].error, null);
    assert.ok(toValidation.task.runs[0].duration_ms >= 0);

    // Tester moves VALIDATION -> READY_TO_SHIP: hands off custody -> closes reviewer's claim.
    clockMs += 30_000;
    const toShip = await store.patchTask(
      'rl-flow',
      { status: 'READY_TO_SHIP', expected_version: toValidation.task.version },
      {
        project: 'default',
        caller: { agent_id: 'tester-1', role: 'tester', harness: 'agy' },
      },
    );
    assert.equal(toShip.status, 200);
    const testerClaimId = toShip.task.claim_id;
    assert.equal(toShip.task.runs.length, 2);
    assert.equal(toShip.task.runs[1].claim_id, reviewerClaimId);
    assert.equal(toShip.task.runs[1].outcome, 'handed_off');
    assert.equal(toShip.task.runs[1].to, 'READY_TO_SHIP');

    // Releaser moves READY_TO_SHIP -> DONE: closes tester's claim with outcome=done.
    clockMs += 10_000;
    const toDone = await store.patchTask(
      'rl-flow',
      { status: 'DONE', expected_version: toShip.task.version },
      {
        project: 'default',
        caller: { agent_id: 'releaser-1', role: 'releaser', harness: 'agy' },
      },
    );
    assert.equal(toDone.status, 200);
    assert.equal(toDone.task.runs.length, 3);
    assert.equal(toDone.task.runs[2].claim_id, testerClaimId);
    assert.equal(toDone.task.runs[2].outcome, 'done');
    assert.equal(toDone.task.runs[2].from, 'READY_TO_SHIP');
    assert.equal(toDone.task.runs[2].to, 'DONE');
    assert.equal(toDone.task.runs[2].error, null);
    // Existing logs remain intact.
    assert.ok(Array.isArray(toDone.task.agent_logs));
    assert.ok(toDone.task.agent_logs.length >= 1);
  });

  it('records released on demotion to READY, assignTask release, and assignTask hand-off', async () => {
    await createReadyTask('rl-rel');

    const c1 = await store.claimTask('rl-rel', 'planner-a', 'default', {
      caller: { agent_id: 'planner-a', role: 'planner', harness: 'claude' },
    });
    const claim1 = c1.task.claim_id;

    // Privileged demotion PLANNING -> READY releases the claim.
    clockMs += 5_000;
    const demoted = await store.patchTask(
      'rl-rel',
      { status: 'READY', expected_version: c1.task.version },
      {
        project: 'default',
        caller: { agent_id: 'admin-1', role: 'admin', harness: 'agy', privileged: true },
      },
    );
    assert.equal(demoted.status, 200);
    assert.equal(demoted.task.claim_id, null);
    assert.equal(demoted.task.runs.length, 1);
    assert.equal(demoted.task.runs[0].claim_id, claim1);
    assert.equal(demoted.task.runs[0].outcome, 'released');
    assert.equal(demoted.task.runs[0].to, 'READY');

    // Moving an unowned card (no claim_id) leaves runs untouched.
    const toBacklog = await store.patchTask(
      'rl-rel',
      { status: 'BACKLOG', expected_version: demoted.task.version },
      {
        project: 'default',
        caller: { agent_id: 'admin-1', role: 'admin', harness: 'agy', privileged: true },
      },
    );
    assert.equal(toBacklog.status, 200);
    assert.equal(toBacklog.task.runs.length, 1);

    // Operator assign -> reassign -> release.
    const assigned1 = await store.assignTask('rl-rel', 'builder-b', {
      project: 'default',
      caller: { agent_id: 'admin-1', role: 'admin', harness: 'agy', privileged: true },
    });
    const claim2 = assigned1.task.claim_id;

    clockMs += 12_000;
    const assigned2 = await store.assignTask('rl-rel', 'builder-c', {
      project: 'default',
      caller: { agent_id: 'admin-1', role: 'admin', harness: 'agy', privileged: true },
    });
    assert.equal(assigned2.task.runs.length, 2);
    assert.equal(assigned2.task.runs[1].claim_id, claim2);
    assert.equal(assigned2.task.runs[1].outcome, 'handed_off');
    const claim3 = assigned2.task.claim_id;

    clockMs += 8_000;
    const released = await store.assignTask('rl-rel', null, {
      project: 'default',
      caller: { agent_id: 'admin-1', role: 'admin', harness: 'agy', privileged: true },
    });
    assert.equal(released.task.runs.length, 3);
    assert.equal(released.task.runs[2].claim_id, claim3);
    assert.equal(released.task.runs[2].outcome, 'released');
    assert.equal(released.task.runs[2].to, 'READY');
  });

  it('records reclaimed on reaper reclaim and circuit-breaker trip', async () => {
    process.env.KANBAN_MAX_RECLAIMS = '2';
    await createReadyTask('rl-reap');

    // Attempt 1: normal reclaim -> READY
    const c1 = await store.claimTask('rl-reap', 'builder-x', 'default', {
      caller: { agent_id: 'builder-x', role: 'builder', harness: 'codex' },
    });
    const claim1 = c1.task.claim_id;
    clockMs += 61_000;
    const r1 = await store.reapExpiredClaims({ now: clockMs });
    assert.deepEqual(r1.reclaimed, ['default/rl-reap']);

    let t = store.getTask('rl-reap', 'default');
    assert.equal(t.status, 'READY');
    assert.equal(t.reclaim_count, 1);
    assert.equal(t.runs.length, 1);
    assert.equal(t.runs[0].claim_id, claim1);
    assert.equal(t.runs[0].outcome, 'reclaimed');
    assert.equal(t.runs[0].to, 'READY');
    assert.equal(t.runs[0].error, 'lease_expired');

    // Attempt 2: circuit breaker trips -> BLOCKED
    const c2 = await store.claimTask('rl-reap', 'builder-y', 'default', {
      caller: { agent_id: 'builder-y', role: 'builder', harness: 'claude' },
    });
    const claim2 = c2.task.claim_id;
    clockMs += 61_000;
    const r2 = await store.reapExpiredClaims({ now: clockMs });
    assert.deepEqual(r2.reclaimed, ['default/rl-reap']);

    t = store.getTask('rl-reap', 'default');
    assert.equal(t.status, 'BLOCKED');
    assert.equal(t.reclaim_count, 2);
    assert.equal(t.runs.length, 2);
    assert.equal(t.runs[1].claim_id, claim2);
    assert.equal(t.runs[1].outcome, 'reclaimed');
    assert.equal(t.runs[1].to, 'BLOCKED');
    assert.equal(t.runs[1].error, 'circuit_breaker_tripped:lease_expired');
  });

  it('dedupes (claim_id, outcome), clamps negative duration_ms, and skips unowned tasks', () => {
    const prev = {
      id: 'd1',
      project: 'default',
      status: 'IN_PROGRESS',
      assigned_agent: 'b1',
      claim_id: 'cid-1',
      stage_harnesses: { IN_PROGRESS: 'agy' },
      updated: '2026-12-23T01:00:00.000Z',
    };
    const cand = structuredClone(prev);

    const first = recordClosedRun(cand, prev, {
      outcome: 'released',
      to: 'READY',
      endedAtMs: Date.parse('2026-12-23T00:59:00.000Z'), // before updated -> clamped to 0
      error: 'clock skew test',
    });
    assert.ok(first);
    assert.equal(first.duration_ms, 0);
    assert.equal(cand.runs.length, 1);

    // Same (claim_id, outcome) again -> rejected as duplicate.
    const dup = recordClosedRun(cand, prev, {
      outcome: 'released',
      to: 'READY',
      endedAtMs: Date.parse('2026-12-23T01:05:00.000Z'),
    });
    assert.equal(dup, null);
    assert.equal(cand.runs.length, 1);

    // Unowned task (claim_id: null) -> leaves runs untouched.
    const unowned = { id: 'u1', project: 'default', status: 'READY', claim_id: null };
    const unownedCand = structuredClone(unowned);
    assert.equal(recordClosedRun(unownedCand, unowned, { outcome: 'released', to: 'BACKLOG' }), null);
    assert.equal(unownedCand.runs, undefined);
  });

  it('spills runs[] cleanly past cap into <id>.runs.jsonl without touching log sidecar', async () => {
    const total = RUNS_INLINE_CAP + 5;
    const rows = Array.from({ length: total }, (_, i) => ({
      claim_id: `cid-${i}`,
      agent_id: 'builder-1',
      role: 'builder',
      harness: 'agy',
      from: 'IN_PROGRESS',
      to: 'READY',
      outcome: 'released',
      started_at: '2026-12-23T00:00:00.000Z',
      ended_at: '2026-12-23T00:01:00.000Z',
      duration_ms: 60_000,
      error: null,
    }));

    const inline = await spillRunOverflow('default', 'spill-card', rows, RUNS_INLINE_CAP);
    assert.equal(inline.length, RUNS_INLINE_CAP);
    assert.equal(inline[0].claim_id, 'cid-5');
    assert.equal(inline[inline.length - 1].claim_id, `cid-${total - 1}`);

    const spillPath = runsSpillFile('default', 'spill-card');
    assert.ok(existsSync(spillPath));
    assert.equal(await countRunSpill('default', 'spill-card'), 5);
    const spilled = await readRunSpill('default', 'spill-card');
    assert.deepEqual(spilled.map((r) => r.claim_id), ['cid-0', 'cid-1', 'cid-2', 'cid-3', 'cid-4']);

    // Existing log/comment sidecar name is untouched.
    const logSpillPath = path.join(path.dirname(spillPath), 'spill-card.jsonl');
    assert.equal(existsSync(logSpillPath), false);
    const raw = await readFile(spillPath, 'utf-8');
    assert.equal(raw.trim().split('\n').length, 5);
  });

  it('computes accurate runs_by_harness summary and exposes it additively in getMetrics()', async () => {
    const sample = [
      {
        runs: [
          { harness: 'claude', outcome: 'done', duration_ms: 100 },
          { harness: 'claude', outcome: 'reclaimed', duration_ms: 300 },
          { harness: 'claude', outcome: 'handed_off', duration_ms: 200 },
          { harness: 'agy', outcome: 'released', duration_ms: 500 },
        ],
      },
    ];
    const summary = summarizeRunsByHarness(sample);
    assert.deepEqual(summary, {
      agy: {
        total: 1,
        handed_off: 0,
        reclaimed: 0,
        released: 1,
        done: 0,
        median_duration_ms: 500,
      },
      claude: {
        total: 3,
        handed_off: 1,
        reclaimed: 1,
        released: 0,
        done: 1,
        median_duration_ms: 200,
      },
    });

    await createReadyTask('rl-met');
    const c = await store.claimTask('rl-met', 'planner-m', 'default', {
      caller: { agent_id: 'planner-m', role: 'planner', harness: 'claude' },
    });
    clockMs += 40_000;
    const dem = await store.patchTask(
      'rl-met',
      { status: 'READY', expected_version: c.task.version },
      {
        project: 'default',
        caller: { agent_id: 'admin-1', role: 'admin', harness: 'agy', privileged: true },
      },
    );
    assert.equal(dem.status, 200);

    const metrics = store.getMetrics('default');
    assert.equal(metrics.projects.length, 1);
    assert.equal(metrics.projects[0].task_count, 1);
    assert.deepEqual(metrics.projects[0].runs_by_harness.claude, {
      total: 1,
      handed_off: 0,
      reclaimed: 0,
      released: 1,
      done: 0,
      median_duration_ms: 40_000,
    });
    assert.deepEqual(metrics.aggregate.runs_by_harness, metrics.projects[0].runs_by_harness);
  });

  it('masterUnlock redaction omits free-text error strings from run rows', () => {
    const rawRow = {
      claim_id: 'cid-secret',
      agent_id: 'builder-s',
      role: 'builder',
      harness: 'agy',
      from: 'IN_PROGRESS',
      to: 'BLOCKED',
      outcome: 'reclaimed',
      started_at: '2026-12-23T00:00:00.000Z',
      ended_at: '2026-12-23T00:01:00.000Z',
      duration_ms: 60_000,
      error: 'SECRET-FREE-TEXT-ERROR-DO-NOT-LEAK',
    };

    const redactedRow = redactRunRow(rawRow);
    assert.equal('error' in redactedRow, false);
    assert.equal(redactedRow.claim_id, 'cid-secret');
    assert.equal(redactedRow.outcome, 'reclaimed');
    assert.equal(redactedRow.duration_ms, 60_000);

    const redactedTask = redactTaskDetails({
      id: 't-sec',
      project: 'default',
      title: 'T',
      status: 'BLOCKED',
      runs: [rawRow],
    });
    assert.equal(redactedTask.runs.length, 1);
    assert.equal('error' in redactedTask.runs[0], false);
    assert.equal(JSON.stringify(redactedTask).includes('SECRET-FREE-TEXT-ERROR'), false);
    // Original row is not mutated.
    assert.equal(rawRow.error, 'SECRET-FREE-TEXT-ERROR-DO-NOT-LEAK');
  });
});
