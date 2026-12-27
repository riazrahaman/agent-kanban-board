/**
 * Ask-the-Board (v3.4.0) — end-to-end over real HTTP (createApp + an injected
 * fake `fetch`, an injected `env`, and an injected store; never the network).
 *
 * Covers the fail-closed feature gate, the password gate + wrong-password
 * backoff, question validation, the happy path (asserting the OpenRouter
 * request carries the configured model AND a system prompt), upstream failure
 * mapping (502/503), the per-IP/daily rate limits (counted only on success),
 * and the guarantee that no secret ever reaches a response body.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server.js';
import { ASK_REPO_URL, GUARDRAIL_INSTRUCTION, readSourceExcerpt, readSourceFile, rankSourceFiles, gatherSourceContext, excerptWindow, stemWord, extractCitedPaths, gatherSnapshot, formatSnapshot, resetRecentCommits, resetSourceIndex, buildSystemPrompt, gatherTaskDetails, formatTaskDetails, resolveMentionedTasks, redactSecrets, gatherBoardFacts, formatBoardFacts, DEFAULT_MAX_PROMPT_TOKENS } from '../askKnowledge.js';
import { hintForUpstreamStatus, looksLikeOpenRouterKey, isLocalOllama, snapshotProjects } from '../routes/ask.js';

/** Collects log lines instead of printing them, so a test that simulates a
 *  failure can assert on the output rather than scribbling on the run. */
function fakeLogger() {
  const lines = [];
  return { lines, warn: (l) => lines.push(String(l)), error: (l) => lines.push(String(l)) };
}

const FAKE_KEY = 'sk-or-v1-test-key-DO-NOT-LEAK';
const FAKE_PASSWORD = 'test-password-DO-NOT-LEAK';
const DEFAULT_MODEL = 'openai/gpt-oss-20b';
const OPENROUTER_URL_FOR_TEST = 'https://openrouter.ai/api/v1/chat/completions';

/** A fully-enabled environment; overrides patch or clear a key. */
function baseEnv(overrides = {}) {
  return {
    KANBAN_ASK_OPENROUTER_API_KEY: FAKE_KEY,
    KANBAN_ASK_PASSWORD: FAKE_PASSWORD,
    ...overrides,
  };
}

function fakeStore(tasks = []) {
  return {
    getTasks: () => tasks,
    isStoreLoaded: () => true,
    isReaperEnabled: () => true,
    isReaperRunning: () => true,
  };
}

function fakeResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    headers: { get: () => null },
  };
}

function okAnswerBody(content = 'The reaper resets a reclaimed card to READY.') {
  return { choices: [{ message: { role: 'assistant', content } }] };
}

/**
 * An injectable fetch that only answers OpenRouter. `handler(callCount, opts)`
 * scripts per-call behaviour; every call is recorded in `.calls`. A thrown
 * Error simulates a network/abort failure.
 */
function makeFetch(handler) {
  const calls = [];
  const fn = async (url, opts) => {
    assert.ok(String(url).includes('openrouter.ai'), `unexpected fetch url: ${url}`);
    calls.push({ url: String(url), opts });
    if (!handler) return fakeResponse(200, okAnswerBody());
    const out = handler(calls.length, opts);
    if (out instanceof Error) throw out;
    return out;
  };
  fn.calls = calls;
  return fn;
}

async function startTestServer(app) {
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      resolve({ server, baseUrl: `http://127.0.0.1:${server.address().port}` });
    });
  });
}

async function jsonRequest(baseUrl, route, options = {}) {
  const res = await fetch(`${baseUrl}${route}`, options);
  let body = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  return { res, body };
}

async function withApp(askDeps, fn) {
  // The commit-history section must be inert in this suite: a stubbed fetch
  // that answers !ok, and a cleared cache, so prompts never vary from a real
  // api.github.com hit.
  resetRecentCommits();
  askDeps = { commitsFetch: async () => ({ ok: false, status: 403 }), ...askDeps };
  const app = createApp({ ask: askDeps });
  const { server, baseUrl } = await startTestServer(app);
  try {
    await fn(baseUrl);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

function askRequest(overrides = {}) {
  const { pass = FAKE_PASSWORD, body, headers = {}, ...rest } = overrides;
  const h = { 'Content-Type': 'application/json', ...headers };
  if (pass !== null) h['x-ask-pass'] = pass;
  return {
    method: 'POST',
    headers: h,
    body: body === undefined ? JSON.stringify({ question: 'How does the reaper sweep reclaim an expired lease in the store?' }) : body,
    ...rest,
  };
}

describe('ask: feature gate', () => {
  it('is off when the API key is missing: config reports disabled, POST 404s', async () => {
    await withApp({ env: baseEnv({ KANBAN_ASK_OPENROUTER_API_KEY: undefined }), fetch: makeFetch() }, async (baseUrl) => {
      const cfg = await jsonRequest(baseUrl, '/api/ask/config');
      assert.equal(cfg.res.status, 200);
      assert.deepEqual(cfg.body, { enabled: false });

      const post = await jsonRequest(baseUrl, '/api/ask', askRequest());
      assert.equal(post.res.status, 404);
      assert.equal(post.body.error, 'not_found');
    });
  });

  it('is off when the password is missing: config reports disabled, POST 404s', async () => {
    await withApp({ env: baseEnv({ KANBAN_ASK_PASSWORD: undefined }), fetch: makeFetch() }, async (baseUrl) => {
      const cfg = await jsonRequest(baseUrl, '/api/ask/config');
      assert.deepEqual(cfg.body, { enabled: false });
      const post = await jsonRequest(baseUrl, '/api/ask', askRequest());
      assert.equal(post.res.status, 404);
    });
  });

  it('is on when both are present; config never leaks the key or password', async () => {
    await withApp({ env: baseEnv(), fetch: makeFetch(), store: fakeStore() }, async (baseUrl) => {
      const cfg = await jsonRequest(baseUrl, '/api/ask/config', { headers: { 'x-ask-pass': FAKE_PASSWORD } });
      assert.equal(cfg.res.status, 200);
      assert.deepEqual(cfg.body, { enabled: true, gated: true, provider: 'openrouter', model: DEFAULT_MODEL, scope: 'all' });
      const raw = JSON.stringify(cfg.body);
      assert.doesNotMatch(raw, new RegExp(FAKE_KEY));
      assert.doesNotMatch(raw, new RegExp(FAKE_PASSWORD));
    });
  });

  it('config reports the configured model when overridden', async () => {
    await withApp(
      { env: baseEnv({ KANBAN_ASK_MODEL: 'anthropic/claude-3.5-haiku' }), fetch: makeFetch(), store: fakeStore() },
      async (baseUrl) => {
        const cfg = await jsonRequest(baseUrl, '/api/ask/config', { headers: { 'x-ask-pass': FAKE_PASSWORD } });
        assert.equal(cfg.body.model, 'anthropic/claude-3.5-haiku');
      },
    );
  });
});

describe('ask: password gate', () => {
  it('a missing x-ask-pass header is 401 invalid_pass and never calls upstream', async () => {
    const fetchImpl = makeFetch();
    await withApp({ env: baseEnv(), fetch: fetchImpl, store: fakeStore() }, async (baseUrl) => {
      const res = await jsonRequest(baseUrl, '/api/ask', askRequest({ pass: null }));
      assert.equal(res.res.status, 401);
      assert.deepEqual(res.body, { error: 'invalid_pass' });
      assert.equal(fetchImpl.calls.length, 0);
    });
  });

  it('a wrong x-ask-pass header is 401 invalid_pass and never calls upstream', async () => {
    const fetchImpl = makeFetch();
    await withApp({ env: baseEnv(), fetch: fetchImpl, store: fakeStore() }, async (baseUrl) => {
      const res = await jsonRequest(baseUrl, '/api/ask', askRequest({ pass: 'nope' }));
      assert.equal(res.res.status, 401);
      assert.deepEqual(res.body, { error: 'invalid_pass' });
      assert.equal(fetchImpl.calls.length, 0);
    });
  });
});

describe('ask: question validation', () => {
  it('a non-string question is 400 invalid_question', async () => {
    await withApp({ env: baseEnv(), fetch: makeFetch(), store: fakeStore() }, async (baseUrl) => {
      const res = await jsonRequest(baseUrl, '/api/ask', askRequest({ body: JSON.stringify({ question: 42 }) }));
      assert.equal(res.res.status, 400);
      assert.equal(res.body.error, 'invalid_question');
    });
  });

  it('a question shorter than 3 chars is 400 invalid_question', async () => {
    await withApp({ env: baseEnv(), fetch: makeFetch(), store: fakeStore() }, async (baseUrl) => {
      const res = await jsonRequest(baseUrl, '/api/ask', askRequest({ body: JSON.stringify({ question: 'hi' }) }));
      assert.equal(res.res.status, 400);
      assert.equal(res.body.error, 'invalid_question');
    });
  });

  it('a question longer than 500 chars is 400 invalid_question', async () => {
    await withApp({ env: baseEnv(), fetch: makeFetch(), store: fakeStore() }, async (baseUrl) => {
      const res = await jsonRequest(
        baseUrl,
        '/api/ask',
        askRequest({ body: JSON.stringify({ question: 'x'.repeat(501) }) }),
      );
      assert.equal(res.res.status, 400);
      assert.equal(res.body.error, 'invalid_question');
    });
  });
});

describe('ask: source-code retrieval', () => {
  it('rankSourceFiles finds server/store.js for the reaper question', () => {
    const files = rankSourceFiles('how does the reaper sweep reclaim an expired lease in the store').map((f) => f.path);
    assert.ok(files.includes('server/store.js'), `expected server/store.js, got ${JSON.stringify(files)}`);
  });

  it('gatherSourceContext returns verbatim excerpts with real store symbols', () => {
    const ctx = gatherSourceContext('how does the reaper sweep reclaim an expired lease in the store');
    assert.ok(ctx.files.includes('server/store.js'), `expected server/store.js, got ${JSON.stringify(ctx.files)}`);
    // The window must reach the reaper body (~92k into server/store.js), not just the head.
    assert.match(ctx.text, /reapExpiredClaims/);
  });

  it('rankSourceFiles finds a file by a precise symbol name absent from the map note', () => {
    const files = rankSourceFiles('what does renewAllLeasesInner do').map((f) => f.path);
    assert.ok(files.includes('server/store.js'), `expected server/store.js, got ${JSON.stringify(files)}`);
  });

  it('gatherSourceContext reaches a symbol found only in file contents', () => {
    const ctx = gatherSourceContext('what does renewAllLeasesInner do');
    assert.ok(ctx.files.includes('server/store.js'), `expected server/store.js, got ${JSON.stringify(ctx.files)}`);
    assert.match(ctx.text, /renewAllLeasesInner/);
  });

  it('gatherSourceContext window reaches the concurrency lock for a mutex question', () => {
    // C1 (v3.12.5): `withMutationLock` lives in the store's state module now;
    // store.js re-exports it. The contract is that the symbol is retrievable
    // from its real source file, not that the file is the old monolith.
    const ctx = gatherSourceContext('how does the mutation lock serialise writes');
    assert.ok(
      ctx.files.includes('server/store/core.js'),
      `expected server/store/core.js, got ${JSON.stringify(ctx.files)}`,
    );
    assert.match(ctx.text, /withMutationLock/);
  });

  it('an off-topic question selects nothing', () => {
    const ctx = gatherSourceContext('what is the weather tomorrow');
    assert.equal(ctx.text, '');
    assert.deepEqual(rankSourceFiles('what is the weather tomorrow'), []);
  });

  it('finds a module the curated map never listed, by its symbol', () => {
    const files = rankSourceFiles('what does evaluateDrift do').map((f) => f.path);
    assert.ok(files.includes('server/deployDrift.js'), `expected server/deployDrift.js, got ${JSON.stringify(files)}`);
  });

  it('gatherSourceContext returns an excerpt for an unmapped module', () => {
    const ctx = gatherSourceContext('what does evaluateDrift do');
    assert.ok(ctx.files.includes('server/deployDrift.js'), `expected server/deployDrift.js, got ${JSON.stringify(ctx.files)}`);
    assert.match(ctx.text, /evaluateDrift/);
  });

  it('finds a route module by a path segment', () => {
    const files = rankSourceFiles('how does the settings route work', { maxFiles: 5 }).map((f) => f.path);
    assert.ok(files.includes('server/routes/settings.js'), `expected server/routes/settings.js, got ${JSON.stringify(files)}`);
  });

  it('keeps curated docs outside the indexed trees reachable', () => {
    const files = rankSourceFiles('what changed recently in the releases').map((f) => f.path);
    assert.ok(files.includes('CHANGELOG.md'), `expected CHANGELOG.md, got ${JSON.stringify(files)}`);
  });

  it('never retrieves tests, fixtures or board data as source', () => {
    const paths = rankSourceFiles('what does fakeStore do', { maxFiles: 600 }).map((f) => f.path);
    assert.equal(paths.length, 0, `expected no match, got ${JSON.stringify(paths)}`);
    for (const q of ['reaper', 'claim lease', 'mutation lock']) {
      for (const p of rankSourceFiles(q, { maxFiles: 600 }).map((f) => f.path)) {
        assert.doesNotMatch(p, /(\.test\.|\.spec\.|\/(test|tests|__tests__|data|spill)\/)/, `retrieved ${p} for "${q}"`);
      }
    }
  });

  it('rebuilds the index on reset and still answers', () => {
    resetSourceIndex();
    const files = rankSourceFiles('what does evaluateDrift do').map((f) => f.path);
    assert.ok(files.includes('server/deployDrift.js'));
    resetSourceIndex();
  });

  it('honours maxFiles', () => {
    assert.equal(rankSourceFiles('how does the reaper sweep reclaim an expired lease in the store', { maxFiles: 1 }).length, 1);
  });

  it('excerptWindow falls back to the file head when the question has no keyword hits', () => {
    assert.equal(excerptWindow('line1\nline2', 'weather'), 'line1\nline2');
  });

  it('excerptWindow returns full small files so top-of-file defaults are not clipped', () => {
    const ctx = gatherSourceContext('what is the archive days for done tasks?');
    assert.ok(ctx.files.includes('server/store/archive.js'), `expected server/store/archive.js, got ${JSON.stringify(ctx.files)}`);
    assert.match(ctx.text, /KANBAN_ARCHIVE_AFTER_DAYS/);
    assert.match(ctx.text, /return 30;/);
  });

  it('gatherSourceContext carries the top file from the prior user turn on a generic follow-up', () => {
    const ctx = gatherSourceContext('what is the default value in the code', {
      history: [
        { role: 'user', content: 'what is the archive days for done tasks?' },
        { role: 'assistant', content: 'See getArchiveAfterDays() in server/store/archive.js.' },
      ],
    });
    assert.ok(ctx.files.includes('server/store/archive.js'), `expected server/store/archive.js, got ${JSON.stringify(ctx.files)}`);
    assert.match(ctx.text, /KANBAN_ARCHIVE_AFTER_DAYS/);
    assert.match(ctx.text, /return 30;/);
  });

  it('stemWord matches inflected plain words while keeping exact symbols intact', () => {
    assert.equal(stemWord('archiving'), 'archiv');
    assert.equal(stemWord('archived'), 'archiv');
    assert.equal(stemWord('configuration'), 'config');
    assert.equal(stemWord('leases'), 'lease');
    assert.equal(stemWord('KANBAN_ARCHIVE_AFTER_DAYS'), 'kanban_archive_after_days');
  });

  it('extractCitedPaths keeps files referenced in the last assistant turn for follow-ups', () => {
    const paths = extractCitedPaths([
      { role: 'user', content: 'tell me about archive' },
      { role: 'assistant', content: 'Check [file:server/store/archive.js] and docs/CONFIGURATION.md.' },
    ]);
    assert.deepEqual(paths, ['server/store/archive.js', 'docs/CONFIGURATION.md']);
  });

  it('readSourceFile returns the full text (store.js) and null for a missing file', () => {
    const text = readSourceFile('server/store.js');
    assert.equal(typeof text, 'string');
    assert.ok(text.length > 1000, `expected a long string, got ${text && text.length}`);
    assert.match(text, /withMutationLock/);
    assert.equal(readSourceFile('nope-xyz.js'), null);
  });

  it('readSourceExcerpt returns null for a missing file', () => {
    assert.equal(readSourceExcerpt('server/does-not-exist-xyz.js'), null);
  });
});

describe('ask: happy path', () => {
  it('returns 200 { answer, model } and sends the model plus a system guardrail message', async () => {
    const fetchImpl = makeFetch();
    await withApp({ env: baseEnv(), fetch: fetchImpl, store: fakeStore() }, async (baseUrl) => {
      const res = await jsonRequest(baseUrl, '/api/ask', askRequest());
      assert.equal(res.res.status, 200);
      assert.equal(res.body.answer, 'The reaper resets a reclaimed card to READY.');
      assert.equal(res.body.model, DEFAULT_MODEL);

      assert.equal(fetchImpl.calls.length, 1);
      const sent = JSON.parse(fetchImpl.calls[0].opts.body);
      assert.equal(sent.model, DEFAULT_MODEL);
      assert.equal(sent.temperature, 0.2);
      assert.equal(sent.messages[0].role, 'system');
      assert.equal(sent.messages[1].role, 'user');
      assert.equal(sent.messages[1].content, 'How does the reaper sweep reclaim an expired lease in the store?');
      // The guardrail + repo pointer are actually present in the system prompt.
      assert.match(sent.messages[0].content, /SCOPE/);
      assert.match(sent.messages[0].content, new RegExp(ASK_REPO_URL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
      // The retrieved source excerpts are injected verbatim for code questions.
      assert.match(sent.messages[0].content, /SOURCE-CODE EXCERPTS/);
      assert.match(sent.messages[0].content, /store\.js \(excerpt\)/);
      // The Authorization header carries the key — but only upstream, never back.
      assert.equal(fetchImpl.calls[0].opts.headers.Authorization, `Bearer ${FAKE_KEY}`);
    });
  });

  it('honours the configured model in the upstream request', async () => {
    const fetchImpl = makeFetch();
    await withApp(
      { env: baseEnv({ KANBAN_ASK_MODEL: 'google/gemini-flash-1.5' }), fetch: fetchImpl, store: fakeStore() },
      async (baseUrl) => {
        const res = await jsonRequest(baseUrl, '/api/ask', askRequest());
        assert.equal(res.body.model, 'google/gemini-flash-1.5');
        assert.equal(JSON.parse(fetchImpl.calls[0].opts.body).model, 'google/gemini-flash-1.5');
      },
    );
  });

  it('an empty completion is treated as a gateway error', async () => {
    const fetchImpl = makeFetch(() => fakeResponse(200, { choices: [{ message: { content: '   ' } }] }));
    await withApp({ env: baseEnv(), fetch: fetchImpl, store: fakeStore() }, async (baseUrl) => {
      const res = await jsonRequest(baseUrl, '/api/ask', askRequest());
      assert.equal(res.res.status, 502);
      assert.equal(res.body.error, 'gateway_error');
    });
  });

  it('the live snapshot is included in the system prompt', async () => {
    const fetchImpl = makeFetch();
    const tasks = [
      { id: 'a', status: 'DONE', project: 'default' },
      { id: 'b', status: 'IN_PROGRESS', project: 'default' },
    ];
    await withApp({ env: baseEnv(), fetch: fetchImpl, store: fakeStore(tasks) }, async (baseUrl) => {
      await jsonRequest(baseUrl, '/api/ask', askRequest());
      const sent = JSON.parse(fetchImpl.calls[0].opts.body);
      assert.match(sent.messages[0].content, /LIVE BOARD SNAPSHOT/);
      assert.match(sent.messages[0].content, /cards: 2 total/);
    });
  });

  it('marks the response fallback:true when the live snapshot cannot be read', async () => {
    const fetchImpl = makeFetch();
    // An injected store with no getTasks() makes gatherSnapshot return { available: false }.
    await withApp({ env: baseEnv(), fetch: fetchImpl, store: {} }, async (baseUrl) => {
      const res = await jsonRequest(baseUrl, '/api/ask', askRequest());
      assert.equal(res.res.status, 200);
      assert.equal(res.body.answer, 'The reaper resets a reclaimed card to READY.');
      assert.equal(res.body.model, DEFAULT_MODEL);
      assert.equal(res.body.fallback, true);
      assert.match(JSON.parse(fetchImpl.calls[0].opts.body).messages[0].content, /snapshot: unavailable|unavailable right now/i);
    });
  });
});

describe('ask: upstream failures', () => {
  it('a non-2xx upstream is 502 gateway_error with no upstream body leaked', async () => {
    const fetchImpl = makeFetch(() => fakeResponse(500, { error: `internal ${FAKE_KEY}` }));
    await withApp({ env: baseEnv(), fetch: fetchImpl, store: fakeStore() }, async (baseUrl) => {
      const res = await jsonRequest(baseUrl, '/api/ask', askRequest());
      assert.equal(res.res.status, 502);
      assert.equal(res.body.error, 'gateway_error');
      assert.doesNotMatch(JSON.stringify(res.body), new RegExp(FAKE_KEY));
    });
  });

  it('an abort/timeout is 503 timeout', async () => {
    const fetchImpl = makeFetch(() => Object.assign(new Error('timed out'), { name: 'TimeoutError' }));
    await withApp({ env: baseEnv(), fetch: fetchImpl, store: fakeStore() }, async (baseUrl) => {
      const res = await jsonRequest(baseUrl, '/api/ask', askRequest());
      assert.equal(res.res.status, 503);
      assert.equal(res.body.error, 'timeout');
    });
  });

  it('a network error is 502 gateway_error', async () => {
    const fetchImpl = makeFetch(() => new Error('ECONNRESET'));
    await withApp({ env: baseEnv(), fetch: fetchImpl, store: fakeStore() }, async (baseUrl) => {
      const res = await jsonRequest(baseUrl, '/api/ask', askRequest());
      assert.equal(res.res.status, 502);
      assert.equal(res.body.error, 'gateway_error');
    });
  });
});

describe('ask: rate limits', () => {
  it('enforces the per-IP hourly cap (429 after the limit)', async () => {
    const fetchImpl = makeFetch();
    const env = baseEnv({ KANBAN_ASK_PER_IP_PER_HOUR: '2', KANBAN_ASK_DAILY_CAP: '100' });
    await withApp({ env, fetch: fetchImpl, store: fakeStore() }, async (baseUrl) => {
      const statuses = [];
      for (let i = 0; i < 3; i++) {
        statuses.push((await jsonRequest(baseUrl, '/api/ask', askRequest())).res.status);
      }
      assert.deepEqual(statuses, [200, 200, 429]);
      const third = await jsonRequest(baseUrl, '/api/ask', askRequest());
      assert.equal(third.body.error, 'ip_limit_reached');
      assert.ok(Number.isFinite(third.body.retry_after_ms) && third.body.retry_after_ms > 0);
      assert.ok(third.res.headers.get('retry-after'));
    });
  });

  it('enforces the global daily cap', async () => {
    const fetchImpl = makeFetch();
    const env = baseEnv({ KANBAN_ASK_PER_IP_PER_HOUR: '100', KANBAN_ASK_DAILY_CAP: '1' });
    await withApp({ env, fetch: fetchImpl, store: fakeStore() }, async (baseUrl) => {
      const first = await jsonRequest(baseUrl, '/api/ask', askRequest());
      assert.equal(first.res.status, 200);
      const second = await jsonRequest(baseUrl, '/api/ask', askRequest());
      assert.equal(second.res.status, 429);
      assert.equal(second.body.error, 'daily_cap_reached');
    });
  });

  it('a sent upstream call is charged even when it fails (the provider may bill it)', async () => {
    const fetchImpl = makeFetch((n) =>
      n === 1 ? fakeResponse(500, { error: 'down' }) : fakeResponse(200, okAnswerBody()),
    );
    const env = baseEnv({ KANBAN_ASK_PER_IP_PER_HOUR: '100', KANBAN_ASK_DAILY_CAP: '1' });
    await withApp({ env, fetch: fetchImpl, store: fakeStore() }, async (baseUrl) => {
      const failed = await jsonRequest(baseUrl, '/api/ask', askRequest());
      assert.equal(failed.res.status, 502);
      const succeeded = await jsonRequest(baseUrl, '/api/ask', askRequest());
      assert.equal(succeeded.res.status, 429, 'the cap of 1 is spent by the sent call');
      assert.equal(succeeded.body.error, 'daily_cap_reached');
    });
  });

  it('a wrong-password burst is throttled: 401 up to the limit, then 429 too_many_attempts (backoff)', async () => {
    const fetchImpl = makeFetch();
    const env = baseEnv({ KANBAN_AUTH_RATE_LIMIT_PER_MIN: '2' });
    await withApp({ env, fetch: fetchImpl, store: fakeStore() }, async (baseUrl) => {
      // The first `N` attempts (N = the configured auth limit of 2) are generic 401s.
      const first = await jsonRequest(baseUrl, '/api/ask', askRequest({ pass: 'wrong' }));
      const second = await jsonRequest(baseUrl, '/api/ask', askRequest({ pass: 'wrong' }));
      assert.equal(first.res.status, 401);
      assert.equal(first.body.error, 'invalid_pass');
      assert.equal(second.res.status, 401);
      assert.equal(second.body.error, 'invalid_pass');

      // The next attempt exceeds the per-IP limit and is throttled.
      const third = await jsonRequest(baseUrl, '/api/ask', askRequest({ pass: 'wrong' }));
      assert.equal(third.res.status, 429);
      assert.equal(third.body.error, 'too_many_attempts');
      assert.ok(Number.isFinite(third.body.retry_after_ms) && third.body.retry_after_ms > 0);
      assert.ok(third.res.headers.get('retry-after'), 'over-limit wrong-password attempts set Retry-After');

      assert.equal(fetchImpl.calls.length, 0, 'a guessing burst must never spend OpenRouter quota');
    });
  });

  it('a locked-out client is refused with 429 even when the correct password is supplied', async () => {
    const fetchImpl = makeFetch();
    const env = baseEnv({ KANBAN_AUTH_RATE_LIMIT_PER_MIN: '2' });
    await withApp({ env, fetch: fetchImpl, store: fakeStore() }, async (baseUrl) => {
      for (let i = 0; i < 3; i += 1) {
        await jsonRequest(baseUrl, '/api/ask', askRequest({ pass: 'wrong' }));
      }
      const correct = await jsonRequest(baseUrl, '/api/ask', askRequest());
      assert.equal(correct.res.status, 429);
      assert.equal(correct.body.error, 'too_many_attempts');
      assert.ok(correct.res.headers.get('retry-after'));
      assert.equal(fetchImpl.calls.length, 0, 'upstream is not called while locked out');
    });
  });
});

describe('ask: no secrets in responses', () => {
  it('never returns the key or the password in any body', async () => {
    const fetchImpl = makeFetch(() => fakeResponse(500, { error: `${FAKE_KEY} ${FAKE_PASSWORD}` }));
    await withApp({ env: baseEnv(), fetch: fetchImpl, store: fakeStore() }, async (baseUrl) => {
      for (const req of [askRequest(), askRequest({ pass: 'wrong' }), askRequest({ body: JSON.stringify({ question: '' }) })]) {
        const res = await jsonRequest(baseUrl, '/api/ask', req);
        const raw = JSON.stringify(res.body);
        assert.doesNotMatch(raw, new RegExp(FAKE_KEY));
        assert.doesNotMatch(raw, new RegExp(FAKE_PASSWORD));
      }
      const cfg = await jsonRequest(baseUrl, '/api/ask/config');
      assert.doesNotMatch(JSON.stringify(cfg.body), new RegExp(FAKE_KEY));
      assert.doesNotMatch(JSON.stringify(cfg.body), new RegExp(FAKE_PASSWORD));
    });
  });
});

// ---------------------------------------------------------------------------
// Failure diagnostics (v3.6.1)
//
// Until v3.6.1 this path logged NOTHING on an upstream failure, so a dead key,
// an exhausted balance and a real outage were indistinguishable from each
// other — and from a working feature — in the deploy log. The client maps both
// 502 and 503 to one message, so the UI cannot tell them apart either.
// ---------------------------------------------------------------------------

describe('ask: the outgoing request must actually be sendable', () => {
  // THE GAP THAT LET THE BUG SHIP. Every other test here injects a fake
  // `fetch`, which happily accepts any object as `headers` — so a header value
  // that the real platform rejects sails through all of them. Ask-the-Board
  // was broken in production from v3.4.0 to v3.6.3 by an em dash in X-Title,
  // with 600+ passing tests, because nothing ever ran the real validator.
  //
  // These assertions take the headers the route ACTUALLY built (recorded by
  // the fake fetch) and push them through the platform's own `Headers` and
  // `Request` constructors, which perform the ByteString check without any
  // network access.
  it('builds headers the platform will accept (no character above 255)', async () => {
    const fetchImpl = makeFetch(() => fakeResponse(200, okAnswerBody()));
    await withApp({ env: baseEnv(), store: fakeStore(), fetch: fetchImpl }, async (baseUrl) => {
      const { res } = await jsonRequest(baseUrl, '/api/ask', askRequest());
      assert.equal(res.status, 200);
    });
    const { opts } = fetchImpl.calls[0];

    for (const [name, value] of Object.entries(opts.headers)) {
      const offending = [...String(value)].findIndex((ch) => ch.codePointAt(0) > 255);
      assert.equal(
        offending,
        -1,
        `header ${name} carries a non-ByteString character at index ${offending}: ` +
          `${JSON.stringify([...String(value)][offending] ?? '')} — an em dash or smart quote ` +
          'here makes fetch throw before the request is sent',
      );
    }

    // The real validator, not our own loop: this is what actually threw.
    assert.doesNotThrow(() => new Headers(opts.headers), 'Headers must accept what the route built');
    assert.doesNotThrow(
      () => new Request(OPENROUTER_URL_FOR_TEST, { method: 'POST', headers: opts.headers, body: opts.body }),
      'the whole request must be constructible',
    );
  });
});

describe('ask: upstream failure diagnostics', () => {
  it('maps each upstream status to an operator-actionable hint', () => {
    assert.match(hintForUpstreamStatus(401), /invalid, revoked or a placeholder/);
    assert.match(hintForUpstreamStatus(402), /credit exhausted/i);
    assert.match(hintForUpstreamStatus(404), /not found/i);
    assert.match(hintForUpstreamStatus(429), /rate limit/i);
    assert.match(hintForUpstreamStatus(400), /KANBAN_ASK_MAX_PROMPT_TOKENS/);
    assert.match(hintForUpstreamStatus(500), /outage/i);
  });

  it('recognises an OpenRouter key by shape, so a placeholder is caught at boot', () => {
    assert.equal(looksLikeOpenRouterKey('sk-or-v1-0123456789abcdef0123'), true);
    assert.equal(looksLikeOpenRouterKey('changeme'), false);
    assert.equal(looksLikeOpenRouterKey('ghp_not_an_openrouter_key'), false);
    assert.equal(looksLikeOpenRouterKey(''), false);
    assert.equal(looksLikeOpenRouterKey(undefined), false);
  });

  it('warns at boot when the configured key does not look like one', () => {
    const logger = fakeLogger();
    createApp({ ask: { env: baseEnv({ KANBAN_ASK_OPENROUTER_API_KEY: 'placeholder' }), logger } });
    assert.ok(
      logger.lines.some((l) => /KANBAN_ASK_OPENROUTER_API_KEY does not look like/.test(l)),
      `expected a placeholder warning, got: ${JSON.stringify(logger.lines)}`,
    );
  });

  it('does not warn at boot when the key has the right shape', () => {
    const logger = fakeLogger();
    createApp({ ask: { env: baseEnv(), logger } });
    assert.deepEqual(logger.lines, []);
  });

  it('logs the upstream STATUS and its hint on a failure, and never a secret', async () => {
    const logger = fakeLogger();
    const fetchImpl = makeFetch(() => fakeResponse(401, { error: { message: 'No auth credentials found' } }));
    await withApp({ env: baseEnv(), store: fakeStore(), fetch: fetchImpl, logger }, async (baseUrl) => {
      const { res } = await jsonRequest(baseUrl, '/api/ask', askRequest());
      assert.equal(res.status, 502);
    });
    const line = logger.lines.find((l) => l.includes('request failed'));
    assert.ok(line, `expected a failure line, got: ${JSON.stringify(logger.lines)}`);
    assert.match(line, /401/);
    assert.match(line, /invalid, revoked or a placeholder/);
    assert.match(line, /model=openai\/gpt-oss-20b/);
    // The whole point of the original "log nothing" rule was secret safety;
    // that guarantee has to survive the new logging.
    assert.ok(!line.includes(FAKE_KEY), 'the API key must never reach the log');
    assert.ok(!line.includes(FAKE_PASSWORD), 'the password must never reach the log');
  });

  it('logs the errno behind a transport failure, not just "TypeError"', async () => {
    // What `fetch` throws on a transport failure is a bare TypeError; the only
    // useful part is its cause. v3.6.1 logged the NAME, which produced the
    // word "TypeError" and narrowed nothing — DNS failure, refused connection
    // and an unreachable network are indistinguishable from it.
    const logger = fakeLogger();
    const err = new TypeError('fetch failed');
    err.cause = Object.assign(new Error('getaddrinfo ENOTFOUND openrouter.ai'), {
      code: 'ENOTFOUND',
      hostname: 'openrouter.ai',
    });
    const fetchImpl = makeFetch(() => err);
    await withApp({ env: baseEnv(), store: fakeStore(), fetch: fetchImpl, logger }, async (baseUrl) => {
      const { res } = await jsonRequest(baseUrl, '/api/ask', askRequest());
      assert.equal(res.status, 502);
    });
    const line = logger.lines.find((l) => l.includes('request failed'));
    assert.ok(line, 'a transport failure must be logged');
    assert.match(line, /ENOTFOUND/, 'the errno is the whole point of the line');
    assert.match(line, /host=openrouter\.ai/);
    assert.ok(!line.includes(FAKE_KEY) && !line.includes(FAKE_PASSWORD));
  });

  it('distinguishes a timeout from a gateway error in the log', async () => {
    const logger = fakeLogger();
    const abort = Object.assign(new Error('aborted'), { name: 'TimeoutError' });
    const fetchImpl = makeFetch(() => abort);
    await withApp({ env: baseEnv(), store: fakeStore(), fetch: fetchImpl, logger }, async (baseUrl) => {
      const { res } = await jsonRequest(baseUrl, '/api/ask', askRequest());
      assert.equal(res.status, 503);
    });
    const line = logger.lines.find((l) => l.includes('request failed'));
    assert.ok(line, 'a timeout must be logged');
    assert.match(line, /timed out after \d+ms/);
    assert.match(line, /KANBAN_ASK_TIMEOUT_MS=/);
  });

  it('reports a 200 that carries no answer, instead of failing silently', async () => {
    const logger = fakeLogger();
    const fetchImpl = makeFetch(() =>
      fakeResponse(200, { choices: [{ finish_reason: 'length', message: { content: '' } }] }),
    );
    await withApp({ env: baseEnv(), store: fakeStore(), fetch: fetchImpl, logger }, async (baseUrl) => {
      const { res } = await jsonRequest(baseUrl, '/api/ask', askRequest());
      assert.equal(res.status, 502);
    });
    const line = logger.lines.find((l) => l.includes('request failed'));
    assert.ok(line, 'an empty 200 must be logged');
    assert.match(line, /empty answer/);
    assert.match(line, /length/);
  });

  it('de-duplicates repeated failures of the same kind, so an outage cannot fill the log', async () => {
    const logger = fakeLogger();
    let t = 1_000_000;
    const fetchImpl = makeFetch(() => fakeResponse(503, {}));
    await withApp(
      { env: baseEnv({ KANBAN_ASK_PER_IP_PER_HOUR: '100', KANBAN_ASK_DAILY_CAP: '100' }), store: fakeStore(), fetch: fetchImpl, logger, now: () => t },
      async (baseUrl) => {
        for (let i = 0; i < 4; i += 1) {
          await jsonRequest(baseUrl, '/api/ask', askRequest());
        }
        const within = logger.lines.filter((l) => l.includes('request failed')).length;
        assert.equal(within, 1, 'four identical failures inside the window log once');
        t += 61_000; // past LOG_WINDOW_MS
        await jsonRequest(baseUrl, '/api/ask', askRequest());
        const after = logger.lines.filter((l) => l.includes('request failed')).length;
        assert.equal(after, 2, 'the next window logs again');
      },
    );
  });
});

describe('ask: snapshot project activity enrichment', () => {
  it('gatherSnapshot breaks down states and collects recent tasks per project', () => {
    const tasks = [
      { id: 't1', title: 'Setup auth', status: 'DONE', project: 'kanbann', updated: '2026-10-18T10:00:00Z' },
      { id: 't2', title: 'Implement SSE diff', status: 'IN_PROGRESS', project: 'kanbann', assigned_agent: 'builder-1', updated: '2026-10-18T10:05:00Z' },
      { id: 't3', title: 'Backlog item', status: 'BACKLOG', project: 'kanbann', updated: '2026-10-18T09:00:00Z' },
      { id: 't4', title: 'Blocked item', status: 'BLOCKED', project: 'kanbann', updated: '2026-10-18T08:00:00Z' },
      { id: 'tv1', title: 'AliExpress hardware docs', status: 'DONE', project: 'TokenTV', updated: '2026-10-18T10:10:00Z' },
    ];
    const snap = gatherSnapshot(fakeStore(tasks));
    assert.equal(snap.available, true);
    assert.equal(snap.by_project.kanbann.total, 4);
    assert.equal(snap.by_project.kanbann.done, 1);
    assert.equal(snap.by_project.kanbann.active, 1);
    assert.equal(snap.by_project.kanbann.backlog, 1);
    assert.equal(snap.by_project.kanbann.blocked, 1);
    assert.ok(Array.isArray(snap.by_project.kanbann.recent_tasks));
    assert.ok(snap.by_project.kanbann.recent_tasks.length >= 1);
    const inProgress = snap.by_project.kanbann.recent_tasks.find((t) => t.id === 't2');
    assert.ok(inProgress);
    assert.equal(inProgress.title, 'Implement SSE diff');
    assert.equal(inProgress.status, 'IN_PROGRESS');
    assert.equal(inProgress.assigned_agent, 'builder-1');
  });

  it('formatSnapshot includes recent project activity with titles and status breakdown', () => {
    const snap = {
      available: true,
      version: '3.6.3',
      tasks_total: 2,
      by_status: { DONE: 1, IN_PROGRESS: 1 },
      by_project: {
        TokenTV: {
          total: 2,
          done: 1,
          active: 1,
          backlog: 0,
          blocked: 0,
          recent_tasks: [
            { id: 'tv-1', title: 'Pillow 240x240 renderer', status: 'DONE', assigned_agent: null },
            { id: 'tv-2', title: 'Firmware HTTP client', status: 'IN_PROGRESS', assigned_agent: 'builder-2' },
          ],
        },
      },
      reaper: { enabled: true, running: true },
    };
    const formatted = formatSnapshot(snap);
    assert.match(formatted, /TokenTV \(2 cards, 1 done, 1 active\)/);
    assert.match(formatted, /recent activity by project|recent project activity/i);
    assert.match(formatted, /\[DONE\] tv-1: Pillow 240x240 renderer/);
    assert.match(formatted, /\[IN_PROGRESS\] tv-2: Firmware HTTP client \(@builder-2\)/);
  });

  it('end-to-end: prompt sent to OpenRouter contains project task titles and status details', async () => {
    const fetchImpl = makeFetch();
    const tasks = [
      { id: 'k-1', title: 'Add mutation lock', status: 'DONE', project: 'kanban' },
      { id: 'k-2', title: 'Add reaper tests', status: 'IN_PROGRESS', project: 'kanban', assigned_agent: 'tester-1' },
    ];
    await withApp({ env: baseEnv(), fetch: fetchImpl, store: fakeStore(tasks) }, async (baseUrl) => {
      await jsonRequest(baseUrl, '/api/ask', askRequest());
      const sent = JSON.parse(fetchImpl.calls[0].opts.body);
      const systemPrompt = sent.messages[0].content;
      assert.match(systemPrompt, /Add mutation lock/);
      assert.match(systemPrompt, /Add reaper tests/);
      assert.match(systemPrompt, /@tester-1/);
    });
  });
});

// ---------------------------------------------------------------------------
// Card-level retrieval (v3.11.0)
//
// The regression this covers is the one a user actually hit: the deployed
// assistant was asked "from the history of task pl-fu-flaky-load-tests get me
// all the details logged in it" and answered that it had no access to card
// logs. The logs were in the in-process store; gatherSnapshot simply never
// projected them.
// ---------------------------------------------------------------------------

describe('ask: card-level retrieval', () => {
  const CARD = {
    id: 'pl-fu-flaky-load-tests',
    project: 'kanbann',
    title: 'Stabilise load-sensitive tests that time out at 5s',
    description: 'Flaky &amp; timing-sensitive &lt;suite&gt;.',
    status: 'READY',
    priority: 'high',
    branch: 'fix/flaky-load-tests',
    milestone: 'v3.11',
    round: 2,
    issues: ['#88'],
    depends_on: ['pl-fu-ci'],
    version: 12,
    assigned_agent: null,
    reclaim_count: 1,
    created_at: '2026-11-01T09:00:00Z',
    updated: '2026-11-02T10:00:00Z',
    stage_owners: { PLANNING: 'planner-1' },
    agent_logs: [
      { timestamp: '2026-11-01T09:00:00Z', agent_id: 'planner-1', message: 'Filed the card after a red CI run.' },
      { timestamp: '2026-11-01T09:05:00Z', agent_id: 'builder-main', message: 'Reproduced: 5s timeout under load.' },
      { timestamp: '2026-11-01T09:10:00Z', agent_id: 'builder-main', message: 'A key sk-or-v1-abcdefghijklmnop got pasted into a log line.' },
    ],
    comments: [{ timestamp: '2026-11-01T09:12:00Z', agent_id: 'human', message: 'Please keep the 5s budget.' }],
  };

  const QUESTION = 'from the history of task pl-fu-flaky-load-tests get me all the details logged in it';

  it('resolves a card named by its id, and by its title words', () => {
    const byId = resolveMentionedTasks(QUESTION, [CARD]);
    assert.equal(byId.length, 1);
    assert.equal(byId[0].task.id, 'pl-fu-flaky-load-tests');
    assert.equal(byId[0].reason, 'id');

    const byWords = resolveMentionedTasks('what happened with the stabilise load-sensitive tests?', [CARD]);
    assert.equal(byWords.length, 1);
    assert.equal(byWords[0].reason, 'title words');
  });

  it('does not match a card the question never names', () => {
    assert.deepEqual(resolveMentionedTasks('how does the reaper reclaim a card?', [CARD]), []);
  });

  it('renders the full card record with newest log first and credentials redacted', async () => {
    const details = await gatherTaskDetails(fakeStore([CARD]), QUESTION);
    assert.equal(details.available, true);
    assert.deepEqual(details.matched, ['pl-fu-flaky-load-tests']);
    const card = details.cards[0];
    assert.equal(card.match, 'id');
    assert.equal(card.status, 'READY');
    assert.equal(card.priority, 'high');
    assert.equal(card.branch, 'fix/flaky-load-tests');
    assert.deepEqual(card.issues, ['#88']);
    assert.deepEqual(card.depends_on, ['pl-fu-ci']);
    assert.equal(card.stage_owners.PLANNING, 'planner-1');
    assert.equal(card.description, 'Flaky & timing-sensitive <suite>.', 'stored HTML entities are unfolded for the prompt');
    assert.equal(card.logs_shown, 3);
    assert.equal(card.logs_total, 3);
    assert.equal(card.logs[0].timestamp, '2026-11-01T09:10:00Z', 'logs are newest-first');
    assert.match(card.logs[0].message, /\[redacted-key\]/);
    assert.ok(!card.logs[0].message.includes('sk-or-v1-abcdefghijklmnop'));
    assert.equal(card.redactions, 1);
    assert.equal(card.comments_total, 1);
  });

  it('sends raw card text only when includeRaw is set', async () => {
    const details = await gatherTaskDetails(fakeStore([CARD]), QUESTION, { includeRaw: true });
    assert.match(details.cards[0].logs[0].message, /sk-or-v1-abcdefghijklmnop/);
    assert.equal(details.cards[0].redactions, 0);
  });

  it('merges the spilled log sidecar, de-duplicates, and reports the true total', async () => {
    const task = {
      ...CARD,
      agent_logs: [{ timestamp: '2026-11-01T10:00:00Z', agent_id: 'builder-main', message: 'newest inline' }],
    };
    const store = {
      ...fakeStore([task]),
      getTaskLogs: async () => ({
        status: 200,
        spilled_count: 2,
        entries: [
          { timestamp: '2026-11-01T09:00:00Z', agent_id: 'planner-1', message: 'oldest spilled' },
          { timestamp: '2026-11-01T09:30:00Z', agent_id: 'builder-main', message: 'middle spilled' },
          { timestamp: '2026-11-01T10:00:00Z', agent_id: 'builder-main', message: 'newest inline' },
        ],
      }),
    };
    const details = await gatherTaskDetails(store, QUESTION);
    const card = details.cards[0];
    assert.equal(card.logs_total, 3);
    assert.equal(card.spilled_count, 2);
    assert.equal(card.logs_shown, 3, 'the duplicate inline entry is not shown twice');
    assert.deepEqual(card.logs.map((l) => l.message), ['newest inline', 'middle spilled', 'oldest spilled']);
  });

  it('honours the project allow-list, and fails closed', async () => {
    const details = await gatherTaskDetails(fakeStore([CARD]), QUESTION, { projects: ['some-other-project'] });
    assert.equal(details.available, true);
    assert.deepEqual(details.cards, []);
    assert.deepEqual(details.matched, []);
  });

  it('formats a delimited block with facts, timestamps and the showing-N-of-M disclosure', async () => {
    const text = formatTaskDetails(await gatherTaskDetails(fakeStore([CARD]), QUESTION));
    assert.match(text, /^<task_details>/);
    assert.match(text, /<\/task_details>$/);
    assert.match(text, /\[READY\] pl-fu-flaky-load-tests — Stabilise load-sensitive tests/);
    assert.match(text, /priority=high/);
    assert.match(text, /issues=#88/);
    assert.match(text, /stage_owners: PLANNING=planner-1/);
    assert.match(text, /logs \(newest first, showing 3 of 3\):/);
    assert.match(text, /2026-11-01T09:10:00Z builder-main: A key \[redacted-key\]/);
    assert.match(text, /credential-shaped value\(s\) redacted/);
  });

  it('tells the model to admit it could not match a named card instead of inventing history', () => {
    const text = formatTaskDetails({ available: true, cards: [], matched: [] });
    assert.match(text, /did not name a card that exists on this board/);
    assert.match(text, /do not invent its history/);
    const unavailable = formatTaskDetails({ available: false, cards: [] });
    assert.match(unavailable, /could not be read/);
  });

  it('puts the card history in the system prompt with enough budget', async () => {
    const prompt = buildSystemPrompt({
      snapshot: gatherSnapshot(fakeStore([CARD])),
      taskDetails: await gatherTaskDetails(fakeStore([CARD]), QUESTION),
      retrieved: null,
      maxTokens: DEFAULT_MAX_PROMPT_TOKENS,
    });
    assert.match(prompt, /<task_details>/);
    assert.match(prompt, /Reproduced: 5s timeout under load\./);
    assert.ok(!/card details trimmed|card details omitted/.test(prompt));
  });

  it('never trims a card block when the budget is unlimited (local Ollama)', async () => {
    const prompt = buildSystemPrompt({
      snapshot: gatherSnapshot(fakeStore([CARD])),
      taskDetails: await gatherTaskDetails(fakeStore([CARD]), QUESTION),
      retrieved: null,
      maxTokens: Number.POSITIVE_INFINITY,
    });
    assert.ok(!/trimmed to fit the prompt budget/.test(prompt));
    assert.ok(!/omitted — prompt budget exhausted/.test(prompt));
  });

  it('defaults the prompt budget to a value that can hold card history', () => {
    assert.ok(DEFAULT_MAX_PROMPT_TOKENS >= 24000, '6000 could not hold the protocol, the snapshot and a card history');
  });

  it('redacts credential-shaped values and leaves ordinary prose alone', () => {
    assert.match(redactSecrets('ghp_abcdefghijklmnopqrstuvwxyz0123456789'), /\[redacted-token\]/);
    assert.match(redactSecrets('token: sk-live-abcdefghijklmnop'), /token: \[redacted\]/);
    assert.match(redactSecrets('Authorization: Bearer abcdefghijklmnopqrstu'), /Bearer \[redacted\]/);
    assert.match(redactSecrets('postgres://user:hunter2secret@db.internal/app'), /postgres:\/\/user:\[redacted\]@/);
    assert.equal(redactSecrets('The reaper resets the card to READY.'), 'The reaper resets the card to READY.');
  });

  it('end-to-end: a question naming a card puts its logged history in the upstream prompt', async () => {
    const fetchImpl = makeFetch();
    const store = {
      ...fakeStore([CARD]),
      getTaskLogs: async () => ({ status: 200, spilled_count: 0, entries: [] }),
    };
    await withApp({ env: baseEnv(), fetch: fetchImpl, store }, async (baseUrl) => {
      const { res } = await jsonRequest(
        baseUrl,
        '/api/ask',
        askRequest({ body: JSON.stringify({ question: QUESTION }) }),
      );
      assert.equal(res.status, 200);
    });
    const sent = JSON.parse(fetchImpl.calls[0].opts.body);
    const systemPrompt = sent.messages[0].content;
    assert.match(systemPrompt, /<task_details>/);
    assert.match(systemPrompt, /pl-fu-flaky-load-tests/);
    assert.match(systemPrompt, /Reproduced: 5s timeout under load\./, 'the logged history must reach the model');
    assert.match(systemPrompt, /Filed the card after a red CI run\./);
  });
});

// ---------------------------------------------------------------------------
// Board-wide metadata (v3.11.0)
//
// Milestones, archive/trash counts, backup health and the audit trail were all
// answerable only by an operator with shell access: the snapshot carries counts
// and recent titles, nothing else.
// ---------------------------------------------------------------------------

describe('ask: board-wide metadata', () => {
  function factsStore() {
    return {
      getTasks: () => [
        { id: 'a', project: 'kanbann', status: 'DONE', milestone: 'v3.11' },
        { id: 'b', project: 'kanbann', status: 'DONE', milestone: 'v3.11' },
      ],
      getProjectSummaries: () => [
        { project: 'kanbann', task_count: 5, done_count: 3, live_count: 5, archived_count: 2, updated: '2026-11-10T00:00:00Z' },
      ],
      getMilestones: (project) => (project === 'kanbann'
        ? [{ milestone: 'v3.11', project: 'kanbann', total: 4, done: 3, progress: 75, by_status: { DONE: 3, IN_PROGRESS: 1 } }]
        : []),
      getArchivedTasks: () => [{ project: 'kanbann' }, { project: 'kanbann' }],
      getTrashedTasks: () => [{ project: 'kanbann' }],
      // backup_root must never reach the model.
      backupStatus: () => ({
        enabled: true,
        backup_count: 5,
        last_backup_at: '2026-11-10T00:00:00Z',
        backup_root: '/var/secret/backups',
        interval_ms: 21600000,
      }),
    };
  }

  const AUDIT = [
    { ts: '2026-11-10T12:00:00Z', project: 'kanbann', task_id: 'pl-fu-ci', kind: 'updated', actor: 'builder-main', reason: null },
  ];

  it('collects milestones, archive/trash, backup health and the audit window', async () => {
    const facts = await gatherBoardFacts(factsStore(), { auditEntries: AUDIT });
    assert.equal(facts.available, true);
    assert.equal(facts.milestones.length, 1);
    assert.equal(facts.milestones[0].progress, 75);
    assert.deepEqual(facts.milestones[0].by_status, { DONE: 3, IN_PROGRESS: 1 });
    assert.equal(facts.archived_total, 2);
    assert.deepEqual(facts.archived_by_project, { kanbann: 2 });
    assert.equal(facts.trashed_total, 1);
    assert.equal(facts.backup.count, 5);
    assert.equal(facts.backup.enabled, true);
    assert.equal(facts.audit.length, 1);
    assert.equal(facts.audit[0].task_id, 'pl-fu-ci');
  });

  it('formats a delimited block and never exposes a filesystem path', async () => {
    const text = formatBoardFacts(await gatherBoardFacts(factsStore(), { auditEntries: AUDIT }));
    assert.match(text, /^<board_facts>/);
    assert.match(text, /<\/board_facts>$/);
    assert.match(text, /archive: 2 archived card\(s\) \(kanbann=2\); trash: 1 card\(s\)\./);
    assert.match(text, /backup: enabled, 5 snapshot\(s\), last 2026-11-10T00:00:00Z\./);
    assert.match(text, /milestones \(1\):/);
    assert.match(text, /- \[kanbann\] v3\.11: 3\/4 done \(75%\) — DONE=3 IN_PROGRESS=1/);
    assert.match(text, /recent audit \(newest first, showing 1\):/);
    assert.match(text, /pl-fu-ci updated by builder-main/);
    assert.ok(!/var\/secret|backup_root/.test(text));
  });

  it('says the audit log is off instead of inventing past events', () => {
    const text = formatBoardFacts({
      available: true,
      projects: [],
      milestones: [],
      milestones_total: 0,
      archived_total: 0,
      archived_by_project: {},
      trashed_total: 0,
      backup: null,
      audit: [],
    });
    assert.match(text, /milestones: none recorded\./);
    assert.match(text, /recent audit: not available \(KANBAN_AUDIT_LOG is off/);
  });

  it('honours the project allow-list', async () => {
    const facts = await gatherBoardFacts(factsStore(), { projects: ['other'], auditEntries: AUDIT });
    assert.equal(facts.available, true);
    assert.equal(facts.milestones.length, 0);
    assert.equal(facts.archived_total, 0);
    assert.deepEqual(facts.audit, []);
  });

  it('puts the board metadata block in the system prompt', async () => {
    const prompt = buildSystemPrompt({
      snapshot: gatherSnapshot(fakeStore([])),
      boardFacts: await gatherBoardFacts(factsStore(), { auditEntries: AUDIT }),
      retrieved: null,
      maxTokens: DEFAULT_MAX_PROMPT_TOKENS,
    });
    assert.match(prompt, /<board_facts>/);
    assert.match(prompt, /v3\.11: 3\/4 done \(75%\)/);
  });
});

// ---------------------------------------------------------------------------
// Answer quality (v3.6.4)
//
// The first real answer this feature ever produced was cut off mid-sentence and
// contradicted its own table — it printed "22 cards, 19 done" for a project and
// then wrote that every task was finished. The figures were right; the prose
// ignored them.
// ---------------------------------------------------------------------------

describe('ask: answer quality', () => {
  function tasksFor(project, n, status = 'DONE') {
    return Array.from({ length: n }, (_, i) => ({
      id: `${project}-${i}`,
      project,
      title: `${project} card ${i}`,
      status,
    }));
  }

  it('gives the model enough recent activity to say what was DONE, not just how many', () => {
    const snap = gatherSnapshot({ getTasks: () => tasksFor('alpha', 12) });
    assert.equal(snap.by_project.alpha.total, 12);
    assert.equal(
      snap.by_project.alpha.recent_tasks.length,
      8,
      'three titles per project was too thin to answer "what has been done"',
    );
    const text = formatSnapshot(snap);
    assert.match(text, /recent activity by project/);
    assert.match(text, /alpha card 0/, 'the titles must reach the prompt, not just the counts');
  });

  it('reports a project that is NOT fully done as not fully done', () => {
    // The exact shape the model got wrong: most cards done, a few not.
    const snap = gatherSnapshot({
      getTasks: () => [...tasksFor('tokentv', 19, 'DONE'), ...tasksFor('tokentv-x', 3, 'IN_PROGRESS').map((t) => ({ ...t, project: 'tokentv' }))],
    });
    const p = snap.by_project.tokentv;
    assert.equal(p.total, 22);
    assert.equal(p.done, 19);
    assert.equal(p.active, 3, 'the active count is present — the model had no excuse to say 0');
    assert.match(formatSnapshot(snap), /tokentv \(22 cards, 19 done, 3 active\)/);
  });

  it('instructs the model never to contradict the snapshot figures', () => {
    assert.match(GUARDRAIL_INSTRUCTION, /NEVER state a figure that contradicts the snapshot/);
    assert.match(GUARDRAIL_INSTRUCTION, /do not write "0 active" unless the snapshot says active=0/);
    assert.match(GUARDRAIL_INSTRUCTION, /Name the actual cards/);
  });

  it('defaults the answer budget high enough not to truncate a board-wide answer', async () => {
    const fetchImpl = makeFetch(() => fakeResponse(200, okAnswerBody()));
    await withApp({ env: baseEnv(), store: fakeStore(), fetch: fetchImpl }, async (baseUrl) => {
      await jsonRequest(baseUrl, '/api/ask', askRequest());
    });
    const body = JSON.parse(fetchImpl.calls[0].opts.body);
    assert.equal(body.max_tokens, 1500, '600 cut a twelve-project answer off mid-sentence');
  });
});

describe('ask: ollama provider', () => {
  function makeOllamaFetch(handler) {
    const calls = [];
    const fn = async (url, opts) => {
      calls.push({ url: String(url), opts });
      if (!handler) return fakeResponse(200, okAnswerBody('Ollama answer'));
      const out = handler(calls.length, opts);
      if (out instanceof Error) throw out;
      return out;
    };
    fn.calls = calls;
    return fn;
  }

  it('is enabled with KANBAN_ASK_PROVIDER=ollama and KANBAN_ASK_PASSWORD alone (no OpenRouter key)', async () => {
    const fetchImpl = makeOllamaFetch();
    await withApp(
      {
        env: {
          KANBAN_ASK_PROVIDER: 'ollama',
          KANBAN_ASK_PASSWORD: FAKE_PASSWORD,
        },
        fetch: fetchImpl,
        store: fakeStore(),
      },
      async (baseUrl) => {
        const cfg = await jsonRequest(baseUrl, '/api/ask/config', { headers: { 'x-ask-pass': FAKE_PASSWORD } });
        assert.equal(cfg.res.status, 200);
        assert.equal(cfg.body.enabled, true);
        assert.equal(cfg.body.provider, 'ollama');
        assert.equal(cfg.body.model, 'qwen3.6:latest');

        const res = await jsonRequest(baseUrl, '/api/ask', askRequest());
        assert.equal(res.res.status, 200);
        assert.equal(res.body.answer, 'Ollama answer');
        assert.equal(res.body.provider, 'ollama');
        assert.equal(res.body.model, 'qwen3.6:latest');

        assert.equal(fetchImpl.calls.length, 1);
        assert.equal(fetchImpl.calls[0].url, 'http://localhost:11434/v1/chat/completions');
        assert.equal(fetchImpl.calls[0].opts.headers['Content-Type'], 'application/json');
        assert.equal(fetchImpl.calls[0].opts.headers['Authorization'], undefined);
      },
    );
  });

  it('honours KANBAN_ASK_OLLAMA_HOST and custom KANBAN_ASK_MODEL', async () => {
    const fetchImpl = makeOllamaFetch();
    await withApp(
      {
        env: {
          KANBAN_ASK_PROVIDER: 'ollama',
          KANBAN_ASK_OLLAMA_HOST: 'http://100.64.0.1:11434/',
          KANBAN_ASK_MODEL: 'llama3.1:8b',
          KANBAN_ASK_PASSWORD: FAKE_PASSWORD,
        },
        fetch: fetchImpl,
        store: fakeStore(),
      },
      async (baseUrl) => {
        const res = await jsonRequest(baseUrl, '/api/ask', askRequest());
        assert.equal(res.res.status, 200);
        assert.equal(fetchImpl.calls[0].url, 'http://100.64.0.1:11434/v1/chat/completions');
        const sent = JSON.parse(fetchImpl.calls[0].opts.body);
        assert.equal(sent.model, 'llama3.1:8b');
      },
    );
  });

  it('ignores KANBAN_ASK_MAX_PROMPT_TOKENS for a local model: the prompt is never trimmed', async () => {
    const fetchImpl = makeOllamaFetch();
    const tasks = [
      {
        id: 'local-card',
        project: 'kanbann',
        title: 'Local model card',
        status: 'IN_PROGRESS',
        agent_logs: [{ timestamp: '2026-11-01T09:00:00Z', agent_id: 'builder-main', message: 'A long local history line.' }],
      },
    ];
    await withApp(
      {
        env: {
          KANBAN_ASK_PROVIDER: 'ollama',
          KANBAN_ASK_PASSWORD: FAKE_PASSWORD,
          // Deliberately tiny: a local model must not be held to it at all.
          KANBAN_ASK_MAX_PROMPT_TOKENS: '200',
        },
        fetch: fetchImpl,
        store: { ...fakeStore(tasks), getTaskLogs: async () => ({ status: 200, spilled_count: 0, entries: [] }) },
      },
      async (baseUrl) => {
        await jsonRequest(baseUrl, '/api/ask', askRequest({ body: JSON.stringify({ question: 'what happened on local-card?' }) }));
      },
    );
    const systemPrompt = JSON.parse(fetchImpl.calls[0].opts.body).messages[0].content;
    assert.ok(!/trimmed to fit the prompt budget|prompt budget exhausted/.test(systemPrompt));
    assert.match(systemPrompt, /A long local history line\./);
  });

  it('supports Option 1 (Cloudflare tunnel auth header) with KANBAN_ASK_OLLAMA_AUTH_HEADER', async () => {
    const fetchImpl = makeOllamaFetch();
    await withApp(
      {
        env: {
          KANBAN_ASK_PROVIDER: 'ollama',
          KANBAN_ASK_OLLAMA_HOST: 'https://ollama.riazrahaman.com',
          KANBAN_ASK_OLLAMA_AUTH_HEADER: 'my-tunnel-secret-token',
          KANBAN_ASK_PASSWORD: FAKE_PASSWORD,
        },
        fetch: fetchImpl,
        store: fakeStore(),
      },
      async (baseUrl) => {
        const res = await jsonRequest(baseUrl, '/api/ask', askRequest());
        assert.equal(res.res.status, 200);
        assert.equal(fetchImpl.calls[0].url, 'https://ollama.riazrahaman.com/v1/chat/completions');
        assert.equal(fetchImpl.calls[0].opts.headers['Authorization'], 'Bearer my-tunnel-secret-token');
      },
    );
  });

  it('auto-detects provider=ollama when KANBAN_ASK_OLLAMA_HOST is set and OpenRouter key is unset', async () => {
    await withApp(
      {
        env: {
          KANBAN_ASK_OLLAMA_HOST: 'http://100.64.0.2:11434',
          KANBAN_ASK_PASSWORD: FAKE_PASSWORD,
        },
        fetch: makeOllamaFetch(),
        store: fakeStore(),
      },
      async (baseUrl) => {
        const cfg = await jsonRequest(baseUrl, '/api/ask/config', { headers: { 'x-ask-pass': FAKE_PASSWORD } });
        assert.equal(cfg.body.enabled, true);
        assert.equal(cfg.body.provider, 'ollama');
      },
    );
  });

  it('handles Ollama upstream 404 (model not found) with clean hint and no secret leak', async () => {
    const logger = fakeLogger();
    const fetchImpl = makeOllamaFetch(() => fakeResponse(404, { error: 'model not found' }));
    await withApp(
      {
        env: {
          KANBAN_ASK_PROVIDER: 'ollama',
          KANBAN_ASK_PASSWORD: FAKE_PASSWORD,
        },
        fetch: fetchImpl,
        store: fakeStore(),
        logger,
      },
      async (baseUrl) => {
        const res = await jsonRequest(baseUrl, '/api/ask', askRequest());
        assert.equal(res.res.status, 502);
        assert.equal(res.body.error, 'gateway_error');
        assert.ok(logger.lines.some((l) => l.includes('Ollama answered 404') && l.includes('ollama pull')));
      },
    );
  });

  it('handles Ollama connection refused with clean network failure log', async () => {
    const logger = fakeLogger();
    const fetchImpl = makeOllamaFetch(() => {
      const err = new TypeError('fetch failed');
      err.cause = { code: 'ECONNREFUSED', address: '127.0.0.1', port: 11434 };
      return err;
    });
    await withApp(
      {
        env: {
          KANBAN_ASK_PROVIDER: 'ollama',
          KANBAN_ASK_PASSWORD: FAKE_PASSWORD,
        },
        fetch: fetchImpl,
        store: fakeStore(),
        logger,
      },
      async (baseUrl) => {
        const res = await jsonRequest(baseUrl, '/api/ask', askRequest());
        assert.equal(res.res.status, 502);
        assert.equal(res.body.error, 'gateway_error');
        assert.ok(logger.lines.some((l) => l.includes('could not reach Ollama') && l.includes('ECONNREFUSED')));
      },
    );
  });

  it('omits max_tokens for Ollama by default so thinking models are not truncated', async () => {
    const fetchImpl = makeOllamaFetch();
    await withApp(
      {
        env: {
          KANBAN_ASK_PROVIDER: 'ollama',
          KANBAN_ASK_PASSWORD: FAKE_PASSWORD,
        },
        fetch: fetchImpl,
        store: fakeStore(),
      },
      async (baseUrl) => {
        const res = await jsonRequest(baseUrl, '/api/ask', askRequest());
        assert.equal(res.res.status, 200);
        assert.equal(fetchImpl.calls.length, 1);
        const reqBody = JSON.parse(fetchImpl.calls[0].opts.body);
        assert.equal(reqBody.max_tokens, undefined, 'Ollama requests should omit max_tokens by default');
      },
    );
  });

  it('honours explicit KANBAN_ASK_MAX_OUTPUT_TOKENS for Ollama if provided', async () => {
    const fetchImpl = makeOllamaFetch();
    await withApp(
      {
        env: {
          KANBAN_ASK_PROVIDER: 'ollama',
          KANBAN_ASK_PASSWORD: FAKE_PASSWORD,
          KANBAN_ASK_MAX_OUTPUT_TOKENS: '2500',
        },
        fetch: fetchImpl,
        store: fakeStore(),
      },
      async (baseUrl) => {
        const res = await jsonRequest(baseUrl, '/api/ask', askRequest());
        assert.equal(res.res.status, 200);
        assert.equal(fetchImpl.calls.length, 1);
        const reqBody = JSON.parse(fetchImpl.calls[0].opts.body);
        assert.equal(reqBody.max_tokens, 2500, 'Ollama should honour explicit max_tokens');
      },
    );
  });

  it('sets keep_alive: -1 for Ollama so model stays loaded in memory', async () => {
    const fetchImpl = makeOllamaFetch();
    await withApp(
      {
        env: {
          KANBAN_ASK_PROVIDER: 'ollama',
          KANBAN_ASK_PASSWORD: FAKE_PASSWORD,
        },
        fetch: fetchImpl,
        store: fakeStore(),
      },
      async (baseUrl) => {
        const res = await jsonRequest(baseUrl, '/api/ask', askRequest());
        assert.equal(res.res.status, 200);
        assert.equal(fetchImpl.calls.length, 1);
        const reqBody = JSON.parse(fetchImpl.calls[0].opts.body);
        assert.equal(reqBody.keep_alive, -1);
      },
    );
  });

  it('retries transient transport drops (ECONNRESET) on Ollama and succeeds on second attempt', async () => {
    const logger = fakeLogger();
    let calls = 0;
    const fetchImpl = makeOllamaFetch(() => {
      calls++;
      if (calls === 1) {
        const err = new TypeError('fetch failed');
        err.cause = { code: 'ECONNRESET', message: 'Client network socket disconnected before secure TLS connection was established' };
        return err;
      }
      return fakeResponse(200, okAnswerBody('Recovered answer'));
    });
    await withApp(
      {
        env: {
          KANBAN_ASK_PROVIDER: 'ollama',
          KANBAN_ASK_PASSWORD: FAKE_PASSWORD,
        },
        fetch: fetchImpl,
        store: fakeStore(),
        logger,
        retryDelayMs: 1,
      },
      async (baseUrl) => {
        const res = await jsonRequest(baseUrl, '/api/ask', askRequest());
        assert.equal(res.res.status, 200);
        assert.equal(res.body.answer, 'Recovered answer');
        assert.equal(calls, 2);
      },
    );
  });

  it('correctly classifies local Ollama vs cloud mode with isLocalOllama', () => {
    assert.equal(isLocalOllama({ KANBAN_ASK_PROVIDER: 'ollama' }), true);
    assert.equal(isLocalOllama({ KANBAN_ASK_PROVIDER: 'ollama', KANBAN_ASK_OLLAMA_HOST: 'https://local-machine.ts.net' }), true);
    assert.equal(isLocalOllama({ KANBAN_ASK_PROVIDER: 'ollama', KANBAN_ASK_OLLAMA_HOST: 'http://127.0.0.1:11434' }), true);
    // Cloud host
    assert.equal(isLocalOllama({ KANBAN_ASK_PROVIDER: 'ollama', KANBAN_ASK_OLLAMA_HOST: 'https://ollama.com' }), false);
    assert.equal(isLocalOllama({ KANBAN_ASK_PROVIDER: 'ollama', KANBAN_ASK_OLLAMA_HOST: 'https://api.ollama.ai' }), false);
    // Cloud model
    assert.equal(isLocalOllama({ KANBAN_ASK_PROVIDER: 'ollama', KANBAN_ASK_MODEL: 'qwen3.6:cloud' }), false);
    // OpenRouter provider
    assert.equal(isLocalOllama({ KANBAN_ASK_PROVIDER: 'openrouter' }), false);
  });

  it('local Ollama has no rate limits by default (more than 3 requests in an hour succeed)', async () => {
    const fetchImpl = makeOllamaFetch();
    await withApp(
      {
        env: {
          KANBAN_ASK_PROVIDER: 'ollama',
          KANBAN_ASK_PASSWORD: FAKE_PASSWORD,
        },
        fetch: fetchImpl,
        store: fakeStore(),
      },
      async (baseUrl) => {
        // 5 consecutive requests from the same IP (default limit would be 3)
        for (let i = 0; i < 5; i++) {
          const res = await jsonRequest(baseUrl, '/api/ask', askRequest());
          assert.equal(res.res.status, 200, `request ${i + 1} should succeed without rate limiting`);
        }
        assert.equal(fetchImpl.calls.length, 5);
      },
    );
  });

  it('honours explicit rate limit overrides even for local Ollama if configured', async () => {
    const fetchImpl = makeOllamaFetch();
    await withApp(
      {
        env: {
          KANBAN_ASK_PROVIDER: 'ollama',
          KANBAN_ASK_PASSWORD: FAKE_PASSWORD,
          KANBAN_ASK_PER_IP_PER_HOUR: '2',
        },
        fetch: fetchImpl,
        store: fakeStore(),
      },
      async (baseUrl) => {
        const first = await jsonRequest(baseUrl, '/api/ask', askRequest());
        assert.equal(first.res.status, 200);
        const second = await jsonRequest(baseUrl, '/api/ask', askRequest());
        assert.equal(second.res.status, 200);
        const third = await jsonRequest(baseUrl, '/api/ask', askRequest());
        assert.equal(third.res.status, 429);
        assert.equal(third.body.error, 'ip_limit_reached');
      },
    );
  });

  it('enforces default rate limits when Ollama is in cloud mode', async () => {
    const fetchImpl = makeOllamaFetch();
    await withApp(
      {
        env: {
          KANBAN_ASK_PROVIDER: 'ollama',
          KANBAN_ASK_PASSWORD: FAKE_PASSWORD,
          KANBAN_ASK_MODEL: 'qwen:cloud',
        },
        fetch: fetchImpl,
        store: fakeStore(),
      },
      async (baseUrl) => {
        for (let i = 0; i < 3; i++) {
          const res = await jsonRequest(baseUrl, '/api/ask', askRequest());
          assert.equal(res.res.status, 200);
        }
        const fourth = await jsonRequest(baseUrl, '/api/ask', askRequest());
        assert.equal(fourth.res.status, 429);
        assert.equal(fourth.body.error, 'ip_limit_reached');
      },
    );
  });
});



/**
 * v3.9.2 — snapshot scope.
 *
 * The Ask password is an OWNER credential: the default snapshot is the whole
 * board, because the person using the board is entitled to see it. The allow-
 * list exists only for a deployment that shares the password and wants the
 * assistant to see a subset. Both directions are asserted here, including the
 * fail-closed one: a list that matches nothing must yield an empty board rather
 * than silently widening back to every project.
 */
describe('ask: snapshot scope (v3.9.2)', () => {
  const tasks = [
    { id: 'a1', project: 'alpha', status: 'DONE', title: 'Alpha one' },
    { id: 'b1', project: 'beta', status: 'BACKLOG', title: 'Beta one' },
  ];
  const store = {
    getTasks: () => tasks,
    isStoreLoaded: () => true,
    isReaperEnabled: () => true,
    isReaperRunning: () => true,
  };

  it('defaults to every project — the owner-credential behaviour', () => {
    const snap = gatherSnapshot(store);
    assert.equal(snap.scope, 'all');
    assert.deepEqual(Object.keys(snap.by_project).sort(), ['alpha', 'beta']);
    assert.equal(snap.tasks_total, 2);
  });

  it('limits the snapshot to the allow-list', () => {
    const snap = gatherSnapshot(store, { projects: ['alpha'] });
    assert.deepEqual(Object.keys(snap.by_project), ['alpha']);
    assert.equal(snap.tasks_total, 1);
    assert.deepEqual(snap.scope, ['alpha']);
  });

  it('an allow-list matching nothing yields an empty board, never all', () => {
    const snap = gatherSnapshot(store, { projects: ['does-not-exist'] });
    assert.deepEqual(snap.by_project, {});
    assert.equal(snap.tasks_total, 0);
  });

  it('formatSnapshot delimiters the data and names a narrow scope', () => {
    const text = formatSnapshot(gatherSnapshot(store, { projects: ['alpha'] }));
    assert.match(text, /^<board_snapshot>/);
    assert.match(text, /<\/board_snapshot>$/);
    assert.match(text, /scope: this deployment limits the snapshot to: alpha/);
  });

  it('snapshotProjects parses the env var, trimming and de-duplicating', () => {
    assert.equal(snapshotProjects({}), null);
    assert.equal(snapshotProjects({ KANBAN_ASK_SNAPSHOT_PROJECTS: '' }), null);
    assert.equal(snapshotProjects({ KANBAN_ASK_SNAPSHOT_PROJECTS: '   ' }), null);
    assert.deepEqual(
      snapshotProjects({ KANBAN_ASK_SNAPSHOT_PROJECTS: ' a , b ,, a ' }),
      ['a', 'b'],
    );
  });
});

describe('ask: recent code changes (v3.10.4)', () => {
  const COMMITS = [
    { sha: 'abc1234def', commit: { author: { date: '2026-10-26T10:00:00Z' }, message: 'feat(ask): commits in the prompt\\n\\nbody' } },
    { sha: 'bca4321abc', commit: { author: { date: '2026-10-25T09:00:00Z' }, message: 'fix(engine): lease guard' } },
  ];

  it('the prompt carries the fetched commit history section', async () => {
    let seen = null;
    const fetchImpl = async (url, opts = {}) => {
      if (String(url).includes('/commits')) {
        return { ok: true, status: 200, json: async () => COMMITS };
      }
      seen = seen || { url, body: opts.body };
      return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: 'ok' } }] }) };
    };
    resetRecentCommits();
    await withApp({ env: baseEnv(), fetch: fetchImpl, store: fakeStore(), commitsFetch: fetchImpl }, async (baseUrl) => {
      const { res } = await jsonRequest(baseUrl, '/api/ask', askRequest());
      assert.equal(res.status, 200);
      const req = JSON.parse(seen.body);
      const sys = (req.messages || []).find((m) => m.role === 'system');
      assert.ok(sys, 'a system prompt was sent');
      assert.match(sys.content, /RECENT CODE CHANGES/, 'the fetched commit section must be included');
      assert.match(sys.content, /abc1234/, 'the commit sha must reach the prompt');
    });
    resetRecentCommits();
  });

  it('a failed commit fetch omits the section and never breaks the route', async () => {
    const fetchImpl = async () => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content: 'ok' } }] }) });
    resetRecentCommits();
    await withApp({
      env: baseEnv(), fetch: fetchImpl, store: fakeStore(),
      commitsFetch: async () => { throw new Error('unreachable'); },
    }, async (baseUrl) => {
      const { res, body } = await jsonRequest(baseUrl, '/api/ask', askRequest());
      assert.equal(res.status, 200, 'a commits-fetch failure must never break the ask route');
      assert.equal(body.answer, 'ok');
    });
    resetRecentCommits();
  });
});
