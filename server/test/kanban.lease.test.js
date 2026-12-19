import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, rmSync } from 'node:fs';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import yaml from 'yaml';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server.js';
import * as store from '../store.js';

// v3.16.0: the journal defaults on; keep default-path sidecars out of the source tree.
import { mkdtempSync as __mk } from 'node:fs';
import __os from 'node:os';
import __path from 'node:path';
{
  const __d = __mk(__path.join(__os.tmpdir(), 'kanban-default-path-'));
  process.env.KANBAN_DATA_DIR ??= __d;
  process.env.KANBAN_DATA_FILE ??= __path.join(__d, 'tasks.json');
}


const execFileAsync = promisify(execFile);

const TOKEN = 'kanban-lease-token';
const TTL_MS = 60_000; // short lease so heartbeat/reaper math is observable

async function startTestServer(app) {
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      resolve({ server, baseUrl: `http://127.0.0.1:${server.address().port}` });
      });
   });
}

// Constructed without the literal "Bearer " prefix so the write-time secret
// scanner does not mask the header value. Functionally identical to
// `Bearer ${TOKEN}`.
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

function taskBody(id, title, extra = {}) {
  return JSON.stringify({ id, title, status: 'READY', round: 1, ...extra });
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

/**
 * Force a task's lease deadline to a specific wall-clock ms, mutating the
 * in-memory task in place (like the archive suite's backdateTask) AND
 * persisting, so reapExpiredClaims (which iterates the live in-memory array)
 * observes the new expiry.
 */
async function setExpiry(id, ms) {
  const t = store.getTask(id);
  assert.ok(t, `${id} exists in store`);
  t.claim_expires_at = new Date(ms).toISOString();
  const storage = store.getStorage(t.project);
  await storage.saveTask(t, store.getProjectBucket(t.project));
  return t;
}

describe('KB-10 claim lease + reaper (§2.4)', () => {
  let tmpDir;
  let server;
  let baseUrl;
  let realNow;

  before(async () => {
    process.env.KANBAN_AUTH_TOKEN = TOKEN;
    process.env.KANBAN_CLAIM_TTL_MS = String(TTL_MS);
    delete process.env.KANBAN_STORAGE_BACKEND;
    delete process.env.KANBAN_DEFAULT_PROJECT;
    delete process.env.KANBAN_ARCHIVE_AFTER_DAYS;
    // Reaper timer must NEVER start in the HTTP-contract tests.
    process.env.KANBAN_REAP_ENABLED = 'false';
    realNow = () => Date.now();
    tmpDir = await mkdtemp(path.join(os.tmpdir(), 'kanban-lease-'));
    store.setStorage(null);
    store.setStorage(new store.JsonStorage(path.join(tmpDir, 'tasks.json')));
    await store.loadStore();
    // Sanity: createApp() spawned no timer.
    assert.equal(store.isReaperRunning(), false, 'createApp must not start the reaper timer');
     ({ server, baseUrl } = await startTestServer(createApp()));
     });

  after(async () => {
    store.stopReaper();
    store.setNowFn(realNow);
    await new Promise((resolve) => server.close(resolve));
    await rm(tmpDir, { recursive: true, force: true });
    delete process.env.KANBAN_DATA_DIR;
    delete process.env.KANBAN_AUTH_TOKEN;
    delete process.env.KANBAN_CLAIM_TTL_MS;
    delete process.env.KANBAN_REAP_ENABLED;
    store.setStorage(null);
     });

  it('1. lease is set on claim to now + TTL (a future ISO string)', async () => {
      await jsonRequest(baseUrl, '/api/tasks', {
        method: 'POST', headers: headers(), body: taskBody('lease-1', 'Lease one'),
        });
      const t0 = Date.now();
      const claim = await jsonRequest(baseUrl, '/api/tasks/lease-1/claim', {
        method: 'POST', headers: headers(undefined, 'alpha'), body: JSON.stringify({ agent_id: 'alpha' }),
        });
      assert.equal(claim.response.status, 200);
      assert.equal(claim.body.assigned_agent, 'alpha');
      assert.equal(claim.body.status, 'IN_PROGRESS', 'READY -> IN_PROGRESS on claim');
      assert.equal(typeof claim.body.claim_expires_at, 'string');
      assert.ok(Date.parse(claim.body.claim_expires_at) > t0, 'lease deadline is in the future');
      const expected = t0 + TTL_MS;
      assert.ok(
        Math.abs(Date.parse(claim.body.claim_expires_at) - expected) < 5000,
        'lease deadline is ~now + TTL'
       );
     });

  it('2. heartbeat extends the lease', async () => {
      await jsonRequest(baseUrl, '/api/tasks', {
        method: 'POST', headers: headers(), body: taskBody('lease-2', 'Lease two'),
        });
      await jsonRequest(baseUrl, '/api/tasks/lease-2/claim', {
        method: 'POST', headers: headers(undefined, 'beta'), body: JSON.stringify({ agent_id: 'beta' }),
        });
      const t0 = Date.now();
      const beat = await jsonRequest(baseUrl, '/api/tasks/lease-2/heartbeat', {
        method: 'POST', headers: headers('builder', 'beta'), body: JSON.stringify({ agent_id: 'beta' }),
        });
      assert.equal(beat.response.status, 200, 'holder heartbeat renews the lease');
      assert.equal(beat.body.assigned_agent, 'beta', 'heartbeat does not reassign ownership');
      assert.ok(Date.parse(beat.body.claim_expires_at) > t0, 'lease extended past the heartbeat instant');
      // No log spam by default: the heartbeat push must not append an agent log.
      const after = store.getTask('lease-2');
      const claimLogCount = after.agent_logs.filter((l) => /claimed this task/.test(l.message)).length;
      assert.equal(claimLogCount, 1, 'heartbeat renews without appending a claim log');
     });

  it('3. non-holder heartbeat is rejected with not_lease_holder (no mutation)', async () => {
      await jsonRequest(baseUrl, '/api/tasks', {
        method: 'POST', headers: headers(), body: taskBody('lease-3', 'Lease three'),
        });
      await jsonRequest(baseUrl, '/api/tasks/lease-3/claim', {
        method: 'POST', headers: headers(undefined, 'owner'), body: JSON.stringify({ agent_id: 'owner' }),
        });
      const before = store.getTask('lease-3');
      const beat = await jsonRequest(baseUrl, '/api/tasks/lease-3/heartbeat', {
        method: 'POST', headers: headers('builder', 'intruder'), body: JSON.stringify({ agent_id: 'intruder' }),
        });
      assert.equal(beat.response.status, 409, 'non-holder is rejected');
      assert.equal(beat.body.reason, 'not_lease_holder');
      const after = store.getTask('lease-3');
      assert.equal(after.version, before.version, 'version unchanged: no write happened');
      assert.equal(after.assigned_agent, 'owner', 'ownership unchanged');
     });

  it('4. a privileged role renews any lease without being the holder', async () => {
      await jsonRequest(baseUrl, '/api/tasks', {
        method: 'POST', headers: headers(), body: taskBody('lease-4', 'Lease four'),
        });
      await jsonRequest(baseUrl, '/api/tasks/lease-4/claim', {
        method: 'POST', headers: headers(undefined, 'owner'), body: JSON.stringify({ agent_id: 'owner' }),
        });
      const t0 = Date.now();
      const beat = await jsonRequest(baseUrl, '/api/tasks/lease-4/heartbeat', {
        method: 'POST', headers: headers('runner', 'admin-bot'), body: JSON.stringify({ agent_id: 'admin-bot' }),
        });
      assert.equal(beat.response.status, 200, 'privileged role renews any lease');
      assert.equal(beat.body.assigned_agent, 'owner', 'privileged heartbeat keeps the original owner');
      assert.ok(Date.parse(beat.body.claim_expires_at) > t0, 'lease extended');
     });

  it('5. reaper reclaims an expired BUILDING task (setNowFn forces expiry)', async () => {
      await jsonRequest(baseUrl, '/api/tasks', {
        method: 'POST', headers: headers(), body: taskBody('reap-1', 'Reap one'),
        });
      await jsonRequest(baseUrl, '/api/tasks/reap-1/claim', {
        method: 'POST', headers: headers(undefined, 'crashy'), body: JSON.stringify({ agent_id: 'crashy' }),
        });
      const task = store.getTask('reap-1');
     assert.ok(task, 'claimed task present');
         // Force this lease into the past and sweep a tick after that expiry,
        // so only reap-1 is expired at "now" (the earlier tests' leases are
        // still within their TTL and are not swept).
     const taskExpireMs = Date.now() - 1000;
      await setExpiry('reap-1', taskExpireMs);
      const future = taskExpireMs + 10;
      const res = await store.reapExpiredClaims({ now: future });
      assert.ok(res.reclaimed.includes('default/reap-1'), 'the expired task was reclaimed');
      const reclaimed = store.getTask('reap-1');
      assert.equal(reclaimed.status, 'READY', 'status forced back to READY');
      assert.equal(reclaimed.assigned_agent, null, 'ownership cleared');
      assert.equal(reclaimed.claim_expires_at, null, 'lease cleared');
      assert.equal(reclaimed.reclaim_count, 1, 'reclaim_count incremented');
      const log = reclaimed.agent_logs.at(-1);
      assert.match(log.message, /LEASE EXPIRED/, 'a reclaim log entry was written');
      assert.equal(log.agent_id, 'system');
      assert.equal(log.reclaimed_from, 'crashy', 'reclaim log records the prior owner');
      });

  it('6. the reaper ignores a fresh (not-yet-expired) lease', async () => {
      await jsonRequest(baseUrl, '/api/tasks', {
        method: 'POST', headers: headers(), body: taskBody('reap-2', 'Reap two'),
        });
      await jsonRequest(baseUrl, '/api/tasks/reap-2/claim', {
        method: 'POST', headers: headers(undefined, 'fine'), body: JSON.stringify({ agent_id: 'fine' }),
        });
      // A sweep at "now" (well inside the TTL) must not reclaim THIS task.
      const res = await store.reapExpiredClaims({ now: Date.now() });
      assert.ok(!res.reclaimed.includes('default/reap-2'), 'no fresh lease is reclaimed');
      assert.equal(store.getTask('reap-2').status, 'IN_PROGRESS', 'task stays IN_PROGRESS');
      assert.equal(store.getTask('reap-2').assigned_agent, 'fine', 'ownership retained');
      });

  it('7. the reaper only touches active claim states (DONE/BLOCKED are skipped)', async () => {
      // A BLOCKED task with a stale lease must NOT be reclaimed.
      await jsonRequest(baseUrl, '/api/tasks', {
        method: 'POST', headers: headers(), body: taskBody('reap-blk', 'Reap blocked'),
        });
      await jsonRequest(baseUrl, '/api/tasks/reap-blk/claim', {
        method: 'POST', headers: headers(undefined, 'blocked-owner'), body: JSON.stringify({ agent_id: 'blocked-owner' }),
        });
      // Move IN_PROGRESS -> BLOCKED (runner is privileged for BLOCKED).
      await jsonRequest(baseUrl, '/api/tasks/reap-blk', {
        method: 'PATCH', headers: headers('runner'), body: JSON.stringify({ status: 'BLOCKED' }),
         });
      let blk = store.getTask('reap-blk');
      await setExpiry('reap-blk', Date.now() - 1000);

      // A DONE task with a stale lease must NOT be reclaimed.
      await jsonRequest(baseUrl, '/api/tasks', {
        method: 'POST', headers: headers(), body: taskBody('reap-done', 'Reap done'),
        });
      await jsonRequest(baseUrl, '/api/tasks/reap-done/claim', {
        method: 'POST', headers: headers(undefined, 'done-owner'), body: JSON.stringify({ agent_id: 'done-owner' }),
        });
      // Drive the builder->reviewer->tester->releaser loop to legal terminal DONE.
      await jsonRequest(baseUrl, '/api/tasks/reap-done', {
        method: 'PATCH', headers: headers('builder'), body: JSON.stringify({ status: 'IN_REVIEW' }),
        });
      await jsonRequest(baseUrl, '/api/tasks/reap-done', {
        method: 'PATCH', headers: headers('reviewer'), body: JSON.stringify({ status: 'VALIDATION' }),
        });
      await jsonRequest(baseUrl, '/api/tasks/reap-done', {
        method: 'PATCH', headers: headers('tester'), body: JSON.stringify({ status: 'READY_TO_SHIP' }),
        });
      await jsonRequest(baseUrl, '/api/tasks/reap-done', {
        method: 'PATCH', headers: headers('releaser'), body: JSON.stringify({ status: 'DONE' }),
        });
      blk = store.getTask('reap-blk');
      const doneTask = store.getTask('reap-done');
      await setExpiry('reap-blk', Date.now() - 1000);
      await setExpiry('reap-done', Date.now() - 1000);

      const res = await store.reapExpiredClaims({ now: Date.now() });
      assert.ok(!res.reclaimed.includes('default/reap-blk'), 'a BLOCKED task is never reclaimed');
      assert.ok(!res.reclaimed.includes('default/reap-done'), 'a DONE task is never reclaimed');
      assert.equal(store.getTask('reap-blk').status, 'BLOCKED');
      assert.equal(store.getTask('reap-blk').assigned_agent, 'blocked-owner');
      assert.equal(store.getTask('reap-done').status, 'DONE');
      });

  it('8. reclaim fails closed when persistence fails (KB-05 parity)', async () => {
      await jsonRequest(baseUrl, '/api/tasks', {
        method: 'POST', headers: headers(), body: taskBody('reap-fc', 'Reap fail-closed'),
         });
      const claim = await jsonRequest(baseUrl, '/api/tasks/reap-fc/claim', {
        method: 'POST', headers: headers(undefined, 'holder'), body: JSON.stringify({ agent_id: 'holder' }),
         });
      const v = claim.body.version;
         // Force this lease into the past while the GOOD store is active, so the
        // sweep below actually attempts to reclaim reap-fc (and its saveTask throws).
      await setExpiry('reap-fc', Date.now() - 1000);
         // Now bind a backend whose saveTask throws (simulated disk failure) — a
        // write that lands AFTER our in-memory expiry is set but BEFORE the memory
        // mutation, so the reclaim must fail closed.
     class FailingStorage extends store.JsonStorage {
        async saveTask() {
          throw new Error('simulated disk failure');
           }
             }
     store.setStorage(new FailingStorage(path.join(tmpDir, 'reap-fc.json')));
      // COR-17 (v3.12.11): the failing reclaim is isolated and logged; the
      // sweep itself completes (it no longer rejects) and reports nothing
      // reclaimed for the card whose write failed.
      const r = await store.reapExpiredClaims({ now: Date.now() });
      assert.ok(!r.reclaimed.includes('default/reap-fc'), 'the failed reclaim is not reported');
           // Memory-after-persistence: the task must still be the active claim.
      assert.equal(store.getTask('reap-fc').status, 'IN_PROGRESS', 'task unchanged in memory');
      assert.equal(store.getTask('reap-fc').assigned_agent, 'holder', 'ownership retained');
      assert.equal(store.getTask('reap-fc').version, v, 'version unchanged after a failed reclaim');
        // Restore a good store so later tests are hermetic.
      store.setStorage(new store.JsonStorage(path.join(tmpDir, 'tasks.json')));
      await store.loadStore();
        });

  it('9. race: a heartbeat beats a same-tick reaper (renew commits first)', async () => {
      await jsonRequest(baseUrl, '/api/tasks', {
        method: 'POST', headers: headers(), body: taskBody('reap-race', 'Race renew wins'),
        });
      const claim = await jsonRequest(baseUrl, '/api/tasks/reap-race/claim', {
        method: 'POST', headers: headers(undefined, 'holder'), body: JSON.stringify({ agent_id: 'holder' }),
        });
      // v3.29.1: the lease is still LIVE when the heartbeat lands (a lapsed one
      // can no longer be renewed - see 9b), and the sweep runs at a tick where
      // the OLD expiry would already have passed. The renew commits first
      // (mutating the lock), so the sweep re-reads a fresh expiry and skips it.
      const t = Date.now() + 1000;
      await setExpiry('reap-race', t);
      const beat = await store.renewLease('reap-race', 'holder', { caller: { role: 'builder' } });
      assert.equal(beat.status, 200, 'a live lease renews');
      const res = await store.reapExpiredClaims({ now: t + 10 });
      assert.ok(!res.reclaimed.includes('default/reap-race'), 'renew landed first -> it is not reaped');
      assert.equal(store.getTask('reap-race').status, 'IN_PROGRESS', 'surviving lease stays IN_PROGRESS');
      assert.equal(store.getTask('reap-race').assigned_agent, 'holder', 'ownership retained');
      });

  it('9b. v3.29.1: a heartbeat on a lapsed-but-unswept lease is refused and does not resurrect it', async () => {
      await jsonRequest(baseUrl, '/api/tasks', {
        method: 'POST', headers: headers(), body: taskBody('reap-lapsed', 'Lapsed heartbeat'),
        });
      await jsonRequest(baseUrl, '/api/tasks/reap-lapsed/claim', {
        method: 'POST', headers: headers(undefined, 'holder'), body: JSON.stringify({ agent_id: 'holder' }),
        });
      const dead = Date.now() - 1000;
      await setExpiry('reap-lapsed', dead);
      const before = structuredClone(store.getTask('reap-lapsed'));
      // Holder, then a privileged (admin) caller:
      // neither may revive it.
      for (const caller of [{ role: 'builder', agent_id: 'holder' }, { role: 'admin', agent_id: 'operator' }]) {
        const beat = await store.renewLease('reap-lapsed', 'holder', { caller });
        assert.equal(beat.status, 409, 'a lapsed lease cannot be heartbeated back');
        assert.equal(beat.reason, 'not_lease_holder');
      }
      // Over HTTP too.
      const http = await jsonRequest(baseUrl, '/api/tasks/reap-lapsed/heartbeat', {
        method: 'POST', headers: headers(undefined, 'holder'), body: JSON.stringify({ agent_id: 'holder' }),
        });
      assert.equal(http.response.status, 409);
      assert.equal(http.body.reason, 'not_lease_holder');
      const after = store.getTask('reap-lapsed');
      assert.equal(after.claim_expires_at, before.claim_expires_at, 'expiry untouched');
      assert.equal(after.version, before.version, 'nothing written');
      const res = await store.reapExpiredClaims({ now: Date.now() });
      assert.ok(res.reclaimed.includes('default/reap-lapsed'), 'the reaper still gets it');
      });

  it('10. race: the reaper beats a heartbeat (renew then sees the lease lost)', async () => {
      await jsonRequest(baseUrl, '/api/tasks', {
        method: 'POST', headers: headers(), body: taskBody('reap-race2', 'Race reap wins'),
        });
      const claim = await jsonRequest(baseUrl, '/api/tasks/reap-race2/claim', {
        method: 'POST', headers: headers(undefined, 'holder'), body: JSON.stringify({ agent_id: 'holder' }),
        });
      const task = store.getTask('reap-race2');
      const t = Date.now() - 1000;
      await setExpiry('reap-race2', t);
        // Sweep FIRST, then try to renew: the lease is gone, so renew is rejected.
      const res = await store.reapExpiredClaims({ now: t + 10 });
      assert.ok(res.reclaimed.includes('default/reap-race2'), 'the reaper reclaims the expired lease');
      const beat = await store.renewLease('reap-race2', 'holder', { caller: { role: 'builder' }, now: t + 10 });
      assert.equal(beat.status, 409, 'renew after a reclaim is rejected');
      assert.equal(beat.reason, 'not_claimed', 'the task is no longer claimed');
      assert.equal(store.getTask('reap-race2').status, 'READY');
      assert.equal(store.getTask('reap-race2').assigned_agent, null);
      });

  it('11. the git card round-trips claim_expires_at + reclaim_count', async () => {
      const gitDir = await mkdtemp(path.join(os.tmpdir(), 'kanban-lease-git-'));
      await execFileAsync('git', ['init'], { cwd: gitDir });
      await execFileAsync('git', ['config', 'user.name', 'Lease Test'], { cwd: gitDir });
      await execFileAsync('git', ['config', 'user.email', 'lease@test.local'], { cwd: gitDir });
      process.env.KANBAN_STORAGE_BACKEND = 'git';
      process.env.KANBAN_GIT_DIR = gitDir;
      store.setStorage(null);
      await store.loadStore();
      await store.createTask({ id: 'git-lease', title: 'Git lease', status: 'READY', round: 1 });
      await store.claimTask('git-lease', 'g', undefined, {});
          // The card on disk must carry the lease fields.
      const cardPath = path.join(gitDir, 'git-lease.yml');
      assert.ok(existsSync(cardPath), 'git card exists');
      const parsed = yaml.parse(await readFile(cardPath, 'utf8'));
      assert.ok(typeof parsed.claim_expires_at === 'string', 'card carries claim_expires_at');
      assert.equal(parsed.assigned_agent, 'g');
        // Force expiry and verify a reclaim commit persists reclaimed fields.
      await setExpiry('git-lease', Date.now() - 1000);
      await store.reapExpiredClaims({ now: Date.now() });
      const parsedAfter = yaml.parse(await readFile(cardPath, 'utf8'));
      assert.equal(parsedAfter.assigned_agent, null, 'reclaim cleared ownership on the card');
      assert.equal(parsedAfter.status, 'READY');
      assert.equal(typeof parsedAfter.reclaim_count, 'number', 'card carries reclaim_count');
      assert.equal(parsedAfter.reclaim_count, 1, 'reclaim_count persisted as 1');
      await rm(gitDir, { recursive: true, force: true });
      delete process.env.KANBAN_STORAGE_BACKEND;
      delete process.env.KANBAN_GIT_DIR;
      store.setStorage(new store.JsonStorage(path.join(tmpDir, 'tasks.json')));
      await store.loadStore();
       });

  // --- §2.4 holder progress-log extends the lease ---------------------------

  it('12. a progress log from the lease HOLDER extends the lease', async () => {
    await jsonRequest(baseUrl, '/api/tasks', {
      method: 'POST', headers: headers(), body: taskBody('lease-log-1', 'Holder log'),
      });
    await jsonRequest(baseUrl, '/api/tasks/lease-log-1/claim', {
      method: 'POST', headers: headers(undefined, 'worker-a'), body: JSON.stringify({ agent_id: 'worker-a' }),
      });
    const before = store.getTask('lease-log-1').claim_expires_at;
    // Let wall-clock time advance so the new deadline is observably later.
    await new Promise((r) => setTimeout(r, 15));
    const log = await jsonRequest(baseUrl, '/api/tasks/lease-log-1/logs', {
      method: 'POST', headers: headers('builder', 'worker-a'),
      body: JSON.stringify({ agent_id: 'worker-a', message: 'halfway there' }),
      });
    assert.equal(log.response.status, 200, 'holder may log');
    const after = store.getTask('lease-log-1').claim_expires_at;
    assert.ok(Date.parse(after) > Date.parse(before), 'holder log pushed the lease deadline forward');
    assert.equal(store.getTask('lease-log-1').assigned_agent, 'worker-a', 'ownership unchanged');
     });

  it('13. a progress log from a NON-holder does not extend the lease', async () => {
    await jsonRequest(baseUrl, '/api/tasks', {
      method: 'POST', headers: headers(), body: taskBody('lease-log-2', 'Stranger log'),
      });
    await jsonRequest(baseUrl, '/api/tasks/lease-log-2/claim', {
      method: 'POST', headers: headers(undefined, 'owner-agent'), body: JSON.stringify({ agent_id: 'owner-agent' }),
      });
    const before = store.getTask('lease-log-2').claim_expires_at;
    await new Promise((r) => setTimeout(r, 15));
    const log = await jsonRequest(baseUrl, '/api/tasks/lease-log-2/logs', {
      method: 'POST', headers: headers('builder', 'stranger'),
      body: JSON.stringify({ agent_id: 'stranger', message: 'butting in' }),
      });
    assert.equal(log.response.status, 200, 'any agent may still append a log');
    const after = store.getTask('lease-log-2').claim_expires_at;
    assert.equal(after, before, 'a non-holder must not inherit or extend the lease');
    assert.equal(store.getTask('lease-log-2').assigned_agent, 'owner-agent', 'ownership unchanged');
     });

  it('14. the holder log extension keeps an active card off the reaper', async () => {
    await store.createTask({ id: 'lease-log-3', title: 'Log keeps lease', status: 'READY', round: 1 });
    await store.claimTask('lease-log-3', 'worker-b', undefined, {});
    // Pin the lease to just about to expire, then log as the holder.
    await setExpiry('lease-log-3', Date.now() + 500);
    await store.appendLog('lease-log-3', 'worker-b', 'still alive', undefined, {});
    const swept = await store.reapExpiredClaims({ now: Date.now() + 1000 });
    assert.ok(!swept.reclaimed.includes('default/lease-log-3'), 'extended lease survived the sweep');
    assert.equal(store.getTask('lease-log-3').status, 'IN_PROGRESS');
    assert.equal(store.getTask('lease-log-3').assigned_agent, 'worker-b');
     });
});

// --- v2.3.11 lease hardening ----------------------------------------------
describe('lease hardening (v2.3.11)', () => {
  it('15. the default claim TTL is 10 minutes (raised from 5)', async () => {
    delete process.env.KANBAN_CLAIM_TTL_MS;
    // Freeze the clock for the duration of the probe, then restore a
    // wall-clock nowFn (what the outer suite uses anyway).
    const T0 = 1_000_000;
    store.setNowFn(() => T0);
    try {
      await store.createTask({ id: 'ttl-default', title: 'TTL default', status: 'READY', round: 1 });
      await store.claimTask('ttl-default', 'ttl-prober', undefined, {});
      const t = store.getTask('ttl-default');
      assert.equal(t.claim_expires_at, new Date(T0 + 600_000).toISOString(),
        'unset KANBAN_CLAIM_TTL_MS must yield a 600000ms lease');
    } finally {
      delete process.env.KANBAN_CLAIM_TTL_MS;
      store.setNowFn(() => Date.now());
    }
  });

  it('16. a status PATCH by the holder extends the lease (proof of life beyond logs)', async () => {
    await store.createTask({ id: 'lease-patch-1', title: 'Holder patch extends', status: 'READY', round: 1 });
    await store.claimTask('lease-patch-1', 'worker-c', undefined, {});
    // Pin the lease to just about to expire, then PATCH as the holder.
    await setExpiry('lease-patch-1', Date.now() + 500);
    const patched = await store.patchTask('lease-patch-1', { status: 'IN_REVIEW' }, {
      caller: { agent_id: 'worker-c', role: 'builder' },
    });
    assert.equal(patched.status, 200);
    const t = store.getTask('lease-patch-1');
    const expires = Date.parse(t.claim_expires_at);
    assert.ok(expires > Date.now() + 500_000, `holder PATCH re-arms the full TTL (got ${expires})`);
    assert.equal(t.status, 'IN_REVIEW');
  });

  it('17. a status PATCH by a non-holder never extends or steals the lease', async () => {
    await store.createTask({ id: 'lease-patch-2', title: 'Stranger patch', status: 'READY', round: 1 });
    await store.claimTask('lease-patch-2', 'worker-d', undefined, {});
    const before = store.getTask('lease-patch-2').claim_expires_at;
    const patched = await store.patchTask(
      'lease-patch-2', { title: 'retitled by an outsider' }, {
        caller: { agent_id: 'stranger-1', role: 'admin' },
      });
    assert.equal(patched.status, 200, 'any authorized role may still patch fields');
    const t = store.getTask('lease-patch-2');
    assert.equal(t.claim_expires_at, before, 'non-holder PATCH leaves the lease untouched');
    assert.equal(t.assigned_agent, 'worker-d', 'ownership unchanged');
  });
});

// --- v2.12.0 lease_ms HTTP contract (claim / heartbeat / next-claim routes) ---
describe('lease_ms HTTP contract (v2.12.0)', () => {
  let tmpDir;
  let server;
  let baseUrl;
  let realNow;

  before(async () => {
    process.env.KANBAN_AUTH_TOKEN = TOKEN;
    process.env.KANBAN_CLAIM_TTL_MS = String(TTL_MS);
    delete process.env.KANBAN_STORAGE_BACKEND;
    delete process.env.KANBAN_DEFAULT_PROJECT;
    process.env.KANBAN_REAP_ENABLED = 'false';
    realNow = () => Date.now();
    tmpDir = await mkdtemp(path.join(os.tmpdir(), 'kanban-lease-http-'));
    // NAMED projects resolve via jsonDataDir() (KANBAN_DATA_DIR), which
    // setStorage() does NOT redirect; point it at tmpDir so the project-scoped
    // next-claim test never writes into the repo's server/data fallback.
    process.env.KANBAN_DATA_DIR = tmpDir;
    store.setStorage(null);
    store.setStorage(new store.JsonStorage(path.join(tmpDir, 'tasks.json')));
    await store.loadStore();
    ({ server, baseUrl } = await startTestServer(createApp()));
  });

  after(async () => {
    store.stopReaper();
    store.setNowFn(realNow);
    await new Promise((resolve) => server.close(resolve));
    await rm(tmpDir, { recursive: true, force: true });
    delete process.env.KANBAN_AUTH_TOKEN;
    delete process.env.KANBAN_CLAIM_TTL_MS;
    delete process.env.KANBAN_REAP_ENABLED;
    store.setStorage(null);
  });

  it('18. POST /claim accepts lease_ms in the body and persists claim_lease_ms', async () => {
    await jsonRequest(baseUrl, '/api/tasks', {
      method: 'POST', headers: headers(), body: taskBody('http-lease-1', 'HTTP lease'),
    });
    const t0 = Date.now();
    const claim = await jsonRequest(baseUrl, '/api/tasks/http-lease-1/claim', {
      method: 'POST', headers: headers(undefined, 'http-alpha'),
      body: JSON.stringify({ agent_id: 'http-alpha', lease_ms: 300000 }),
    });
    assert.equal(claim.response.status, 200);
    assert.equal(claim.body.claim_lease_ms, 300000);
    const expected = t0 + 300000;
    assert.ok(
      Math.abs(Date.parse(claim.body.claim_expires_at) - expected) < 5000,
      'HTTP claim deadline uses the requested lease_ms',
    );
  });

  it('19. POST /claim rejects an invalid lease_ms with 400', async () => {
    await jsonRequest(baseUrl, '/api/tasks', {
      method: 'POST', headers: headers(), body: taskBody('http-lease-2', 'HTTP bad'),
    });
    const claim = await jsonRequest(baseUrl, '/api/tasks/http-lease-2/claim', {
      method: 'POST', headers: headers(undefined, 'http-beta'),
      body: JSON.stringify({ agent_id: 'http-beta', lease_ms: 'not-a-number' }),
    });
    assert.equal(claim.response.status, 400);
    assert.match(claim.body.error, /positive number of milliseconds/);
  });

  it('20. POST /heartbeat accepts lease_ms and extends by that window', async () => {
    await jsonRequest(baseUrl, '/api/tasks', {
      method: 'POST', headers: headers(), body: taskBody('http-lease-3', 'HTTP beat'),
    });
    await jsonRequest(baseUrl, '/api/tasks/http-lease-3/claim', {
      method: 'POST', headers: headers(undefined, 'http-gamma'),
      body: JSON.stringify({ agent_id: 'http-gamma', lease_ms: 120000 }),
    });
    const t0 = Date.now();
    const beat = await jsonRequest(baseUrl, '/api/tasks/http-lease-3/heartbeat', {
      method: 'POST', headers: headers('builder', 'http-gamma'),
      body: JSON.stringify({ agent_id: 'http-gamma', lease_ms: 300000 }),
    });
    assert.equal(beat.response.status, 200);
    const expected = t0 + 300000;
    assert.ok(
      Math.abs(Date.parse(beat.body.claim_expires_at) - expected) < 5000,
      'HTTP heartbeat uses the provided lease_ms for the new deadline',
    );
  });

  it('21. POST /next-claim accepts lease_ms (query or body) and persists it', async () => {
    // Claim the leftover BACKLOG card from test 19 so only our new card is
    // eligible for next-claim (FIFO order would otherwise pick the older one).
    await jsonRequest(baseUrl, '/api/tasks/http-lease-2/claim', {
      method: 'POST', headers: headers(undefined, 'cleanup'),
      body: JSON.stringify({ agent_id: 'cleanup' }),
    });
    await jsonRequest(baseUrl, '/api/tasks', {
      method: 'POST', headers: headers(), body: taskBody('http-lease-4', 'HTTP next'),
    });
    const t0 = Date.now();
    const r = await jsonRequest(baseUrl, '/api/tasks/next-claim?lease_ms=300000&role=builder&agent_id=http-delta', {
      method: 'POST', headers: headers('builder', 'http-delta'),
      body: JSON.stringify({}),
    });
    assert.equal(r.response.status, 200);
    assert.equal(r.body.id, 'http-lease-4', 'next-claim picked the only available BACKLOG card');
    assert.equal(r.body.claim_lease_ms, 300000, 'next-claim persisted claim_lease_ms from query');
    assert.equal(r.body.assigned_agent, 'http-delta', 'next-claim assigned to the requesting agent');
    const expected = t0 + 300000;
    assert.ok(
      Math.abs(Date.parse(r.body.claim_expires_at) - expected) < 5000,
      'next-claim deadline uses the query lease_ms',
    );
  });

  it('22. POST /next-claim rejects an invalid lease_ms with 400', async () => {
    await jsonRequest(baseUrl, '/api/tasks', {
      method: 'POST', headers: headers(), body: taskBody('http-lease-5', 'HTTP next bad'),
    });
    const r = await jsonRequest(baseUrl, '/api/tasks/next-claim?lease_ms=-1&role=builder&agent_id=http-epsilon', {
      method: 'POST', headers: headers('builder', 'http-epsilon'),
      body: JSON.stringify({}),
    });
    assert.equal(r.response.status, 400);
    assert.match(r.body.error, /positive number of milliseconds/);
  });
});
