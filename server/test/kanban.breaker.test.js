import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server.js';
import * as store from '../store.js';
import { redactTaskDetails } from '../masterUnlock.js';

// Keep default-path sidecars out of the source tree.
{
  const d = mkdtempSync(path.join(os.tmpdir(), 'kanban-breaker-default-'));
  process.env.KANBAN_DATA_DIR ??= d;
  process.env.KANBAN_DATA_FILE ??= path.join(d, 'tasks.json');
}

const ADMIN_TOKEN = 'breaker-admin-token-001';
const BUILDER_TOKEN = 'breaker-builder-token-001';
const PROJECT = 'default';

function authHeader(token) {
  return ['B' + 'earer', token].join(' ');
}

function adminHeaders(agentId = 'operator-1') {
  return {
    Authorization: authHeader(ADMIN_TOKEN),
    'Content-Type': 'application/json',
    'X-Agent-Id': agentId,
    'X-Agent-Role': 'admin',
    'X-Agent-Harness': 'agy',
  };
}

function builderHeaders(agentId = 'builder-1') {
  return {
    Authorization: authHeader(BUILDER_TOKEN),
    'Content-Type': 'application/json',
    'X-Agent-Id': agentId,
    'X-Agent-Harness': 'agy',
  };
}

async function startTestServer(app) {
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      resolve({ server, baseUrl: `http://127.0.0.1:${server.address().port}` });
    });
  });
}

async function jsonRequest(baseUrl, route, options = {}) {
  const response = await fetch(`${baseUrl}${route}`, options);
  let body = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  return { response, body };
}

async function claimAndReclaim(baseUrl, id, { reason = 'lease_expired', nowBase = Date.now() } = {}) {
  const { response: cr, body: claimed } = await jsonRequest(baseUrl, `/api/tasks/${id}/claim`, {
    method: 'POST',
    headers: builderHeaders('builder-1'),
    body: JSON.stringify({}),
  });
  assert.equal(cr.status, 200, `claim ${id} failed: ${JSON.stringify(claimed)}`);
  const rec = await store.reclaimTask(id, { reason, now: nowBase });
  assert.equal(rec.reclaimed, true);
  return rec;
}

describe('reclaim circuit breaker, block_kind, and POST /tasks/:id/unblock', () => {
  let tmpDir;
  let server;
  let baseUrl;
  let origEnv;

  before(async () => {
    origEnv = {
      KANBAN_ADMIN_TOKEN: process.env.KANBAN_ADMIN_TOKEN,
      KANBAN_PROJECT_TOKENS: process.env.KANBAN_PROJECT_TOKENS,
      KANBAN_AUTH_TOKEN: process.env.KANBAN_AUTH_TOKEN,
      KANBAN_MAX_RECLAIMS: process.env.KANBAN_MAX_RECLAIMS,
      KANBAN_CLAIM_TTL_MS: process.env.KANBAN_CLAIM_TTL_MS,
      KANBAN_REAP_ENABLED: process.env.KANBAN_REAP_ENABLED,
      KANBAN_STORAGE_BACKEND: process.env.KANBAN_STORAGE_BACKEND,
      KANBAN_DEFAULT_PROJECT: process.env.KANBAN_DEFAULT_PROJECT,
    };

    delete process.env.KANBAN_AUTH_TOKEN;
    delete process.env.KANBAN_STORAGE_BACKEND;
    delete process.env.KANBAN_DEFAULT_PROJECT;
    delete process.env.KANBAN_MAX_RECLAIMS;
    process.env.KANBAN_ADMIN_TOKEN = ADMIN_TOKEN;
    process.env.KANBAN_PROJECT_TOKENS = JSON.stringify({
      [PROJECT]: {
        credentials: [
          { token: BUILDER_TOKEN, role: 'builder', agent_id: 'builder-1', harness: 'agy' },
        ],
      },
    });
    process.env.KANBAN_CLAIM_TTL_MS = '60000';
    process.env.KANBAN_REAP_ENABLED = 'false';

    tmpDir = await mkdtemp(path.join(os.tmpdir(), 'kanban-breaker-'));
    store.setStorage(null);
    store.setStorage(new store.JsonStorage(path.join(tmpDir, 'tasks.json')));
    await store.loadStore();

    const app = createApp();
    ({ server, baseUrl } = await startTestServer(app));
  });

  beforeEach(() => {
    delete process.env.KANBAN_MAX_RECLAIMS;
  });

  after(async () => {
    store.setNowFn(undefined);
    await new Promise((resolve) => server.close(resolve));
    await rm(tmpDir, { recursive: true, force: true });
    for (const [k, v] of Object.entries(origEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  async function createReadyTask(id, extra = {}) {
    const { response, body } = await jsonRequest(baseUrl, '/api/tasks', {
      method: 'POST',
      headers: adminHeaders(),
      body: JSON.stringify({ id, title: `Task ${id}`, status: 'READY', round: 1, ...extra }),
    });
    assert.equal(response.status, 201, `create ${id} failed: ${JSON.stringify(body)}`);
    return body;
  }

  it('getMaxReclaims defaults to 3 and handles 0 / invalid / negative values', () => {
    delete process.env.KANBAN_MAX_RECLAIMS;
    assert.equal(store.getMaxReclaims(), 3);

    process.env.KANBAN_MAX_RECLAIMS = '';
    assert.equal(store.getMaxReclaims(), 3);

    process.env.KANBAN_MAX_RECLAIMS = '   ';
    assert.equal(store.getMaxReclaims(), 3);

    process.env.KANBAN_MAX_RECLAIMS = '-2';
    assert.equal(store.getMaxReclaims(), 3);

    process.env.KANBAN_MAX_RECLAIMS = '1.5';
    assert.equal(store.getMaxReclaims(), 3);

    process.env.KANBAN_MAX_RECLAIMS = 'abc';
    assert.equal(store.getMaxReclaims(), 3);

    process.env.KANBAN_MAX_RECLAIMS = '0';
    assert.equal(store.getMaxReclaims(), 0);

    process.env.KANBAN_MAX_RECLAIMS = '5';
    assert.equal(store.getMaxReclaims(), 5);
  });

  it('trips at default limit (3) for lease_expired (transient) and emits signal/audit', async () => {
    const id = 'breaker-default-trip';
    const created = await createReadyTask(id);
    assert.equal(created.block_kind, null);
    assert.equal(created.consecutive_reclaims, 0);
    assert.equal(created.block_recurrences, 0);
    assert.equal(created.block_escalated, false);

    const signals = [];
    const audits = [];
    const unsubDiff = store.onDiff((ev) => {
      if (ev.task?.id === id) signals.push(ev);
    });
    const unsubAudit = store.onAudit((ev) => {
      if (ev.task?.id === id) audits.push(ev);
    });

    try {
      const r1 = await claimAndReclaim(baseUrl, id, { reason: 'lease_expired' });
      assert.equal(r1.task.status, 'READY');
      assert.equal(r1.task.consecutive_reclaims, 1);
      assert.equal(r1.task.block_recurrences, 0);
      assert.equal(r1.tripped, undefined);

      const r2 = await claimAndReclaim(baseUrl, id, { reason: 'lease_expired' });
      assert.equal(r2.task.status, 'READY');
      assert.equal(r2.task.consecutive_reclaims, 2);
      assert.equal(r2.task.block_recurrences, 0);
      assert.equal(r2.tripped, undefined);

      const r3 = await claimAndReclaim(baseUrl, id, { reason: 'lease_expired' });
      assert.equal(r3.tripped, true);
      assert.equal(r3.block_kind, 'transient');
      assert.equal(r3.task.status, 'BLOCKED');
      assert.equal(r3.task.block_kind, 'transient');
      assert.equal(r3.task.consecutive_reclaims, 3);
      assert.equal(r3.task.reclaim_count, 3);
      assert.equal(r3.task.block_recurrences, 1);
      assert.equal(r3.task.block_escalated, false);
      assert.equal(r3.task.assigned_agent, null);
      assert.equal(r3.task.claim_id, null);
      assert.equal(r3.task.claim_expires_at, null);

      const lastLog = r3.task.agent_logs[r3.task.agent_logs.length - 1];
      assert.equal(lastLog.reason, 'circuit_breaker_tripped');
      assert.equal(lastLog.reclaim_reason, 'lease_expired');
      assert.equal(lastLog.block_kind, 'transient');

      assert.ok(signals.some((e) => e.kind === 'circuit_breaker_tripped'), 'diff emits circuit_breaker_tripped');
      assert.ok(audits.some((e) => e.kind === 'circuit_breaker_tripped'), 'audit emits circuit_breaker_tripped');
    } finally {
      unsubDiff();
      unsubAudit();
    }

    // Card is unclaimable while BLOCKED.
    const { response: cr, body: cb } = await jsonRequest(baseUrl, `/api/tasks/${id}/claim`, {
      method: 'POST',
      headers: builderHeaders('builder-1'),
      body: JSON.stringify({}),
    });
    assert.equal(cr.status, 409);
    assert.equal(cb.reason, 'status_not_claimable');
  });

  it('sets block_kind=needs_input when tripped by progress_stalled', async () => {
    process.env.KANBAN_MAX_RECLAIMS = '2';
    const id = 'breaker-stalled-trip';
    await createReadyTask(id);

    const r1 = await claimAndReclaim(baseUrl, id, { reason: 'progress_stalled' });
    assert.equal(r1.task.status, 'READY');
    assert.equal(r1.task.consecutive_reclaims, 1);

    const r2 = await claimAndReclaim(baseUrl, id, { reason: 'progress_stalled' });
    assert.equal(r2.tripped, true);
    assert.equal(r2.task.status, 'BLOCKED');
    assert.equal(r2.task.block_kind, 'needs_input');
    assert.equal(r2.task.consecutive_reclaims, 2);
    assert.equal(r2.task.block_recurrences, 1);
  });

  it('KANBAN_MAX_RECLAIMS=0 disables circuit breaker', async () => {
    process.env.KANBAN_MAX_RECLAIMS = '0';
    const id = 'breaker-disabled-global';
    await createReadyTask(id);

    for (let i = 1; i <= 4; i += 1) {
      const r = await claimAndReclaim(baseUrl, id, { reason: 'lease_expired' });
      assert.equal(r.task.status, 'READY');
      assert.equal(r.task.consecutive_reclaims, i);
      assert.equal(r.task.block_recurrences, 0);
      assert.equal(r.tripped, undefined);
    }
  });

  it('supports per-card max_retries override (lower, higher, and 0)', async () => {
    process.env.KANBAN_MAX_RECLAIMS = '3';

    // Lower override (1) trips on first reclaim.
    await createReadyTask('breaker-override-low', { max_retries: 1 });
    const rl = await claimAndReclaim(baseUrl, 'breaker-override-low');
    assert.equal(rl.task.status, 'BLOCKED');
    assert.equal(rl.tripped, true);

    // Higher override (4) does not trip at 3, trips at 4.
    await createReadyTask('breaker-override-high', { max_retries: 4 });
    for (let i = 1; i <= 3; i += 1) {
      const rh = await claimAndReclaim(baseUrl, 'breaker-override-high');
      assert.equal(rh.task.status, 'READY');
    }
    const rh4 = await claimAndReclaim(baseUrl, 'breaker-override-high');
    assert.equal(rh4.task.status, 'BLOCKED');
    assert.equal(rh4.tripped, true);

    // Zero override disables breaker for that card even when global is 3.
    await createReadyTask('breaker-override-zero', { max_retries: 0 });
    for (let i = 1; i <= 4; i += 1) {
      const rz = await claimAndReclaim(baseUrl, 'breaker-override-zero');
      assert.equal(rz.task.status, 'READY');
      assert.equal(rz.task.consecutive_reclaims, i);
    }
  });

  it('validates block_kind (including scheduled) and max_retries, and guards server-owned fields', async () => {
    // Reject invalid block_kind on create.
    for (const bad of ['unknown', 123, {}]) {
      const { response } = await jsonRequest(baseUrl, '/api/tasks', {
        method: 'POST',
        headers: adminHeaders(),
        body: JSON.stringify({ id: 'bad-bk', title: 'Bad', status: 'READY', round: 1, block_kind: bad }),
      });
      assert.equal(response.status, 400);
    }

    // Reject invalid max_retries on create.
    for (const bad of [-1, 1.5, '2', true]) {
      const { response } = await jsonRequest(baseUrl, '/api/tasks', {
        method: 'POST',
        headers: adminHeaders(),
        body: JSON.stringify({ id: 'bad-mr', title: 'Bad', status: 'READY', round: 1, max_retries: bad }),
      });
      assert.equal(response.status, 400);
    }

    // All valid block_kind values accepted, including 'scheduled'.
    for (const kind of ['dependency', 'needs_input', 'capability', 'transient', 'scheduled']) {
      const t = await createReadyTask(`valid-bk-${kind}`, { block_kind: kind });
      assert.equal(t.block_kind, kind);
    }

    // Non-privileged caller cannot tamper with block_kind or max_retries on PATCH.
    const target = await createReadyTask('guard-fields-task');
    const rBk = await jsonRequest(baseUrl, `/api/tasks/${target.id}`, {
      method: 'PATCH',
      headers: builderHeaders('builder-1'),
      body: JSON.stringify({ block_kind: 'transient' }),
    });
    assert.equal(rBk.response.status, 403);

    const rMr = await jsonRequest(baseUrl, `/api/tasks/${target.id}`, {
      method: 'PATCH',
      headers: builderHeaders('builder-1'),
      body: JSON.stringify({ max_retries: 0 }),
    });
    assert.equal(rMr.response.status, 403);

    // Server-owned counters are ignored on create/PATCH even for admin.
    const forged = await createReadyTask('guard-counters-task', {
      consecutive_reclaims: 99,
      block_recurrences: 99,
      block_escalated: true,
    });
    assert.equal(forged.consecutive_reclaims, 0);
    assert.equal(forged.block_recurrences, 0);
    assert.equal(forged.block_escalated, false);

    const { response: pr, body: pb } = await jsonRequest(baseUrl, `/api/tasks/${forged.id}`, {
      method: 'PATCH',
      headers: adminHeaders(),
      body: JSON.stringify({
        consecutive_reclaims: 42,
        block_recurrences: 42,
        block_escalated: true,
        expected_version: forged.version,
      }),
    });
    assert.equal(pr.status, 200);
    assert.equal(pb.consecutive_reclaims, 0);
    assert.equal(pb.block_recurrences, 0);
    assert.equal(pb.block_escalated, false);
  });

  it('POST /api/tasks/:id/unblock auth, CAS, non-BLOCKED errors, recurrence escalation, and DONE reset', async () => {
    process.env.KANBAN_MAX_RECLAIMS = '1';
    const id = 'breaker-unblock-lifecycle';
    await createReadyTask(id);

    // First trip -> BLOCKED, block_recurrences=1, block_escalated=false.
    const trip1 = await claimAndReclaim(baseUrl, id, { reason: 'progress_stalled' });
    assert.equal(trip1.task.status, 'BLOCKED');
    assert.equal(trip1.task.block_kind, 'needs_input');
    assert.equal(trip1.task.consecutive_reclaims, 1);
    assert.equal(trip1.task.block_recurrences, 1);
    assert.equal(trip1.task.block_escalated, false);

    // Non-privileged unblock -> 403.
    const unpriv = await jsonRequest(baseUrl, `/api/tasks/${id}/unblock`, {
      method: 'POST',
      headers: builderHeaders('builder-1'),
      body: JSON.stringify({ reason: 'please unblock' }),
    });
    assert.equal(unpriv.response.status, 403);

    // Version mismatch -> 409 with details.
    const stale = await jsonRequest(baseUrl, `/api/tasks/${id}/unblock`, {
      method: 'POST',
      headers: { ...adminHeaders(), 'If-Match': '"999"' },
      body: JSON.stringify({ reason: 'stale try' }),
    });
    assert.equal(stale.response.status, 409);
    assert.ok(stale.body.details);

    // Privileged unblock -> READY, consecutive_reclaims=0, KEEPS block_kind and block_recurrences.
    const unb1 = await jsonRequest(baseUrl, `/api/tasks/${id}/unblock`, {
      method: 'POST',
      headers: { ...adminHeaders(), 'If-Match': `"${trip1.task.version}"` },
      body: JSON.stringify({ reason: 'clarified requirements' }),
    });
    assert.equal(unb1.response.status, 200);
    assert.equal(unb1.body.status, 'READY');
    assert.equal(unb1.body.consecutive_reclaims, 0);
    assert.equal(unb1.body.block_kind, 'needs_input');
    assert.equal(unb1.body.block_recurrences, 1);
    assert.equal(unb1.body.block_escalated, false);
    assert.equal(unb1.body.assigned_agent, null);
    assert.equal(unb1.body.claim_id, null);

    // Unblocking a non-BLOCKED card -> 409 not_blocked.
    const notBlocked = await jsonRequest(baseUrl, `/api/tasks/${id}/unblock`, {
      method: 'POST',
      headers: adminHeaders(),
      body: JSON.stringify({}),
    });
    assert.equal(notBlocked.response.status, 409);
    assert.equal(notBlocked.body.reason, 'not_blocked');

    // Missing card -> 404.
    const missing = await jsonRequest(baseUrl, '/api/tasks/does-not-exist/unblock', {
      method: 'POST',
      headers: adminHeaders(),
      body: JSON.stringify({}),
    });
    assert.equal(missing.response.status, 404);

    // Second trip -> block_recurrences=2, block_escalated=true.
    const trip2 = await claimAndReclaim(baseUrl, id, { reason: 'lease_expired' });
    assert.equal(trip2.task.status, 'BLOCKED');
    assert.equal(trip2.task.block_kind, 'transient');
    assert.equal(trip2.task.consecutive_reclaims, 1);
    assert.equal(trip2.task.block_recurrences, 2);
    assert.equal(trip2.task.block_escalated, true);

    // Privileged PATCH BLOCKED -> READY mirrors unblock behavior.
    const patchedReady = await jsonRequest(baseUrl, `/api/tasks/${id}`, {
      method: 'PATCH',
      headers: adminHeaders(),
      body: JSON.stringify({ status: 'READY', expected_version: trip2.task.version }),
    });
    assert.equal(patchedReady.response.status, 200);
    assert.equal(patchedReady.body.status, 'READY');
    assert.equal(patchedReady.body.consecutive_reclaims, 0);
    assert.equal(patchedReady.body.block_kind, 'transient');
    assert.equal(patchedReady.body.block_recurrences, 2);
    assert.equal(patchedReady.body.block_escalated, true);

    // Walk to DONE -> resets all circuit-breaker fields.
    let cur = patchedReady.body;
    for (const next of ['IN_PROGRESS', 'IN_REVIEW', 'VALIDATION', 'READY_TO_SHIP', 'DONE']) {
      const { response, body } = await jsonRequest(baseUrl, `/api/tasks/${id}`, {
        method: 'PATCH',
        headers: adminHeaders(),
        body: JSON.stringify({ status: next, expected_version: cur.version }),
      });
      assert.equal(response.status, 200, `PATCH -> ${next} failed: ${JSON.stringify(body)}`);
      cur = body;
    }
    assert.equal(cur.status, 'DONE');
    assert.equal(cur.consecutive_reclaims, 0);
    assert.equal(cur.block_recurrences, 0);
    assert.equal(cur.block_kind, null);
    assert.equal(cur.block_escalated, false);
  });

  it('masterUnlock summary exposes block_kind and consecutive_reclaims without leaking prose', () => {
    const redacted = redactTaskDetails({
      id: 'summary-card',
      project: 'default',
      title: 'Summary Card',
      status: 'BLOCKED',
      block_kind: 'needs_input',
      consecutive_reclaims: 3,
      block_recurrences: 2,
      description: 'secret prose description',
      agent_logs: [{ timestamp: '2026-01-01T00:00:00.000Z', agent_id: 'b1', message: 'secret log' }],
      comments: [{ timestamp: '2026-01-01T00:00:00.000Z', agent_id: 'b1', message: 'secret comment' }],
      metadata: { private: 'secret' },
    });
    assert.equal(redacted.block_kind, 'needs_input');
    assert.equal(redacted.consecutive_reclaims, 3);
    assert.equal(redacted.description, '');
    assert.deepEqual(redacted.agent_logs, []);
    assert.deepEqual(redacted.comments, []);
    assert.equal(redacted.details_locked, true);
  });

  it('maybeUnlockDependents does not auto-unlock circuit-breaker-blocked cards', async () => {
    await createReadyTask('dep-parent');
    await createReadyTask('dep-child-transient', {
      status: 'BLOCKED',
      depends_on: ['dep-parent'],
      block_kind: 'transient',
    });
    await createReadyTask('dep-child-dependency', {
      status: 'BLOCKED',
      depends_on: ['dep-parent'],
      block_kind: 'dependency',
    });

    const parent = store.getTask('dep-parent');
    let cur = parent;
    for (const next of ['IN_PROGRESS', 'IN_REVIEW', 'VALIDATION', 'READY_TO_SHIP', 'DONE']) {
      const { response, body } = await jsonRequest(baseUrl, '/api/tasks/dep-parent', {
        method: 'PATCH',
        headers: adminHeaders(),
        body: JSON.stringify({ status: next, expected_version: cur.version }),
      });
      assert.equal(response.status, 200);
      cur = body;
    }

    assert.equal(store.getTask('dep-child-transient').status, 'BLOCKED');
    assert.equal(store.getTask('dep-child-dependency').status, 'READY');
  });
});
