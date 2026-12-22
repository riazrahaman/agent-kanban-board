import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import {
  QUERY_COMMAND_NAMES,
  escapeHtml,
  formatBlocked,
  formatCard,
  formatHealth,
  formatLogs,
  formatMetrics,
  formatStalled,
  formatStatus,
  parseCardRef,
  registerQueryCommands,
  truncateTelegramText,
} from '../routes/telegramCommands.js';
import {
  createTelegramWebhookRouter,
  resetCommandHandlers,
} from '../routes/telegramWebhook.js';
import { resetTelegramPause, TELEGRAM_TEXT_LIMIT } from '../telegramSend.js';
import { isValidProjectId, isValidTaskId } from '../task-identity.js';

const BOT_TOKEN = '987654:TEST_QUERY_BOT_TOKEN_SECRET';
const CHAT_ID = '-100555444333';
const WEBHOOK_SECRET = 'whsec_query_test_secret_12345678';
const ALLOWED_UID = '777888';

function baseEnv(overrides = {}) {
  return {
    NODE_ENV: 'test',
    KANBAN_TELEGRAM_BOT_TOKEN: BOT_TOKEN,
    KANBAN_TELEGRAM_CHAT_ID: CHAT_ID,
    KANBAN_TELEGRAM_WEBHOOK_SECRET: WEBHOOK_SECRET,
    KANBAN_TELEGRAM_ALLOWED_USER_IDS: ALLOWED_UID,
    ...overrides,
  };
}

function makeFakeStore(tasks = [], opts = {}) {
  const projectsMap = new Map();
  for (const t of tasks) {
    const p = t.project || 'default';
    if (!projectsMap.has(p)) {
      projectsMap.set(p, { project: p, task_count: 0, live_count: 0, done_count: 0, archived_count: 0 });
    }
    const s = projectsMap.get(p);
    s.task_count += 1;
    s.live_count += 1;
    if (t.status === 'DONE') s.done_count += 1;
  }

  return {
    isValidProjectId,
    isValidTaskId,
    getProjectSummaries() {
      return [...projectsMap.values()].sort((a, b) => a.project.localeCompare(b.project));
    },
    getTasks(project) {
      return project ? tasks.filter((t) => t.project === project) : [...tasks];
    },
    getTask(id, project) {
      return tasks.find((t) => t.id === id && (!project || t.project === project)) || null;
    },
    getTaskCount() {
      return tasks.length;
    },
    isStoreLoaded() {
      return opts.storeLoaded !== undefined ? opts.storeLoaded : true;
    },
    isReaperEnabled() {
      return opts.reaperEnabled !== undefined ? opts.reaperEnabled : true;
    },
    isReaperRunning() {
      return opts.reaperRunning !== undefined ? opts.reaperRunning : true;
    },
    backupStatus() {
      return opts.backupStatus || {
        enabled: true,
        running: true,
        interval_ms: 600000,
        keep: 10,
        backup_root: '/secret/internal/path/backups',
        backup_count: 4,
        last_backup_at: '2026-12-22T18:55:00.000Z',
      };
    },
    withStallFields(t) {
      return { ...t };
    },
    getMetrics(project) {
      const scoped = project ? tasks.filter((t) => t.project === project) : tasks;
      const done = scoped.filter((t) => t.status === 'DONE').length;
      const reclaims = scoped.reduce((acc, t) => acc + (t.reclaim_count || 0), 0);
      const reclaimedCards = scoped.filter((t) => (t.reclaim_count || 0) > 0).length;
      const activeAgents = [...new Set(scoped.map((t) => t.assigned_agent).filter(Boolean))].sort();
      const base = {
        project: project || null,
        task_count: scoped.length,
        live_count: scoped.length,
        archived_count: opts.archivedCount || 0,
        done_count: done,
        completed_count: done + (opts.archivedCount || 0),
        cycle_time: {
          count: opts.cycleCount ?? 3,
          mean_ms: 3600000,
          median_ms: 1800000,
          p90_ms: 7200000,
          min_ms: 600000,
          max_ms: 7200000,
        },
        reclaim_count: reclaims,
        reclaimed_task_count: reclaimedCards,
        active_agents: activeAgents,
        active_agent_count: activeAgents.length,
        claim_contention: { conflicts: opts.conflicts || 0, since: '2026-12-22T00:00:00.000Z' },
      };
      return {
        generated_at: '2026-12-22T19:00:00.000Z',
        scope: project || null,
        projects: project ? [base] : [...projectsMap.keys()].map((p) => ({ ...base, project: p })),
        aggregate: base,
      };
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
      calls.push({ method: req.method, path: req.url, body });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, result: { message_id: calls.length } }));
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

async function postWebhook(app, text) {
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
      body: JSON.stringify({
        message: {
          chat: { id: CHAT_ID },
          from: { id: Number(ALLOWED_UID) },
          text,
        },
      }),
    });
    return { status: res.status, json: await res.json() };
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

const NOW_MS = Date.parse('2026-12-22T19:00:00.000Z');

function sampleTasks() {
  return [
    {
      id: 'card-alpha',
      project: 'kanbann',
      title: 'Implement <safe> & "quoted" handler',
      status: 'IN_PROGRESS',
      version: 5,
      assigned_agent: 'builder-4',
      last_actor: { agent_id: 'builder-4', role: 'builder', harness: 'agy' },
      reclaim_count: 2,
      consecutive_reclaims: 1,
      branch: 'feat/telegram-breaker-v3.30',
      pr_url: 'https://github.com/org/repo/pull/42',
      stall_deadline_at: '2026-12-22T19:10:00.000Z',
      stall_window_ms: 3600000,
      claim_expires_at: '2026-12-22T19:05:00.000Z',
      claim_lease_ms: 1800000,
      updated: '2026-12-22T18:45:00.000Z',
      agent_logs: [
        { timestamp: '2026-12-22T18:30:00.000Z', agent_id: 'planner-1', message: 'Planned <scope>' },
        { timestamp: '2026-12-22T18:45:00.000Z', agent_id: 'builder<4>', message: 'Fixed & verified "edge"' },
      ],
    },
    {
      id: 'card-blocked',
      project: 'kanbann',
      title: 'Stuck <deploy> & check',
      status: 'BLOCKED',
      version: 7,
      assigned_agent: null,
      block_kind: 'circuit_breaker',
      block_reason: 'Repeated <reclaim> & "timeout"',
      blocked_at: '2026-12-22T17:00:00.000Z',
      updated: '2026-12-22T17:00:00.000Z',
      reclaim_count: 3,
      agent_logs: [],
    },
    {
      id: 'card-waiting',
      project: 'kanbann',
      title: 'Waiting for CI',
      status: 'VALIDATION',
      version: 3,
      assigned_agent: 'tester-1',
      waiting_until: '2026-12-22T19:20:00.000Z',
      stall_deadline_at: null,
      claim_expires_at: null,
      agent_logs: [],
    },
    {
      id: 'card-done',
      project: 'other',
      title: 'Finished task',
      status: 'DONE',
      version: 9,
      assigned_agent: 'releaser-1',
      stall_deadline_at: null,
      claim_expires_at: null,
      agent_logs: [],
    },
  ];
}

describe('escapeHtml and truncateTelegramText', () => {
  test('escapeHtml escapes <, >, &, and "', () => {
    assert.equal(escapeHtml('<script>"a&b"</script>'), '&lt;script&gt;&quot;a&amp;b&quot;&lt;/script&gt;');
    assert.equal(escapeHtml(null), '');
    assert.equal(escapeHtml(42), '42');
  });

  test('truncateTelegramText enforces <= limit and closes open HTML tags', () => {
    assert.equal(truncateTelegramText('short', 100), 'short');
    const longHtml = '<b>Header</b>\n<code>' + 'x &amp; y '.repeat(600) + '</code>';
    const out = truncateTelegramText(longHtml, TELEGRAM_TEXT_LIMIT);
    assert.ok(out.length <= TELEGRAM_TEXT_LIMIT);
    assert.ok(out.includes('</code>'));
    assert.ok(out.includes('truncated'));
    assert.ok(!/&[a-z]*$/.test(out.replace(/\n… \(truncated\)$/, '')));
  });

  test('truncateTelegramText handles very small limits without exceeding them', () => {
    for (const lim of [1, 5, 10, 20]) {
      const out = truncateTelegramText('<b>hello world</b>', lim);
      assert.ok(out.length <= lim, `length ${out.length} > ${lim}`);
    }
  });
});

describe('parseCardRef', () => {
  test('accepts valid project:id and rejects missing or malformed inputs', () => {
    assert.deepEqual(parseCardRef('kanbann:card-1'), { ok: true, project: 'kanbann', id: 'card-1' });
    assert.equal(parseCardRef('').ok, false);
    assert.equal(parseCardRef('').reason, 'missing');
    assert.equal(parseCardRef('no-colon').ok, false);
    assert.equal(parseCardRef('a:b:c').ok, false);
    assert.equal(parseCardRef(':only-id').ok, false);
    assert.equal(parseCardRef('only-proj:').ok, false);
    assert.equal(parseCardRef('bad proj:id').ok, false);
  });
});

describe('telegram query command formatters', () => {
  test('/status works unscoped, scoped, and for unknown project', () => {
    const store = makeFakeStore(sampleTasks());
    const all = formatStatus(undefined, { store });
    assert.match(all, /Board status.*4 live across 2 projects/);
    assert.match(all, /IN_PROGRESS.*<b>1<\/b>/);
    assert.match(all, /BLOCKED.*<b>1<\/b>/);
    assert.match(all, /DONE.*<b>1<\/b>/);
    assert.match(all, /kanbann/);
    assert.match(all, /other/);

    const scoped = formatStatus('kanbann', { store });
    assert.match(scoped, /Status: kanbann.*3 live/);
    assert.doesNotMatch(scoped, /other/);

    const unknown = formatStatus('nope-project', { store });
    assert.match(unknown, /Unknown project/);
  });

  test('/blocked shows block_kind, age, ref hint, and escapes HTML', () => {
    const store = makeFakeStore(sampleTasks());
    const out = formatBlocked(undefined, { store, now: NOW_MS });
    assert.match(out, /<code>kanbann:card-blocked<\/code>/);
    assert.match(out, /kind: circuit_breaker/);
    assert.match(out, /age 2\.0h/);
    assert.match(out, /Stuck &lt;deploy&gt; &amp; check/);
    assert.match(out, /Repeated &lt;reclaim&gt; &amp; &quot;timeout&quot;/);
    assert.match(out, /\/card &lt;project:id&gt;/);

    const none = formatBlocked('other', { store, now: NOW_MS });
    assert.match(none, /No blocked cards \(other\)/);
  });

  test('/stalled includes nearing stall/lease and waiting_until, skips nulls and DONE', () => {
    const store = makeFakeStore(sampleTasks());
    const out = formatStalled(undefined, { store, now: NOW_MS });
    assert.match(out, /kanbann:card-alpha/);
    assert.match(out, /stall in 10m/);
    assert.match(out, /lease in 5m/);
    assert.match(out, /kanbann:card-waiting/);
    assert.match(out, /waiting 20m/);
    assert.doesNotMatch(out, /card-done/);
    assert.doesNotMatch(out, /card-blocked/);

    const none = formatStalled('other', { store, now: NOW_MS });
    assert.match(none, /No stalled or expiring cards \(other\)/);
  });

  test('/card shows fields, escapes HTML, and handles errors cleanly', () => {
    const store = makeFakeStore(sampleTasks());
    const out = formatCard('kanbann:card-alpha', { store });
    assert.match(out, /<b>kanbann:card-alpha<\/b>/);
    assert.match(out, /Implement &lt;safe&gt; &amp; &quot;quoted&quot; handler/);
    assert.match(out, /Status: <b>IN_PROGRESS<\/b>/);
    assert.match(out, /Owner: <code>builder-4<\/code>/);
    assert.match(out, /Harness: <code>agy<\/code>/);
    assert.match(out, /Reclaims: 2 \(consecutive: 1\)/);
    assert.match(out, /Branch: <code>feat\/telegram-breaker-v3\.30<\/code>/);
    assert.match(out, /PR: https:\/\/github\.com\/org\/repo\/pull\/42/);
    assert.match(out, /builder&lt;4&gt;/);
    assert.match(out, /Fixed &amp; verified &quot;edge&quot;/);

    assert.match(formatCard('', { store }), /Usage:/);
    assert.match(formatCard('malformed', { store }), /Invalid card reference/);
    assert.match(formatCard('ghost:card-1', { store }), /Unknown project/);
    assert.match(formatCard('kanbann:missing', { store }), /Card not found/);
  });

  test('/logs returns last 10 HTML-escaped entries and truncates to <= 4096 chars', async () => {
    const manyLogs = Array.from({ length: 15 }, (_, i) => ({
      timestamp: `2026-12-22T18:${String(i).padStart(2, '0')}:00.000Z`,
      agent_id: `agent<${i}>`,
      message: `entry-${i} & "msg" ` + 'z'.repeat(600),
    }));
    const store = makeFakeStore([
      { id: 'log-card', project: 'kanbann', title: 'Many logs', status: 'IN_PROGRESS', version: 1, agent_logs: manyLogs },
    ]);
    const out = await formatLogs('kanbann:log-card', { store });
    assert.ok(out.length <= TELEGRAM_TEXT_LIMIT);
    assert.match(out, /last 10 of 15/);
    assert.match(out, /agent&lt;14&gt;/);
    assert.match(out, /entry-14 &amp; &quot;msg&quot;/);
    assert.ok(out.includes('truncated'));

    assert.match(await formatLogs('', { store }), /Usage:/);
    assert.match(await formatLogs('kanbann:missing', { store }), /Card not found/);
  });

  test('large /status and /blocked lists truncate strictly to <= 4096 chars', () => {
    const bigTasks = Array.from({ length: 120 }, (_, i) => ({
      id: `blk-${i}`,
      project: `proj-${i}`,
      title: `Blocked task title number ${i} with extra descriptive details`,
      status: 'BLOCKED',
      block_kind: 'circuit_breaker',
      blocked_at: '2026-12-22T10:00:00.000Z',
    }));
    const store = makeFakeStore(bigTasks);
    const statusOut = formatStatus(undefined, { store });
    const blockedOut = formatBlocked(undefined, { store, now: NOW_MS });
    assert.ok(statusOut.length <= TELEGRAM_TEXT_LIMIT);
    assert.ok(blockedOut.length <= TELEGRAM_TEXT_LIMIT);
    assert.ok(statusOut.includes('truncated'));
    assert.ok(blockedOut.includes('truncated'));
  });

  test('/metrics reports active agents, done count, cycle time median/p90, reclaims', () => {
    const store = makeFakeStore(sampleTasks(), { archivedCount: 2, conflicts: 3 });
    const all = formatMetrics(undefined, { store });
    assert.match(all, /Portfolio metrics/);
    assert.match(all, /Active agents: <b>3<\/b>/);
    assert.match(all, /Done: <b>1<\/b> live \(3 incl\. archived\)/);
    assert.match(all, /median <b>30m<\/b> \| p90 <b>2\.0h<\/b>/);
    assert.match(all, /Reclaims: <b>5<\/b> \(2 cards\)/);
    assert.match(all, /Claim contention: <b>3<\/b>/);

    const scoped = formatMetrics('kanbann', { store });
    assert.match(scoped, /Metrics: kanbann/);
    assert.match(formatMetrics('unknown-proj', { store }), /Unknown project/);
  });

  test('/health reports version, backup freshness, drift, credential map, and never leaks secrets', () => {
    const store = makeFakeStore(sampleTasks());
    const secretVal = 'SUPER_SECRET_PROJECT_TOKEN_999';
    const out = formatHealth({
      store,
      version: '3.30.0',
      deployDriftStatus: () => ({ status: 'in_sync', latest_tag: 'v3.30.0', reason: 'matched' }),
      parseProjectTokens: () => ({
        map: new Map([['kanbann', [{ token: secretVal, role: 'builder' }]]]),
      }),
      now: NOW_MS,
    });
    assert.match(out, /Health: ok/);
    assert.match(out, /Version: <code>3\.30\.0<\/code>/);
    assert.match(out, /Backup: enabled \| running=true \| count=4 \| last=5m ago/);
    assert.match(out, /Deploy drift: <b>in_sync<\/b> \(latest: v3\.30\.0\)/);
    assert.match(out, /Credential map: <b>undercovered<\/b> \(covered=1, missing=1, extra=0, bound=1\/1\)/);
    assert.ok(!out.includes(secretVal));
    assert.ok(!out.includes('/secret/internal/path'));
  });

  test('all query commands are strictly read-only', async () => {
    const tasks = sampleTasks();
    const before = JSON.stringify(tasks);
    const store = makeFakeStore(tasks);
    formatStatus(undefined, { store });
    formatStatus('kanbann', { store });
    formatBlocked(undefined, { store, now: NOW_MS });
    formatStalled(undefined, { store, now: NOW_MS });
    formatCard('kanbann:card-alpha', { store });
    await formatLogs('kanbann:card-alpha', { store });
    formatMetrics(undefined, { store });
    formatHealth({ store, now: NOW_MS });
    assert.equal(JSON.stringify(tasks), before);
  });
});

describe('telegramCommands integration with webhook router', () => {
  let stub;
  beforeEach(async () => {
    resetTelegramPause();
    resetCommandHandlers();
    registerQueryCommands();
    stub = await startStubTelegram();
  });
  afterEach(async () => {
    resetTelegramPause();
    resetCommandHandlers();
    await stub.close();
  });

  test('dispatches all 7 registered commands and /help lists them', async () => {
    const store = makeFakeStore(sampleTasks());
    const app = express();
    app.use(express.json());
    app.use('/api/telegram/webhook', createTelegramWebhookRouter({
      env: baseEnv({ KANBAN_TELEGRAM_API_URL: stub.url }),
      store,
      now: () => NOW_MS,
      emitAudit: () => {},
      warn: () => {},
    }));

    const helpRes = await postWebhook(app, '/help');
    assert.equal(helpRes.status, 200);
    const helpText = stub.calls[0].body.text;
    for (const cmd of QUERY_COMMAND_NAMES) {
      assert.ok(helpText.includes(`/${cmd}`), `expected /help to list /${cmd}`);
    }

    const invocations = [
      ['/status', /Board status/],
      ['/blocked kanbann', /card-blocked/],
      ['/stalled kanbann', /card-alpha/],
      ['/card kanbann:card-alpha', /kanbann:card-alpha/],
      ['/logs kanbann:card-alpha', /Logs: kanbann:card-alpha/],
      ['/metrics kanbann', /Metrics: kanbann/],
      ['/health', /Health: ok/],
    ];
    for (const [text, pattern] of invocations) {
      const idx = stub.calls.length;
      const res = await postWebhook(app, text);
      assert.equal(res.status, 200);
      assert.equal(stub.calls.length, idx + 1, `expected sendMessage for ${text}`);
      assert.ok(stub.calls[idx].body.text.length <= TELEGRAM_TEXT_LIMIT);
      assert.match(stub.calls[idx].body.text, pattern);
    }
  });
});
