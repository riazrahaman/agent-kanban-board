import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import {
  ALERT_MESSAGE_MAP_MAX,
  TELEGRAM_CALLBACK_DATA_LIMIT,
  buildAlertReplyMarkup,
  buildCallbackData,
  clearAlertMessageMap,
  formatCircuitBreakerMessage,
  lookupAlertMessage,
  recordAlertMessage,
  resolveCallbackRef,
  shouldNotify,
  startNotifier,
  stopNotifier,
} from '../notifier.js';
import {
  ACTION_COMMAND_NAMES,
  makeTelegramCaller,
  parseCallbackPayload,
  parseCardRefFromText,
  registerActionCommands,
} from '../routes/telegramActions.js';
import {
  createTelegramWebhookRouter,
  resetCommandHandlers,
} from '../routes/telegramWebhook.js';
import { resetTelegramPause, TELEGRAM_TEXT_LIMIT } from '../telegramSend.js';
import { isValidProjectId, isValidTaskId } from '../task-identity.js';
import { emitTaskSignal } from '../store/listeners.js';

const BOT_TOKEN = '111222:TEST_ACTIONS_BOT_TOKEN_SECRET';
const CHAT_ID = '-100111222333';
const WEBHOOK_SECRET = 'whsec_actions_test_secret_123456';
const ALLOWED_UID = '424242';
const FIXED_NOW = Date.parse('2026-12-22T19:30:00.000Z');

function baseEnv(overrides = {}) {
  return {
    NODE_ENV: 'test',
    KANBAN_TELEGRAM_BOT_TOKEN: BOT_TOKEN,
    KANBAN_TELEGRAM_CHAT_ID: CHAT_ID,
    KANBAN_TELEGRAM_WEBHOOK_SECRET: WEBHOOK_SECRET,
    KANBAN_TELEGRAM_ALLOWED_USER_IDS: ALLOWED_UID,
    KANBAN_NOTIFY_MIN_INTERVAL_MS: '0',
    ...overrides,
  };
}

function makeFakeStore(initialTasks = []) {
  const tasks = new Map();
  for (const t of initialTasks) {
    tasks.set(`${t.project}:${t.id}`, structuredClone(t));
  }
  const calls = {
    unblockTask: [],
    patchTask: [],
    addComment: [],
    appendLog: [],
  };
  const projects = () => [...new Set([...tasks.values()].map((t) => t.project))];

  return {
    calls,
    isValidProjectId,
    isValidTaskId,
    getProjectSummaries() {
      return projects().map((p) => ({ project: p }));
    },
    getTask(id, project) {
      return tasks.get(`${project}:${id}`) || null;
    },
    getTasks(project) {
      const all = [...tasks.values()];
      return project ? all.filter((t) => t.project === project) : all;
    },
    async unblockTask(id, opts) {
      calls.unblockTask.push({ id, opts });
      const key = `${opts.project}:${id}`;
      const t = tasks.get(key);
      if (!t) return { error: 'Task not found', status: 404 };
      if (opts.expected_version !== undefined && t.version !== opts.expected_version) {
        return { error: 'Version mismatch', status: 409 };
      }
      if (t.status !== 'BLOCKED') {
        return { error: `Not BLOCKED (${t.status})`, status: 409, reason: 'not_blocked' };
      }
      t.status = 'READY';
      t.assigned_agent = null;
      t.claim_id = null;
      t.claim_expires_at = null;
      t.consecutive_reclaims = 0;
      // Preserve block_kind, block_recurrences, block_escalated
      t.version += 1;
      t.agent_logs = [
        ...(t.agent_logs || []),
        {
          timestamp: new Date(FIXED_NOW).toISOString(),
          agent_id: opts.caller?.agent_id || 'operator',
          message: `Unblocked to READY: ${opts.reason || ''}`,
        },
      ];
      return { task: structuredClone(t), status: 200 };
    },
    async patchTask(id, patch, opts) {
      calls.patchTask.push({ id, patch, opts });
      const key = `${opts.project}:${id}`;
      const t = tasks.get(key);
      if (!t) return { error: 'Task not found', status: 404 };
      if (patch.expected_version !== undefined && t.version !== patch.expected_version) {
        return { error: 'Version mismatch', status: 409 };
      }
      if ('status' in patch) t.status = patch.status;
      if ('assigned_agent' in patch) t.assigned_agent = patch.assigned_agent;
      if ('priority' in patch) t.priority = patch.priority;
      t.version += 1;
      return { task: structuredClone(t), status: 200 };
    },
    async addComment(id, agentId, message, project, opts) {
      calls.addComment.push({ id, agentId, message, project, opts });
      const key = `${project}:${id}`;
      const t = tasks.get(key);
      if (!t) return { error: 'Task not found', status: 404 };
      t.comments = [
        ...(t.comments || []),
        { timestamp: new Date(FIXED_NOW).toISOString(), agent_id: agentId, message },
      ];
      t.version += 1;
      return { task: structuredClone(t), status: 200 };
    },
    async appendLog(id, agentId, message, project, opts) {
      calls.appendLog.push({ id, agentId, message, project, opts });
      const key = `${project}:${id}`;
      const t = tasks.get(key);
      if (!t) return { error: 'Task not found', status: 404 };
      t.agent_logs = [
        ...(t.agent_logs || []),
        { timestamp: new Date(FIXED_NOW).toISOString(), agent_id: agentId, message },
      ];
      t.version += 1;
      return { task: structuredClone(t), status: 200 };
    },
  };
}

async function startStubTelegram() {
  const calls = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      let body = null;
      try { body = JSON.parse(raw); } catch { body = raw; }
      const method = req.url.split('/').pop();
      calls.push({ method, path: req.url, body });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (method === 'sendMessage') {
        return res.end(JSON.stringify({ ok: true, result: { message_id: 100 + calls.length } }));
      }
      return res.end(JSON.stringify({ ok: true, result: true }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}`,
    calls,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

async function postWebhook(app, update) {
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/telegram/webhook`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Telegram-Bot-Api-Secret-Token': WEBHOOK_SECRET,
      },
      body: JSON.stringify(update),
    });
    return { status: res.status, json: await res.json() };
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

function makeMessageUpdate(text, extra = {}) {
  return {
    update_id: 1,
    message: {
      message_id: 50,
      chat: { id: Number(CHAT_ID) },
      from: { id: Number(ALLOWED_UID) },
      text,
      ...extra,
    },
  };
}

function makeCallbackUpdate(data, messageId = 777, messageText = 'Circuit breaker alert') {
  return {
    update_id: 2,
    callback_query: {
      id: 'cbq-1',
      from: { id: Number(ALLOWED_UID) },
      data,
      message: {
        message_id: messageId,
        chat: { id: Number(CHAT_ID) },
        text: messageText,
      },
    },
  };
}

function makeApp({ stub, store, audit, runBackupNow }) {
  const app = express();
  app.use(express.json());
  app.use(
    '/api/telegram/webhook',
    createTelegramWebhookRouter({
      env: baseEnv({ KANBAN_TELEGRAM_API_URL: stub.url }),
      store,
      emitAudit: (entry) => audit.push(entry),
      now: () => FIXED_NOW,
      runBackupNow,
    }),
  );
  return app;
}

describe('notifier.js inline keyboard & alert tracking', () => {
  beforeEach(() => {
    clearAlertMessageMap();
    stopNotifier();
  });
  afterEach(() => {
    clearAlertMessageMap();
    stopNotifier();
  });

  test('shouldNotify accepts circuit_breaker_tripped by default', () => {
    const cfg = {
      enabled: true,
      events: new Set(['circuit_breaker_tripped']),
      projects: null,
    };
    assert.equal(
      shouldNotify({ kind: 'circuit_breaker_tripped', project: 'kanbann', task: { id: 'c1' } }, cfg),
      true,
    );
  });

  test('buildAlertReplyMarkup attaches Unblock and Last 5 Logs buttons <= 64 bytes', () => {
    const markup = buildAlertReplyMarkup({ project: 'kanbann', id: 'my-card', version: 7 });
    assert.ok(markup);
    const buttons = markup.inline_keyboard.flat();
    assert.equal(buttons.length, 2);
    assert.equal(buttons[0].text, 'Unblock -> Ready');
    assert.equal(buttons[0].callback_data, 'unblock:kanbann:my-card:7');
    assert.equal(buttons[1].text, 'Last 5 Logs');
    assert.equal(buttons[1].callback_data, 'logs:kanbann:my-card');
    for (const btn of buttons) {
      assert.ok(Buffer.byteLength(btn.callback_data, 'utf8') <= TELEGRAM_CALLBACK_DATA_LIMIT);
    }
  });

  test('buildCallbackData falls back to short hash when project+id exceeds 64 bytes', () => {
    const longId = 'very-long-task-identifier-that-definitely-exceeds-telegram-64-byte-callback-limit';
    const data = buildCallbackData('unblock', 'my-very-long-project-name', longId, 12);
    assert.ok(Buffer.byteLength(data, 'utf8') <= TELEGRAM_CALLBACK_DATA_LIMIT);
    assert.match(data, /^unblock:#[0-9a-f]{16}$/);
    const resolved = resolveCallbackRef(data.split(':')[1]);
    assert.deepEqual(resolved, { project: 'my-very-long-project-name', id: longId, version: 12 });
  });

  test('formatCircuitBreakerMessage includes Ref line and stays <= 4096 chars', () => {
    const msg = formatCircuitBreakerMessage({
      kind: 'circuit_breaker_tripped',
      project: 'kanbann',
      reason: 'transient:lease_expired',
      ts: FIXED_NOW,
      task: {
        project: 'kanbann',
        id: 'breaker-card',
        title: 'Test <script>&"card"',
        status: 'BLOCKED',
        block_kind: 'transient',
        consecutive_reclaims: 3,
        block_recurrences: 2,
        block_escalated: true,
        assigned_agent: 'builder-1',
      },
    });
    assert.ok(msg.length <= TELEGRAM_TEXT_LIMIT);
    assert.match(msg, /<code>kanbann:breaker-card<\/code>/);
    assert.match(msg, /Escalated:/);
    assert.match(msg, /&lt;script&gt;/);
  });

  test('startNotifier sends circuit_breaker_tripped with reply_markup, disable_web_page_preview, and records message_id', async () => {
    const sent = [];
    const fakeFetch = async (url, init) => {
      sent.push({ url, body: JSON.parse(init.body) });
      return {
        ok: true,
        status: 200,
        async json() {
          return { ok: true, result: { message_id: 9901 } };
        },
      };
    };

    startNotifier({
      env: baseEnv(),
      fetchImpl: fakeFetch,
      sleep: async () => {},
      now: FIXED_NOW,
    });

    emitTaskSignal({
      kind: 'circuit_breaker_tripped',
      project: 'kanbann',
      actor: 'system',
      reason: 'needs_input:progress_stalled',
      ts: FIXED_NOW,
      task: {
        project: 'kanbann',
        id: 'cb-card-1',
        title: 'Stuck card',
        status: 'BLOCKED',
        version: 9,
        block_kind: 'needs_input',
        consecutive_reclaims: 3,
        block_recurrences: 1,
      },
    });

    await new Promise((r) => setTimeout(r, 30));
    assert.equal(sent.length, 1);
    assert.equal(sent[0].body.disable_web_page_preview, true);
    assert.ok(sent[0].body.reply_markup?.inline_keyboard);
    assert.equal(sent[0].body.reply_markup.inline_keyboard[0][0].callback_data, 'unblock:kanbann:cb-card-1:9');
    assert.deepEqual(lookupAlertMessage(9901), { project: 'kanbann', id: 'cb-card-1' });
  });

  test('alertMessageMap is bounded to ALERT_MESSAGE_MAP_MAX entries', () => {
    for (let i = 0; i < ALERT_MESSAGE_MAP_MAX + 25; i += 1) {
      recordAlertMessage(i, 'proj', `card-${i}`);
    }
    assert.equal(lookupAlertMessage(0), null);
    assert.equal(lookupAlertMessage(24), null);
    assert.deepEqual(lookupAlertMessage(25), { project: 'proj', id: 'card-25' });
    assert.deepEqual(lookupAlertMessage(ALERT_MESSAGE_MAP_MAX + 24), {
      project: 'proj',
      id: `card-${ALERT_MESSAGE_MAP_MAX + 24}`,
    });
  });
});

describe('telegramActions callbacks, commands, security, and reply-to-alert', () => {
  let stub;
  let store;
  let audit;

  beforeEach(async () => {
    resetTelegramPause();
    resetCommandHandlers();
    clearAlertMessageMap();
    registerActionCommands();
    audit = [];
    stub = await startStubTelegram();
    store = makeFakeStore([
      {
        project: 'kanbann',
        id: 'blocked-card',
        title: 'Blocked card',
        status: 'BLOCKED',
        version: 5,
        priority: 'medium',
        assigned_agent: null,
        consecutive_reclaims: 3,
        block_kind: 'transient',
        block_recurrences: 2,
        block_escalated: true,
        agent_logs: Array.from({ length: 7 }, (_, i) => ({
          timestamp: `2026-12-22T19:0${i}:00.000Z`,
          agent_id: `agent-${i}`,
          message: `Log #${i + 1} <b>&"raw"</b>`,
        })),
        comments: [],
      },
      {
        project: 'kanbann',
        id: 'ready-card',
        title: 'Ready card',
        status: 'READY',
        version: 2,
        priority: 'low',
        assigned_agent: null,
        consecutive_reclaims: 0,
        block_kind: null,
        block_recurrences: 0,
        block_escalated: false,
        agent_logs: [],
        comments: [],
      },
      {
        project: 'kanbann',
        id: 'done-card',
        title: 'Done card',
        status: 'DONE',
        version: 8,
        priority: 'high',
        assigned_agent: 'builder-1',
        agent_logs: [],
        comments: [],
      },
    ]);
  });

  afterEach(async () => {
    resetTelegramPause();
    resetCommandHandlers();
    clearAlertMessageMap();
    await stub.close();
  });

  test('makeTelegramCaller enforces adminCredential: false and human/agy attribution', () => {
    const caller = makeTelegramCaller('424242');
    assert.deepEqual(caller, {
      id: 'tg:424242',
      agent_id: 'tg:424242',
      role: 'human',
      privileged: true,
      adminCredential: false,
      harness: 'agy',
    });
  });

  test('destructive commands are not in ACTION_COMMAND_NAMES and are refused', async () => {
    const app = makeApp({ stub, store, audit });
    for (const bad of ['delete', 'purge', 'hard-delete', 'hard_delete', 'rm']) {
      assert.equal(ACTION_COMMAND_NAMES.includes(bad), false);
      const res = await postWebhook(app, makeMessageUpdate(`/${bad} kanbann:blocked-card`));
      assert.equal(res.status, 200);
      assert.equal(res.json.refused, true);
    }
  });

  test('unblock callback happy path resets consecutive_reclaims, preserves block_recurrences, edits message', async () => {
    const app = makeApp({ stub, store, audit });
    const res = await postWebhook(app, makeCallbackUpdate('unblock:kanbann:blocked-card:5', 888, 'Alert body'));
    assert.equal(res.status, 200);

    const updated = store.getTask('blocked-card', 'kanbann');
    assert.equal(updated.status, 'READY');
    assert.equal(updated.consecutive_reclaims, 0);
    assert.equal(updated.block_kind, 'transient');
    assert.equal(updated.block_recurrences, 2);
    assert.equal(updated.block_escalated, true);

    assert.equal(store.calls.unblockTask.length, 1);
    assert.equal(store.calls.unblockTask[0].opts.caller.adminCredential, false);
    assert.equal(store.calls.unblockTask[0].opts.caller.agent_id, 'tg:424242');

    const editCall = stub.calls.find((c) => c.method === 'editMessageText');
    assert.ok(editCall);
    assert.equal(editCall.body.message_id, 888);
    assert.match(editCall.body.text, /tg:424242/);
    assert.match(editCall.body.text, /2026-12-22 19:30:00 UTC/);

    const actionAudit = audit.find((a) => a.kind === 'telegram_action');
    assert.ok(actionAudit);
    assert.equal(actionAudit.actor, 'tg:424242');
    assert.equal(actionAudit.reason, 'unblock_callback');
  });

  test('unblock callback supports short hash fallback for long IDs', async () => {
    const longId = 'very-long-card-id-that-is-definitely-over-sixty-four-bytes-when-prefixed';
    const longStore = makeFakeStore([
      {
        project: 'kanbann',
        id: longId,
        title: 'Long card',
        status: 'BLOCKED',
        version: 3,
        consecutive_reclaims: 2,
        block_recurrences: 1,
        block_escalated: false,
      },
    ]);
    const data = buildCallbackData('unblock', 'kanbann', longId, 3);
    assert.match(data, /^unblock:#[0-9a-f]{16}$/);

    const parsed = parseCallbackPayload(data.slice('unblock:'.length));
    assert.deepEqual(parsed, { project: 'kanbann', id: longId, version: 3 });

    const app = makeApp({ stub, store: longStore, audit });
    const res = await postWebhook(app, makeCallbackUpdate(data));
    assert.equal(res.status, 200);
    assert.equal(longStore.getTask(longId, 'kanbann').status, 'READY');
  });

  test('unblock callback stale tap protection on READY and DONE cards', async () => {
    const app = makeApp({ stub, store, audit });
    await postWebhook(app, makeCallbackUpdate('unblock:kanbann:ready-card:2'));
    await postWebhook(app, makeCallbackUpdate('unblock:kanbann:done-card:8'));

    assert.equal(store.calls.unblockTask.length, 0);
    const answers = stub.calls.filter((c) => c.method === 'answerCallbackQuery');
    assert.equal(answers.length, 2);
    assert.equal(answers[0].body.text, 'Already in READY');
    assert.equal(answers[1].body.text, 'Already in DONE');
  });

  test('unblock callback version mismatch does not overwrite', async () => {
    const app = makeApp({ stub, store, audit });
    await postWebhook(app, makeCallbackUpdate('unblock:kanbann:blocked-card:1'));
    assert.equal(store.calls.unblockTask.length, 0);
    const answer = stub.calls.find((c) => c.method === 'answerCallbackQuery');
    assert.match(answer.body.text, /Version conflict/i);
  });

  test('logs callback sends HTML-escaped last 5 logs <= 4096 chars', async () => {
    const app = makeApp({ stub, store, audit });
    await postWebhook(app, makeCallbackUpdate('logs:kanbann:blocked-card'));

    const sendCall = stub.calls.find((c) => c.method === 'sendMessage');
    assert.ok(sendCall);
    assert.ok(sendCall.body.text.length <= TELEGRAM_TEXT_LIMIT);
    assert.match(sendCall.body.text, /last 5 of 7/);
    assert.match(sendCall.body.text, /Log #7/);
    assert.match(sendCall.body.text, /Log #3/);
    assert.doesNotMatch(sendCall.body.text, /Log #2/);
    assert.match(sendCall.body.text, /&lt;b&gt;&amp;&quot;raw&quot;&lt;\/b&gt;/);
  });

  test('all 6 action commands happy path + bad arg handling', async () => {
    let backupRuns = 0;
    const app = makeApp({
      stub,
      store,
      audit,
      runBackupNow: async () => {
        backupRuns += 1;
        return '/tmp/backup-snap';
      },
    });

    // /comment
    await postWebhook(app, makeMessageUpdate('/comment kanbann:ready-card Hello team'));
    assert.equal(store.getTask('ready-card', 'kanbann').comments.length, 1);
    assert.equal(store.calls.addComment[0].opts.caller.adminCredential, false);

    // /assign
    await postWebhook(app, makeMessageUpdate('/assign kanbann:ready-card builder-7'));
    assert.equal(store.getTask('ready-card', 'kanbann').assigned_agent, 'builder-7');

    // /priority
    await postWebhook(app, makeMessageUpdate('/priority kanbann:ready-card high'));
    assert.equal(store.getTask('ready-card', 'kanbann').priority, 'high');

    // /priority invalid
    await postWebhook(app, makeMessageUpdate('/priority kanbann:ready-card urgent'));
    assert.equal(store.getTask('ready-card', 'kanbann').priority, 'high');

    // /block
    await postWebhook(app, makeMessageUpdate('/block kanbann:ready-card Needs API key'));
    assert.equal(store.getTask('ready-card', 'kanbann').status, 'BLOCKED');
    assert.equal(store.calls.appendLog.length, 1);

    // /unblock
    await postWebhook(app, makeMessageUpdate('/unblock kanbann:ready-card Key added'));
    assert.equal(store.getTask('ready-card', 'kanbann').status, 'READY');

    // /backup
    await postWebhook(app, makeMessageUpdate('/backup'));
    assert.equal(backupRuns, 1);

    // Bad args & unknown card/project
    await postWebhook(app, makeMessageUpdate('/block kanbann:ready-card'));
    await postWebhook(app, makeMessageUpdate('/comment kanbann:ready-card'));
    await postWebhook(app, makeMessageUpdate('/assign kanbann:ready-card'));
    await postWebhook(app, makeMessageUpdate('/unblock nonexistent:card'));
    await postWebhook(app, makeMessageUpdate('/unblock kanbann:missing-card'));

    const actionAudits = audit.filter((a) => a.kind === 'telegram_action');
    assert.equal(actionAudits.length, 6);
    for (const a of actionAudits) assert.equal(a.actor, 'tg:424242');
  });

  test('reply-to-alert appends comment via message_id map and fallback ref parse', async () => {
    const app = makeApp({ stub, store, audit });

    // 1. Via bounded alertMessageMap
    recordAlertMessage(555, 'kanbann', 'blocked-card');
    const r1 = await postWebhook(
      app,
      makeMessageUpdate('Looking into this now', {
        reply_to_message: { message_id: 555, text: 'Some alert without ref' },
      }),
    );
    assert.equal(r1.status, 200);
    assert.equal(r1.json.handled, true);
    assert.equal(store.getTask('blocked-card', 'kanbann').comments.length, 1);
    assert.equal(store.getTask('blocked-card', 'kanbann').comments[0].message, 'Looking into this now');

    // 2. Via fallback Ref line parsing
    const r2 = await postWebhook(
      app,
      makeMessageUpdate('Second note via fallback', {
        reply_to_message: {
          message_id: 9999,
          text: 'Circuit breaker\nRef: kanbann:ready-card\nStatus: BLOCKED',
        },
      }),
    );
    assert.equal(r2.status, 200);
    assert.equal(r2.json.handled, true);
    assert.equal(store.getTask('ready-card', 'kanbann').comments.length, 1);

    // 3. Fallback parser handles Project/Task lines too
    assert.deepEqual(parseCardRefFromText('Project: kanbann\nTask: my-card\n'), {
      project: 'kanbann',
      id: 'my-card',
    });

    // 4. Reply without matching card is ignored
    const r3 = await postWebhook(
      app,
      makeMessageUpdate('Random reply', {
        reply_to_message: { message_id: 12345, text: 'No card reference here' },
      }),
    );
    assert.equal(r3.status, 200);
    assert.equal(r3.json.ignored, true);
  });
});
