import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server.js';
import * as store from '../store.js';

// Card stall-deadline-in-api: every task body (REST + SSE) carries the derived
// `stall_deadline_at` (= last_progress_at + the active stall window) and
// `stall_window_ms` while the reaper's stall check covers the card, and both
// are present-but-null otherwise. A heartbeat never moves the deadline.

const TOKEN = 'kanban-stalldeadline-token';
const STALL_MS = 60000;
const STAGE_STALL_MS = 600000;

function authHeader(token) {
  return ['B' + 'earer', token].join(' ');
}

function headers(role = 'builder', agentId) {
  return {
    Authorization: authHeader(TOKEN),
    'Content-Type': 'application/json',
    ...(role ? { 'X-Agent-Role': role } : {}),
    ...(agentId ? { 'X-Agent-Id': agentId } : {}),
  };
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

async function openStream(baseUrl, route) {
  const controller = new AbortController();
  const res = await fetch(`${baseUrl}${route}`, { signal: controller.signal });
  assert.equal(res.status, 200);
  const events = [];
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const pump = (async () => {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let idx;
        while ((idx = buffer.indexOf('\n\n')) !== -1) {
          const frame = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          const lines = frame.split('\n');
          const name = lines.find((l) => l.startsWith('event: '));
          const data = lines.find((l) => l.startsWith('data: '));
          if (name && data) events.push({ event: name.slice(7), data: JSON.parse(data.slice(6)) });
        }
      }
    } catch {/* aborted on close() */}
  })();
  return {
    events,
    async close() {
      controller.abort();
      await pump;
    },
    async waitFor(predicate, { timeoutMs = 3000 } = {}) {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        const hit = events.find(predicate);
        if (hit) return hit;
        if (Date.now() > deadline) {
          throw new Error(`timed out; saw: ${events.map((e) => e.event).join(', ') || '(none)'}`);
        }
        await new Promise((r) => setTimeout(r, 15));
      }
    },
  };
}

function expectedDeadline(card, windowMs) {
  return new Date(Date.parse(card.last_progress_at) + windowMs).toISOString();
}

function assertNullStall(card, label) {
  assert.ok(Object.prototype.hasOwnProperty.call(card, 'stall_deadline_at'), `${label}: stall_deadline_at present`);
  assert.ok(Object.prototype.hasOwnProperty.call(card, 'stall_window_ms'), `${label}: stall_window_ms present`);
  assert.equal(card.stall_deadline_at, null, `${label}: stall_deadline_at null`);
  assert.equal(card.stall_window_ms, null, `${label}: stall_window_ms null`);
}

describe('stall_deadline_at / stall_window_ms in the task API', () => {
  let tmpDir;
  let server;
  let baseUrl;
  let clockMs;

  const create = (id, status = 'READY') => jsonRequest(baseUrl, '/api/tasks', {
    method: 'POST', headers: headers(), body: JSON.stringify({ id, title: `Card ${id}`, status, round: 1 }),
  });
  const claim = (id, agent, role = 'builder') => jsonRequest(baseUrl, `/api/tasks/${id}/claim`, {
    method: 'POST', headers: headers(role, agent), body: JSON.stringify({ agent_id: agent }),
  });
  const heartbeat = (id, agent, role = 'builder') => jsonRequest(baseUrl, `/api/tasks/${id}/heartbeat`, {
    method: 'POST', headers: headers(role, agent), body: JSON.stringify({ agent_id: agent }),
  });
  const patch = (id, body, role, agent) => jsonRequest(baseUrl, `/api/tasks/${id}`, {
    method: 'PATCH', headers: headers(role, agent), body: JSON.stringify(body),
  });
  const get = (id) => jsonRequest(baseUrl, `/api/tasks/${id}`, { headers: headers() });

  before(async () => {
    process.env.KANBAN_AUTH_TOKEN = TOKEN;
    process.env.KANBAN_PROGRESS_STALL_MS = String(STALL_MS);
    process.env.KANBAN_STAGE_STALL_MS = String(STAGE_STALL_MS);
    delete process.env.KANBAN_STORAGE_BACKEND;
    delete process.env.KANBAN_DEFAULT_PROJECT;
    delete process.env.KANBAN_ARCHIVE_AFTER_DAYS;
    process.env.KANBAN_REAP_ENABLED = 'false';
    tmpDir = await mkdtemp(path.join(os.tmpdir(), 'kanban-stalldeadline-'));
    process.env.KANBAN_DATA_FILE = path.join(tmpDir, 'tasks.json');
    process.env.KANBAN_DATA_DIR = tmpDir;
    store.setStorage(null);
    store.setStorage(new store.JsonStorage(path.join(tmpDir, 'tasks.json')));
    await store.loadStore();
    clockMs = Date.now();
    store.setNowFn(() => clockMs);
    await new Promise((resolve) => {
      server = createApp().listen(0, '127.0.0.1', resolve);
    });
    baseUrl = `http://127.0.0.1:${server.address().port}`;
    // Burn the diff layer's priming pass so SSE assertions see real diffs.
    store.notify();
  });

  after(async () => {
    store.stopReaper();
    store.setNowFn(undefined);
    await new Promise((resolve) => server.close(resolve));
    await rm(tmpDir, { recursive: true, force: true });
    delete process.env.KANBAN_AUTH_TOKEN;
    delete process.env.KANBAN_PROGRESS_STALL_MS;
    delete process.env.KANBAN_STAGE_STALL_MS;
    delete process.env.KANBAN_REAP_ENABLED;
    delete process.env.KANBAN_DATA_FILE;
    delete process.env.KANBAN_DATA_DIR;
    store.setStorage(null);
  });

  it('a READY card carries both fields, present and null (stable contract)', async () => {
    const created = await create('sd-ready');
    assert.equal(created.response.status, 201);
    assertNullStall(created.body, 'create response');
    assertNullStall((await get('sd-ready')).body, 'GET /:id');
  });

  it('the claim response carries last_progress_at + KANBAN_PROGRESS_STALL_MS as ISO-8601', async () => {
    await create('sd-claim');
    const res = await claim('sd-claim', 'builder-a');
    assert.equal(res.response.status, 200);
    assert.equal(res.body.status, 'IN_PROGRESS');
    assert.equal(res.body.stall_window_ms, STALL_MS);
    assert.equal(typeof res.body.stall_deadline_at, 'string');
    assert.match(res.body.stall_deadline_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    assert.equal(res.body.stall_deadline_at, expectedDeadline(res.body, STALL_MS));
    assert.equal(res.body.stall_deadline_at, new Date(clockMs + STALL_MS).toISOString());
  });

  it('a heartbeat renews the lease but does NOT move stall_deadline_at', async () => {
    const before = (await get('sd-claim')).body;
    clockMs += 30000;
    const hb = await heartbeat('sd-claim', 'builder-a');
    assert.equal(hb.response.status, 200);
    assert.notEqual(hb.body.claim_expires_at, before.claim_expires_at, 'lease was renewed');
    assert.equal(hb.body.last_progress_at, before.last_progress_at, 'heartbeat is not progress');
    assert.equal(hb.body.stall_deadline_at, before.stall_deadline_at, 'deadline unchanged on the heartbeat response');
    assert.equal(hb.body.stall_window_ms, STALL_MS);
    assert.equal((await get('sd-claim')).body.stall_deadline_at, before.stall_deadline_at, 'deadline unchanged on GET');
  });

  it('progress (a log) moves the deadline forward', async () => {
    const before = (await get('sd-claim')).body;
    await new Promise((r) => setTimeout(r, 5));
    const res = await jsonRequest(baseUrl, '/api/tasks/sd-claim/logs', {
      method: 'POST', headers: headers('builder', 'builder-a'),
      body: JSON.stringify({ agent_id: 'builder-a', message: 'progress' }),
    });
    assert.equal(res.response.status, 200);
    assert.equal(res.body.stall_deadline_at, expectedDeadline(res.body, STALL_MS));
    assert.ok(Date.parse(res.body.stall_deadline_at) > Date.parse(before.stall_deadline_at), 'deadline advanced');
  });

  it('GET list carries the fields for every card', async () => {
    const res = await jsonRequest(baseUrl, '/api/tasks', { headers: headers() });
    assert.equal(res.response.status, 200);
    const byId = new Map(res.body.map((t) => [t.id, t]));
    assertNullStall(byId.get('sd-ready'), 'list READY');
    const active = byId.get('sd-claim');
    assert.equal(active.stall_deadline_at, expectedDeadline(active, STALL_MS));
  });

  it('the fields are derived only: nothing is persisted on the stored card', () => {
    const stored = store.getTask('sd-claim');
    assert.equal(Object.prototype.hasOwnProperty.call(stored, 'stall_deadline_at'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(stored, 'stall_window_ms'), false);
  });

  it('IN_REVIEW follows the reaper predicate and uses KANBAN_STAGE_STALL_MS', async () => {
    await create('sd-review');
    await claim('sd-review', 'builder-b');
    const res = await patch('sd-review', { status: 'IN_REVIEW' }, 'builder', 'builder-b');
    assert.equal(res.response.status, 200);
    assert.equal(res.body.status, 'IN_REVIEW');
    assert.equal(res.body.stall_window_ms, STAGE_STALL_MS);
    assert.equal(res.body.stall_deadline_at, expectedDeadline(res.body, STAGE_STALL_MS));
  });

  it('a PLANNING claim is covered by the short window', async () => {
    await create('sd-plan');
    const res = await claim('sd-plan', 'planner-a', 'planner');
    assert.equal(res.response.status, 200);
    assert.equal(res.body.status, 'PLANNING');
    assert.equal(res.body.stall_window_ms, STALL_MS);
    assert.equal(res.body.stall_deadline_at, expectedDeadline(res.body, STALL_MS));
  });

  it('BACKLOG, READY_TO_SHIP and ownerless active cards are null', () => {
    const base = {
      id: 'x', project: 'default', assigned_agent: 'a', claim_expires_at: new Date(clockMs + 1e6).toISOString(),
      last_progress_at: new Date(clockMs).toISOString(),
    };
    assertNullStall(store.withStallFields({ ...base, status: 'BACKLOG' }), 'BACKLOG');
    assertNullStall(store.withStallFields({ ...base, status: 'READY_TO_SHIP' }), 'READY_TO_SHIP');
    assertNullStall(store.withStallFields({ ...base, status: 'DONE' }), 'DONE');
    assertNullStall(store.withStallFields({ ...base, status: 'IN_PROGRESS', assigned_agent: null }), 'ownerless');
    assertNullStall(store.withStallFields({ ...base, status: 'IN_PROGRESS', claim_expires_at: null }), 'leaseless');
    assertNullStall(store.withStallFields({ ...base, status: 'IN_PROGRESS', last_progress_at: null }), 'no progress stamp');
    const covered = store.withStallFields({ ...base, status: 'IN_PROGRESS' });
    assert.equal(covered.stall_window_ms, STALL_MS);
  });

  it('a disabled stall window (KANBAN_PROGRESS_STALL_MS=0) yields null', async () => {
    process.env.KANBAN_PROGRESS_STALL_MS = '0';
    try {
      assertNullStall((await get('sd-claim')).body, 'disabled window');
    } finally {
      process.env.KANBAN_PROGRESS_STALL_MS = String(STALL_MS);
    }
  });

  it('the reaper reclaims exactly at stall_deadline_at, not a millisecond before', async () => {
    await create('sd-reap');
    const claimed = (await claim('sd-reap', 'builder-c')).body;
    const deadlineMs = Date.parse(claimed.stall_deadline_at);
    // Keep the lease alive past the deadline so only the stall branch can fire.
    const t = store.getTask('sd-reap');
    t.claim_expires_at = new Date(deadlineMs + 3600000).toISOString();

    const early = await store.reapExpiredClaims({ now: deadlineMs - 1 });
    assert.equal(early.reclaimed.includes('default/sd-reap'), false, 'not reclaimed 1ms before the deadline');
    const due = await store.reapExpiredClaims({ now: deadlineMs });
    assert.ok(due.reclaimed.includes('default/sd-reap'), 'reclaimed at the deadline');
    const after = (await get('sd-reap')).body;
    assert.equal(after.status, 'READY');
    assertNullStall(after, 'after reclaim');
  });

  it('SSE diff frames carry the fields on the task', async () => {
    const stream = await openStream(baseUrl, '/api/events?mode=diff');
    try {
      await create('sd-sse');
      await claim('sd-sse', 'builder-d');
      const claimedEvt = await stream.waitFor((e) => e.event === 'task.claimed' && e.data.task?.id === 'sd-sse');
      assert.equal(claimedEvt.data.task.stall_window_ms, STALL_MS);
      assert.equal(claimedEvt.data.task.stall_deadline_at, expectedDeadline(claimedEvt.data.task, STALL_MS));
      const createdEvt = await stream.waitFor((e) => e.event === 'task.created' && e.data.task?.id === 'sd-sse');
      assertNullStall(createdEvt.data.task, 'SSE created');
    } finally {
      await stream.close();
    }
  });

  it('the summary (details-locked) shape keeps the fields', async () => {
    const { redactTaskDetails, SUMMARY_TASK_FIELDS } = await import('../masterUnlock.js');
    assert.ok(SUMMARY_TASK_FIELDS.includes('stall_deadline_at'));
    assert.ok(SUMMARY_TASK_FIELDS.includes('stall_window_ms'));
    const summary = redactTaskDetails(store.withStallFields(store.getTask('sd-sse')));
    assert.equal(summary.stall_window_ms, STALL_MS);
    assert.equal(typeof summary.stall_deadline_at, 'string');
  });
});
