import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server.js';
import * as store from '../store.js';
import { GitYamlStorage } from '../storage.js';
import { SUMMARY_TASK_FIELDS } from '../masterUnlock.js';

// v3.29.0 holder-declared bounded wait: POST /tasks/:id/logs accepts
// `wait: { reason, for_ms }` from the CURRENT HOLDER. It stores waiting_until
// (now + for_ms, clamped by KANBAN_MAX_WAIT_MS) and waiting_reason, and
// stallDeadlineMsFor returns the later of the normal deadline and the wait, so
// stall_deadline_at, the stall_warning sweep and the reaper share one
// predicate. The next non-wait write, a release/reclaim or an owner change ends
// it. The lease is never extended by the wait itself.

const TOKEN = 'kanban-wait-token';
const STALL_MS = 60000;
const MAX_WAIT_MS = 600000;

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

describe('declared wait: POST /tasks/:id/logs { wait }', () => {
  let tmpDir;
  let server;
  let baseUrl;
  let clockMs;
  let events = [];
  let unsubDiff;

  const create = (id) => jsonRequest(baseUrl, '/api/tasks', {
    method: 'POST', headers: headers(), body: JSON.stringify({ id, title: `Card ${id}`, status: 'READY', round: 1 }),
  });
  const claim = (id, agent) => jsonRequest(baseUrl, `/api/tasks/${id}/claim`, {
    method: 'POST', headers: headers('builder', agent), body: JSON.stringify({ agent_id: agent }),
  });
  const log = (id, agent, body) => jsonRequest(baseUrl, `/api/tasks/${id}/logs`, {
    method: 'POST', headers: headers('builder', agent), body: JSON.stringify({ agent_id: agent, ...body }),
  });
  const patch = (id, body, agent) => jsonRequest(baseUrl, `/api/tasks/${id}`, {
    method: 'PATCH', headers: headers('builder', agent), body: JSON.stringify(body),
  });
  const get = (id) => jsonRequest(baseUrl, `/api/tasks/${id}`, { headers: headers() });

  async function heldCard(id, agent = 'builder-w') {
    await create(id);
    const r = await claim(id, agent);
    assert.equal(r.response.status, 200);
    return r.body;
  }

  before(async () => {
    process.env.KANBAN_AUTH_TOKEN = TOKEN;
    process.env.KANBAN_PROGRESS_STALL_MS = String(STALL_MS);
    process.env.KANBAN_MAX_WAIT_MS = String(MAX_WAIT_MS);
    delete process.env.KANBAN_STAGE_STALL_MS;
    delete process.env.KANBAN_STORAGE_BACKEND;
    delete process.env.KANBAN_DEFAULT_PROJECT;
    delete process.env.KANBAN_ARCHIVE_AFTER_DAYS;
    process.env.KANBAN_REAP_ENABLED = 'false';
    tmpDir = await mkdtemp(path.join(os.tmpdir(), 'kanban-wait-'));
    process.env.KANBAN_DATA_FILE = path.join(tmpDir, 'tasks.json');
    process.env.KANBAN_DATA_DIR = tmpDir;
    store.setStorage(null);
    store.setStorage(new store.JsonStorage(path.join(tmpDir, 'tasks.json')));
    await store.loadStore();
    clockMs = Date.now();
    store.setNowFn(() => clockMs);
    await new Promise((resolve) => { server = createApp().listen(0, '127.0.0.1', resolve); });
    baseUrl = `http://127.0.0.1:${server.address().port}`;
    store.notify();
    unsubDiff = store.onDiff((e) => events.push(e));
  });

  beforeEach(() => { events = []; });

  after(async () => {
    unsubDiff();
    store.stopReaper();
    store.resetStallWarnings();
    store.setNowFn(undefined);
    await new Promise((resolve) => server.close(resolve));
    await rm(tmpDir, { recursive: true, force: true });
    for (const k of ['KANBAN_AUTH_TOKEN', 'KANBAN_PROGRESS_STALL_MS', 'KANBAN_MAX_WAIT_MS', 'KANBAN_REAP_ENABLED', 'KANBAN_DATA_FILE', 'KANBAN_DATA_DIR']) delete process.env[k];
    store.setStorage(null);
  });

  it('a holder wait extends stall_deadline_at to waiting_until; the API exposes waiting_until/reason', async () => {
    const claimed = await heldCard('w-extend');
    assert.equal(claimed.waiting_until, null, 'present and null before any wait');
    assert.equal(claimed.waiting_reason, null);
    const r = await log('w-extend', 'builder-w', { message: 'waiting on CI', wait: { reason: 'CI <run>', for_ms: 300000 } });
    assert.equal(r.response.status, 200);
    // Waits run on the store's (injectable) lease clock.
    const until = clockMs + 300000;
    assert.equal(r.body.waiting_until, new Date(until).toISOString());
    assert.equal(r.body.waiting_reason, 'CI &lt;run&gt;', 'reason is escaped');
    assert.equal(r.body.stall_deadline_at, r.body.waiting_until, 'deadline = max(normal, wait)');
    assert.equal(r.body.stall_window_ms, STALL_MS);
    assert.ok(!('waiting_by' in r.body) && !('waiting_since' in r.body), 'bookkeeping fields are not exposed');
    const t = store.getTask('w-extend');
    assert.equal(store.stallDeadlineMsFor(t), until);
    assert.equal(t.agent_logs.at(-1).wait.until, r.body.waiting_until, 'the log entry records the wait');
  });

  it('a wait shorter than the normal window does not shorten the deadline', async () => {
    await heldCard('w-short');
    const r = await log('w-short', 'builder-w', { message: 'brief', wait: { reason: 'tiny', for_ms: 1000 } });
    assert.equal(r.response.status, 200);
    assert.equal(r.body.stall_deadline_at, new Date(Date.parse(r.body.last_progress_at) + STALL_MS).toISOString());
  });

  it('the reaper honours the wait: no progress_stalled until waiting_until, then it reclaims', async () => {
    await heldCard('w-reap');
    const r = await log('w-reap', 'builder-w', { message: 'w', wait: { reason: 'deploy', for_ms: 300000 } });
    const t = store.getTask('w-reap');
    t.claim_expires_at = new Date(Date.parse(r.body.last_progress_at) + 10 * 300000).toISOString(); // lease out of the way
    const lp = Date.parse(r.body.last_progress_at);
    const mid = await store.reapExpiredClaims({ now: lp + STALL_MS + 1000 });
    assert.equal(store.getTask('w-reap').status, 'IN_PROGRESS', `normal window passed, wait still active (${JSON.stringify(mid)})`);
    await store.reapExpiredClaims({ now: lp + 300000 });
    const after = store.getTask('w-reap');
    assert.equal(after.status, 'READY', 'reclaimed at waiting_until');
    assert.equal(after.agent_logs.at(-1).reason, 'progress_stalled');
    assert.equal(after.waiting_until, null, 'reclaim clears the wait');
  });

  it('declaring a wait reschedules (re-arms) the stall_warning to the new deadline', async () => {
    await heldCard('w-warn');
    const first = await log('w-warn', 'builder-w', { message: 'plain' });
    const t = store.getTask('w-warn');
    t.claim_expires_at = new Date(Date.parse(first.body.last_progress_at) + 100 * STALL_MS).toISOString();
    const lp = Date.parse(first.body.last_progress_at);
    await store.reapExpiredClaims({ now: lp + STALL_MS * 0.8 });
    assert.equal(events.filter((e) => e.kind === 'stall_warning' && e.task?.id === 'w-warn').length, 1, 'normal warning');
    events = [];
    const w = await log('w-warn', 'builder-w', { message: 'wait', wait: { reason: 'owner', for_ms: 500000 } });
    store.getTask('w-warn').claim_expires_at = new Date(Date.parse(w.body.last_progress_at) + 100 * STALL_MS).toISOString();
    const wl = Date.parse(w.body.last_progress_at);
    const warnAt = store.stallWarningAtMsFor(store.getTask('w-warn'));
    assert.equal(warnAt, clockMs + 500000 - STALL_MS * 0.2, 'warning moves to the wait deadline minus 20% of the window');
    await store.reapExpiredClaims({ now: wl + STALL_MS * 0.8 });
    assert.equal(events.filter((e) => e.kind === 'stall_warning').length, 0, 'no warning at the old 80% point');
    await store.reapExpiredClaims({ now: warnAt });
    assert.equal(events.filter((e) => e.kind === 'stall_warning' && e.task?.id === 'w-warn').length, 1, 'warning at the new point');
  });

  it('a non-holder cannot declare a wait (409 not_lease_holder), and the log is not written', async () => {
    await heldCard('w-nonholder');
    const before = store.getTask('w-nonholder').agent_logs.length;
    const r = await log('w-nonholder', 'someone-else', { message: 'sneaky', wait: { reason: 'x', for_ms: 300000 } });
    assert.equal(r.response.status, 409);
    assert.equal(r.body.reason, 'not_lease_holder');
    assert.equal(store.getTask('w-nonholder').agent_logs.length, before);
    assert.equal(store.getTask('w-nonholder').waiting_until ?? null, null);
    // An unclaimed card has no holder at all.
    await create('w-unclaimed');
    const u = await log('w-unclaimed', 'builder-w', { message: 'm', wait: { reason: 'x', for_ms: 1000 } });
    assert.equal(u.response.status, 409);
  });

  it('an invalid wait is a 400 (shape, reason, for_ms)', async () => {
    await heldCard('w-invalid');
    for (const wait of ['soon', [1], { for_ms: 1000 }, { reason: ' ', for_ms: 1000 }, { reason: 'x'.repeat(201), for_ms: 1000 },
      { reason: 'x', for_ms: 0 }, { reason: 'x', for_ms: -5 }, { reason: 'x', for_ms: 1.5 }, { reason: 'x', for_ms: '1000' }]) {
      const r = await log('w-invalid', 'builder-w', { message: 'm', wait });
      assert.equal(r.response.status, 400, `rejects ${JSON.stringify(wait)}`);
    }
  });

  it('for_ms is clamped to KANBAN_MAX_WAIT_MS, never refused', async () => {
    await heldCard('w-clamp');
    const r = await log('w-clamp', 'builder-w', { message: 'long', wait: { reason: 'release train', for_ms: 24 * 3600000 } });
    assert.equal(r.response.status, 200);
    assert.equal(Date.parse(r.body.waiting_until) - clockMs, MAX_WAIT_MS);
    assert.equal(store.parseWaitDeclaration({ reason: 'x', for_ms: MAX_WAIT_MS + 1 }).wait.clamped, true);
  });

  it('progress clears the wait: a plain holder log and a PATCH both end it', async () => {
    await heldCard('w-clear');
    await log('w-clear', 'builder-w', { message: 'w', wait: { reason: 'ci', for_ms: 300000 } });
    const plain = await log('w-clear', 'builder-w', { message: 'back to work' });
    assert.equal(plain.body.waiting_until, null);
    assert.equal(plain.body.stall_deadline_at, new Date(Date.parse(plain.body.last_progress_at) + STALL_MS).toISOString());
    assert.equal(store.getTask('w-clear').waiting_until, null, 'cleared in storage, not just hidden');

    await log('w-clear', 'builder-w', { message: 'w2', wait: { reason: 'ci', for_ms: 300000 } });
    const v = store.getTask('w-clear').version;
    const p = await patch('w-clear', { description: 'edited', expected_version: v }, 'builder-w');
    assert.equal(p.response.status, 200);
    assert.equal(p.body.waiting_until, null);
    assert.equal(store.getTask('w-clear').waiting_reason, null);
  });

  it('a stale stored wait (owner changed or progress moved) is ignored by the predicate', async () => {
    await heldCard('w-stale');
    await log('w-stale', 'builder-w', { message: 'w', wait: { reason: 'ci', for_ms: 300000 } });
    const t = store.getTask('w-stale');
    const withWait = store.stallDeadlineMsFor(t);
    const copy = { ...t, assigned_agent: 'builder-other' };
    assert.equal(store.activeWaitUntilMs(copy), null, 'owner change');
    const moved = { ...t, last_progress_at: new Date(Date.parse(t.last_progress_at) + 1).toISOString() };
    assert.equal(store.activeWaitUntilMs(moved), null, 'progress moved');
    assert.ok(store.stallDeadlineMsFor(moved) < withWait);
    assert.equal(store.withStallFields(copy).waiting_until, null);
  });

  it('the lease still expires during a wait: lease_expired fires while waiting_until is in the future', async () => {
    await heldCard('w-lease');
    const r = await log('w-lease', 'builder-w', { message: 'w', wait: { reason: 'owner', for_ms: 500000 } });
    const t = store.getTask('w-lease');
    const lp = Date.parse(r.body.last_progress_at);
    // The wait log renewed the lease by the normal holder-log rule only.
    assert.equal(Date.parse(t.claim_expires_at), clockMs + store.leaseWindowFor(t), 'the wait did not extend the lease beyond a normal renewal');
    t.claim_expires_at = new Date(lp + 10000).toISOString();
    await store.reapExpiredClaims({ now: lp + 20000 });
    const after = store.getTask('w-lease');
    assert.equal(after.status, 'READY');
    assert.equal(after.agent_logs.at(-1).reason, 'lease_expired');
  });

  it('release (assign null) ends the wait', async () => {
    await heldCard('w-release');
    await log('w-release', 'builder-w', { message: 'w', wait: { reason: 'ci', for_ms: 300000 } });
    const res = await store.assignTask('w-release', null, { caller: { agent_id: 'admin', role: 'admin' } });
    assert.equal(res.status, 200, JSON.stringify(res));
    assert.equal(store.getTask('w-release').waiting_until, null);
  });

  it('summary readers see waiting_until but not the prose reason', () => {
    assert.ok(SUMMARY_TASK_FIELDS.includes('waiting_until'));
    assert.ok(!SUMMARY_TASK_FIELDS.includes('waiting_reason'));
  });

  // ---- review round 1 (Astra): budget, expired holder, masking, storage ----

  async function withClock(ms, fn) {
    const saved = clockMs;
    clockMs = ms;
    try { return await fn(); } finally { clockMs = saved; }
  }

  it('repeated waits share one budget: clamped to chain start + KANBAN_MAX_WAIT_MS, then refused without progress or renewal', async () => {
    const T0 = clockMs;
    await heldCard('w-budget');
    const first = await log('w-budget', 'builder-w', { message: 'w1', wait: { reason: 'ci', for_ms: MAX_WAIT_MS } });
    assert.equal(first.body.waiting_until, new Date(T0 + MAX_WAIT_MS).toISOString());
    const second = await withClock(T0 + MAX_WAIT_MS / 2, () => log('w-budget', 'builder-w', { message: 'w2', wait: { reason: 'ci', for_ms: MAX_WAIT_MS } }));
    assert.equal(second.response.status, 200);
    assert.equal(second.body.waiting_until, new Date(T0 + MAX_WAIT_MS).toISOString(), 'clamped to the chain budget, not now + for_ms');
    const before = structuredClone(store.getTask('w-budget'));
    const third = await withClock(T0 + MAX_WAIT_MS, () => log('w-budget', 'builder-w', { message: 'w3', wait: { reason: 'ci', for_ms: 1000 } }));
    assert.equal(third.response.status, 409);
    assert.equal(third.body.reason, 'wait_budget_exhausted');
    const after = store.getTask('w-budget');
    assert.equal(after.version, before.version, 'refused: nothing written');
    assert.equal(after.last_progress_at, before.last_progress_at, 'not progress');
    assert.equal(after.claim_expires_at, before.claim_expires_at, 'no lease renewal');
    assert.equal(after.agent_logs.length, before.agent_logs.length);
    assert.equal(after.waiting_chain_since, new Date(T0).toISOString(), 'chain start persisted');
  });

  it('after the budget the reaper reclaims exactly at the effective deadline (<= budget end + stall window)', async () => {
    const T0 = clockMs;
    await heldCard('w-budget-reap');
    await log('w-budget-reap', 'builder-w', { message: 'w1', wait: { reason: 'ci', for_ms: MAX_WAIT_MS } });
    await withClock(T0 + MAX_WAIT_MS - 1000, () => log('w-budget-reap', 'builder-w', { message: 'w2', wait: { reason: 'ci', for_ms: MAX_WAIT_MS } }));
    const refused = await withClock(T0 + MAX_WAIT_MS, () => log('w-budget-reap', 'builder-w', { message: 'w3', wait: { reason: 'ci', for_ms: MAX_WAIT_MS } }));
    assert.equal(refused.body.reason, 'wait_budget_exhausted');
    // One clock now: the last accepted wait log (T0 + MAX - 1000) stamped
    // last_progress_at on the lease clock, so the effective deadline is exactly
    // max(that + STALL_MS, budget end).
    const deadline = Math.max(T0 + MAX_WAIT_MS - 1000 + STALL_MS, T0 + MAX_WAIT_MS);
    assert.equal(store.stallDeadlineMsFor(store.getTask('w-budget-reap')), deadline);
    await store.reapExpiredClaims({ now: deadline - 1 });
    assert.equal(store.getTask('w-budget-reap').status, 'IN_PROGRESS', 'one ms before the effective deadline');
    await store.reapExpiredClaims({ now: deadline });
    const t = store.getTask('w-budget-reap');
    assert.equal(t.status, 'READY');
    assert.equal(t.agent_logs.at(-1).reason, 'progress_stalled');
  });

  it('genuine progress (a plain holder log) resets the chain', async () => {
    const T0 = clockMs;
    await heldCard('w-chain-reset');
    await log('w-chain-reset', 'builder-w', { message: 'w1', wait: { reason: 'ci', for_ms: MAX_WAIT_MS } });
    const plain = await withClock(T0 + MAX_WAIT_MS - 1000, () => log('w-chain-reset', 'builder-w', { message: 'real work' }));
    assert.equal(plain.response.status, 200);
    assert.equal(store.getTask('w-chain-reset').waiting_chain_since, null);
    const again = await withClock(T0 + MAX_WAIT_MS + 1000, () => log('w-chain-reset', 'builder-w', { message: 'w2', wait: { reason: 'ci', for_ms: MAX_WAIT_MS } }));
    assert.equal(again.response.status, 200, JSON.stringify(again.body));
    assert.equal(again.body.waiting_until, new Date(T0 + 2 * MAX_WAIT_MS + 1000).toISOString(), 'a fresh full budget');
  });

  it('an expired holder cannot wait (409) and a plain log from it does not resurrect the lease', async () => {
    await heldCard('w-expired');
    const t = store.getTask('w-expired');
    const dead = new Date(clockMs - 1000).toISOString();
    t.claim_expires_at = dead;
    const w = await log('w-expired', 'builder-w', { message: 'w', wait: { reason: 'ci', for_ms: 1000 } });
    assert.equal(w.response.status, 409);
    assert.equal(w.body.reason, 'not_lease_holder');
    const plain = await log('w-expired', 'builder-w', { message: 'still here' });
    assert.equal(plain.response.status, 200, 'the log itself is still accepted');
    assert.equal(store.getTask('w-expired').claim_expires_at, dead, 'the dead lease is not renewed');
    await store.reapExpiredClaims({ now: clockMs });
    assert.equal(store.getTask('w-expired').status, 'READY');
    assert.equal(store.getTask('w-expired').agent_logs.at(-1).reason, 'lease_expired');
  });

  it('the reclaim event carries the sweep time (ts) the reaper decided at', async () => {
    await heldCard('w-ts');
    const at = clockMs + 10 * 3600000;
    events = [];
    await store.reapExpiredClaims({ now: at });
    const ev = events.find((e) => e.kind === 'reclaimed' && e.task?.id === 'w-ts');
    assert.ok(ev, 'reclaimed');
    assert.equal(ev.ts, at);
  });

  it('every task body carries the effective lease window (lease_window_ms)', async () => {
    const c = await heldCard('w-lw');
    assert.equal(c.lease_window_ms, store.leaseWindowFor(store.getTask('w-lw')));
    assert.ok(c.lease_window_ms > 0);
    const ready = await create('w-lw-ready');
    assert.equal(ready.body.lease_window_ms, null);
  });

  it('masked readers (KANBAN_MASTER_PASSWORD) get waiting_until but not the reason, on REST and on the SSE prime', async () => {
    await heldCard('w-masked');
    await log('w-masked', 'builder-w', { message: 'w', wait: { reason: 'secret release train', for_ms: 300000 } });
    process.env.KANBAN_MASTER_PASSWORD = 'wait-test-master-password';
    try {
      const anon = await jsonRequest(baseUrl, '/api/tasks/w-masked');
      assert.equal(anon.response.status, 200);
      assert.equal(anon.body.details_locked, true);
      assert.equal(typeof anon.body.waiting_until, 'string');
      assert.ok(!('waiting_reason' in anon.body), 'reason withheld');
      assert.ok(!('waiting_by' in anon.body) && !('waiting_chain_since' in anon.body));
      assert.equal(typeof anon.body.lease_window_ms, 'number');
      const authed = await get('w-masked');
      assert.equal(authed.body.waiting_reason, 'secret release train', 'token holders still see it');

      const ctl = new AbortController();
      const res = await fetch(`${baseUrl}/api/events?prime=1`, { signal: ctl.signal });
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      let primed = null;
      const deadline = Date.now() + 3000;
      while (!primed && Date.now() < deadline) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const m = buf.match(/event: tasks\ndata: (.*)\n\n/);
        if (m) primed = JSON.parse(m[1]);
      }
      ctl.abort();
      const card = primed.find((t) => t.id === 'w-masked');
      assert.equal(typeof card.waiting_until, 'string');
      assert.ok(!('waiting_reason' in card), 'reason withheld on the stream');
      assert.ok(!JSON.stringify(primed).includes('secret release train'));
    } finally {
      delete process.env.KANBAN_MASTER_PASSWORD;
    }
  });

  it('trash restore clears the wait', async () => {
    await heldCard('w-trash');
    await log('w-trash', 'builder-w', { message: 'w', wait: { reason: 'ci', for_ms: 300000 } });
    const admin = { caller: { agent_id: 'wait-admin', role: 'admin' } };
    assert.equal((await store.deleteTask('w-trash', admin)).status, 200);
    const res = await store.restoreFromTrash('w-trash', admin);
    assert.equal(res.status, 200, JSON.stringify(res));
    const t = store.getTask('w-trash');
    for (const k of store.WAIT_FIELDS) assert.equal(t[k] ?? null, null, `${k} cleared`);
  });

  it('is replayed from the JSON journal on reload', async () => {
    await heldCard('w-journal');
    const r = await log('w-journal', 'builder-w', { message: 'w', wait: { reason: 'journal', for_ms: 300000 } });
    const journal = await readFile(path.join(tmpDir, 'tasks.json.journal.jsonl'), 'utf8').catch(() => '');
    assert.ok(journal.includes('"waiting_until"'), 'the wait went through the journal');
    await store.loadStore();
    const t = store.getTask('w-journal');
    assert.equal(t.waiting_until, r.body.waiting_until);
    assert.equal(t.waiting_chain_since, new Date(clockMs).toISOString());
  });

  it('persists through the JSON store (reload round-trip)', async () => {
    await heldCard('w-persist');
    const r = await log('w-persist', 'builder-w', { message: 'w', wait: { reason: 'nightly', for_ms: 300000 } });
    await store.loadStore();
    const t = store.getTask('w-persist');
    assert.equal(t.waiting_until, r.body.waiting_until);
    assert.equal(t.waiting_reason, 'nightly');
    assert.equal(store.stallDeadlineMsFor(t), Date.parse(r.body.waiting_until));
  });
});

describe('declared wait: git-yaml card round-trip', () => {
  it('serializeCard writes the wait fields only while set', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'kanban-wait-git-'));
    try {
      const s = new GitYamlStorage(dir, { autoCommit: false, project: 'p' });
      const base = { id: 'g1', title: 'G', round: 1, status: 'IN_PROGRESS', assigned_agent: 'a', claim_expires_at: '2026-12-19T12:00:00.000Z', last_progress_at: '2026-12-19T10:00:00.000Z' };
      assert.equal('waiting_until' in s.serializeCard(base, base.status), false);
      const waiting = { ...base, waiting_until: '2026-12-19T11:00:00.000Z', waiting_reason: 'ci', waiting_by: 'a', waiting_since: base.last_progress_at, waiting_chain_since: '2026-12-19T09:30:00.000Z' };
      await s.saveTask(waiting);
      const files = (await import('node:fs/promises')).readdir;
      const names = await files(dir, { recursive: true });
      const yml = names.find((n) => String(n).endsWith('.yml') || String(n).endsWith('.yaml'));
      assert.ok(yml, `a card file was written (${names.join(',')})`);
      const text = await readFile(path.join(dir, yml), 'utf8');
      for (const k of ['waiting_until', 'waiting_reason', 'waiting_by', 'waiting_since']) assert.match(text, new RegExp(`^${k}:`, 'm'));
      // And it loads back.
      const loaded = await new GitYamlStorage(dir, { autoCommit: false, project: 'p' }).load();
      const back = (Array.isArray(loaded) ? loaded : loaded.tasks || []).find((t) => t.id === 'g1');
      assert.ok(back, 'card reloaded');
      for (const k of ['waiting_until', 'waiting_reason', 'waiting_by', 'waiting_since', 'waiting_chain_since']) assert.equal(back[k], waiting[k], `${k} round-trips`);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
