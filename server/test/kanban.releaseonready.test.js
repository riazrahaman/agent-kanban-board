import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server.js';
import * as store from '../store.js';

// v3.24.0: a card demoted to READY (any caller, any path) releases its owner
// and lease so another agent can claim it; DONE keeps the owner for
// attribution; a heartbeat can never re-attach a lease to a READY card.

const TOKEN = 'kanban-releaseonready-token';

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

describe('KB-release-on-ready: READY demotion releases owner + lease', () => {
  let tmpDir;
  let server;
  let baseUrl;

  const create = (id) => jsonRequest(baseUrl, '/api/tasks', {
    method: 'POST', headers: headers(), body: JSON.stringify({ id, title: `Card ${id}`, status: 'READY', round: 1 }),
  });
  const claim = (id, agent, role) => jsonRequest(baseUrl, `/api/tasks/${id}/claim`, {
    method: 'POST', headers: headers(role, agent), body: JSON.stringify({ agent_id: agent }),
  });
  const patch = (id, body, role, agent) => jsonRequest(baseUrl, `/api/tasks/${id}`, {
    method: 'PATCH', headers: headers(role, agent), body: JSON.stringify(body),
  });
  const heartbeat = (id, agent, role = 'builder') => jsonRequest(baseUrl, `/api/tasks/${id}/heartbeat`, {
    method: 'POST', headers: headers(role, agent), body: JSON.stringify({ agent_id: agent }),
  });

  function assertReleased(card, label) {
    assert.equal(card.status, 'READY', `${label}: status`);
    assert.equal(card.assigned_agent, null, `${label}: owner cleared`);
    assert.equal(card.claim_expires_at, null, `${label}: lease cleared`);
    assert.equal(card.claim_lease_ms ?? null, null, `${label}: pinned window cleared`);
  }

  // Walk a fresh card to IN_REVIEW, owned by `builder`.
  async function toInReview(id, builder) {
    assert.equal((await create(id)).response.status, 201);
    assert.equal((await claim(id, builder)).response.status, 200);
    const res = await patch(id, { status: 'IN_REVIEW' }, 'builder', builder);
    assert.equal(res.response.status, 200);
    assert.equal(res.body.assigned_agent, builder);
    return res.body;
  }

  before(async () => {
    process.env.KANBAN_AUTH_TOKEN = TOKEN;
    delete process.env.KANBAN_STORAGE_BACKEND;
    delete process.env.KANBAN_DEFAULT_PROJECT;
    delete process.env.KANBAN_ARCHIVE_AFTER_DAYS;
    process.env.KANBAN_REAP_ENABLED = 'false';
    tmpDir = await mkdtemp(path.join(os.tmpdir(), 'kanban-releaseonready-'));
    process.env.KANBAN_DATA_FILE = path.join(tmpDir, 'tasks.json');
    process.env.KANBAN_DATA_DIR = tmpDir;
    store.setStorage(null);
    store.setStorage(new store.JsonStorage(path.join(tmpDir, 'tasks.json')));
    await store.loadStore();
    await new Promise((resolve) => {
      server = createApp().listen(0, '127.0.0.1', resolve);
    });
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    store.stopReaper();
    await new Promise((resolve) => server.close(resolve));
    await rm(tmpDir, { recursive: true, force: true });
    delete process.env.KANBAN_AUTH_TOKEN;
    delete process.env.KANBAN_REAP_ENABLED;
    delete process.env.KANBAN_DATA_FILE;
    delete process.env.KANBAN_DATA_DIR;
    store.setStorage(null);
  });

  it('IN_REVIEW -> READY (via BLOCKED, admin) clears owner + lease; another agent can claim', async () => {
    await toInReview('ror-1', 'builder-a');
    const blocked = await patch('ror-1', { status: 'BLOCKED' }, 'admin', 'ops-1');
    assert.equal(blocked.response.status, 200);
    assert.equal(blocked.body.assigned_agent, 'builder-a', 'BLOCKED keeps owner (COR-13, unchanged)');

    const ready = await patch('ror-1', { status: 'READY' }, 'admin', 'ops-1');
    assert.equal(ready.response.status, 200);
    assertReleased(ready.body, 'BLOCKED -> READY');

    const reclaim = await claim('ror-1', 'builder-b');
    assert.equal(reclaim.response.status, 200, 'released card is claimable by another agent');
    assert.equal(reclaim.body.assigned_agent, 'builder-b');
    assert.equal(reclaim.body.status, 'IN_PROGRESS');
  });

  it('a direct IN_REVIEW -> READY PATCH stays an illegal transition (owner untouched)', async () => {
    await toInReview('ror-2', 'builder-c');
    const res = await patch('ror-2', { status: 'READY' }, 'admin', 'ops-1');
    assert.equal(res.response.status, 409);
    assert.equal(store.getTask('ror-2').assigned_agent, 'builder-c');
  });

  it('a privileged PLANNING -> READY demotion releases the planner (was kept before v3.24.0)', async () => {
    assert.equal((await create('ror-3')).response.status, 201);
    const planned = await claim('ror-3', 'planner-a', 'planner');
    assert.equal(planned.response.status, 200);
    assert.equal(planned.body.status, 'PLANNING');

    const ready = await patch('ror-3', { status: 'READY' }, 'admin', 'ops-1');
    assert.equal(ready.response.status, 200);
    assertReleased(ready.body, 'PLANNING -> READY (admin)');

    const reclaim = await claim('ror-3', 'builder-d');
    assert.equal(reclaim.response.status, 200);
    assert.equal(reclaim.body.assigned_agent, 'builder-d');
  });

  it('an admin demotion with no agent id (no X-Agent-Id) also releases', async () => {
    assert.equal((await create('ror-4')).response.status, 201);
    assert.equal((await claim('ror-4', 'planner-b', 'planner')).response.status, 200);
    const ready = await patch('ror-4', { status: 'READY' }, 'admin');
    assert.equal(ready.response.status, 200);
    assertReleased(ready.body, 'PLANNING -> READY (admin, no agent id)');
    assert.equal((await claim('ror-4', 'builder-e')).response.status, 200);
  });

  it('DONE keeps owner and lease; DONE -> READY is refused', async () => {
    // Privileged walk to DONE: owner is kept on every edge (lifecycle repair).
    await toInReview('ror-5', 'builder-f');
    for (const status of ['VALIDATION', 'READY_TO_SHIP', 'DONE']) {
      const res = await patch('ror-5', { status }, 'admin', 'ops-1');
      assert.equal(res.response.status, 200, status);
    }
    const done = store.getTask('ror-5');
    assert.equal(done.status, 'DONE');
    assert.equal(done.assigned_agent, 'builder-f', 'DONE keeps the owner for attribution');
    assert.ok(done.claim_expires_at, 'DONE keeps the lease');

    const back = await patch('ror-5', { status: 'READY' }, 'admin', 'ops-1');
    assert.equal(back.response.status, 409, 'DONE is terminal');
    assert.equal(store.getTask('ror-5').assigned_agent, 'builder-f');
  });

  it('a releaser entering DONE holds custody with a live lease', async () => {
    await toInReview('ror-6', 'builder-g');
    assert.equal((await patch('ror-6', { status: 'VALIDATION' }, 'reviewer', 'reviewer-a')).response.status, 200);
    assert.equal((await patch('ror-6', { status: 'READY_TO_SHIP' }, 'tester', 'tester-a')).response.status, 200);
    const done = await patch('ror-6', { status: 'DONE' }, 'releaser', 'releaser-a');
    assert.equal(done.response.status, 200);
    assert.equal(done.body.assigned_agent, 'releaser-a');
    assert.ok(done.body.claim_expires_at, 'releaser lease is armed on DONE');
  });

  it('a heartbeat on a READY card with a stale owner is refused and re-attaches nothing', async () => {
    assert.equal((await create('ror-7')).response.status, 201);
    // Legacy shape (pre-v3.24.0 demotion): READY but still owned + leased.
    const live = store.getTask('ror-7');
    const staleExpiry = new Date(Date.now() + 60_000).toISOString();
    live.assigned_agent = 'ghost-a';
    live.claim_expires_at = staleExpiry;

    const hb = await heartbeat('ror-7', 'ghost-a');
    assert.equal(hb.response.status, 409);
    assert.equal(hb.body.reason, 'not_claimed');

    const priv = await heartbeat('ror-7', 'ops-1', 'admin');
    assert.equal(priv.response.status, 409, 'privileged heartbeat is refused on READY too');

    const after1 = store.getTask('ror-7');
    assert.equal(after1.status, 'READY');
    assert.equal(after1.claim_expires_at, staleExpiry, 'lease not extended by heartbeat');

    // A holder PATCH on the READY card is not proof of life either.
    const edit = await patch('ror-7', { title: 'Edited by stale owner' }, 'builder', 'ghost-a');
    assert.equal(edit.response.status, 200);
    assert.equal(edit.body.claim_expires_at, staleExpiry, 'holder write does not renew a READY lease');
  });

  it('a heartbeat on a READY card with no owner stays not_claimed (unchanged)', async () => {
    assert.equal((await create('ror-8')).response.status, 201);
    const hb = await heartbeat('ror-8', 'builder-h');
    assert.equal(hb.response.status, 409);
    assert.equal(hb.body.reason, 'not_claimed');
    assert.equal(store.getTask('ror-8').assigned_agent, null);
  });

  it('the holder heartbeat on an active card still renews (unchanged)', async () => {
    assert.equal((await create('ror-9')).response.status, 201);
    const claimed = await claim('ror-9', 'builder-i');
    assert.equal(claimed.response.status, 200);
    const hb = await heartbeat('ror-9', 'builder-i');
    assert.equal(hb.response.status, 200);
    assert.equal(hb.body.assigned_agent, 'builder-i');
    assert.ok(Date.parse(hb.body.claim_expires_at) >= Date.parse(claimed.body.claim_expires_at));
  });

  it('/assign null on an active card still releases to READY (unchanged)', async () => {
    assert.equal((await create('ror-10')).response.status, 201);
    assert.equal((await claim('ror-10', 'builder-j')).response.status, 200);
    const res = await jsonRequest(baseUrl, '/api/tasks/ror-10/assign', {
      method: 'POST', headers: headers('admin', 'ops-1'), body: JSON.stringify({ agent_id: null }),
    });
    assert.equal(res.response.status, 200);
    assertReleased(res.body.task || res.body, '/assign null');
    assert.equal((await claim('ror-10', 'builder-k')).response.status, 200);
  });
});
