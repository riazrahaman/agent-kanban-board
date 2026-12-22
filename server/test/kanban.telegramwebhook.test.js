import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import {
  DEFAULT_TELEGRAM_API_URL,
  answerCallbackQuery,
  editTelegramMessageText,
  resetTelegramPause,
  sendTelegramMessage,
} from '../telegramSend.js';
import {
  DESTRUCTIVE_COMMANDS,
  createTelegramWebhookRouter,
  parseAllowedUserIds,
  registerCallbackHandler,
  registerCommandHandler,
  resetCommandHandlers,
  telegramWebhookConfig,
} from '../routes/telegramWebhook.js';
import { createApp } from '../server.js';

const BOT_TOKEN = '123456:TEST_BOT_TOKEN_SECRET_XYZ';
const CHAT_ID = '-100999888777';
const WEBHOOK_SECRET = 'whsec_test_secret_value_987654321';
const ALLOWED_UID = '424242';
const OTHER_UID = '999999';

function baseEnv(overrides = {}) {
  return {
    NODE_ENV: 'test',
    KANBAN_TELEGRAM_BOT_TOKEN: BOT_TOKEN,
    KANBAN_TELEGRAM_CHAT_ID: CHAT_ID,
    KANBAN_TELEGRAM_WEBHOOK_SECRET: WEBHOOK_SECRET,
    KANBAN_TELEGRAM_ALLOWED_USER_IDS: `${ALLOWED_UID}, 555555`,
    ...overrides,
  };
}

async function startStubTelegram() {
  const calls = [];
  let nextStatus = 200;
  let nextBody = null;
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      let body = null;
      try { body = JSON.parse(raw); } catch { body = raw; }
      calls.push({ method: req.method, path: req.url, body });
      res.writeHead(nextStatus, { 'Content-Type': 'application/json' });
      if (nextBody !== null) {
        const b = nextBody;
        nextStatus = 200;
        nextBody = null;
        return res.end(JSON.stringify(b));
      }
      if (req.url.endsWith('/sendMessage')) {
        return res.end(JSON.stringify({ ok: true, result: { message_id: calls.length } }));
      }
      return res.end(JSON.stringify({ ok: true, result: true }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  return {
    url: `http://127.0.0.1:${addr.port}`,
    calls,
    setNextResponse(status, body) {
      nextStatus = status;
      nextBody = body;
    },
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

async function postJson(app, path, body, headers = {}) {
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { json = null; }
    return { status: res.status, text, json };
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

function makeWebhookApp(deps = {}) {
  const app = express();
  app.use(express.json());
  app.use('/api/telegram/webhook', createTelegramWebhookRouter(deps));
  return app;
}

describe('telegramSend helpers (reply_markup, answerCallbackQuery, editTelegramMessageText)', () => {
  let stub;
  beforeEach(async () => {
    resetTelegramPause();
    stub = await startStubTelegram();
  });
  afterEach(async () => {
    resetTelegramPause();
    await stub.close();
  });

  test('sendTelegramMessage includes reply_markup only when provided', async () => {
    const r1 = await sendTelegramMessage({
      botToken: BOT_TOKEN,
      chatId: CHAT_ID,
      text: 'hello',
      apiUrl: stub.url,
    });
    assert.equal(r1.ok, true);
    assert.equal(stub.calls.length, 1);
    assert.equal('reply_markup' in stub.calls[0].body, false);
    assert.deepEqual(r1.result, { message_id: 1 });

    const markup = { inline_keyboard: [[{ text: 'Unblock', callback_data: 'unblock:card-1' }]] };
    const r2 = await sendTelegramMessage({
      botToken: BOT_TOKEN,
      chatId: CHAT_ID,
      text: 'choose',
      replyMarkup: markup,
      apiUrl: stub.url,
    });
    assert.equal(r2.ok, true);
    assert.deepEqual(stub.calls[1].body.reply_markup, markup);
  });

  test('answerCallbackQuery posts to stub with callback_query_id, text, and show_alert', async () => {
    const res = await answerCallbackQuery({
      botToken: BOT_TOKEN,
      callbackQueryId: 'cbq-123',
      text: 'Done!',
      showAlert: true,
      apiUrl: stub.url,
    });
    assert.equal(res.ok, true);
    assert.equal(stub.calls.length, 1);
    assert.equal(stub.calls[0].path, `/bot${BOT_TOKEN}/answerCallbackQuery`);
    assert.deepEqual(stub.calls[0].body, {
      callback_query_id: 'cbq-123',
      text: 'Done!',
      show_alert: true,
    });
  });

  test('editTelegramMessageText posts to stub with message_id, HTML parse mode, and reply_markup', async () => {
    const markup = { inline_keyboard: [] };
    const res = await editTelegramMessageText({
      botToken: BOT_TOKEN,
      chatId: CHAT_ID,
      messageId: 77,
      text: '<b>Updated</b>',
      replyMarkup: markup,
      apiUrl: stub.url,
    });
    assert.equal(res.ok, true);
    assert.equal(stub.calls.length, 1);
    assert.equal(stub.calls[0].path, `/bot${BOT_TOKEN}/editMessageText`);
    assert.deepEqual(stub.calls[0].body, {
      chat_id: CHAT_ID,
      message_id: 77,
      text: '<b>Updated</b>',
      parse_mode: 'HTML',
      disable_web_page_preview: true,
      reply_markup: markup,
    });
  });

  test('helpers scrub bot token and share the 429 pause', async () => {
    let clock = 1_000_000;
    stub.setNextResponse(429, {
      ok: false,
      description: `Too Many Requests for ${BOT_TOKEN}`,
      parameters: { retry_after: 30 },
    });
    const first = await answerCallbackQuery({
      botToken: BOT_TOKEN,
      callbackQueryId: 'cbq-429',
      apiUrl: stub.url,
      now: () => clock,
    });
    assert.equal(first.ok, false);
    assert.equal(first.status, 429);
    assert.ok(!first.description.includes(BOT_TOKEN));
    assert.ok(first.description.includes('[redacted]'));

    const callsBefore = stub.calls.length;
    const paused = await editTelegramMessageText({
      botToken: BOT_TOKEN,
      chatId: CHAT_ID,
      messageId: 1,
      text: 'should fail fast',
      apiUrl: stub.url,
      now: () => clock + 5_000,
    });
    assert.equal(paused.ok, false);
    assert.equal(paused.paused, true);
    assert.equal(paused.attempts, 0);
    assert.equal(stub.calls.length, callsBefore);
  });
});

describe('telegramWebhookConfig and parseAllowedUserIds', () => {
  test('parseAllowedUserIds parses numeric CSV and drops invalid entries', () => {
    assert.deepEqual([...parseAllowedUserIds('123, 456 , ,abc,789,-1,12.3,123')], ['123', '456', '789']);
    assert.deepEqual([...parseAllowedUserIds('')], []);
    assert.deepEqual([...parseAllowedUserIds(undefined)], []);
  });

  test('isProductionRuntime ignores KANBAN_TELEGRAM_API_URL', () => {
    for (const prodOverride of [
      { NODE_ENV: 'production' },
      { RAILWAY_ENVIRONMENT: 'production' },
      { RAILWAY_PROJECT_ID: 'proj-123' },
    ]) {
      const cfg = telegramWebhookConfig(
        baseEnv({
          KANBAN_TELEGRAM_API_URL: 'http://127.0.0.1:3457',
          ...prodOverride,
        }),
      );
      assert.equal(cfg.apiUrl, DEFAULT_TELEGRAM_API_URL);
      assert.equal(cfg.apiUrlIgnoredInProd, true);
    }

    const devCfg = telegramWebhookConfig(
      baseEnv({ NODE_ENV: 'test', KANBAN_TELEGRAM_API_URL: 'http://127.0.0.1:3457/' }),
    );
    assert.equal(devCfg.apiUrl, 'http://127.0.0.1:3457');
    assert.equal(devCfg.apiUrlIgnoredInProd, false);
  });
});

describe('telegramWebhook router', () => {
  let stub;
  beforeEach(async () => {
    resetTelegramPause();
    resetCommandHandlers();
    stub = await startStubTelegram();
  });
  afterEach(async () => {
    resetTelegramPause();
    resetCommandHandlers();
    await stub.close();
  });

  test('fails closed (404) when any required env var is missing or invalid', async () => {
    const missingCases = [
      { KANBAN_TELEGRAM_BOT_TOKEN: '' },
      { KANBAN_TELEGRAM_CHAT_ID: '' },
      { KANBAN_TELEGRAM_WEBHOOK_SECRET: '' },
      { KANBAN_TELEGRAM_ALLOWED_USER_IDS: '' },
      { KANBAN_TELEGRAM_ALLOWED_USER_IDS: 'not-a-number, also-bad' },
    ];
    for (const override of missingCases) {
      const app = makeWebhookApp({
        env: baseEnv({ KANBAN_TELEGRAM_API_URL: stub.url, ...override }),
        warn: () => {},
      });
      const res = await postJson(
        app,
        '/api/telegram/webhook',
        { message: { chat: { id: CHAT_ID }, from: { id: Number(ALLOWED_UID) }, text: '/ping' } },
        { 'X-Telegram-Bot-Api-Secret-Token': WEBHOOK_SECRET },
      );
      assert.equal(res.status, 404, `expected 404 for ${JSON.stringify(override)}`);
      assert.deepEqual(res.json, { error: 'not_found' });
      assert.equal(stub.calls.length, 0);
    }
  });

  test('rejects missing or invalid secret token with 401 and never logs the secret', async () => {
    const logs = [];
    const app = makeWebhookApp({
      env: baseEnv({ KANBAN_TELEGRAM_API_URL: stub.url }),
      warn: (m) => logs.push(m),
    });

    const missing = await postJson(app, '/api/telegram/webhook', {
      message: { chat: { id: CHAT_ID }, from: { id: Number(ALLOWED_UID) }, text: '/ping' },
    });
    assert.equal(missing.status, 401);
    assert.deepEqual(missing.json, { error: 'unauthorized' });

    const wrong = await postJson(
      app,
      '/api/telegram/webhook',
      { message: { chat: { id: CHAT_ID }, from: { id: Number(ALLOWED_UID) }, text: '/ping' } },
      { 'X-Telegram-Bot-Api-Secret-Token': 'wrong-secret' },
    );
    assert.equal(wrong.status, 401);
    assert.deepEqual(wrong.json, { error: 'unauthorized' });
    assert.equal(stub.calls.length, 0);
    const joined = logs.join('\n') + missing.text + wrong.text;
    assert.ok(!joined.includes(WEBHOOK_SECRET));
    assert.ok(!joined.includes(BOT_TOKEN));
  });

  test('ignores wrong chat ID and wrong user ID for message and callback_query (200 ignored)', async () => {
    const audits = [];
    const warnings = [];
    const app = makeWebhookApp({
      env: baseEnv({ KANBAN_TELEGRAM_API_URL: stub.url }),
      emitAudit: (e) => audits.push(e),
      warn: (m) => warnings.push(m),
    });
    const headers = { 'X-Telegram-Bot-Api-Secret-Token': WEBHOOK_SECRET };

    const cases = [
      { message: { chat: { id: -100111 }, from: { id: Number(ALLOWED_UID) }, text: '/ping' } },
      { message: { chat: { id: CHAT_ID }, from: { id: Number(OTHER_UID) }, text: '/ping' } },
      { callback_query: { id: 'c1', from: { id: Number(ALLOWED_UID) }, data: 'ok:1', message: { chat: { id: -100111 }, message_id: 1 } } },
      { callback_query: { id: 'c2', from: { id: Number(OTHER_UID) }, data: 'ok:1', message: { chat: { id: CHAT_ID }, message_id: 1 } } },
    ];
    for (const payload of cases) {
      const res = await postJson(app, '/api/telegram/webhook', payload, headers);
      assert.equal(res.status, 200);
      assert.deepEqual(res.json, { ok: true, ignored: true });
    }
    assert.equal(audits.length, 0);
    assert.equal(stub.calls.length, 0);
    assert.equal(warnings.length, 4);
    assert.ok(!warnings.join('\n').includes(BOT_TOKEN));
    assert.ok(!warnings.join('\n').includes(WEBHOOK_SECRET));
  });

  test('handles built-in /ping and /help, plus audits actor as tg:<uid>', async () => {
    const audits = [];
    const app = makeWebhookApp({
      env: baseEnv({ KANBAN_TELEGRAM_API_URL: stub.url }),
      emitAudit: (e) => audits.push(e),
      warn: () => {},
    });
    const headers = { 'X-Telegram-Bot-Api-Secret-Token': WEBHOOK_SECRET };

    const ping = await postJson(
      app,
      '/api/telegram/webhook',
      { message: { chat: { id: Number(CHAT_ID) }, from: { id: Number(ALLOWED_UID) }, text: '/ping@MyKanbanBot' } },
      headers,
    );
    assert.equal(ping.status, 200);
    assert.equal(stub.calls.length, 1);
    assert.equal(stub.calls[0].body.text, 'pong');
    assert.equal(audits[0].actor, `tg:${ALLOWED_UID}`);
    assert.equal(audits[0].kind, 'telegram_command');
    assert.equal(audits[0].reason, 'command:/ping');

    const help = await postJson(
      app,
      '/api/telegram/webhook',
      { message: { chat: { id: CHAT_ID }, from: { id: Number(ALLOWED_UID) }, text: '/help' } },
      headers,
    );
    assert.equal(help.status, 200);
    assert.match(stub.calls[1].body.text, /\/help/);
    assert.match(stub.calls[1].body.text, /\/ping/);
  });

  test('supports injected and registered command & callback handlers', async () => {
    const audits = [];
    registerCommandHandler('status', async ({ send, args }) => {
      await send(`status:${args.join(',')}`);
    });
    registerCallbackHandler('unblock', async ({ payload, messageId, answerCallback, editMessage }) => {
      await answerCallback('Unblocked!');
      await editMessage(messageId, `Unblocked ${payload}`);
    });

    const app = makeWebhookApp({
      env: baseEnv({ KANBAN_TELEGRAM_API_URL: stub.url }),
      emitAudit: (e) => audits.push(e),
      warn: () => {},
    });
    const headers = { 'X-Telegram-Bot-Api-Secret-Token': WEBHOOK_SECRET };

    const cmd = await postJson(
      app,
      '/api/telegram/webhook',
      { message: { chat: { id: CHAT_ID }, from: { id: Number(ALLOWED_UID) }, text: '/status kanbann' } },
      headers,
    );
    assert.equal(cmd.status, 200);
    assert.equal(stub.calls[0].body.text, 'status:kanbann');

    const cb = await postJson(
      app,
      '/api/telegram/webhook',
      {
        callback_query: {
          id: 'cbq-99',
          from: { id: Number(ALLOWED_UID) },
          data: 'unblock:card-42',
          message: { chat: { id: CHAT_ID }, message_id: 12 },
        },
      },
      headers,
    );
    assert.equal(cb.status, 200);
    assert.equal(stub.calls[1].path, `/bot${BOT_TOKEN}/answerCallbackQuery`);
    assert.equal(stub.calls[1].body.callback_query_id, 'cbq-99');
    assert.equal(stub.calls[2].path, `/bot${BOT_TOKEN}/editMessageText`);
    assert.equal(stub.calls[2].body.text, 'Unblocked card-42');
    assert.equal(audits[1].actor, `tg:${ALLOWED_UID}`);
    assert.equal(audits[1].kind, 'telegram_callback');
    assert.equal(audits[1].reason, 'callback:unblock');
  });

  test('refuses destructive commands unconditionally even if a handler is registered', async () => {
    let handlerCalled = false;
    registerCommandHandler('delete', () => { handlerCalled = true; });
    const audits = [];
    const app = makeWebhookApp({
      env: baseEnv({ KANBAN_TELEGRAM_API_URL: stub.url }),
      emitAudit: (e) => audits.push(e),
      warn: () => {},
    });
    const headers = { 'X-Telegram-Bot-Api-Secret-Token': WEBHOOK_SECRET };

    for (const cmd of ['delete', 'purge', 'hard-delete', 'rm']) {
      assert.ok(DESTRUCTIVE_COMMANDS.has(cmd));
      const res = await postJson(
        app,
        '/api/telegram/webhook',
        { message: { chat: { id: CHAT_ID }, from: { id: Number(ALLOWED_UID) }, text: `/${cmd} card-1` } },
        headers,
      );
      assert.equal(res.status, 200);
      assert.equal(res.json.refused, true);
      assert.equal(res.json.command, cmd);
    }
    assert.equal(handlerCalled, false);
    assert.equal(audits.length, 4);
    for (const a of audits) {
      assert.equal(a.actor, `tg:${ALLOWED_UID}`);
      assert.match(a.reason, /^refused_destructive:\//);
    }
    for (const c of stub.calls) {
      assert.match(c.body.text, /Refused:/);
    }
  });

  test('scrubs secret and bot token from handler error warnings', async () => {
    const warnings = [];
    const app = makeWebhookApp({
      env: baseEnv({ KANBAN_TELEGRAM_API_URL: stub.url }),
      commandHandlers: {
        boom: async () => {
          throw new Error(`boom token=${BOT_TOKEN} secret=${WEBHOOK_SECRET}`);
        },
      },
      emitAudit: () => {},
      warn: (m) => warnings.push(m),
    });
    const res = await postJson(
      app,
      '/api/telegram/webhook',
      { message: { chat: { id: CHAT_ID }, from: { id: Number(ALLOWED_UID) }, text: '/boom' } },
      { 'X-Telegram-Bot-Api-Secret-Token': WEBHOOK_SECRET },
    );
    assert.equal(res.status, 200);
    assert.equal(warnings.length, 1);
    assert.ok(!warnings[0].includes(BOT_TOKEN));
    assert.ok(!warnings[0].includes(WEBHOOK_SECRET));
  });

  test('is mounted in createApp() before auth middleware', async () => {
    const app = createApp({
      telegramWebhook: {
        env: baseEnv({ KANBAN_TELEGRAM_API_URL: stub.url }),
        emitAudit: () => {},
        warn: () => {},
      },
    });
    const res = await postJson(
      app,
      '/api/telegram/webhook',
      { message: { chat: { id: CHAT_ID }, from: { id: Number(ALLOWED_UID) }, text: '/ping' } },
      { 'X-Telegram-Bot-Api-Secret-Token': WEBHOOK_SECRET },
    );
    assert.equal(res.status, 200);
    assert.equal(stub.calls.length, 1);
    assert.equal(stub.calls[0].body.text, 'pong');
  });
});
