import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  validateCompletionContract,
  validatePublishedPr,
  parsePrUrl,
  parseCompletionContract,
  parseNextLink,
  scrubToken,
  verifyPrCompletionContract,
} from '../prCompletionContract.js';
import * as taskFields from '../task-fields.js';
import * as store from '../store.js';

function makeJsonResponse(body, { status = 200, headers = {} } = {}) {
  const hdrs = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: {
      get: (name) => hdrs.get(String(name).toLowerCase()) ?? null,
    },
    json: async () => body,
  };
}

function makeGitHubFake({
  headSha = 'aaa111',
  rereadHeadSha,
  baseRef = 'main',
  protection = { status: 200, body: { contexts: ['ci/test'], checks: [] } },
  rulesets = { status: 200, body: [] },
  checkRuns = { status: 200, body: { check_runs: [{ id: 1, name: 'ci/test', status: 'completed', conclusion: 'success', completed_at: '2026-01-01T00:00:00Z' }] } },
  statuses = { status: 200, body: [] },
  pages = null,
  onCall = null,
  prStatus = 200,
} = {}) {
  let prReads = 0;
  const calls = [];
  const fetchImpl = async (url, opts) => {
    calls.push({ url: String(url), opts });
    if (onCall) await onCall(String(url), opts, calls.length);
    const u = String(url);

    if (pages && pages[u]) {
      return pages[u]();
    }

    if (/\/pulls\/\d+$/.test(u)) {
      prReads += 1;
      if (prStatus !== 200) return makeJsonResponse({ message: 'err' }, { status: prStatus });
      const sha = prReads >= 2 && rereadHeadSha !== undefined ? rereadHeadSha : headSha;
      return makeJsonResponse({
        head: { sha },
        base: { ref: baseRef },
      });
    }
    if (u.includes('/protection/required_status_checks')) {
      return makeJsonResponse(protection.body, { status: protection.status, headers: protection.headers });
    }
    if (u.includes('/rules/branches/')) {
      return makeJsonResponse(rulesets.body, { status: rulesets.status, headers: rulesets.headers });
    }
    if (u.includes('/check-runs')) {
      return makeJsonResponse(checkRuns.body, { status: checkRuns.status, headers: checkRuns.headers });
    }
    if (u.includes('/statuses')) {
      return makeJsonResponse(statuses.body, { status: statuses.status, headers: statuses.headers });
    }
    return makeJsonResponse({ message: 'unexpected url' }, { status: 404 });
  };
  return { fetchImpl, calls, getPrReads: () => prReads };
}

describe('prCompletionContract validation helpers', () => {
  test('task-fields.js re-exports validation helpers', () => {
    assert.equal(taskFields.validateCompletionContract, validateCompletionContract);
    assert.equal(taskFields.validatePublishedPr, validatePublishedPr);
  });

  test('validateCompletionContract accepts null, undefined, empty, local-only, OWNER/REPO, and exact PR URL', () => {
    assert.equal(validateCompletionContract(undefined), null);
    assert.equal(validateCompletionContract(null), null);
    assert.equal(validateCompletionContract(''), null);
    assert.equal(validateCompletionContract('local-only'), null);
    assert.equal(validateCompletionContract('octocat/hello-world'), null);
    assert.equal(validateCompletionContract('https://github.com/octocat/hello-world/pull/42'), null);
    assert.equal(validateCompletionContract('  octocat/my.repo_1  '), null);
  });

  test('validateCompletionContract rejects malformed values', () => {
    assert.match(validateCompletionContract(123), /completion_contract/);
    assert.match(validateCompletionContract({}), /completion_contract/);
    assert.match(validateCompletionContract('not-a-contract'), /completion_contract/);
    assert.match(validateCompletionContract('a/b/c'), /completion_contract/);
    assert.match(validateCompletionContract('../repo'), /completion_contract/);
    assert.match(validateCompletionContract('owner/..'), /completion_contract/);
    assert.match(validateCompletionContract('http://github.com/octocat/hello-world/pull/42'), /completion_contract/);
    assert.match(validateCompletionContract('https://github.com/octocat/hello-world/pull/0'), /completion_contract/);
    assert.match(validateCompletionContract('https://github.com/octocat/hello-world/pull/42/files'), /completion_contract/);
    assert.match(validateCompletionContract('https://evil.example/octocat/hello-world/pull/42'), /completion_contract/);
  });

  test('validatePublishedPr accepts null/undefined/empty and exact GitHub PR URL only', () => {
    assert.equal(validatePublishedPr(undefined), null);
    assert.equal(validatePublishedPr(null), null);
    assert.equal(validatePublishedPr(''), null);
    assert.equal(validatePublishedPr('https://github.com/octocat/hello-world/pull/7'), null);
    assert.match(validatePublishedPr(42), /published_pr/);
    assert.match(validatePublishedPr('octocat/hello-world'), /published_pr/);
    assert.match(validatePublishedPr('https://github.com/octocat/hello-world/issues/7'), /published_pr/);
    assert.match(validatePublishedPr('https://github.com/octocat/hello-world/pull/7?foo=bar'), /published_pr/);
  });

  test('parseCompletionContract and parsePrUrl parse shapes accurately', () => {
    assert.deepEqual(parseCompletionContract(null), { kind: 'local-only' });
    assert.deepEqual(parseCompletionContract('local-only'), { kind: 'local-only' });
    assert.deepEqual(parseCompletionContract('org/repo'), {
      kind: 'repo',
      owner: 'org',
      repo: 'repo',
      fullRepo: 'org/repo',
    });
    assert.deepEqual(parsePrUrl('https://github.com/org/repo/pull/99'), {
      owner: 'org',
      repo: 'repo',
      fullRepo: 'org/repo',
      prNumber: 99,
      url: 'https://github.com/org/repo/pull/99',
    });
    assert.equal(parseNextLink('<https://api.github.com/next?page=2>; rel="next", <https://api.github.com/last>; rel="last"'), 'https://api.github.com/next?page=2');
    assert.equal(parseNextLink('<https://api.github.com/prev?page=1>; rel="prev"'), null);
  });

  test('scrubToken removes explicit token and GitHub token patterns', () => {
    const secret = 'my-super-secret-token-123';
    assert.equal(scrubToken(`err with ${secret}`, secret), 'err with [redacted]');
    assert.equal(scrubToken('ghp_1234567890abcdef', ''), '[redacted]');
    assert.equal(scrubToken('github_pat_1234567890abcdef', ''), '[redacted]');
    assert.equal(scrubToken('Authorization: Bearer xyz123', ''), 'Authorization: Bearer [redacted]');
  });
});

describe('verifyPrCompletionContract', () => {
  const fixedNow = () => '2026-12-23T00:00:00.000Z';

  test('local-only bypasses without calling fetch', async () => {
    let called = false;
    const res = await verifyPrCompletionContract({
      contract: 'local-only',
      publishedPr: null,
      fetchImpl: async () => { called = true; throw new Error('should not call fetch'); },
    });
    assert.deepEqual(res, { ok: true, skipped: true, reason: 'local-only' });
    assert.equal(called, false);

    const resUnset = await verifyPrCompletionContract({
      contract: undefined,
      fetchImpl: async () => { called = true; throw new Error('should not call fetch'); },
    });
    assert.deepEqual(resUnset, { ok: true, skipped: true, reason: 'local-only' });
    assert.equal(called, false);
  });

  test('missing or mismatched published_pr fails closed', async () => {
    const missing = await verifyPrCompletionContract({
      contract: 'octocat/hello-world',
      publishedPr: null,
      now: fixedNow,
    });
    assert.equal(missing.ok, false);
    assert.equal(missing.code, 'missing_published_pr');

    const wrongRepo = await verifyPrCompletionContract({
      contract: 'octocat/hello-world',
      publishedPr: 'https://github.com/other/repo/pull/1',
      now: fixedNow,
    });
    assert.equal(wrongRepo.ok, false);
    assert.equal(wrongRepo.code, 'contract_mismatch');

    const wrongPr = await verifyPrCompletionContract({
      contract: 'https://github.com/octocat/hello-world/pull/10',
      publishedPr: 'https://github.com/octocat/hello-world/pull/11',
      now: fixedNow,
    });
    assert.equal(wrongPr.ok, false);
    assert.equal(wrongPr.code, 'contract_mismatch');
  });

  test('passes when required checks from branch protection and rulesets are green at exact head', async () => {
    const fake = makeGitHubFake({
      headSha: 'abc123def456',
      protection: { status: 200, body: { contexts: ['lint'], checks: [{ context: 'unit' }] } },
      rulesets: {
        status: 200,
        body: [
          {
            type: 'required_status_checks',
            parameters: {
              required_status_checks: [{ context: 'build' }],
            },
          },
        ],
      },
      checkRuns: {
        status: 200,
        body: {
          check_runs: [
            { id: 1, name: 'unit', status: 'completed', conclusion: 'failure', completed_at: '2026-12-22T10:00:00Z' },
            { id: 2, name: 'unit', status: 'completed', conclusion: 'success', completed_at: '2026-12-22T11:00:00Z' },
            { id: 3, name: 'build', status: 'completed', conclusion: 'success', completed_at: '2026-12-22T11:00:00Z' },
          ],
        },
      },
      statuses: {
        status: 200,
        body: [
          { id: 1, context: 'lint', state: 'pending', updated_at: '2026-12-22T09:00:00Z' },
          { id: 2, context: 'lint', state: 'success', updated_at: '2026-12-22T10:30:00Z' },
        ],
      },
    });

    const receipt = await verifyPrCompletionContract({
      contract: 'octocat/hello-world',
      publishedPr: 'https://github.com/octocat/hello-world/pull/42',
      fetchImpl: fake.fetchImpl,
      now: fixedNow,
    });

    assert.deepEqual(receipt, {
      ok: true,
      repo: 'octocat/hello-world',
      pr_number: 42,
      head_sha: 'abc123def456',
      checked_at: '2026-12-23T00:00:00.000Z',
      required_checks: ['build', 'lint', 'unit'],
    });
    assert.equal(fake.getPrReads(), 2);
  });

  test('fails closed on failing, cancelled, pending, missing required check, and no required checks', async () => {
    const failedFake = makeGitHubFake({
      checkRuns: { status: 200, body: { check_runs: [{ id: 1, name: 'ci/test', status: 'completed', conclusion: 'failure' }] } },
    });
    const failed = await verifyPrCompletionContract({
      contract: 'octocat/hello-world',
      publishedPr: 'https://github.com/octocat/hello-world/pull/1',
      fetchImpl: failedFake.fetchImpl,
      now: fixedNow,
    });
    assert.equal(failed.ok, false);
    assert.equal(failed.code, 'checks_failed');

    const cancelledFake = makeGitHubFake({
      checkRuns: { status: 200, body: { check_runs: [{ id: 1, name: 'ci/test', status: 'completed', conclusion: 'cancelled' }] } },
    });
    const cancelled = await verifyPrCompletionContract({
      contract: 'octocat/hello-world',
      publishedPr: 'https://github.com/octocat/hello-world/pull/1',
      fetchImpl: cancelledFake.fetchImpl,
      now: fixedNow,
    });
    assert.equal(cancelled.ok, false);
    assert.equal(cancelled.code, 'checks_failed');

    const pendingFake = makeGitHubFake({
      checkRuns: { status: 200, body: { check_runs: [{ id: 1, name: 'ci/test', status: 'in_progress', conclusion: null }] } },
    });
    const pending = await verifyPrCompletionContract({
      contract: 'octocat/hello-world',
      publishedPr: 'https://github.com/octocat/hello-world/pull/1',
      fetchImpl: pendingFake.fetchImpl,
      now: fixedNow,
    });
    assert.equal(pending.ok, false);
    assert.equal(pending.code, 'checks_pending');

    const missingCheckFake = makeGitHubFake({
      protection: { status: 200, body: { contexts: ['ci/test', 'ci/security'], checks: [] } },
    });
    const missingCheck = await verifyPrCompletionContract({
      contract: 'octocat/hello-world',
      publishedPr: 'https://github.com/octocat/hello-world/pull/1',
      fetchImpl: missingCheckFake.fetchImpl,
      now: fixedNow,
    });
    assert.equal(missingCheck.ok, false);
    assert.equal(missingCheck.code, 'missing_required_check');

    const noRulesFake = makeGitHubFake({
      protection: { status: 404, body: {} },
      rulesets: { status: 404, body: [] },
    });
    const noRules = await verifyPrCompletionContract({
      contract: 'octocat/hello-world',
      publishedPr: 'https://github.com/octocat/hello-world/pull/1',
      fetchImpl: noRulesFake.fetchImpl,
      now: fixedNow,
    });
    assert.equal(noRules.ok, false);
    assert.equal(noRules.code, 'missing_required_checks');
  });

  test('fails closed on HTTP 401/403/404/5xx and network/parse errors without leaking token', async () => {
    const secret = 'tok-secret-never-leak-999';

    for (const [status, expectedCode] of [[401, 'auth_error'], [403, 'auth_error'], [404, 'not_found'], [502, 'upstream_error']]) {
      const fake = makeGitHubFake({ prStatus: status });
      const res = await verifyPrCompletionContract({
        contract: 'octocat/hello-world',
        publishedPr: 'https://github.com/octocat/hello-world/pull/5',
        fetchImpl: fake.fetchImpl,
        token: secret,
        now: fixedNow,
      });
      assert.equal(res.ok, false);
      assert.equal(res.code, expectedCode);
      assert.equal(JSON.stringify(res).includes(secret), false);
    }

    const netRes = await verifyPrCompletionContract({
      contract: 'octocat/hello-world',
      publishedPr: 'https://github.com/octocat/hello-world/pull/5',
      token: secret,
      fetchImpl: async () => {
        throw new Error(`network failure while sending Bearer ${secret}`);
      },
      now: fixedNow,
    });
    assert.equal(netRes.ok, false);
    assert.equal(netRes.code, 'network_error');
    assert.equal(JSON.stringify(netRes).includes(secret), false);
    assert.match(netRes.reason, /\[redacted\]/);

    const parseRes = await verifyPrCompletionContract({
      contract: 'octocat/hello-world',
      publishedPr: 'https://github.com/octocat/hello-world/pull/5',
      token: secret,
      fetchImpl: async () => ({
        status: 200,
        headers: { get: () => null },
        json: async () => { throw new SyntaxError(`bad json containing ${secret}`); },
      }),
      now: fixedNow,
    });
    assert.equal(parseRes.ok, false);
    assert.equal(parseRes.code, 'parse_error');
    assert.equal(JSON.stringify(parseRes).includes(secret), false);
  });

  test('follows pagination across multiple pages and rejects stale_head when PR head moves', async () => {
    const base = 'https://api.github.com/repos/octocat/hello-world';
    const fakePass = makeGitHubFake({
      headSha: 'sha-1',
      rereadHeadSha: 'sha-1',
      pages: {
        [`${base}/commits/sha-1/check-runs?per_page=100`]: () => makeJsonResponse(
          { check_runs: [{ id: 1, name: 'ci/page1', status: 'completed', conclusion: 'success' }] },
          { headers: { Link: `<${base}/commits/sha-1/check-runs?per_page=100&page=2>; rel="next"` } },
        ),
        [`${base}/commits/sha-1/check-runs?per_page=100&page=2`]: () => makeJsonResponse(
          { check_runs: [{ id: 2, name: 'ci/page2', status: 'completed', conclusion: 'success' }] },
        ),
      },
      protection: { status: 200, body: { contexts: ['ci/page1', 'ci/page2'], checks: [] } },
    });

    const pass = await verifyPrCompletionContract({
      contract: 'octocat/hello-world',
      publishedPr: 'https://github.com/octocat/hello-world/pull/12',
      fetchImpl: fakePass.fetchImpl,
      now: fixedNow,
    });
    assert.equal(pass.ok, true);
    assert.deepEqual(pass.required_checks, ['ci/page1', 'ci/page2']);

    const fakeStale = makeGitHubFake({
      headSha: 'sha-old',
      rereadHeadSha: 'sha-new',
      protection: { status: 200, body: { contexts: ['ci/test'], checks: [] } },
    });
    const stale = await verifyPrCompletionContract({
      contract: 'octocat/hello-world',
      publishedPr: 'https://github.com/octocat/hello-world/pull/12',
      fetchImpl: fakeStale.fetchImpl,
      now: fixedNow,
    });
    assert.equal(stale.ok, false);
    assert.equal(stale.code, 'stale_head');
    assert.equal(stale.head_sha, 'sha-old');
    assert.equal(stale.current_head_sha, 'sha-new');
    assert.equal(fakeStale.getPrReads(), 2);
  });
});

describe('store integration: PR completion contract outside mutation lock', () => {
  let tmpDir;
  let savedFile;
  let savedDir;
  let savedBackend;

  beforeEach(async () => {
    tmpDir = mkdtempSync(path.join(tmpdir(), 'kanban-prcontract-'));
    savedFile = process.env.KANBAN_DATA_FILE;
    savedDir = process.env.KANBAN_DATA_DIR;
    savedBackend = process.env.KANBAN_STORAGE_BACKEND;
    process.env.KANBAN_DATA_FILE = path.join(tmpDir, 'tasks.json');
    process.env.KANBAN_DATA_DIR = tmpDir;
    process.env.KANBAN_STORAGE_BACKEND = 'json';
    await store.loadStore();
  });

  afterEach(() => {
    if (savedFile === undefined) delete process.env.KANBAN_DATA_FILE;
    else process.env.KANBAN_DATA_FILE = savedFile;
    if (savedDir === undefined) delete process.env.KANBAN_DATA_DIR;
    else process.env.KANBAN_DATA_DIR = savedDir;
    if (savedBackend === undefined) delete process.env.KANBAN_STORAGE_BACKEND;
    else process.env.KANBAN_STORAGE_BACKEND = savedBackend;
    rmSync(tmpDir, { recursive: true, force: true });
  });

  test('createTask and patchTask validate completion_contract and published_pr', async () => {
    const badCreate = await store.createTask({
      id: 'bad-1',
      title: 'Bad contract',
      status: 'READY',
      completion_contract: 'not-valid',
    });
    assert.equal(badCreate.status, 400);

    const badPr = await store.createTask({
      id: 'bad-2',
      title: 'Bad PR',
      status: 'READY',
      published_pr: 'octocat/repo',
    });
    assert.equal(badPr.status, 400);

    const created = await store.createTask({
      id: 'good-1',
      title: 'Good card',
      status: 'READY',
      round: 1,
    });
    assert.equal(created.status, 201);
    assert.equal(created.task.completion_contract, 'local-only');
    assert.equal(created.task.published_pr, null);

    const badPatch = await store.patchTask('good-1', { completion_contract: 'foo/bar/baz', expected_version: 1 }, { caller: { role: 'admin' } });
    assert.equal(badPatch.status, 400);
  });

  test('READY_TO_SHIP -> DONE with local-only bypasses GitHub verification', async () => {
    const created = await store.createTask({
      id: 'local-1',
      title: 'Local card',
      status: 'READY_TO_SHIP',
      round: 1,
      completion_contract: 'local-only',
    }, undefined, { caller: { role: 'admin', agent_id: 'admin-1' } });
    assert.equal(created.status, 201);

    const res = await store.patchTask(
      'local-1',
      { status: 'DONE', expected_version: created.task.version },
      {
        caller: { role: 'releaser', agent_id: 'rel-1' },
        fetchImpl: async () => { throw new Error('must not call fetch for local-only'); },
      },
    );
    assert.equal(res.status, 200);
    assert.equal(res.task.status, 'DONE');
  });

  test('READY_TO_SHIP -> DONE records compact receipt and rejects failed CI without transitioning', async () => {
    const created = await store.createTask({
      id: 'pr-1',
      title: 'PR card',
      status: 'READY_TO_SHIP',
      round: 1,
      completion_contract: 'octocat/hello-world',
      published_pr: 'https://github.com/octocat/hello-world/pull/42',
    }, undefined, { caller: { role: 'admin', agent_id: 'admin-1' } });
    assert.equal(created.status, 201);

    const secret = 'ghp_supersecrettokenvalue123456';
    const failFake = makeGitHubFake({
      checkRuns: { status: 200, body: { check_runs: [{ id: 1, name: 'ci/test', status: 'completed', conclusion: 'failure' }] } },
    });
    const failed = await store.patchTask(
      'pr-1',
      { status: 'DONE', expected_version: created.task.version },
      { caller: { role: 'releaser', agent_id: 'rel-1' }, fetchImpl: failFake.fetchImpl, githubToken: secret },
    );
    assert.equal(failed.status, 409);
    assert.equal(failed.error, 'pr_contract_failed');
    assert.equal(failed.code, 'checks_failed');
    assert.equal(store.getTask('pr-1').status, 'READY_TO_SHIP');
    assert.equal(JSON.stringify(failed).includes(secret), false);

    const passFake = makeGitHubFake({ headSha: 'deadbeef0001' });
    const passed = await store.patchTask(
      'pr-1',
      { status: 'DONE', expected_version: created.task.version },
      { caller: { role: 'releaser', agent_id: 'rel-1' }, fetchImpl: passFake.fetchImpl, githubToken: secret },
    );
    assert.equal(passed.status, 200);
    assert.equal(passed.task.status, 'DONE');
    assert.equal(passed.task.metadata.pr_contract_receipt.ok, true);
    assert.equal(passed.task.metadata.pr_contract_receipt.head_sha, 'deadbeef0001');
    assert.ok(passed.task.agent_logs.some((l) => l.message.includes('PR completion contract verified')));
    assert.equal(JSON.stringify(passed.task).includes(secret), false);
  });

  test('verification runs OUTSIDE withMutationLock and concurrent version change returns 409 conflict', async () => {
    const created = await store.createTask({
      id: 'race-1',
      title: 'Race card',
      status: 'READY_TO_SHIP',
      round: 1,
      completion_contract: 'octocat/hello-world',
      published_pr: 'https://github.com/octocat/hello-world/pull/99',
    }, undefined, { caller: { role: 'admin', agent_id: 'admin-1' } });
    assert.equal(created.status, 201);

    let releaseFetch;
    let enteredFetch;
    const fetchEntered = new Promise((r) => { enteredFetch = r; });
    const fetchGate = new Promise((r) => { releaseFetch = r; });

    const slowFake = makeGitHubFake({
      onCall: async (_url, _opts, callNum) => {
        if (callNum === 1) {
          enteredFetch();
          await fetchGate;
        }
      },
    });

    const pendingTransition = store.patchTask(
      'race-1',
      { status: 'DONE', expected_version: created.task.version },
      { caller: { role: 'releaser', agent_id: 'rel-1' }, fetchImpl: slowFake.fetchImpl },
    );

    await fetchEntered;
    // Mutation lock must NOT be held while GitHub fetch is in flight.
    const concurrentUpdate = await store.patchTask(
      'race-1',
      { title: 'Updated concurrently', expected_version: created.task.version },
      { caller: { role: 'admin', agent_id: 'admin-1' } },
    );
    assert.equal(concurrentUpdate.status, 200);
    assert.equal(concurrentUpdate.task.version, created.task.version + 1);

    releaseFetch();
    const raceResult = await pendingTransition;
    assert.equal(raceResult.status, 409);
    assert.match(raceResult.error, /Version mismatch/i);
    assert.equal(store.getTask('race-1').status, 'READY_TO_SHIP');
  });
});
