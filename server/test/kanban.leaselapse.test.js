import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server.js';
import * as store from '../store.js';

// v3.29.1: once claim_expires_at <= now (judged on the store's injectable lease
// clock, under the mutation lock), NO write by the former holder renews the
// lease, swept or not. v3.29.0 closed this for POST /logs; this file pins the
// other holder write paths:
//   - PATCH field edit by the lapsed holder: accepted, lease not renewed.
//   - PATCH status transition that keeps custody with the lapsed holder
//     (IN_PROGRESS -> IN_REVIEW stays with the builder): accepted, not renewed.
//   - PATCH transition that hands custody to a DIFFERENT worker: a fresh lease
//     for the new holder (a new grant, not a resurrection).
//   - a lapsed-holder write renews none of its sibling leases.
//   - single-card heartbeat: 409 not_lease_holder (also kanban.lease.test.js 9b).
//   - re-claim of your own active card: 409 not_lease_holder.
//   - bulk heartbeat: 200, the lapsed card is skipped, live ones renewed.

const TOKEN = 'kanban-leaselapse-token';
const TTL_MS = 60_000;

const authHeader = (token) => ['B' + 'earer', token].join(' ');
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
  try { body = await response.json(); } catch { body = null; }
  return { response, body };
}

describe('v3.29.1: a lapsed lease is never renewed by a holder write', () => {
  let tmpDir;
  let server;
  let baseUrl;
  let clockMs;

  const iso = (ms) => new Date(ms).toISOString();
  const create = (id) => jsonRequest(baseUrl, '/api/tasks', {
    method: 'POST', headers: headers(), body: JSON.stringify({ id, title: `Card ${id}`, status: 'READY', round: 1 }),
  });
  const claim = (id, agent) => jsonRequest(baseUrl, `/api/tasks/${id}/claim`, {
    method: 'POST', headers: headers('builder', agent), body: JSON.stringify({ agent_id: agent }),
  });
  const patch = (id, body, agent, role = 'builder') => jsonRequest(baseUrl, `/api/tasks/${id}`, {
    method: 'PATCH', headers: headers(role, agent), body: JSON.stringify(body),
  });
  async function held(id, agent = 'builder-l') {
    await create(id);
    const r = await claim(id, agent);
    assert.equal(r.response.status, 200);
    return r.body;
  }
  function lapse(id) {
    const dead = iso(clockMs - 1000);
    store.getTask(id).claim_expires_at = dead;
    return dead;
  }

  before(async () => {
    process.env.KANBAN_AUTH_TOKEN = TOKEN;
    process.env.KANBAN_CLAIM_TTL_MS = String(TTL_MS);
    process.env.KANBAN_REAP_ENABLED = 'false';
    delete process.env.KANBAN_STORAGE_BACKEND;
    delete process.env.KANBAN_DEFAULT_PROJECT;
    delete process.env.KANBAN_HOLDER_WRITE_RENEWS_ALL;
    delete process.env.KANBAN_MAX_CLAIMS_PER_AGENT;
    tmpDir = await mkdtemp(path.join(os.tmpdir(), 'kanban-leaselapse-'));
    process.env.KANBAN_DATA_FILE = path.join(tmpDir, 'tasks.json');
    process.env.KANBAN_DATA_DIR = tmpDir;
    store.setStorage(null);
    store.setStorage(new store.JsonStorage(path.join(tmpDir, 'tasks.json')));
    await store.loadStore();
    clockMs = Date.now();
    store.setNowFn(() => clockMs);
    await new Promise((resolve) => { server = createApp().listen(0, '127.0.0.1', resolve); });
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    store.stopReaper();
    store.setNowFn(undefined);
    await new Promise((resolve) => server.close(resolve));
    await rm(tmpDir, { recursive: true, force: true });
    for (const k of ['KANBAN_AUTH_TOKEN', 'KANBAN_CLAIM_TTL_MS', 'KANBAN_REAP_ENABLED', 'KANBAN_DATA_FILE', 'KANBAN_DATA_DIR']) delete process.env[k];
    store.setStorage(null);
  });

  it('leaseLapsedAt: expired or unparsable -> lapsed; live or absent -> not', () => {
    assert.equal(store.leaseLapsedAt({ claim_expires_at: iso(1000) }, 1000), true, 'exactly now is lapsed');
    assert.equal(store.leaseLapsedAt({ claim_expires_at: iso(1001) }, 1000), false);
    assert.equal(store.leaseLapsedAt({ claim_expires_at: 'garbage' }, 1000), true);
    assert.equal(store.leaseLapsedAt({ claim_expires_at: null }, 1000), false);
    assert.equal(store.leaseLapsedAt(null, 1000), false);
  });

  it('control: a live holder PATCH still renews the lease', async () => {
    await held('ll-live');
    clockMs += 10_000;
    const r = await patch('ll-live', { title: 'edited' }, 'builder-l');
    assert.equal(r.response.status, 200);
    assert.equal(store.getTask('ll-live').claim_expires_at, iso(clockMs + TTL_MS));
  });

  it('PATCH field edit by a lapsed holder is accepted but does not renew; the reaper still reclaims', async () => {
    await held('ll-field');
    const dead = lapse('ll-field');
    const before = store.getTask('ll-field').version;
    const r = await patch('ll-field', { title: 'late edit' }, 'builder-l');
    assert.equal(r.response.status, 200, 'the edit itself is accepted');
    const t = store.getTask('ll-field');
    assert.equal(t.title, 'late edit');
    assert.equal(t.version, before + 1);
    assert.equal(t.claim_expires_at, dead, 'the lapsed lease is not resurrected');
    const res = await store.reapExpiredClaims({ now: clockMs });
    assert.ok(res.reclaimed.includes('default/ll-field'));
    assert.equal(store.getTask('ll-field').status, 'READY');
  });

  it('PATCH transition that keeps custody with the lapsed holder (IN_PROGRESS -> IN_REVIEW) is accepted without renewal', async () => {
    await held('ll-trans');
    const dead = lapse('ll-trans');
    const r = await patch('ll-trans', { status: 'IN_REVIEW' }, 'builder-l');
    assert.equal(r.response.status, 200);
    const t = store.getTask('ll-trans');
    assert.equal(t.status, 'IN_REVIEW');
    assert.equal(t.assigned_agent, 'builder-l');
    assert.equal(t.claim_expires_at, dead, 'custody stays, the dead expiry stays');
    const res = await store.reapExpiredClaims({ now: clockMs });
    assert.ok(res.reclaimed.includes('default/ll-trans'), 'still reaped as lease_expired');
  });

  it('PATCH transition that hands custody to a NEW worker arms a fresh lease for them', async () => {
    await held('ll-handoff');
    assert.equal((await patch('ll-handoff', { status: 'IN_REVIEW' }, 'builder-l')).response.status, 200);
    lapse('ll-handoff');
    const r = await patch('ll-handoff', { status: 'VALIDATION' }, 'reviewer-l', 'reviewer');
    assert.equal(r.response.status, 200);
    const t = store.getTask('ll-handoff');
    assert.equal(t.assigned_agent, 'reviewer-l');
    assert.equal(t.claim_expires_at, iso(clockMs + TTL_MS), 'a new grant, not a resurrection');
  });

  it('a lapsed-holder PATCH renews none of its sibling leases (a live-holder PATCH does)', async () => {
    await held('ll-sib-a', 'builder-s');
    await held('ll-sib-b', 'builder-s');
    clockMs += 5_000;
    const bExpiry = store.getTask('ll-sib-b').claim_expires_at;
    lapse('ll-sib-a');
    assert.equal((await patch('ll-sib-a', { title: 'late' }, 'builder-s')).response.status, 200);
    assert.equal(store.getTask('ll-sib-b').claim_expires_at, bExpiry, 'sibling untouched by a lapsed write');
    await create('ll-sib-c');
    await claim('ll-sib-c', 'builder-s');
    clockMs += 5_000;
    assert.equal((await patch('ll-sib-c', { title: 'live' }, 'builder-s')).response.status, 200);
    assert.equal(store.getTask('ll-sib-b').claim_expires_at, iso(clockMs + TTL_MS), 'a live write renews siblings');
    assert.equal(store.getTask('ll-sib-a').claim_expires_at, iso(clockMs - 5_000 - 1000), 'never the lapsed one');
  });

  it('single-card heartbeat on a lapsed lease: 409 not_lease_holder, nothing written', async () => {
    await held('ll-hb');
    const dead = lapse('ll-hb');
    const v = store.getTask('ll-hb').version;
    const r = await jsonRequest(baseUrl, '/api/tasks/ll-hb/heartbeat', {
      method: 'POST', headers: headers('builder', 'builder-l'), body: JSON.stringify({ agent_id: 'builder-l' }),
    });
    assert.equal(r.response.status, 409);
    assert.equal(r.body.reason, 'not_lease_holder');
    assert.equal(store.getTask('ll-hb').claim_expires_at, dead);
    assert.equal(store.getTask('ll-hb').version, v);
  });

  it('re-claiming your own active card on a lapsed lease: 409 not_lease_holder (a live re-claim still works)', async () => {
    await held('ll-reclaim');
    clockMs += 1_000;
    const live = await claim('ll-reclaim', 'builder-l');
    assert.equal(live.response.status, 200, 'live re-claim still allowed');
    const dead = lapse('ll-reclaim');
    const r = await claim('ll-reclaim', 'builder-l');
    assert.equal(r.response.status, 409);
    assert.equal(r.body.reason, 'not_lease_holder');
    assert.equal(store.getTask('ll-reclaim').claim_expires_at, dead);
  });

  it('bulk heartbeat skips the lapsed card (200) and renews the live one', async () => {
    await held('ll-bulk-dead', 'builder-b');
    await held('ll-bulk-live', 'builder-b');
    const dead = lapse('ll-bulk-dead');
    clockMs += 1_000;
    const r = await jsonRequest(baseUrl, '/api/agents/builder-b/heartbeat?project=default', {
      method: 'POST', headers: headers('builder', 'builder-b'), body: '{}',
    });
    assert.equal(r.response.status, 200);
    assert.deepEqual(r.body.renewed, ['default/ll-bulk-live']);
    assert.equal(store.getTask('ll-bulk-dead').claim_expires_at, dead);
    assert.equal(store.getTask('ll-bulk-live').claim_expires_at, iso(clockMs + TTL_MS));
  });
});
