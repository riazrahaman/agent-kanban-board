import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server.js';
import * as store from '../store.js';
import { GitYamlStorage } from '../storage.js';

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

  // ---- v3.29.1 review round 1 (Codex): claim cap order, recovery hint, claim_id ----

  it('a lapsed holder at its claim cap gets not_lease_holder, not claim_limit', async () => {
    process.env.KANBAN_MAX_CLAIMS_PER_AGENT = '1';
    try {
      await held('ll-cap', 'builder-cap');
      lapse('ll-cap');
      const r = await claim('ll-cap', 'builder-cap');
      assert.equal(r.response.status, 409);
      assert.equal(r.body.reason, 'not_lease_holder', 'the lapse is reported before the cap');
      assert.match(r.body.hint, /assign/);
      // The cap itself still applies to a genuinely new claim.
      await create('ll-cap-2');
      const other = await claim('ll-cap-2', 'builder-cap');
      assert.equal(other.body.reason, 'claim_limit');
    } finally {
      delete process.env.KANBAN_MAX_CLAIMS_PER_AGENT;
    }
  });

  it('the lapsed-lease 409 says how to recover: reaper -> READY when reaped, operator /assign when not', async () => {
    await held('ll-hint');
    lapse('ll-hint');
    const beat = () => jsonRequest(baseUrl, '/api/tasks/ll-hint/heartbeat', {
      method: 'POST', headers: headers('builder', 'builder-l'), body: JSON.stringify({ agent_id: 'builder-l' }),
    });
    // This suite runs with KANBAN_REAP_ENABLED=false: nothing will reap it.
    let r = await beat();
    assert.equal(r.body.reason, 'not_lease_holder');
    assert.match(r.body.hint, /will not be reaped \(KANBAN_REAP_ENABLED=false\)/);
    assert.match(r.body.hint, /POST \/api\/tasks\/ll-hint\/assign/);
    assert.ok(r.body.error.includes(r.body.hint), 'the message carries the hint too');
    process.env.KANBAN_REAP_ENABLED = 'true';
    try {
      r = await beat();
      assert.match(r.body.hint, /reaper will return ll-hint to READY/);
      // READY_TO_SHIP is never reclaimed, reaper or not.
      store.getTask('ll-hint').status = 'READY_TO_SHIP';
      r = await beat();
      assert.match(r.body.hint, /READY_TO_SHIP is never reclaimed/);
      assert.match(r.body.hint, /assign/);
    } finally {
      process.env.KANBAN_REAP_ENABLED = 'false';
    }
  });

  it('claim_id: fresh on every grant (claim, same-agent assign, hand-off), kept across renewals, null once released', async () => {
    const created = await create('ll-cid');
    assert.equal(created.body.claim_id, null, 'present and null on an unclaimed card');
    const c1 = (await claim('ll-cid', 'builder-c')).body.claim_id;
    assert.match(c1, /^[0-9a-f-]{36}$/);
    const hb = await jsonRequest(baseUrl, '/api/tasks/ll-cid/heartbeat', {
      method: 'POST', headers: headers('builder', 'builder-c'), body: JSON.stringify({ agent_id: 'builder-c' }),
    });
    assert.equal(hb.body.claim_id, c1, 'a heartbeat keeps the claim');
    assert.equal((await patch('ll-cid', { title: 'x' }, 'builder-c')).body.claim_id, c1, 'a holder edit keeps it');
    assert.equal((await patch('ll-cid', { status: 'IN_REVIEW' }, 'builder-c')).body.claim_id, c1, 'self-custody transition keeps it');
    // Same agent, same reclaim_count - but a new grant.
    const assigned = await store.assignTask('ll-cid', 'builder-c', { caller: { role: 'admin' } });
    assert.equal(assigned.status, 200);
    const c2 = store.withStallFields(store.getTask('ll-cid')).claim_id;
    assert.ok(c2 && c2 !== c1, 'a same-agent /assign is a new claim id');
    assert.equal(store.getTask('ll-cid').reclaim_count, 0, '(reclaim_count did not move)');
    // Hand-off to a different worker: new claim id.
    await patch('ll-cid', { status: 'IN_REVIEW' }, 'builder-c');
    const handed = await patch('ll-cid', { status: 'VALIDATION' }, 'reviewer-c', 'reviewer');
    assert.equal(handed.body.assigned_agent, 'reviewer-c');
    assert.ok(handed.body.claim_id && handed.body.claim_id !== c2);
    // Release by an operator: null.
    await store.assignTask('ll-cid', null, { caller: { role: 'admin' } });
    assert.equal(store.getTask('ll-cid').claim_id, null);
    assert.equal(store.withStallFields(store.getTask('ll-cid')).claim_id, null);
    // Re-claim, then a reaper reclaim: null again; the next claim is new.
    const c3 = (await claim('ll-cid', 'builder-c')).body.claim_id;
    assert.ok(c3 && ![c1, c2].includes(c3));
    lapse('ll-cid');
    await store.reapExpiredClaims({ now: clockMs });
    assert.equal(store.getTask('ll-cid').claim_id, null, 'cleared by a reclaim');
    const c4 = (await claim('ll-cid', 'builder-c')).body.claim_id;
    assert.ok(c4 && c4 !== c3);
  });

  it('claim_id survives a JSON reload and a git-yaml round-trip (written only while set)', async () => {
    const c = (await held('ll-cid-persist')).claim_id;
    await store.loadStore();
    assert.equal(store.getTask('ll-cid-persist').claim_id, c, 'JSON store reload');
    const dir = await mkdtemp(path.join(os.tmpdir(), 'kanban-cid-git-'));
    try {
      const s = new GitYamlStorage(dir, { autoCommit: false, project: 'p' });
      const base = { id: 'g1', title: 'G', round: 1, status: 'IN_PROGRESS', assigned_agent: 'a', claim_expires_at: '2026-12-19T12:00:00.000Z' };
      assert.equal('claim_id' in s.serializeCard(base, base.status), false, 'not written when unset');
      await s.saveTask({ ...base, claim_id: 'cid-123' });
      const yml = (await readdir(dir, { recursive: true })).find((n) => String(n).endsWith('.yml'));
      assert.match(await readFile(path.join(dir, yml), 'utf8'), /^claim_id: cid-123$/m);
      const loaded = await new GitYamlStorage(dir, { autoCommit: false, project: 'p' }).load();
      const back = (Array.isArray(loaded) ? loaded : loaded.tasks || []).find((t) => t.id === 'g1');
      assert.equal(back.claim_id, 'cid-123');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  // ---- v3.29.1 review round 2 (Codex): expected_claim_id guard on POST /:id/logs ----

  it('POST /:id/logs expected_claim_id: mismatch refused (409 claim_id_mismatch, nothing written), match accepted, absent unchanged', async () => {
    const c1 = (await held('ll-ecid', 'builder-e')).claim_id;
    const postLog = (body, agent = 'builder-e') => jsonRequest(baseUrl, '/api/tasks/ll-ecid/logs', {
      method: 'POST',
      headers: headers('builder', agent),
      body: JSON.stringify({ agent_id: agent, ...body }),
    });

    // Match accepted (plain log and wait log).
    const okPlain = await postLog({ message: 'step 1', expected_claim_id: c1 });
    assert.equal(okPlain.response.status, 200);
    assert.equal(okPlain.body.agent_logs.at(-1).message, 'step 1');
    const okWait = await postLog({ message: 'waiting', wait: { reason: 'ci', for_ms: 120_000 }, expected_claim_id: c1 });
    assert.equal(okWait.response.status, 200);
    assert.ok(okWait.body.waiting_until);

    // Mismatch refused: wrong string, nothing written (version, logs, waiting_until unchanged).
    const before = store.getTask('ll-ecid');
    const beforeLen = before.agent_logs.length;
    const beforeVer = before.version;
    const beforeWait = before.waiting_until;
    const bad = await postLog({ message: 'stale write', wait: { reason: 'stale', for_ms: 120_000 }, expected_claim_id: 'wrong-claim-id' });
    assert.equal(bad.response.status, 409);
    assert.equal(bad.body.reason, 'claim_id_mismatch');
    assert.equal(store.getTask('ll-ecid').agent_logs.length, beforeLen, 'nothing written on mismatch');
    assert.equal(store.getTask('ll-ecid').version, beforeVer, 'version unchanged on mismatch');
    assert.equal(store.getTask('ll-ecid').waiting_until, beforeWait);

    // After a same-agent /assign, the old claim_id is refused; absent still succeeds; new claim_id succeeds.
    await store.assignTask('ll-ecid', 'builder-e', { caller: { role: 'admin' } });
    const c2 = store.getTask('ll-ecid').claim_id;
    assert.notEqual(c2, c1);
    const afterAssignLen = store.getTask('ll-ecid').agent_logs.length;
    const stale = await postLog({ message: 'for old claim', expected_claim_id: c1 });
    assert.equal(stale.response.status, 409);
    assert.equal(stale.body.reason, 'claim_id_mismatch');
    assert.equal(store.getTask('ll-ecid').agent_logs.length, afterAssignLen);

    const absent = await postLog({ message: 'no guard' });
    assert.equal(absent.response.status, 200);
    assert.equal(absent.body.agent_logs.at(-1).message, 'no guard');

    const explicitNull = await postLog({ message: 'null guard', expected_claim_id: null });
    assert.equal(explicitNull.response.status, 200);

    const matchedNew = await postLog({ message: 'for new claim', expected_claim_id: c2 });
    assert.equal(matchedNew.response.status, 200);
    assert.equal(matchedNew.body.agent_logs.at(-1).message, 'for new claim');

    // Released card (claim_id: null): sending an expected_claim_id is refused, absent unchanged.
    await store.assignTask('ll-ecid', null, { caller: { role: 'admin' } });
    assert.equal(store.getTask('ll-ecid').claim_id, null);
    const onReleased = await postLog({ message: 'after release', expected_claim_id: c2 });
    assert.equal(onReleased.response.status, 409);
    assert.equal(onReleased.body.reason, 'claim_id_mismatch');
    const plainOnReleased = await postLog({ message: 'plain after release' }, 'observer-1');
    assert.equal(plainOnReleased.response.status, 200);
  });
});
