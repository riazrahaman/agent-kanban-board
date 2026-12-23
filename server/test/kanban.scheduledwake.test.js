import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server.js';
import * as store from '../store.js';
import { validateScheduledUntil, isScheduledWakeDue } from '../scheduledWake.js';
import { validateScheduledUntil as tfValidateScheduledUntil } from '../task-fields.js';
import { redactTaskDetails, SUMMARY_TASK_FIELDS } from '../masterUnlock.js';

// Keep default-path sidecars out of the source tree.
{
  const d = mkdtempSync(path.join(os.tmpdir(), 'kanban-schedwake-default-'));
  process.env.KANBAN_DATA_DIR ??= d;
  process.env.KANBAN_DATA_FILE ??= path.join(d, 'tasks.json');
}

const ADMIN_TOKEN = 'schedwake-admin-token-001';
const BUILDER_TOKEN = 'schedwake-builder-token-001';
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

describe('scheduledWake pure helpers', () => {
  const NOW = Date.parse('2026-12-23T12:00:00.000Z');

  it('task-fields re-exports validateScheduledUntil with identical reference', () => {
    assert.equal(tfValidateScheduledUntil, validateScheduledUntil);
  });

  it('accepts null and undefined to clear scheduled_until', () => {
    assert.deepEqual(validateScheduledUntil(null, NOW), { ok: true, value: null });
    assert.deepEqual(validateScheduledUntil(undefined, NOW), { ok: true, value: null });
  });

  it('accepts strictly future ISO-8601 timestamps and normalizes to UTC ISO', () => {
    const future = '2026-12-24T12:00:00.000Z';
    assert.deepEqual(validateScheduledUntil(future, NOW), { ok: true, value: future });

    const withOffset = '2026-12-23T14:00:00+01:00'; // 13:00Z > 12:00Z
    assert.deepEqual(validateScheduledUntil(withOffset, NOW), {
      ok: true,
      value: '2026-12-23T13:00:00.000Z',
    });
  });

  it('rejects invalid formats, non-strings, past timestamps, and exact nowMs with 400', () => {
    const badValues = [
      '',
      '   ',
      'not-a-date',
      '12345',
      'March 1, 2027',
      '2026-99-99T00:00:00Z',
      1234567890000,
      true,
      {},
      [],
      '2026-12-23T12:00:00.000Z', // equal to NOW
      '2026-12-22T12:00:00.000Z', // past
    ];
    for (const v of badValues) {
      const res = validateScheduledUntil(v, NOW);
      assert.equal(res.ok, false, `expected ${JSON.stringify(v)} to be rejected`);
      assert.equal(res.status, 400);
      assert.equal(typeof res.message, 'string');
    }
  });

  it('isScheduledWakeDue only matches unowned BACKLOG or BLOCKED(scheduled) past deadline', () => {
    const past = '2026-12-23T11:59:59.000Z';
    const exact = '2026-12-23T12:00:00.000Z';
    const future = '2026-12-23T12:00:01.000Z';

    assert.equal(isScheduledWakeDue({ status: 'BACKLOG', scheduled_until: past, assigned_agent: null }, NOW), true);
    assert.equal(isScheduledWakeDue({ status: 'BACKLOG', scheduled_until: exact, assigned_agent: null }, NOW), true);
    assert.equal(isScheduledWakeDue({ status: 'BACKLOG', scheduled_until: future, assigned_agent: null }, NOW), false);
    assert.equal(isScheduledWakeDue({ status: 'BACKLOG', scheduled_until: past, assigned_agent: 'builder-1' }, NOW), false);
    assert.equal(isScheduledWakeDue({ status: 'BACKLOG', scheduled_until: null, assigned_agent: null }, NOW), false);

    assert.equal(isScheduledWakeDue({ status: 'BLOCKED', block_kind: 'scheduled', scheduled_until: past, assigned_agent: null }, NOW), true);
    assert.equal(isScheduledWakeDue({ status: 'BLOCKED', block_kind: 'scheduled', scheduled_until: future, assigned_agent: null }, NOW), false);
    assert.equal(isScheduledWakeDue({ status: 'BLOCKED', block_kind: 'scheduled', scheduled_until: past, assigned_agent: 'builder-1' }, NOW), false);

    // Human-only BLOCKED kinds must never match.
    for (const kind of ['needs_input', 'capability', 'transient', 'dependency', null, undefined]) {
      assert.equal(
        isScheduledWakeDue({ status: 'BLOCKED', block_kind: kind, scheduled_until: past, assigned_agent: null }, NOW),
        false,
        `BLOCKED with block_kind=${String(kind)} must never auto-wake`,
      );
    }

    // Other statuses must never match.
    for (const st of ['READY', 'PLANNING', 'IN_PROGRESS', 'IN_REVIEW', 'VALIDATION', 'READY_TO_SHIP', 'DONE']) {
      assert.equal(
        isScheduledWakeDue({ status: st, scheduled_until: past, assigned_agent: null }, NOW),
        false,
      );
    }
  });
});

describe('scheduled_until HTTP API, reaper auto-wake, and masterUnlock redaction', () => {
  let tmpDir;
  let server;
  let baseUrl;
  let origEnv;
  let nowMs;

  before(async () => {
    origEnv = {
      KANBAN_ADMIN_TOKEN: process.env.KANBAN_ADMIN_TOKEN,
      KANBAN_PROJECT_TOKENS: process.env.KANBAN_PROJECT_TOKENS,
      KANBAN_AUTH_TOKEN: process.env.KANBAN_AUTH_TOKEN,
      KANBAN_CLAIM_TTL_MS: process.env.KANBAN_CLAIM_TTL_MS,
      KANBAN_REAP_ENABLED: process.env.KANBAN_REAP_ENABLED,
      KANBAN_STORAGE_BACKEND: process.env.KANBAN_STORAGE_BACKEND,
      KANBAN_DEFAULT_PROJECT: process.env.KANBAN_DEFAULT_PROJECT,
    };

    delete process.env.KANBAN_AUTH_TOKEN;
    delete process.env.KANBAN_STORAGE_BACKEND;
    delete process.env.KANBAN_DEFAULT_PROJECT;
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

    tmpDir = await mkdtemp(path.join(os.tmpdir(), 'kanban-schedwake-'));
    store.setStorage(null);
    store.setStorage(new store.JsonStorage(path.join(tmpDir, 'tasks.json')));
    await store.loadStore();

    const app = createApp();
    ({ server, baseUrl } = await startTestServer(app));
  });

  beforeEach(() => {
    nowMs = Date.parse('2026-12-23T12:00:00.000Z');
    store.setNowFn(() => nowMs);
  });

  after(async () => {
    store.setNowFn(undefined);
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    for (const [k, v] of Object.entries(origEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    if (tmpDir) await rm(tmpDir, { recursive: true, force: true });
  });

  it('rejects invalid and past timestamps on create and patch with 400', async () => {
    const { response: r1 } = await jsonRequest(baseUrl, '/api/tasks', {
      method: 'POST',
      headers: adminHeaders(),
      body: JSON.stringify({
        id: 'sw-invalid-create',
        title: 'Invalid schedule',
        status: 'BACKLOG',
        round: 1,
        scheduled_until: 'not-a-timestamp',
      }),
    });
    assert.equal(r1.status, 400);

    const { response: r2 } = await jsonRequest(baseUrl, '/api/tasks', {
      method: 'POST',
      headers: adminHeaders(),
      body: JSON.stringify({
        id: 'sw-past-create',
        title: 'Past schedule',
        status: 'BACKLOG',
        round: 1,
        scheduled_until: '2026-12-23T11:00:00.000Z',
      }),
    });
    assert.equal(r2.status, 400);

    const { response: r3, body: created } = await jsonRequest(baseUrl, '/api/tasks', {
      method: 'POST',
      headers: adminHeaders(),
      body: JSON.stringify({
        id: 'sw-valid-for-bad-patch',
        title: 'Valid card',
        status: 'BACKLOG',
        round: 1,
      }),
    });
    assert.equal(r3.status, 201);

    const { response: r4 } = await jsonRequest(baseUrl, `/api/tasks/${created.id}`, {
      method: 'PATCH',
      headers: { ...adminHeaders(), 'If-Match': String(created.version) },
      body: JSON.stringify({ scheduled_until: '2026-12-23T12:00:00.000Z' }),
    });
    assert.equal(r4.status, 400);

    const { response: r5 } = await jsonRequest(baseUrl, `/api/tasks/${created.id}`, {
      method: 'PATCH',
      headers: { ...adminHeaders(), 'If-Match': String(created.version) },
      body: JSON.stringify({ scheduled_until: 9999999999999 }),
    });
    assert.equal(r5.status, 400);
  });

  it('forbids non-privileged callers from setting or clearing scheduled_until (403)', async () => {
    const future = '2026-12-25T12:00:00.000Z';
    const { response: cr, body: card } = await jsonRequest(baseUrl, '/api/tasks', {
      method: 'POST',
      headers: adminHeaders(),
      body: JSON.stringify({
        id: 'sw-auth-gate',
        title: 'Auth gated',
        status: 'BACKLOG',
        round: 1,
      }),
    });
    assert.equal(cr.status, 201);

    const { response: pr } = await jsonRequest(baseUrl, `/api/tasks/${card.id}`, {
      method: 'PATCH',
      headers: { ...builderHeaders(), 'If-Match': String(card.version) },
      body: JSON.stringify({ scheduled_until: future }),
    });
    assert.equal(pr.status, 403);

    // Admin sets it, then builder tries to clear it -> still 403.
    const { response: ar, body: updated } = await jsonRequest(baseUrl, `/api/tasks/${card.id}`, {
      method: 'PATCH',
      headers: { ...adminHeaders(), 'If-Match': String(card.version) },
      body: JSON.stringify({ scheduled_until: future }),
    });
    assert.equal(ar.status, 200);
    assert.equal(updated.scheduled_until, future);

    const { response: br2 } = await jsonRequest(baseUrl, `/api/tasks/${card.id}`, {
      method: 'PATCH',
      headers: { ...builderHeaders(), 'If-Match': String(updated.version) },
      body: JSON.stringify({ scheduled_until: null }),
    });
    assert.equal(br2.status, 403);
  });

  it('auto-wakes BACKLOG card to READY on deadline, emits scheduled_wake signal, and logs actor=system', async () => {
    const wakeAt = '2026-12-24T12:00:00.000Z';
    const { response: cr, body: card } = await jsonRequest(baseUrl, '/api/tasks', {
      method: 'POST',
      headers: adminHeaders(),
      body: JSON.stringify({
        id: 'sw-backlog-wake',
        title: 'Backlog scheduled card',
        status: 'BACKLOG',
        round: 1,
        scheduled_until: wakeAt,
      }),
    });
    assert.equal(cr.status, 201);
    assert.equal(card.scheduled_until, wakeAt);
    assert.equal(card.assigned_agent, null);

    const signals = [];
    const unsub = store.onDiff((diff) => {
      if (diff?.kind === 'scheduled_wake') {
        signals.push(diff);
      }
    });

    try {
      // Before deadline: stays in BACKLOG.
      const rEarly = await store.reapExpiredClaims({ now: Date.parse(wakeAt) - 1000 });
      assert.ok(!rEarly.scheduled_wakes.includes(`${PROJECT}/sw-backlog-wake`));
      assert.equal(store.getTask('sw-backlog-wake', PROJECT).status, 'BACKLOG');

      // At deadline: wakes to READY, clears scheduled_until, emits signal + log.
      const rDue = await store.reapExpiredClaims({ now: Date.parse(wakeAt) });
      assert.ok(rDue.scheduled_wakes.includes(`${PROJECT}/sw-backlog-wake`));

      const woken = store.getTask('sw-backlog-wake', PROJECT);
      assert.equal(woken.status, 'READY');
      assert.equal(woken.scheduled_until, null);
      assert.equal(woken.assigned_agent, null);
      assert.equal(woken.version, card.version + 1);
      const wakeLog = woken.agent_logs.at(-1);
      assert.equal(wakeLog.agent_id, 'system');
      assert.equal(wakeLog.reason, 'scheduled_wake');
      assert.equal(signals.filter((s) => s.task?.id === 'sw-backlog-wake').length, 1);
    } finally {
      unsub();
    }
  });

  it('defaults block_kind=scheduled when moving to BLOCKED with scheduled_until and auto-wakes on deadline', async () => {
    const wakeAt = '2026-12-25T08:00:00.000Z';
    const { response: cr, body: card } = await jsonRequest(baseUrl, '/api/tasks', {
      method: 'POST',
      headers: adminHeaders(),
      body: JSON.stringify({
        id: 'sw-blocked-wake',
        title: 'Blocked scheduled card',
        status: 'BACKLOG',
        round: 1,
      }),
    });
    assert.equal(cr.status, 201);

    const { response: pr, body: parked } = await jsonRequest(baseUrl, `/api/tasks/${card.id}`, {
      method: 'PATCH',
      headers: { ...adminHeaders(), 'If-Match': String(card.version) },
      body: JSON.stringify({ status: 'BLOCKED', scheduled_until: wakeAt }),
    });
    assert.equal(pr.status, 200);
    assert.equal(parked.status, 'BLOCKED');
    assert.equal(parked.block_kind, 'scheduled');
    assert.equal(parked.scheduled_until, wakeAt);

    const res = await store.reapExpiredClaims({ now: Date.parse(wakeAt) + 5000 });
    assert.ok(res.scheduled_wakes.includes(`${PROJECT}/sw-blocked-wake`));

    const woken = store.getTask('sw-blocked-wake', PROJECT);
    assert.equal(woken.status, 'READY');
    assert.equal(woken.scheduled_until, null);
    assert.equal(woken.block_kind, null);
  });

  it('re-gates scheduled wake on open depends_on: clears scheduled_until and keeps waiting', async () => {
    const wakeAt = '2026-12-24T06:00:00.000Z';
    const { response: dr } = await jsonRequest(baseUrl, '/api/tasks', {
      method: 'POST',
      headers: adminHeaders(),
      body: JSON.stringify({
        id: 'sw-open-dep',
        title: 'Open blocker',
        status: 'BACKLOG',
        round: 1,
      }),
    });
    assert.equal(dr.status, 201);

    const { response: cr } = await jsonRequest(baseUrl, '/api/tasks', {
      method: 'POST',
      headers: adminHeaders(),
      body: JSON.stringify({
        id: 'sw-dep-waiter',
        title: 'Waiting on dep',
        status: 'BACKLOG',
        round: 1,
        depends_on: ['sw-open-dep'],
        scheduled_until: wakeAt,
      }),
    });
    assert.equal(cr.status, 201);

    const signals = [];
    const unsub = store.onDiff((diff) => {
      if (diff?.kind === 'scheduled_wake') {
        signals.push(diff);
      }
    });

    try {
      const res = await store.reapExpiredClaims({ now: Date.parse(wakeAt) });
      assert.ok(!res.scheduled_wakes.includes(`${PROJECT}/sw-dep-waiter`));

      const waiter = store.getTask('sw-dep-waiter', PROJECT);
      assert.equal(waiter.status, 'BACKLOG');
      assert.equal(waiter.scheduled_until, null);
      const lastLog = waiter.agent_logs.at(-1);
      assert.equal(lastLog.agent_id, 'system');
      assert.equal(lastLog.reason, 'scheduled_wake_waiting_dependency');
      assert.deepEqual(lastLog.unresolved_dependencies, ['sw-open-dep']);
      assert.equal(signals.filter((s) => s.task?.id === 'sw-dep-waiter').length, 0);
    } finally {
      unsub();
    }
  });

  it('supports manual early wake/cancel via scheduled_until: null', async () => {
    const wakeAt = '2026-12-24T18:00:00.000Z';
    const { response: cr, body: card } = await jsonRequest(baseUrl, '/api/tasks', {
      method: 'POST',
      headers: adminHeaders(),
      body: JSON.stringify({
        id: 'sw-cancel',
        title: 'Cancelled schedule',
        status: 'BACKLOG',
        round: 1,
        scheduled_until: wakeAt,
      }),
    });
    assert.equal(cr.status, 201);

    const { response: pr, body: cleared } = await jsonRequest(baseUrl, `/api/tasks/${card.id}`, {
      method: 'PATCH',
      headers: { ...adminHeaders(), 'If-Match': String(card.version) },
      body: JSON.stringify({ scheduled_until: null }),
    });
    assert.equal(pr.status, 200);
    assert.equal(cleared.scheduled_until, null);

    const res = await store.reapExpiredClaims({ now: Date.parse(wakeAt) + 10000 });
    assert.ok(!res.scheduled_wakes.includes(`${PROJECT}/sw-cancel`));
    assert.equal(store.getTask('sw-cancel', PROJECT).status, 'BACKLOG');
  });

  it('never auto-wakes human-only BLOCKED cards even when scheduled_until has elapsed', async () => {
    const wakeAt = '2026-12-24T00:00:00.000Z';
    const kinds = ['needs_input', 'capability', 'transient', 'dependency', null];

    for (const kind of kinds) {
      const id = `sw-human-${kind ?? 'null'}`;
      const { response: cr, body: card } = await jsonRequest(baseUrl, '/api/tasks', {
        method: 'POST',
        headers: adminHeaders(),
        body: JSON.stringify({
          id,
          title: `Human block ${String(kind)}`,
          status: 'BLOCKED',
          round: 1,
          block_kind: kind,
        }),
      });
      assert.equal(cr.status, 201);

      // Explicitly set scheduled_until while preserving block_kind.
      const { response: pr } = await jsonRequest(baseUrl, `/api/tasks/${card.id}`, {
        method: 'PATCH',
        headers: { ...adminHeaders(), 'If-Match': String(card.version) },
        body: JSON.stringify({ scheduled_until: wakeAt, block_kind: kind }),
      });
      assert.equal(pr.status, 200);
    }

    const res = await store.reapExpiredClaims({ now: Date.parse(wakeAt) + 60000 });
    for (const kind of kinds) {
      const id = `sw-human-${kind ?? 'null'}`;
      assert.ok(!res.scheduled_wakes.includes(`${PROJECT}/${id}`), `${id} must never auto-wake`);
      const t = store.getTask(id, PROJECT);
      assert.equal(t.status, 'BLOCKED');
      assert.equal(t.block_kind, kind);
      assert.equal(t.scheduled_until, wakeAt);
    }
  });

  it('masterUnlock summary exposes scheduled_until (timing only) without leaking prose', () => {
    assert.ok(SUMMARY_TASK_FIELDS.includes('scheduled_until'));
    const full = {
      id: 'sw-redact',
      project: PROJECT,
      title: 'Redaction check',
      status: 'BACKLOG',
      scheduled_until: '2026-12-30T00:00:00.000Z',
      description: 'SECRET PROSE',
      agent_logs: [{ timestamp: '2026-12-23T12:00:00.000Z', agent_id: 'operator-1', message: 'SECRET LOG' }],
      comments: [{ timestamp: '2026-12-23T12:00:00.000Z', author: 'operator-1', text: 'SECRET COMMENT' }],
      waiting_reason: 'SECRET WAIT REASON',
      metadata: { estimate: 3, secret_note: 'SECRET META' },
    };
    const summary = redactTaskDetails(full);
    assert.equal(summary.scheduled_until, '2026-12-30T00:00:00.000Z');
    assert.equal(summary.description, '');
    assert.deepEqual(summary.agent_logs, []);
    assert.deepEqual(summary.comments, []);
    assert.equal(summary.waiting_reason, undefined);
    assert.deepEqual(summary.metadata, { estimate: 3 });
    assert.equal(summary.details_locked, true);
  });
});
