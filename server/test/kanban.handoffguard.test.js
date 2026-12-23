import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  HANDOFF_TRANSITIONS,
  isHandoffEvidenceRequired,
  isHandoffTransition,
  checkHandoffEvidence,
  checkCreatedCards,
} from '../handoffGuard.js';

describe('handoffGuard unit tests', () => {
  test('HANDOFF_TRANSITIONS covers IN_PROGRESS -> IN_REVIEW and READY_TO_SHIP -> DONE', () => {
    assert.equal(HANDOFF_TRANSITIONS.length, 2);
    assert.ok(isHandoffTransition('IN_PROGRESS', 'IN_REVIEW'));
    assert.ok(isHandoffTransition('READY_TO_SHIP', 'DONE'));
    assert.equal(isHandoffTransition('PLANNING', 'IN_PROGRESS'), false);
    assert.equal(isHandoffTransition('IN_REVIEW', 'VALIDATION'), false);
    assert.equal(isHandoffTransition('VALIDATION', 'READY_TO_SHIP'), false);
    assert.equal(isHandoffTransition('READY', 'IN_PROGRESS'), false);
  });

  test('isHandoffEvidenceRequired parses truthy and falsy values', () => {
    for (const v of ['1', 'true', 'TRUE', ' yes ', 'On', true]) {
      assert.equal(isHandoffEvidenceRequired(v), true, `expected truthy for ${String(v)}`);
    }
    for (const v of [undefined, null, '', '0', 'false', 'no', 'off', 'maybe', false]) {
      assert.equal(isHandoffEvidenceRequired(v), false, `expected falsy for ${String(v)}`);
    }
  });

  test('flag off preserves existing behavior for empty handoffs', () => {
    for (const { from, to } of HANDOFF_TRANSITIONS) {
      const res = checkHandoffEvidence({
        task: { agent_logs: [] },
        from,
        to,
        patch: {},
        requireEvidence: false,
      });
      assert.equal(res.ok, true);
    }
  });

  test('flag on rejects missing or blank handoff on both handoff transitions', () => {
    for (const { from, to } of HANDOFF_TRANSITIONS) {
      for (const patch of [
        {},
        { handoff_summary: '' },
        { handoff_summary: '   \n\t ' },
        { summary: '' },
        { evidence: '   ' },
      ]) {
        const res = checkHandoffEvidence({
          task: { agent_logs: [] },
          from,
          to,
          patch,
          requireEvidence: true,
        });
        assert.equal(res.ok, false);
        assert.equal(res.status, 400);
        assert.equal(res.code, 'missing_handoff_evidence');
        assert.match(res.message, new RegExp(`${from} -> ${to}`));
      }
    }
  });

  test('flag on passes with handoff_summary, summary, or evidence in body', () => {
    for (const field of ['handoff_summary', 'summary', 'evidence']) {
      const res = checkHandoffEvidence({
        task: { agent_logs: [] },
        from: 'IN_PROGRESS',
        to: 'IN_REVIEW',
        patch: { [field]: 'Implemented guard and verified tests pass.' },
        requireEvidence: true,
      });
      assert.equal(res.ok, true);
      assert.equal(res.source, 'patch');
    }
  });

  test('flag on accepts non-empty log entry strictly after claimed_at or claim_started_at', () => {
    const claimedAt = '2026-12-23T01:00:00.000Z';

    // Log before or equal to claim timestamp does NOT qualify
    const stale = checkHandoffEvidence({
      task: {
        claimed_at: claimedAt,
        agent_logs: [
          { timestamp: '2026-12-23T00:59:59.000Z', message: 'old work log' },
          { timestamp: claimedAt, message: 'builder-1 claimed this task.' },
        ],
      },
      from: 'IN_PROGRESS',
      to: 'IN_REVIEW',
      patch: {},
      requireEvidence: true,
    });
    assert.equal(stale.ok, false);
    assert.equal(stale.code, 'missing_handoff_evidence');

    // Blank log after claim does NOT qualify
    const blank = checkHandoffEvidence({
      task: {
        claim_started_at: claimedAt,
        agent_logs: [
          { timestamp: '2026-12-23T01:05:00.000Z', message: '   ' },
        ],
      },
      from: 'READY_TO_SHIP',
      to: 'DONE',
      patch: {},
      requireEvidence: true,
    });
    assert.equal(blank.ok, false);
    assert.equal(blank.code, 'missing_handoff_evidence');

    // Non-empty log after claim qualifies
    const fresh = checkHandoffEvidence({
      task: {
        claimed_at: claimedAt,
        agent_logs: [
          { timestamp: '2026-12-23T01:05:00.000Z', message: 'All checks green.' },
        ],
      },
      from: 'IN_PROGRESS',
      to: 'IN_REVIEW',
      patch: {},
      requireEvidence: true,
    });
    assert.equal(fresh.ok, true);
    assert.equal(fresh.source, 'agent_logs');

    // Works with claim_started_at as well
    const freshAlt = checkHandoffEvidence({
      task: {
        claim_started_at: claimedAt,
        agent_logs: [
          { timestamp: '2026-12-23T01:10:00.000Z', message: 'Released cleanly.' },
        ],
      },
      from: 'READY_TO_SHIP',
      to: 'DONE',
      patch: {},
      requireEvidence: true,
    });
    assert.equal(freshAlt.ok, true);
    assert.equal(freshAlt.source, 'agent_logs');
  });

  test('flag on accepts non-empty log entry when no claim timestamp is present', () => {
    const res = checkHandoffEvidence({
      task: {
        agent_logs: [{ timestamp: '2026-12-23T01:00:00.000Z', message: 'Completed review fixes.' }],
      },
      from: 'IN_PROGRESS',
      to: 'IN_REVIEW',
      patch: {},
      requireEvidence: true,
    });
    assert.equal(res.ok, true);
    assert.equal(res.source, 'agent_logs');
  });

  test('non-handoff transitions are not gated when flag is on', () => {
    const res = checkHandoffEvidence({
      task: { agent_logs: [] },
      from: 'IN_REVIEW',
      to: 'VALIDATION',
      patch: {},
      requireEvidence: true,
    });
    assert.equal(res.ok, true);
  });

  test('per-transition require_handoff_evidence: true enforces even when global flag is off', () => {
    const rejected = checkHandoffEvidence({
      task: { agent_logs: [] },
      from: 'IN_PROGRESS',
      to: 'IN_REVIEW',
      patch: { require_handoff_evidence: true },
      requireEvidence: false,
    });
    assert.equal(rejected.ok, false);
    assert.equal(rejected.status, 400);
    assert.equal(rejected.code, 'missing_handoff_evidence');

    const accepted = checkHandoffEvidence({
      task: { agent_logs: [] },
      from: 'IN_PROGRESS',
      to: 'IN_REVIEW',
      patch: { require_handoff_evidence: true, handoff_summary: 'Ready for review' },
      requireEvidence: false,
    });
    assert.equal(accepted.ok, true);
  });

  test('checkCreatedCards validates undefined, valid IDs, phantom IDs, cross-project IDs, and malformed values', () => {
    const known = new Set(['proj-a/card-1', 'proj-a/card-2', 'proj-b/other-1']);
    const taskExists = (project, id) => known.has(`${project}/${id}`);

    assert.deepEqual(checkCreatedCards({ project: 'proj-a', createdCards: undefined, taskExists }), { ok: true });

    const ok = checkCreatedCards({
      project: 'proj-a',
      createdCards: ['card-1', ' card-2 ', 'card-1'],
      taskExists,
    });
    assert.deepEqual(ok, { ok: true, checked: ['card-1', 'card-2'] });

    const phantom = checkCreatedCards({
      project: 'proj-a',
      createdCards: ['card-1', 'ghost-1', 'other-1'],
      taskExists,
    });
    assert.equal(phantom.ok, false);
    assert.equal(phantom.status, 409);
    assert.equal(phantom.code, 'phantom_created_cards');
    assert.deepEqual(phantom.missing, ['ghost-1', 'other-1']);
    assert.match(phantom.message, /ghost-1/);
    assert.match(phantom.message, /other-1/);

    for (const bad of [null, 'card-1', 42, {}, [''], ['   '], [123], ['card-1', null]]) {
      const res = checkCreatedCards({ project: 'proj-a', createdCards: bad, taskExists });
      assert.equal(res.ok, false);
      assert.equal(res.status, 400);
      assert.equal(res.code, 'invalid_created_cards');
    }
  });
});

describe('handoffGuard store integration', () => {
  let tmpDir;
  let origEnv;
  let store;

  beforeEach(async () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'kanban-handoff-'));
    origEnv = {
      KANBAN_DATA_FILE: process.env.KANBAN_DATA_FILE,
      KANBAN_DATA_DIR: process.env.KANBAN_DATA_DIR,
      KANBAN_REQUIRE_HANDOFF_EVIDENCE: process.env.KANBAN_REQUIRE_HANDOFF_EVIDENCE,
    };
    process.env.KANBAN_DATA_FILE = join(tmpDir, 'tasks.json');
    process.env.KANBAN_DATA_DIR = join(tmpDir, 'projects');
    delete process.env.KANBAN_REQUIRE_HANDOFF_EVIDENCE;

    store = await import(`../store.js?t=${Date.now()}-${Math.random()}`);
    await store.loadStore();
  });

  afterEach(() => {
    for (const [k, v] of Object.entries(origEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(tmpDir, { recursive: true, force: true });
  });

  async function seedInProgressTask(id, project = 'alpha') {
    const created = await store.createTask({ id, title: `Task ${id}`, status: 'READY', round: 1 }, project, {
      caller: { agent_id: 'planner-1', role: 'planner', privileged: true },
    });
    assert.equal(created.status, 201);
    const claimed = await store.claimTask(id, 'builder-1', project, {
      caller: { agent_id: 'builder-1', role: 'builder', harness: 'agy' },
    });
    assert.equal(claimed.status, 200);
    return claimed.task;
  }

  test('store allows empty handoff when KANBAN_REQUIRE_HANDOFF_EVIDENCE is unset', async () => {
    const task = await seedInProgressTask('hg-off-1');
    const res = await store.patchTask('hg-off-1', { status: 'IN_REVIEW', expected_version: task.version }, {
      caller: { agent_id: 'builder-1', role: 'builder', harness: 'agy' },
      project: 'alpha',
    });
    assert.equal(res.status, 200);
    assert.equal(res.task.status, 'IN_REVIEW');
  });

  test('store enforces handoff evidence and emits audit on rejection when flag is on', async () => {
    process.env.KANBAN_REQUIRE_HANDOFF_EVIDENCE = 'true';
    const events = [];
    const unsub = store.onAudit((e) => events.push(e));

    try {
      const task = await seedInProgressTask('hg-on-1');
      const rejected = await store.patchTask('hg-on-1', { status: 'IN_REVIEW', expected_version: task.version }, {
        caller: { agent_id: 'builder-1', role: 'builder', harness: 'agy' },
        project: 'alpha',
      });
      assert.equal(rejected.status, 400);
      assert.equal(rejected.reason, 'missing_handoff_evidence');
      assert.ok(events.some((e) => e.kind === 'handoff_rejected' && e.reason === 'missing_handoff_evidence'));

      const accepted = await store.patchTask('hg-on-1', {
        status: 'IN_REVIEW',
        handoff_summary: 'Implemented feature and ran tests.',
        expected_version: task.version,
      }, {
        caller: { agent_id: 'builder-1', role: 'builder', harness: 'agy' },
        project: 'alpha',
      });
      assert.equal(accepted.status, 200);
      assert.equal(accepted.task.status, 'IN_REVIEW');
    } finally {
      unsub();
    }
  });

  test('store enforces per-transition require_handoff_evidence when global flag is off', async () => {
    const task = await seedInProgressTask('hg-per-1');
    const rejected = await store.patchTask('hg-per-1', {
      status: 'IN_REVIEW',
      require_handoff_evidence: true,
      expected_version: task.version,
    }, {
      caller: { agent_id: 'builder-1', role: 'builder', harness: 'agy' },
      project: 'alpha',
    });
    assert.equal(rejected.status, 400);
    assert.equal(rejected.reason, 'missing_handoff_evidence');

    const logged = await store.appendLog(
      'hg-per-1',
      'builder-1',
      'Verified unit and integration suites.',
      'alpha',
      {
        caller: { agent_id: 'builder-1', role: 'builder', harness: 'agy' },
        expected_claim_id: task.claim_id,
      },
    );
    assert.equal(logged.status, 200);

    const accepted = await store.patchTask('hg-per-1', {
      status: 'IN_REVIEW',
      require_handoff_evidence: true,
      expected_version: logged.task.version,
    }, {
      caller: { agent_id: 'builder-1', role: 'builder', harness: 'agy' },
      project: 'alpha',
    });
    assert.equal(accepted.status, 200);
    assert.equal(accepted.task.status, 'IN_REVIEW');
  });

  test('store rejects stale log from prior claim after re-claim and accepts new post-claim log', async () => {
    process.env.KANBAN_REQUIRE_HANDOFF_EVIDENCE = 'true';
    const task = await seedInProgressTask('hg-reclaim-1');

    // Log work during the first claim.
    const firstLog = await store.appendLog(
      'hg-reclaim-1',
      'builder-1',
      'Attempt 1 summary before rejection.',
      'alpha',
      {
        caller: { agent_id: 'builder-1', role: 'builder', harness: 'agy' },
        expected_claim_id: task.claim_id,
      },
    );
    assert.equal(firstLog.status, 200);

    // Return task to READY via BLOCKED (simulating rejection/reclaim cycle).
    const blocked = await store.patchTask('hg-reclaim-1', {
      status: 'BLOCKED',
      expected_version: firstLog.task.version,
    }, {
      caller: { agent_id: 'admin-1', role: 'admin', privileged: true },
      project: 'alpha',
    });
    assert.equal(blocked.status, 200);

    const reset = await store.patchTask('hg-reclaim-1', {
      status: 'READY',
      expected_version: blocked.task.version,
    }, {
      caller: { agent_id: 'admin-1', role: 'admin', privileged: true },
      project: 'alpha',
    });
    assert.equal(reset.status, 200);

    // Re-claim as builder-2 (appends new auto-claim log, no claimed_at field).
    const reclaimed = await store.claimTask('hg-reclaim-1', 'builder-2', 'alpha', {
      caller: { agent_id: 'builder-2', role: 'builder', harness: 'agy' },
    });
    assert.equal(reclaimed.status, 200);

    // Prior claim's log must NOT satisfy IN_PROGRESS -> IN_REVIEW.
    const rejected = await store.patchTask('hg-reclaim-1', {
      status: 'IN_REVIEW',
      expected_version: reclaimed.task.version,
    }, {
      caller: { agent_id: 'builder-2', role: 'builder', harness: 'agy' },
      project: 'alpha',
    });
    assert.equal(rejected.status, 400);
    assert.equal(rejected.reason, 'missing_handoff_evidence');

    // A new non-empty log after re-claim DOES satisfy the guard.
    const secondLog = await store.appendLog(
      'hg-reclaim-1',
      'builder-2',
      'Attempt 2 completed and verified.',
      'alpha',
      {
        caller: { agent_id: 'builder-2', role: 'builder', harness: 'agy' },
        expected_claim_id: reclaimed.task.claim_id,
      },
    );
    assert.equal(secondLog.status, 200);

    const accepted = await store.patchTask('hg-reclaim-1', {
      status: 'IN_REVIEW',
      expected_version: secondLog.task.version,
    }, {
      caller: { agent_id: 'builder-2', role: 'builder', harness: 'agy' },
      project: 'alpha',
    });
    assert.equal(accepted.status, 200);
    assert.equal(accepted.task.status, 'IN_REVIEW');
  });

  test('store validates created_cards existence in same project and rejects phantoms/cross-project with 409', async () => {
    const events = [];
    const unsub = store.onAudit((e) => events.push(e));

    try {
      const task = await seedInProgressTask('hg-cards-1', 'alpha');
      await store.createTask({ id: 'followup-ok', title: 'Follow-up in alpha', status: 'BACKLOG', round: 1 }, 'alpha', {
        caller: { agent_id: 'planner-1', role: 'planner', privileged: true },
      });
      await store.createTask({ id: 'other-proj-card', title: 'Card in beta', status: 'BACKLOG', round: 1 }, 'beta', {
        caller: { agent_id: 'planner-1', role: 'planner', privileged: true },
      });

      const badShape = await store.patchTask('hg-cards-1', {
        created_cards: 'followup-ok',
        expected_version: task.version,
      }, {
        caller: { agent_id: 'builder-1', role: 'builder', harness: 'agy' },
        project: 'alpha',
      });
      assert.equal(badShape.status, 400);
      assert.equal(badShape.reason, 'invalid_created_cards');

      const phantom = await store.patchTask('hg-cards-1', {
        status: 'IN_REVIEW',
        created_cards: ['followup-ok', 'missing-99', 'other-proj-card'],
        expected_version: task.version,
      }, {
        caller: { agent_id: 'builder-1', role: 'builder', harness: 'agy' },
        project: 'alpha',
      });
      assert.equal(phantom.status, 409);
      assert.equal(phantom.reason, 'phantom_created_cards');
      assert.deepEqual(phantom.missing, ['missing-99', 'other-proj-card']);
      assert.match(phantom.error, /missing-99/);
      assert.match(phantom.error, /other-proj-card/);
      assert.ok(events.some((e) => e.kind === 'handoff_rejected' && e.reason === 'phantom_created_cards'));

      const ok = await store.patchTask('hg-cards-1', {
        status: 'IN_REVIEW',
        created_cards: ['followup-ok'],
        expected_version: task.version,
      }, {
        caller: { agent_id: 'builder-1', role: 'builder', harness: 'agy' },
        project: 'alpha',
      });
      assert.equal(ok.status, 200);
      assert.equal(ok.task.status, 'IN_REVIEW');
    } finally {
      unsub();
    }
  });
});
