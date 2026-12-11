/**
 * v3.22.0 — declared and validated harness attribution.
 *
 * Which harness (Claude Code, Codex CLI, Antigravity, ...) performed a write is
 * recorded separately from the role:
 *   - `X-Agent-Harness` is lowercased/trimmed and checked against an allowlist
 *     (default claude,codex,agy,hermes,devin,pi,opencode; KANBAN_AGENT_HARNESSES
 *     overrides). An invalid value on a mutation is a plain 400 listing the
 *     allowed values, nothing is written and no failed-auth strike is recorded.
 *     Reads ignore it.
 *   - a KANBAN_PROJECT_TOKENS credential may bind `"harness"`; the bound value
 *     wins over the header and a conflict is audited (harness_binding_mismatch).
 *   - cards record `stage_harnesses[status]` next to `stage_owners`, a
 *     `last_actor {agent_id, role, harness}`, and every caller-written
 *     `agent_logs` entry carries `role` + `harness`. All server-owned.
 *   - v3.22.1: a header repeated with one name ("codex, codex") is accepted;
 *     comment entries carry `role` + `harness` too (without moving last_actor).
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import http from 'node:http';
import { promisify } from 'node:util';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server.js';
import {
  parseProjectTokens,
  allowedHarnesses,
  DEFAULT_AGENT_HARNESSES,
} from '../middleware/auth.js';
import { resetRateLimits, resetAuthLimits, trackedAuthIpCount } from '../middleware/rateLimit.js';
import { createSessionToken, verifySessionToken } from '../sessionAuth.js';
import { redactTaskDetails, SUMMARY_TASK_FIELDS } from '../masterUnlock.js';
import { GitYamlStorage } from '../storage.js';
import { taskMatchesHarness, recordStageActor } from '../store/attribution.js';
import * as store from '../store.js';

const execFileAsync = promisify(execFile);

const PROJECT = 'alpha';
const OTHER = 'beta';
const SECRET = 'harness-test-secret-0123456789abcdef';
const ADMIN = 'tok-harness-admin';
const TOK = {
  builder: 'tok-h-builder',
  reviewer: 'tok-h-reviewer',
  boundCodex: 'tok-h-bound-codex',
};
const PROJECT_TOKENS = JSON.stringify({
  [PROJECT]: {
    credentials: [
      { token: TOK.builder, role: 'builder' },
      { token: TOK.reviewer, role: 'reviewer' },
      { token: TOK.boundCodex, role: 'builder', agent_id: 'codex-builder', harness: 'codex' },
    ],
  },
});

function headers(token, { role, agent, harness } = {}) {
  return {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
    ...(role ? { 'X-Agent-Role': role } : {}),
    ...(agent ? { 'X-Agent-Id': agent } : {}),
    ...(harness !== undefined ? { 'X-Agent-Harness': harness } : {}),
  };
}

async function call(baseUrl, route, options = {}) {
  const response = await fetch(`${baseUrl}${route}`, options);
  let body = null;
  try { body = await response.json(); } catch { body = null; }
  return { response, body };
}

describe('harness: allowlist + token-map parsing', () => {
  it('H1. default allowlist is exactly the documented set; env overrides; blank falls back', () => {
    assert.deepEqual([...DEFAULT_AGENT_HARNESSES], ['claude', 'codex', 'agy', 'hermes', 'devin', 'pi', 'opencode']);
    assert.deepEqual(allowedHarnesses(undefined), [...DEFAULT_AGENT_HARNESSES]);
    assert.deepEqual(allowedHarnesses('  '), [...DEFAULT_AGENT_HARNESSES]);
    assert.deepEqual(allowedHarnesses(' Claude , cursor,cursor '), ['claude', 'cursor']);
    assert.deepEqual(allowedHarnesses('!!!,  '), [...DEFAULT_AGENT_HARNESSES], 'an all-invalid list never locks writers out');
  });

  it('H2. a bound harness is format-checked only: an off-allowlist name keeps the map valid', () => {
    const ok = parseProjectTokens(JSON.stringify({ p: { token: 't1', role: 'builder', harness: 'Cursor' } }));
    assert.ok(ok.map, 'not malformed');
    assert.equal(ok.map.get('p')[0].harness, 'cursor', 'lowercased');
    const bad = parseProjectTokens(JSON.stringify({ p: { token: 't1', harness: 'not valid!' } }));
    assert.equal(bad.malformed, true, 'a bad FORMAT is a config failure');
    const notString = parseProjectTokens(JSON.stringify({ p: { token: 't1', harness: 7 } }));
    assert.equal(notString.malformed, true);
  });

  it('H3. one token bound to different harnesses across projects is rejected', () => {
    const conflict = parseProjectTokens(JSON.stringify({
      p: { token: 'same', harness: 'codex' },
      q: { token: 'same', harness: 'claude' },
    }));
    assert.equal(conflict.malformed, true);
    const consistent = parseProjectTokens(JSON.stringify({
      p: { token: 'same', harness: 'codex' },
      q: { token: 'same' },
    }));
    assert.ok(consistent.map, 'bound + unbound mixing stays legal');
  });

  it('H4. sessions carry a bound harness; legacy sessions verify with harness null', () => {
    const prev = process.env.KANBAN_AUTH_SECRET;
    process.env.KANBAN_AUTH_SECRET = SECRET;
    try {
      const bound = createSessionToken({ clientNonce: 'c', serverNonce: 's', role: 'builder', project: 'p', agentId: 'a', harness: 'codex' });
      assert.equal(verifySessionToken(bound.token).harness, 'codex');
      const legacy = createSessionToken({ clientNonce: 'c', serverNonce: 's', role: 'builder', project: 'p' });
      assert.equal(verifySessionToken(legacy.token).harness, null);
    } finally {
      if (prev === undefined) delete process.env.KANBAN_AUTH_SECRET;
      else process.env.KANBAN_AUTH_SECRET = prev;
    }
  });
});

describe('harness: attribution over HTTP (json backend)', () => {
  let tmpDir;
  let server;
  let baseUrl;
  const audits = [];
  const onAudit = (e) => audits.push(e);

  before(async () => {
    for (const k of ['KANBAN_STORAGE_BACKEND', 'KANBAN_DEFAULT_PROJECT', 'KANBAN_AUTH_TOKEN', 'KANBAN_AGENT_HARNESSES', 'KANBAN_GIT_DIR']) delete process.env[k];
    tmpDir = await mkdtemp(path.join(os.tmpdir(), 'kanban-harness-'));
    store.setStorage(null);
    process.env.KANBAN_DATA_DIR = tmpDir;
    process.env.KANBAN_DATA_FILE = path.join(tmpDir, 'tasks.json');
    process.env.KANBAN_PROJECT_TOKENS = PROJECT_TOKENS;
    process.env.KANBAN_ADMIN_TOKEN = ADMIN;
    process.env.KANBAN_AUTH_SECRET = SECRET;
    process.env.KANBAN_AUTH_RATE_LIMIT_PER_MIN = '2';
    resetRateLimits();
    resetAuthLimits();
    await store.loadStore();
    store.onAudit(onAudit);
    server = await new Promise((resolve) => {
      const s = createApp().listen(0, '127.0.0.1', () => resolve(s));
    });
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    store.offAudit?.(onAudit);
    for (const k of ['KANBAN_PROJECT_TOKENS', 'KANBAN_ADMIN_TOKEN', 'KANBAN_AUTH_SECRET', 'KANBAN_DATA_DIR', 'KANBAN_DATA_FILE', 'KANBAN_AUTH_RATE_LIMIT_PER_MIN', 'KANBAN_AGENT_HARNESSES']) delete process.env[k];
    if (server) await new Promise((resolve) => server.close(resolve));
    if (tmpDir) await rm(tmpDir, { recursive: true, force: true });
    resetRateLimits();
    resetAuthLimits();
    store.setStorage(null);
  });

  const makeReady = async (id) => {
    const c = await call(baseUrl, '/api/tasks', {
      method: 'POST',
      headers: headers(ADMIN, { role: 'admin', agent: 'setup' }),
      body: JSON.stringify({ id, project: PROJECT, title: id, status: 'BACKLOG', round: 1 }),
    });
    assert.equal(c.response.status, 201, c.body?.error);
    const p = await call(baseUrl, `/api/tasks/${id}?project=${PROJECT}`, {
      method: 'PATCH',
      headers: headers(ADMIN, { role: 'admin', agent: 'setup' }),
      body: JSON.stringify({ status: 'READY', expected_version: 1 }),
    });
    assert.equal(p.response.status, 200, p.body?.error);
    return p.body;
  };

  it('H5. an invalid harness on a mutation is a plain 400 listing the allowed values; nothing is written; no strike', async () => {
    resetAuthLimits();
    const before = await makeReady('h-invalid');
    const writes = [
      ['POST', '/api/tasks', { id: 'h-never', project: PROJECT, title: 'never', status: 'BACKLOG', round: 1 }],
      ['PATCH', `/api/tasks/h-invalid?project=${PROJECT}`, { title: 'changed', expected_version: before.version }],
      ['POST', `/api/tasks/h-invalid/claim?project=${PROJECT}`, {}],
      ['POST', `/api/tasks/h-invalid/logs?project=${PROJECT}`, { message: 'x' }],
    ];
    for (const [method, route, body] of writes) {
      const r = await call(baseUrl, route, {
        method,
        headers: headers(TOK.builder, { role: 'builder', agent: 'b1', harness: 'cursor' }),
        body: JSON.stringify(body),
      });
      assert.equal(r.response.status, 400, `${method} ${route}`);
      assert.match(r.body.error, /X-Agent-Harness/);
      for (const name of DEFAULT_AGENT_HARNESSES) assert.match(r.body.error, new RegExp(`\\b${name}\\b`));
      assert.deepEqual(r.body.allowed_harnesses, [...DEFAULT_AGENT_HARNESSES]);
    }
    // Even an INVALID TOKEN with an invalid harness is a 400, never a 401 strike.
    const anon = await call(baseUrl, `/api/tasks/h-invalid/claim?project=${PROJECT}`, {
      method: 'POST', headers: headers('tok-wrong', { role: 'builder', harness: 'GPT 5' }), body: '{}',
    });
    assert.equal(anon.response.status, 400);
    assert.equal(store.getTask('h-never', PROJECT), null, 'create wrote nothing');
    const after = store.getTask('h-invalid', PROJECT);
    assert.equal(after.version, before.version, 'no version bump');
    assert.equal(after.title, 'h-invalid');
    assert.equal(after.assigned_agent, null);
    assert.equal(after.agent_logs.length, before.agent_logs.length);
    assert.equal(trackedAuthIpCount(), 0, 'no failed-auth strike was recorded');
  });

  it('H6. reads never 400 on the header, valid or not', async () => {
    for (const h of ['cursor', 'codex', '', 'GPT 5']) {
      const r = await call(baseUrl, `/api/tasks?project=${PROJECT}`, { headers: { 'X-Agent-Harness': h } });
      assert.equal(r.response.status, 200, `harness '${h}'`);
    }
  });

  it('H7. claim/log/transition record stage_harnesses, last_actor and log role+harness', async () => {
    await makeReady('h-flow');
    const claimed = await call(baseUrl, `/api/tasks/h-flow/claim?project=${PROJECT}`, {
      method: 'POST', headers: headers(TOK.builder, { agent: 'b1', harness: '  CoDeX ' }), body: '{}',
    });
    assert.equal(claimed.response.status, 200, claimed.body?.error);
    assert.equal(claimed.body.stage_owners.IN_PROGRESS, 'b1');
    assert.equal(claimed.body.stage_harnesses.IN_PROGRESS, 'codex', 'lowercased + trimmed');
    assert.deepEqual(claimed.body.last_actor, { agent_id: 'b1', role: 'builder', harness: 'codex' });
    const claimLog = claimed.body.agent_logs.at(-1);
    assert.equal(claimLog.agent_id, 'b1');
    assert.equal(claimLog.role, 'builder');
    assert.equal(claimLog.harness, 'codex');

    const logged = await call(baseUrl, `/api/tasks/h-flow/logs?project=${PROJECT}`, {
      method: 'POST', headers: headers(TOK.builder, { agent: 'b1', harness: 'codex' }), body: JSON.stringify({ message: 'building' }),
    });
    assert.equal(logged.response.status, 200);
    assert.deepEqual(
      { r: logged.body.agent_logs.at(-1).role, h: logged.body.agent_logs.at(-1).harness },
      { r: 'builder', h: 'codex' },
    );

    // A heartbeat (lease-only) never moves last_actor.
    const hb = await call(baseUrl, `/api/tasks/h-flow/heartbeat?project=${PROJECT}`, {
      method: 'POST', headers: headers(TOK.builder, { agent: 'b1', harness: 'claude' }), body: '{}',
    });
    assert.equal(hb.response.status, 200);
    assert.equal(hb.body.last_actor.harness, 'codex');

    const toReview = await call(baseUrl, `/api/tasks/h-flow?project=${PROJECT}`, {
      method: 'PATCH', headers: headers(TOK.builder, { agent: 'b1', harness: 'claude' }),
      body: JSON.stringify({ status: 'IN_REVIEW', expected_version: logged.body.version }),
    });
    assert.equal(toReview.response.status, 200, toReview.body?.error);
    assert.equal(toReview.body.stage_harnesses.IN_REVIEW, 'claude');
    assert.equal(toReview.body.stage_harnesses.IN_PROGRESS, 'codex', 'earlier stage keeps its own harness');
    assert.deepEqual(toReview.body.last_actor, { agent_id: 'b1', role: 'builder', harness: 'claude' });

    // Reviewer bounces it back to IN_PROGRESS WITHOUT a harness: the stale
    // codex harness on IN_PROGRESS must not survive next to the new owner.
    const bounced = await call(baseUrl, `/api/tasks/h-flow?project=${PROJECT}`, {
      method: 'PATCH', headers: headers(TOK.reviewer, { agent: 'r1' }),
      body: JSON.stringify({ status: 'IN_PROGRESS', expected_version: toReview.body.version }),
    });
    assert.equal(bounced.response.status, 200, bounced.body?.error);
    assert.equal(bounced.body.stage_owners.IN_PROGRESS, 'r1');
    assert.equal('IN_PROGRESS' in bounced.body.stage_harnesses, false, 'no stale harness');
    assert.deepEqual(bounced.body.last_actor, { agent_id: 'r1', role: 'reviewer', harness: null });
  });

  it('H8. a bound harness wins over the header and the conflict is audited; sessions keep it', async () => {
    await makeReady('h-bound');
    const start = audits.length;
    const claimed = await call(baseUrl, `/api/tasks/h-bound/claim?project=${PROJECT}`, {
      method: 'POST', headers: headers(TOK.boundCodex, { harness: 'claude' }), body: '{}',
    });
    assert.equal(claimed.response.status, 200, claimed.body?.error);
    assert.equal(claimed.body.stage_harnesses.IN_PROGRESS, 'codex');
    assert.equal(claimed.body.last_actor.harness, 'codex');
    const mismatch = audits.slice(start).find((e) => e.kind === 'harness_binding_mismatch');
    assert.ok(mismatch, 'audited');
    assert.match(mismatch.reason, /declared 'claude' conflicts with credential-bound harness 'codex'/);
    assert.ok(!JSON.stringify(mismatch).includes(TOK.boundCodex), 'no token value in the audit');

    // A matching or absent header is not a mismatch.
    const quiet = audits.length;
    const logged = await call(baseUrl, `/api/tasks/h-bound/logs?project=${PROJECT}`, {
      method: 'POST', headers: headers(TOK.boundCodex), body: JSON.stringify({ message: 'm' }),
    });
    assert.equal(logged.body.agent_logs.at(-1).harness, 'codex');
    assert.equal(audits.slice(quiet).filter((e) => e.kind === 'harness_binding_mismatch').length, 0);

    // Session minted from the bound credential carries the harness binding.
    const challenge = (await call(baseUrl, '/api/auth/challenge', { method: 'POST' })).body.challenge;
    assert.ok(challenge, 'challenge issued');
    const { challengeProofInput } = await import('../routes/auth.js');
    const crypto = await import('node:crypto');
    const clientNonce = 'harness-client-nonce';
    const proof = crypto.createHmac('sha256', SECRET)
      .update(challengeProofInput(challenge, clientNonce, 'builder', PROJECT)).digest('hex');
    const session = await call(baseUrl, '/api/auth/session', {
      method: 'POST',
      headers: { Authorization: `Bearer ${TOK.boundCodex}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_nonce: clientNonce, server_nonce: challenge, proof, role: 'builder', project: PROJECT }),
    });
    assert.equal(session.response.status, 200, JSON.stringify(session.body));
    assert.equal(session.body.harness, 'codex');
    assert.equal(verifySessionToken(session.body.token).harness, 'codex');
    const viaSession = await call(baseUrl, `/api/tasks/h-bound/logs?project=${PROJECT}`, {
      method: 'POST', headers: headers(session.body.token, { harness: 'hermes' }), body: JSON.stringify({ message: 'via session' }),
    });
    assert.equal(viaSession.response.status, 200, viaSession.body?.error);
    assert.equal(viaSession.body.agent_logs.at(-1).harness, 'codex', 'the session binding wins');
  });

  it('H9. KANBAN_AGENT_HARNESSES replaces the allowlist per request', async () => {
    await makeReady('h-env');
    process.env.KANBAN_AGENT_HARNESSES = 'claude,cursor';
    try {
      const rejected = await call(baseUrl, `/api/tasks/h-env/logs?project=${PROJECT}`, {
        method: 'POST', headers: headers(TOK.builder, { agent: 'b2', harness: 'codex' }), body: JSON.stringify({ message: 'm' }),
      });
      assert.equal(rejected.response.status, 400);
      assert.deepEqual(rejected.body.allowed_harnesses, ['claude', 'cursor']);
      const accepted = await call(baseUrl, `/api/tasks/h-env/logs?project=${PROJECT}`, {
        method: 'POST', headers: headers(TOK.builder, { agent: 'b2', harness: 'cursor' }), body: JSON.stringify({ message: 'm' }),
      });
      assert.equal(accepted.response.status, 200, accepted.body?.error);
      assert.equal(accepted.body.agent_logs.at(-1).harness, 'cursor');
    } finally {
      delete process.env.KANBAN_AGENT_HARNESSES;
    }
  });

  it('H9b. a bound harness off the allowlist is a plain 400 for that credential only (map stays valid)', async () => {
    const before = await makeReady('h-bound-off');
    resetAuthLimits();
    process.env.KANBAN_AGENT_HARNESSES = 'claude,pi';
    try {
      const r = await call(baseUrl, `/api/tasks/h-bound-off/claim?project=${PROJECT}`, {
        method: 'POST', headers: headers(TOK.boundCodex, { harness: 'claude' }), body: '{}',
      });
      assert.equal(r.response.status, 400);
      assert.match(r.body.error, /credential-bound harness/);
      assert.deepEqual(r.body.allowed_harnesses, ['claude', 'pi']);
      assert.equal(store.getTask('h-bound-off', PROJECT).version, before.version, 'nothing written');
      assert.equal(trackedAuthIpCount(), 0, 'not an auth failure');
      // Other credentials in the same map keep writing (no 503, no malformed map).
      const other = await call(baseUrl, `/api/tasks/h-bound-off/logs?project=${PROJECT}`, {
        method: 'POST', headers: headers(TOK.builder, { agent: 'b9', harness: 'pi' }), body: JSON.stringify({ message: 'ok' }),
      });
      assert.equal(other.response.status, 200, other.body?.error);
    } finally {
      delete process.env.KANBAN_AGENT_HARNESSES;
    }
  });

  it('H10. body forgery of stage_harnesses / last_actor / log attribution is ignored', async () => {
    const forged = {
      stage_harnesses: { IN_PROGRESS: 'devin' },
      last_actor: { agent_id: 'ghost', role: 'releaser', harness: 'devin' },
      agent_logs: [{ timestamp: 't', message: 'fake', agent_id: 'ghost', role: 'releaser', harness: 'devin' }],
      stage_owners: { IN_PROGRESS: 'ghost' },
    };
    const created = await call(baseUrl, '/api/tasks', {
      method: 'POST', headers: headers(TOK.builder, { agent: 'b3', harness: 'pi' }),
      body: JSON.stringify({ id: 'h-forge', project: PROJECT, title: 'f', status: 'BACKLOG', round: 1, ...forged }),
    });
    assert.equal(created.response.status, 201, created.body?.error);
    assert.deepEqual(created.body.stage_harnesses, {});
    assert.deepEqual(created.body.stage_owners, {});
    assert.deepEqual(created.body.agent_logs, []);
    assert.deepEqual(created.body.last_actor, { agent_id: 'b3', role: 'builder', harness: 'pi' }, 'the real creator');

    const patched = await call(baseUrl, `/api/tasks/h-forge?project=${PROJECT}`, {
      method: 'PATCH', headers: headers(TOK.builder, { agent: 'b3' }),
      body: JSON.stringify({ title: 'g', expected_version: created.body.version, ...forged }),
    });
    assert.equal(patched.response.status, 200, patched.body?.error);
    assert.deepEqual(patched.body.stage_harnesses, {});
    assert.deepEqual(patched.body.agent_logs, []);
    assert.deepEqual(patched.body.last_actor, { agent_id: 'b3', role: 'builder', harness: null });
  });

  it('H11. GET /api/tasks?harness= narrows to cards that involve that harness', async () => {
    const r = await call(baseUrl, `/api/tasks?project=${PROJECT}&harness=CODEX`);
    assert.equal(r.response.status, 200);
    const ids = r.body.map((t) => t.id).sort();
    assert.ok(ids.includes('h-bound'), 'stage + last-actor match');
    assert.ok(!ids.includes('h-flow'), 'its codex stage harness was cleared by the bounce (H7)');
    assert.ok(!ids.includes('h-forge'));
    assert.ok(!ids.includes('h-invalid'));
    const claude = (await call(baseUrl, `/api/tasks?project=${PROJECT}&harness=claude`)).body.map((t) => t.id);
    assert.ok(claude.includes('h-flow'), 'IN_REVIEW stage harness match');
    const pi = (await call(baseUrl, `/api/tasks?project=${PROJECT}&harness=pi`)).body.map((t) => t.id);
    assert.ok(!pi.includes('h-forge'), 'the PATCH by a harness-less caller replaced last_actor');
    const none = await call(baseUrl, `/api/tasks?project=${PROJECT}&harness=nonsense!`);
    assert.equal(none.response.status, 200, 'never 400 on a read');
    assert.deepEqual(none.body, []);
    const all = await call(baseUrl, `/api/tasks?project=${PROJECT}&harness=`);
    assert.ok(all.body.length >= 4, 'blank means no filter');
  });

  it('H12. next-claim and assign record attribution; assign leaves the assignee stage harness empty', async () => {
    await makeReady('h-next');
    const next = await call(baseUrl, `/api/tasks/next-claim?project=${PROJECT}`, {
      method: 'POST', headers: headers(TOK.builder, { agent: 'b4', harness: 'agy' }), body: '{}',
    });
    assert.equal(next.response.status, 200, next.body?.error);
    assert.equal(next.body.stage_harnesses.IN_PROGRESS, 'agy');
    assert.equal(next.body.last_actor.harness, 'agy');

    const ready = await makeReady('h-assign');
    const assigned = await call(baseUrl, `/api/tasks/h-assign/assign?project=${PROJECT}`, {
      method: 'POST', headers: headers(ADMIN, { role: 'admin', agent: 'op', harness: 'hermes' }),
      body: JSON.stringify({ agent_id: 'worker-9', expected_version: ready.version }),
    });
    assert.equal(assigned.response.status, 200, assigned.body?.error);
    assert.equal(assigned.body.stage_owners.IN_PROGRESS, 'worker-9');
    assert.equal('IN_PROGRESS' in assigned.body.stage_harnesses, false, "the operator's harness is not the assignee's");
    assert.deepEqual(assigned.body.last_actor, { agent_id: 'op', role: 'admin', harness: 'hermes' });
    assert.equal(assigned.body.agent_logs.at(-1).harness, 'hermes');
  });

  it('H13. trash restore resets stage_harnesses with stage_owners', async () => {
    const del = await call(baseUrl, `/api/tasks/h-flow?project=${PROJECT}`, {
      method: 'DELETE', headers: headers(ADMIN, { role: 'admin', agent: 'op' }),
    });
    assert.equal(del.response.status, 200, del.body?.error);
    const restored = await call(baseUrl, `/api/tasks/trash/h-flow/restore?project=${PROJECT}`, {
      method: 'POST', headers: headers(ADMIN, { role: 'admin', agent: 'op', harness: 'claude' }), body: '{}',
    });
    assert.equal(restored.response.status, 200, restored.body?.error);
    assert.deepEqual(restored.body.stage_owners, {});
    assert.deepEqual(restored.body.stage_harnesses, {});
    assert.deepEqual(restored.body.last_actor, { agent_id: 'op', role: 'admin', harness: 'claude' });
    assert.equal(restored.body.agent_logs.at(-1).harness, 'claude');
  });

  it('H14. JSON backend round-trips the new fields across a reload', async () => {
    store.setStorage(null);
    await store.loadStore();
    const t = store.getTask('h-bound', PROJECT);
    assert.equal(t.stage_harnesses.IN_PROGRESS, 'codex');
    assert.equal(t.last_actor.harness, 'codex');
    assert.equal(t.agent_logs.find((e) => e.harness === 'codex').role, 'builder');
  });

  it('H15. summary readers get stage_harnesses + last_actor and who-only activity', () => {
    assert.ok(SUMMARY_TASK_FIELDS.includes('stage_harnesses'));
    assert.ok(SUMMARY_TASK_FIELDS.includes('last_actor'));
    const red = redactTaskDetails(store.getTask('h-bound', PROJECT));
    assert.equal(red.stage_harnesses.IN_PROGRESS, 'codex');
    assert.equal(red.last_actor.harness, 'codex');
    for (const a of red.activity) assert.equal(a.message, undefined);
    assert.ok(red.activity.some((a) => a.harness === 'codex' && a.role === 'builder'));
  });

  it('H16. CORS preflight lets a browser send X-Agent-Harness', async () => {
    const r = await fetch(`${baseUrl}/api/tasks`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'http://localhost:5173',
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'authorization,content-type,x-agent-harness',
      },
    });
    assert.ok(r.status === 204 || r.status === 200, `preflight ${r.status}`);
    assert.match(String(r.headers.get('access-control-allow-headers')).toLowerCase(), /x-agent-harness/);
  });

  // v3.22.1: real duplicate header LINES (fetch would fold them client-side).
  const rawCall = (method, route, harnessValues, { token = TOK.builder, agent = 'b20', body } = {}) =>
    new Promise((resolve, reject) => {
      const payload = body === undefined ? undefined : JSON.stringify(body);
      const req = http.request(`${baseUrl}${route}`, {
        method,
        headers: {
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          'Content-Type': 'application/json',
          ...(agent ? { 'X-Agent-Id': agent } : {}),
          'X-Agent-Harness': harnessValues,
          ...(payload !== undefined ? { 'Content-Length': Buffer.byteLength(payload) } : {}),
        },
      }, (res) => {
        let data = '';
        res.on('data', (c) => { data += c; });
        res.on('end', () => {
          let parsed = null;
          try { parsed = JSON.parse(data); } catch { parsed = null; }
          resolve({ status: res.statusCode, body: parsed });
        });
      });
      req.on('error', reject);
      if (payload !== undefined) req.write(payload);
      req.end();
    });

  it('H20. a harness header sent twice with the same name is accepted (writes no longer 400)', async () => {
    await makeReady('h-dup');
    const claimed = await rawCall('POST', `/api/tasks/h-dup/claim?project=${PROJECT}`, ['codex', 'codex'], { body: {} });
    assert.equal(claimed.status, 200, claimed.body?.error);
    assert.equal(claimed.body.stage_harnesses.IN_PROGRESS, 'codex');
    assert.equal(claimed.body.last_actor.harness, 'codex');
    // Already comma-joined, mixed case and spacing: still one name.
    const logged = await rawCall('POST', `/api/tasks/h-dup/logs?project=${PROJECT}`, 'Codex ,codex', { body: { message: 'm' } });
    assert.equal(logged.status, 200, logged.body?.error);
    assert.equal(logged.body.agent_logs.at(-1).harness, 'codex');
  });

  it('H21. differing, empty or off-allowlist parts stay a plain 400; nothing written; no strike; reads unaffected', async () => {
    const before = await makeReady('h-dup-bad');
    resetAuthLimits();
    for (const value of [['codex', 'claude'], 'codex, claude', ['codex', 'cursor'], 'codex, ', 'codex,,codex']) {
      const r = await rawCall('POST', `/api/tasks/h-dup-bad/logs?project=${PROJECT}`, value, { body: { message: 'x' } });
      assert.equal(r.status, 400, JSON.stringify(value));
      assert.match(r.body.error, /X-Agent-Harness/);
      assert.deepEqual(r.body.allowed_harnesses, [...DEFAULT_AGENT_HARNESSES]);
    }
    assert.equal(store.getTask('h-dup-bad', PROJECT).version, before.version, 'nothing written');
    assert.equal(trackedAuthIpCount(), 0, 'no failed-auth strike');
    const read = await rawCall('GET', `/api/tasks?project=${PROJECT}`, ['codex', 'claude'], { token: null, agent: null });
    assert.equal(read.status, 200, 'a read never 400s on the header');
  });

  it('H22. credential binding is unchanged for duplicated headers', async () => {
    await makeReady('h-dup-bound');
    const start = audits.length;
    const same = await rawCall('POST', `/api/tasks/h-dup-bound/claim?project=${PROJECT}`, ['codex', 'codex'], { token: TOK.boundCodex, agent: null, body: {} });
    assert.equal(same.status, 200, same.body?.error);
    assert.equal(same.body.last_actor.harness, 'codex');
    assert.equal(audits.slice(start).filter((e) => e.kind === 'harness_binding_mismatch').length, 0, 'matching duplicate is no mismatch');

    const other = await rawCall('POST', `/api/tasks/h-dup-bound/logs?project=${PROJECT}`, ['claude', 'claude'], { token: TOK.boundCodex, agent: null, body: { message: 'm' } });
    assert.equal(other.status, 200, other.body?.error);
    assert.equal(other.body.agent_logs.at(-1).harness, 'codex', 'the bound harness wins');
    const mismatch = audits.slice(start).find((e) => e.kind === 'harness_binding_mismatch');
    assert.ok(mismatch, 'audited');
    assert.match(mismatch.reason, /declared 'claude' conflicts/, 'the normalised single name is audited');

    const mixed = await rawCall('POST', `/api/tasks/h-dup-bound/logs?project=${PROJECT}`, ['codex', 'claude'], { token: TOK.boundCodex, agent: null, body: { message: 'm' } });
    assert.equal(mixed.status, 400, 'differing parts are invalid even on a bound credential');
  });

  it('H23. a comment records the caller role + harness, never moves last_actor, and ignores body forgery', async () => {
    await makeReady('h-comment');
    const claimed = await call(baseUrl, `/api/tasks/h-comment/claim?project=${PROJECT}`, {
      method: 'POST', headers: headers(TOK.builder, { agent: 'b5', harness: 'codex' }), body: '{}',
    });
    assert.equal(claimed.response.status, 200, claimed.body?.error);
    const actorBefore = claimed.body.last_actor;

    const commented = await call(baseUrl, `/api/tasks/h-comment/comments?project=${PROJECT}`, {
      method: 'POST', headers: headers(TOK.reviewer, { agent: 'r5', harness: 'claude' }),
      body: JSON.stringify({ message: 'looks fine', role: 'releaser', harness: 'devin', agent_id: 'ghost' }),
    });
    assert.equal(commented.response.status, 200, commented.body?.error);
    const entry = commented.body.comments.at(-1);
    assert.equal(entry.agent_id, 'r5');
    assert.equal(entry.role, 'reviewer', 'role from the credential, not the body');
    assert.equal(entry.harness, 'claude', 'harness from the validated header, not the body');
    assert.equal(commented.body.version, claimed.body.version + 1);
    assert.deepEqual(commented.body.last_actor, actorBefore, 'a comment never moves last_actor');

    // No harness declared: recorded as null.
    const plain = await call(baseUrl, `/api/tasks/h-comment/comments?project=${PROJECT}`, {
      method: 'POST', headers: headers(TOK.builder, { agent: 'b5' }), body: JSON.stringify({ message: 'note' }),
    });
    assert.equal(plain.body.comments.at(-1).harness, null);
    assert.equal(plain.body.comments.at(-1).role, 'builder');

    // A bound credential wins over the header on comments too.
    const bound = await call(baseUrl, `/api/tasks/h-comment/comments?project=${PROJECT}`, {
      method: 'POST', headers: headers(TOK.boundCodex, { harness: 'pi' }), body: JSON.stringify({ message: 'bound' }),
    });
    assert.equal(bound.response.status, 200, bound.body?.error);
    assert.equal(bound.body.comments.at(-1).harness, 'codex');
    assert.equal(bound.body.comments.at(-1).agent_id, 'codex-builder');

    // Forged comments on create / PATCH are still ignored.
    const created = await call(baseUrl, '/api/tasks', {
      method: 'POST', headers: headers(TOK.builder, { agent: 'b5', harness: 'pi' }),
      body: JSON.stringify({ id: 'h-comment-forge', project: PROJECT, title: 'f', status: 'BACKLOG', round: 1,
        comments: [{ timestamp: 't', message: 'fake', agent_id: 'ghost', role: 'releaser', harness: 'devin' }] }),
    });
    assert.equal(created.response.status, 201, created.body?.error);
    assert.deepEqual(created.body.comments, []);
  });

  it('H24. comment attribution survives a JSON reload; locked summary readers get none of it', async () => {
    store.setStorage(null);
    await store.loadStore();
    const t = store.getTask('h-comment', PROJECT);
    const c = t.comments.find((e) => e.agent_id === 'r5');
    assert.equal(c.role, 'reviewer');
    assert.equal(c.harness, 'claude');
    const red = redactTaskDetails(t);
    assert.deepEqual(red.comments, []);
    assert.ok(!red.activity.some((a) => a.agent_id === 'r5'), 'activity is derived from logs only, never comments');
  });
});

describe('harness: storage + migration', () => {
  it('H17. GitYaml backend round-trips stage_harnesses and last_actor; a pre-3.22 card gains no keys', async () => {
    const gitDir = await mkdtemp(path.join(os.tmpdir(), 'kanban-harness-git-'));
    try {
      await execFileAsync('git', ['init', '-q'], { cwd: gitDir });
      await execFileAsync('git', ['config', 'user.name', 'Harness Test'], { cwd: gitDir });
      await execFileAsync('git', ['config', 'user.email', 'harness@test.local'], { cwd: gitDir });
      const storage = new GitYamlStorage(gitDir, { project: OTHER, autoCommit: true });
      const card = {
        id: 'g1', project: OTHER, title: 'g', status: 'IN_PROGRESS', version: 3, round: 1,
        stage_owners: { IN_PROGRESS: 'b1' },
        stage_harnesses: { IN_PROGRESS: 'opencode' },
        last_actor: { agent_id: 'b1', role: 'builder', harness: 'opencode' },
        agent_logs: [{ timestamp: 't', message: 'm', agent_id: 'b1', role: 'builder', harness: 'opencode' }],
        // v3.22.1: comment entries carry role + harness too.
        comments: [{ timestamp: 't', message: 'c', agent_id: 'r1', role: 'reviewer', harness: 'hermes' }],
      };
      await storage.saveTask(card);
      const loaded = (await storage.load()).find((t) => t.id === 'g1');
      assert.deepEqual(loaded.stage_harnesses, { IN_PROGRESS: 'opencode' });
      assert.deepEqual(loaded.last_actor, { agent_id: 'b1', role: 'builder', harness: 'opencode' });
      assert.equal(loaded.agent_logs[0].harness, 'opencode');
      assert.equal(loaded.agent_logs[0].role, 'builder');
      assert.equal(loaded.comments[0].harness, 'hermes');
      assert.equal(loaded.comments[0].role, 'reviewer');

      const legacy = storage.serializeCard({ id: 'old', title: 'o', status: 'READY', stage_owners: {} }, 'READY');
      assert.equal('stage_harnesses' in legacy, false);
      assert.equal('last_actor' in legacy, false);
    } finally {
      await rm(gitDir, { recursive: true, force: true });
    }
  });

  it('H18. legacy status keys in stage_harnesses migrate with stage_owners on load', async () => {
    const tmp = await mkdtemp(path.join(os.tmpdir(), 'kanban-harness-mig-'));
    const prev = { dir: process.env.KANBAN_DATA_DIR, file: process.env.KANBAN_DATA_FILE };
    try {
      for (const k of ['KANBAN_STORAGE_BACKEND', 'KANBAN_DEFAULT_PROJECT', 'KANBAN_GIT_DIR']) delete process.env[k];
      process.env.KANBAN_DATA_DIR = tmp;
      process.env.KANBAN_DATA_FILE = path.join(tmp, 'tasks.json');
      await writeFile(process.env.KANBAN_DATA_FILE, JSON.stringify({ tasks: [{
        id: 'legacy', title: 'l', status: 'BUILDING', version: 2,
        stage_owners: { BUILDING: 'b1' },
        stage_harnesses: { BUILDING: 'claude' },
        agent_logs: [], comments: [],
      }] }));
      store.setStorage(null);
      await store.loadStore();
      const t = store.getTask('legacy');
      assert.equal(t.status, 'IN_PROGRESS');
      assert.deepEqual(t.stage_owners, { IN_PROGRESS: 'b1' });
      assert.deepEqual(t.stage_harnesses, { IN_PROGRESS: 'claude' });
      // A card that predates 3.22.0 is left without the fields (no fabrication).
      await writeFile(process.env.KANBAN_DATA_FILE, JSON.stringify({ tasks: [{ id: 'older', title: 'o', status: 'READY', version: 1, agent_logs: [] }] }));
      store.setStorage(null);
      await store.loadStore();
      const o = store.getTask('older');
      assert.equal(o.stage_harnesses, undefined);
      assert.equal(o.last_actor, undefined);
    } finally {
      if (prev.dir === undefined) delete process.env.KANBAN_DATA_DIR; else process.env.KANBAN_DATA_DIR = prev.dir;
      if (prev.file === undefined) delete process.env.KANBAN_DATA_FILE; else process.env.KANBAN_DATA_FILE = prev.file;
      store.setStorage(null);
      await rm(tmp, { recursive: true, force: true });
    }
  });

  it('H19. recordStageActor pairs owner + harness; taskMatchesHarness checks stages and last actor', () => {
    const c = { stage_owners: { IN_PROGRESS: 'a' }, stage_harnesses: { IN_PROGRESS: 'codex' } };
    recordStageActor(c, 'IN_PROGRESS', 'b', null);
    assert.deepEqual(c, { stage_owners: { IN_PROGRESS: 'b' }, stage_harnesses: {} });
    recordStageActor(c, 'IN_REVIEW', 'b', 'claude');
    assert.equal(c.stage_harnesses.IN_REVIEW, 'claude');
    assert.equal(taskMatchesHarness(c, 'claude'), true);
    assert.equal(taskMatchesHarness(c, 'codex'), false);
    assert.equal(taskMatchesHarness({ last_actor: { harness: 'pi' } }, 'PI'), true);
    assert.equal(taskMatchesHarness({}, 'pi'), false);
  });
});
