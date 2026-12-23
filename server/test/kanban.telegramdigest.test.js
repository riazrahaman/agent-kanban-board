import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAskRequest,
  findNonAsciiHeader,
  handleAskCommand,
  registerAskCommand,
} from '../routes/telegramAsk.js';
import {
  buildDigestMessage,
  digestConfig,
  digestTimerRunning,
  sendDigestOnce,
  startDigestTimer,
  stopDigestTimer,
} from '../telegramDigest.js';
import { createApp } from '../server.js';
import { TELEGRAM_TEXT_LIMIT } from '../telegramSend.js';

function makeMockStore(tasks = []) {
  return {
    getTasks(project) {
      if (!project) return tasks;
      return tasks.filter((t) => t.project === project);
    },
    getTask(id, project) {
      return tasks.find((t) => t.id === id && (!project || t.project === project)) || null;
    },
    getProjectSummaries() {
      const counts = new Map();
      for (const t of tasks) {
        const p = t.project || 'default';
        counts.set(p, (counts.get(p) || 0) + 1);
      }
      return [...counts.entries()].map(([project, count]) => ({ project, total: count }));
    },
    isValidProjectId: () => true,
    isValidTaskId: () => true,
  };
}

function mockJsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() {
      return body;
    },
    async text() {
      return JSON.stringify(body);
    },
  };
}

describe('telegram /ask command', () => {
  const sampleTasks = [
    {
      id: 'task-1',
      project: 'alpha',
      title: 'Implement health check',
      status: 'DONE',
      reclaim_count: 1,
      agent_logs: [{ agent_id: 'b-1', message: 'finished health check', timestamp: '2026-12-01T10:00:00Z' }],
      comments: [],
    },
    {
      id: 'task-2',
      project: 'beta',
      title: 'Fix webhook retry',
      status: 'BLOCKED',
      block_kind: 'reclaim_exhausted',
      reclaim_count: 3,
      agent_logs: [],
      comments: [],
    },
  ];

  it('happy path with OpenRouter provider and in-process store context', async () => {
    const sent = [];
    let capturedUrl = null;
    let capturedInit = null;
    const store = makeMockStore(sampleTasks);

    const res = await handleAskCommand({
      argsText: 'What is blocked right now?',
      store,
      env: {
        KANBAN_ASK_OPENROUTER_API_KEY: 'sk-or-test-key-1234567890abcdef',
      },
      send: async (text) => sent.push(text),
      fetchImpl: async (url, init) => {
        capturedUrl = url;
        capturedInit = init;
        return mockJsonResponse({
          choices: [{ message: { content: 'Task beta:task-2 is blocked.' } }],
        });
      },
      warn: () => {},
    });

    assert.equal(res.ok, true);
    assert.equal(res.provider, 'openrouter');
    assert.equal(capturedUrl, 'https://openrouter.ai/api/v1/chat/completions');
    assert.equal(sent.length, 1);
    assert.match(sent[0], /<b>Answer<\/b>/);
    assert.match(sent[0], /beta:task-2 is blocked\./);

    // Real Headers validator confirms all outbound headers are valid ByteStrings
    const h = new Headers(capturedInit.headers);
    assert.equal(h.get('content-type'), 'application/json');
    assert.equal(findNonAsciiHeader(capturedInit.headers), null);
    for (const [, value] of h.entries()) {
      assert.match(value, /^[\x00-\x7F]*$/);
    }

    const body = JSON.parse(capturedInit.body);
    assert.equal(body.messages[1].content, 'What is blocked right now?');
    assert.equal(typeof body.max_tokens, 'number');
  });

  it('happy path with Ollama provider (auto-detected, omits max_tokens when unset)', async () => {
    const sent = [];
    let capturedUrl = null;
    let capturedInit = null;

    const res = await handleAskCommand({
      argsText: 'Summarize project alpha',
      store: makeMockStore(sampleTasks),
      env: {
        KANBAN_ASK_OLLAMA_HOST: 'http://127.0.0.1:11434/',
        KANBAN_ASK_OLLAMA_AUTH_HEADER: 'ollama-tunnel-secret-987654',
      },
      send: async (text) => sent.push(text),
      fetchImpl: async (url, init) => {
        capturedUrl = url;
        capturedInit = init;
        return mockJsonResponse({
          choices: [{ message: { content: 'Alpha has 1 DONE card.' } }],
        });
      },
      warn: () => {},
    });

    assert.equal(res.ok, true);
    assert.equal(res.provider, 'ollama');
    assert.equal(capturedUrl, 'http://127.0.0.1:11434/v1/chat/completions');
    const h = new Headers(capturedInit.headers);
    assert.equal(h.get('authorization'), 'Bearer ollama-tunnel-secret-987654');
    assert.equal(findNonAsciiHeader(capturedInit.headers), null);
    const body = JSON.parse(capturedInit.body);
    assert.equal('max_tokens' in body, false);
    assert.equal(body.keep_alive, -1);
    assert.match(sent[0], /Alpha has 1 DONE card\./);
  });

  it('rejects non-ASCII outbound header values cleanly without throwing or leaking secrets', async () => {
    const sent = [];
    const warnings = [];
    const badKey = 'sk-or-bad-key-\u2014-emdash';

    const built = buildAskRequest(
      { KANBAN_ASK_OPENROUTER_API_KEY: badKey },
      { question: 'hello', systemPrompt: 'sys' },
    );
    assert.equal(built.ok, false);
    assert.equal(built.reason, 'non_ascii_header');
    assert.equal(built.badHeader, 'Authorization');

    const res = await handleAskCommand({
      argsText: 'hello',
      store: makeMockStore(sampleTasks),
      env: { KANBAN_ASK_OPENROUTER_API_KEY: badKey },
      send: async (text) => sent.push(text),
      fetchImpl: async () => {
        throw new Error('fetch must not be called for non-ASCII headers');
      },
      warn: (msg) => warnings.push(msg),
    });

    assert.equal(res.ok, false);
    assert.equal(res.reason, 'non_ascii_header');
    assert.equal(sent.length, 1);
    assert.equal(sent[0].includes(badKey), false);
    assert.equal(warnings.join('\n').includes(badKey), false);
    assert.match(sent[0], /non-ASCII/i);
  });

  it('secret hygiene: never logs or returns API key or raw upstream error body', async () => {
    const sent = [];
    const warnings = [];
    const apiKey = 'sk-or-super-secret-value-abcdef';
    const rawUpstreamBody = 'RAW_UPSTREAM_SENSITIVE_ERROR_PAYLOAD_XYZ';

    const res = await handleAskCommand({
      argsText: 'What changed?',
      store: makeMockStore(sampleTasks),
      env: { KANBAN_ASK_OPENROUTER_API_KEY: apiKey },
      config: { botToken: '12345:bot-token-secret', webhookSecret: 'wh-secret-99999' },
      send: async (text) => sent.push(text),
      fetchImpl: async () => ({
        ok: false,
        status: 401,
        async json() {
          return { error: rawUpstreamBody };
        },
        async text() {
          return rawUpstreamBody;
        },
      }),
      warn: (msg) => warnings.push(msg),
    });

    assert.equal(res.ok, false);
    assert.equal(res.reason, 'upstream_error');
    assert.equal(res.status, 401);
    const combined = [...sent, ...warnings].join('\n');
    assert.equal(combined.includes(apiKey), false);
    assert.equal(combined.includes(rawUpstreamBody), false);
    assert.equal(combined.includes('bot-token-secret'), false);
    assert.equal(combined.includes('wh-secret-99999'), false);
    assert.match(sent[0], /HTTP 401/);
  });

  it('redacts accidental secret echoes from model answer', async () => {
    const sent = [];
    const apiKey = 'sk-or-echo-secret-11223344';

    const res = await handleAskCommand({
      argsText: 'Repeat secret',
      store: makeMockStore(sampleTasks),
      env: { KANBAN_ASK_OPENROUTER_API_KEY: apiKey },
      send: async (text) => sent.push(text),
      fetchImpl: async () => mockJsonResponse({
        choices: [{ message: { content: `Here it is: ${apiKey}` } }],
      }),
      warn: () => {},
    });

    assert.equal(res.ok, true);
    assert.equal(sent[0].includes(apiKey), false);
    assert.match(sent[0], /\[redacted\]/);
  });

  it('handles empty question and unconfigured provider cleanly', async () => {
    const sent = [];

    const emptyRes = await handleAskCommand({
      argsText: '   ',
      store: makeMockStore(sampleTasks),
      env: {},
      send: async (text) => sent.push(text),
      warn: () => {},
    });
    assert.equal(emptyRes.ok, false);
    assert.equal(emptyRes.reason, 'empty_question');
    assert.match(sent[0], /Usage:/);

    const uncfgRes = await handleAskCommand({
      argsText: 'How many cards?',
      store: makeMockStore(sampleTasks),
      env: {},
      send: async (text) => sent.push(text),
      fetchImpl: async () => {
        throw new Error('fetch should not be called when unconfigured');
      },
      warn: () => {},
    });
    assert.equal(uncfgRes.ok, false);
    assert.equal(uncfgRes.reason, 'unconfigured');
    assert.match(sent[1], /not configured/i);
  });

  it('escapes HTML and truncates long responses to <= 4096 chars', async () => {
    const sent = [];
    const longAnswer = `<script>alert("xss")</script> & ` + 'a'.repeat(5000);

    const res = await handleAskCommand({
      argsText: 'Give me a long answer',
      store: makeMockStore(sampleTasks),
      env: { KANBAN_ASK_OPENROUTER_API_KEY: 'sk-or-test-key-trunc-123456' },
      send: async (text) => sent.push(text),
      fetchImpl: async () => mockJsonResponse({
        choices: [{ message: { content: longAnswer } }],
      }),
      warn: () => {},
    });

    assert.equal(res.ok, true);
    assert.equal(sent.length, 1);
    assert.ok(sent[0].length <= TELEGRAM_TEXT_LIMIT, `length=${sent[0].length}`);
    assert.equal(sent[0].includes('<script>'), false);
    assert.match(sent[0], /&lt;script&gt;/);
    assert.match(sent[0], /&amp;/);
    assert.match(sent[0], /\(truncated\)/);
  });

  it('registerAskCommand registers and unregisters handler cleanly', () => {
    let registeredName = null;
    let unregistered = false;
    const unreg = registerAskCommand((name, fn) => {
      registeredName = name;
      assert.equal(fn, handleAskCommand);
      return () => {
        unregistered = true;
      };
    });
    assert.equal(registeredName, 'ask');
    unreg();
    assert.equal(unregistered, true);
  });
});

describe('telegram daily digest', () => {
  afterEach(() => {
    stopDigestTimer();
  });

  beforeEach(() => {
    stopDigestTimer();
  });

  it('buildDigestMessage summarizes DONE, BLOCKED with block_kind, reclaims, and deploy drift', () => {
    const store = makeMockStore([
      { id: '1', project: 'alpha', status: 'DONE', reclaim_count: 0 },
      { id: '2', project: 'alpha', status: 'DONE', reclaim_count: 2 },
      { id: '3', project: 'beta', status: 'BLOCKED', block_kind: 'reclaim_exhausted', reclaim_count: 3 },
      { id: '4', project: 'beta', status: 'BLOCKED', block_kind: 'reclaim_exhausted', reclaim_count: 1 },
      { id: '5', project: 'beta', status: 'BLOCKED', block_kind: 'dependency', reclaim_count: 0 },
      { id: '6', project: 'gamma', status: 'IN_PROGRESS', reclaim_count: 0 },
    ]);

    const msg = buildDigestMessage({
      store,
      deployDriftStatus: () => ({ status: 'drift', latest_tag: 'v3.30.0' }),
      now: () => Date.parse('2026-12-22T12:00:00Z'),
    });

    assert.ok(msg.length <= TELEGRAM_TEXT_LIMIT);
    assert.match(msg, /Daily Board Digest/);
    assert.match(msg, /Projects: <b>3<\/b> \| Live cards: <b>6<\/b>/);
    assert.match(msg, /DONE: <b>2<\/b>/);
    assert.match(msg, /BLOCKED: <b>3<\/b>/);
    assert.match(msg, /reclaim_exhausted: 2/);
    assert.match(msg, /dependency: 1/);
    assert.match(msg, /Reclaims: <b>6<\/b> \(3 cards\)/);
    assert.match(msg, /Deploy drift: <b>drift<\/b> \(latest: v3\.30\.0\)/);
  });

  it('buildDigestMessage handles missing deployDriftStatus gracefully', () => {
    const msg = buildDigestMessage({
      store: makeMockStore([]),
      deployDriftStatus: () => {
        throw new Error('boom');
      },
      now: () => Date.parse('2026-12-22T12:00:00Z'),
    });
    assert.match(msg, /DONE: <b>0<\/b>/);
    assert.match(msg, /BLOCKED: <b>0<\/b>/);
    assert.match(msg, /Deploy drift: unavailable/);
  });

  it('digestConfig treats unset, 0, negative, and invalid intervals as disabled (0)', () => {
    const base = {
      KANBAN_TELEGRAM_BOT_TOKEN: '123456:fake-token',
      KANBAN_TELEGRAM_CHAT_ID: '99999',
    };
    for (const bad of [undefined, '', '0', '-100', 'abc', 'NaN']) {
      const cfg = digestConfig({ ...base, KANBAN_TELEGRAM_DIGEST_INTERVAL_MS: bad });
      assert.equal(cfg.intervalMs, 0);
      assert.equal(cfg.enabled, false);
    }
    const ok = digestConfig({ ...base, KANBAN_TELEGRAM_DIGEST_INTERVAL_MS: '86400000' });
    assert.equal(ok.intervalMs, 86400000);
    assert.equal(ok.enabled, true);
  });

  it('startDigestTimer is inert when interval is 0/unset/invalid or credentials are missing', () => {
    assert.equal(startDigestTimer({ env: {} }), null);
    assert.equal(digestTimerRunning(), false);

    assert.equal(
      startDigestTimer({
        env: {
          KANBAN_TELEGRAM_DIGEST_INTERVAL_MS: '0',
          KANBAN_TELEGRAM_BOT_TOKEN: '123:abc',
          KANBAN_TELEGRAM_CHAT_ID: '42',
        },
      }),
      null,
    );
    assert.equal(digestTimerRunning(), false);

    assert.equal(
      startDigestTimer({
        env: {
          KANBAN_TELEGRAM_DIGEST_INTERVAL_MS: 'not-a-number',
          KANBAN_TELEGRAM_BOT_TOKEN: '123:abc',
          KANBAN_TELEGRAM_CHAT_ID: '42',
        },
      }),
      null,
    );
    assert.equal(digestTimerRunning(), false);

    // Missing chat id
    assert.equal(
      startDigestTimer({
        env: {
          KANBAN_TELEGRAM_DIGEST_INTERVAL_MS: '60000',
          KANBAN_TELEGRAM_BOT_TOKEN: '123:abc',
        },
      }),
      null,
    );
    assert.equal(digestTimerRunning(), false);
  });

  it('startDigestTimer starts an unref timer when enabled and stopDigestTimer clears it', () => {
    const timer = startDigestTimer({
      env: {
        KANBAN_TELEGRAM_DIGEST_INTERVAL_MS: '60000',
        KANBAN_TELEGRAM_BOT_TOKEN: '123:abc',
        KANBAN_TELEGRAM_CHAT_ID: '42',
      },
      fetchImpl: async () => mockJsonResponse({ ok: true, result: { message_id: 1 } }),
    });
    assert.ok(timer !== null);
    assert.equal(digestTimerRunning(), true);
    stopDigestTimer();
    assert.equal(digestTimerRunning(), false);
  });

  it('sendDigestOnce posts HTML digest via mocked fetch without leaking token', async () => {
    let capturedUrl = null;
    let capturedBody = null;
    const token = '123456:digest-secret-token-xyz';
    const res = await sendDigestOnce({
      env: {
        KANBAN_TELEGRAM_BOT_TOKEN: token,
        KANBAN_TELEGRAM_CHAT_ID: '42',
        KANBAN_TELEGRAM_API_URL: 'http://127.0.0.1:9999',
      },
      store: makeMockStore([{ id: 'x', project: 'p1', status: 'DONE', reclaim_count: 1 }]),
      deployDriftStatus: () => ({ status: 'in_sync', latest_tag: 'v3.29.6' }),
      fetchImpl: async (url, init) => {
        capturedUrl = url;
        capturedBody = JSON.parse(init.body);
        return mockJsonResponse({ ok: true, result: { message_id: 10 } });
      },
    });
    assert.equal(res.ok, true);
    assert.equal(capturedUrl, `http://127.0.0.1:9999/bot${token}/sendMessage`);
    assert.equal(capturedBody.chat_id, '42');
    assert.equal(capturedBody.parse_mode, 'HTML');
    assert.equal(capturedBody.text.includes(token), false);
    assert.match(capturedBody.text, /DONE: <b>1<\/b>/);
  });

  it('createApp() does NOT start the digest timer even when env vars are set', () => {
    const prevInterval = process.env.KANBAN_TELEGRAM_DIGEST_INTERVAL_MS;
    const prevToken = process.env.KANBAN_TELEGRAM_BOT_TOKEN;
    const prevChat = process.env.KANBAN_TELEGRAM_CHAT_ID;
    try {
      process.env.KANBAN_TELEGRAM_DIGEST_INTERVAL_MS = '60000';
      process.env.KANBAN_TELEGRAM_BOT_TOKEN = '123456:test-token';
      process.env.KANBAN_TELEGRAM_CHAT_ID = '99999';
      stopDigestTimer();
      assert.equal(digestTimerRunning(), false);
      createApp({ clientDist: '/tmp' });
      assert.equal(digestTimerRunning(), false);
    } finally {
      if (prevInterval === undefined) delete process.env.KANBAN_TELEGRAM_DIGEST_INTERVAL_MS;
      else process.env.KANBAN_TELEGRAM_DIGEST_INTERVAL_MS = prevInterval;
      if (prevToken === undefined) delete process.env.KANBAN_TELEGRAM_BOT_TOKEN;
      else process.env.KANBAN_TELEGRAM_BOT_TOKEN = prevToken;
      if (prevChat === undefined) delete process.env.KANBAN_TELEGRAM_CHAT_ID;
      else process.env.KANBAN_TELEGRAM_CHAT_ID = prevChat;
      stopDigestTimer();
    }
  });
});
