/**
 * Optional daily Telegram digest push.
 *
 * Controlled by literal env var `process.env.KANBAN_TELEGRAM_DIGEST_INTERVAL_MS`
 * (default `0` = disabled; invalid or negative values are treated as `0`).
 *
 * Design invariants:
 *   - Read-only, in-process via store/deploy-drift accessors (never over HTTP).
 *   - Started ONLY from `startServer()` in `server/server.js`, NEVER `createApp()`.
 *   - Calls `timer.unref()` so it never blocks graceful shutdown.
 *   - Never throws or leaks bot tokens.
 */
import * as defaultStore from './store.js';
import { deployDriftStatus as defaultDeployDriftStatus } from './deployDrift.js';
import {
  DEFAULT_TELEGRAM_API_URL,
  TELEGRAM_TEXT_LIMIT,
  isProductionRuntime,
  sendTelegramMessage,
} from './telegramSend.js';
import { escapeHtml, truncateTelegramText } from './routes/telegramCommands.js';

let digestTimer = null;

function parsePositiveIntervalMs(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return 0;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.floor(n);
}

/**
 * Resolve digest configuration from `env` (defaults to `process.env`).
 * All env vars are read literally from `process.env` so `gen-config-reference.mjs`
 * and `kanban.config.test.js` discover them.
 */
export function digestConfig(env = process.env) {
  const pick = (literal, key) => (env === process.env ? literal : env[key]);
  const intervalMs = parsePositiveIntervalMs(
    pick(process.env.KANBAN_TELEGRAM_DIGEST_INTERVAL_MS, 'KANBAN_TELEGRAM_DIGEST_INTERVAL_MS'),
  );
  const botToken = String(pick(process.env.KANBAN_TELEGRAM_BOT_TOKEN, 'KANBAN_TELEGRAM_BOT_TOKEN') ?? '').trim();
  const chatId = String(pick(process.env.KANBAN_TELEGRAM_CHAT_ID, 'KANBAN_TELEGRAM_CHAT_ID') ?? '').trim();
  const rawApiUrl = String(pick(process.env.KANBAN_TELEGRAM_API_URL, 'KANBAN_TELEGRAM_API_URL') ?? '').trim();
  const apiUrl = rawApiUrl && !isProductionRuntime(env)
    ? rawApiUrl.replace(/\/+$/, '')
    : DEFAULT_TELEGRAM_API_URL;
  return {
    enabled: intervalMs > 0 && Boolean(botToken && chatId),
    intervalMs,
    botToken,
    chatId,
    apiUrl,
  };
}

/**
 * Build a concise HTML digest summarizing across projects:
 * DONE count, BLOCKED count (with block_kind breakdown), reclaim counts,
 * and deploy-drift status.
 */
export function buildDigestMessage({
  store = defaultStore,
  deployDriftStatus = defaultDeployDriftStatus,
  now = Date.now,
} = {}) {
  const nowMs = typeof now === 'function' ? now() : now;
  const tasks = typeof store.getTasks === 'function' ? store.getTasks() : [];
  const list = Array.isArray(tasks) ? tasks : [];

  const projects = new Set();
  let doneCount = 0;
  let blockedCount = 0;
  const blockKinds = new Map();
  let reclaimTotal = 0;
  let reclaimedCards = 0;

  for (const t of list) {
    projects.add(t.project || 'default');
    if (t.status === 'DONE') doneCount += 1;
    if (t.status === 'BLOCKED') {
      blockedCount += 1;
      const kind = t.block_kind ? String(t.block_kind) : 'unspecified';
      blockKinds.set(kind, (blockKinds.get(kind) || 0) + 1);
    }
    const rc = Number.isInteger(t.reclaim_count) && t.reclaim_count > 0 ? t.reclaim_count : 0;
    if (rc > 0) {
      reclaimTotal += rc;
      reclaimedCards += 1;
    }
  }

  let driftLine = 'Deploy drift: unavailable';
  try {
    const drift = typeof deployDriftStatus === 'function' ? deployDriftStatus() : null;
    if (drift) {
      driftLine =
        `Deploy drift: <b>${escapeHtml(drift.status || 'unknown')}</b>` +
        (drift.latest_tag ? ` (latest: ${escapeHtml(drift.latest_tag)})` : '');
    }
  } catch {
    driftLine = 'Deploy drift: unavailable';
  }

  const stamp = new Date(nowMs).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
  const lines = [
    `<b>Daily Board Digest</b> (${escapeHtml(stamp)})`,
    `Projects: <b>${projects.size}</b> | Live cards: <b>${list.length}</b>`,
    `DONE: <b>${doneCount}</b>`,
    `BLOCKED: <b>${blockedCount}</b>`,
  ];

  if (blockedCount > 0 && blockKinds.size > 0) {
    const breakdown = [...blockKinds.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([kind, count]) => `${escapeHtml(kind)}: ${count}`)
      .join(', ');
    lines.push(`  Kinds: ${breakdown}`);
  }

  lines.push(
    `Reclaims: <b>${reclaimTotal}</b> (${reclaimedCards} card${reclaimedCards === 1 ? '' : 's'})`,
  );
  lines.push(driftLine);

  return truncateTelegramText(lines.join('\n'), TELEGRAM_TEXT_LIMIT);
}

/**
 * Send one digest message immediately using the configured bot token + chat id.
 * Never throws.
 */
export async function sendDigestOnce(opts = {}) {
  const cfg = digestConfig(opts.env || process.env);
  if (!cfg.botToken || !cfg.chatId) {
    return { ok: false, skipped: true, reason: 'unconfigured' };
  }
  const text = buildDigestMessage({
    store: opts.store || defaultStore,
    deployDriftStatus: opts.deployDriftStatus || defaultDeployDriftStatus,
    now: opts.now || Date.now,
  });
  return sendTelegramMessage({
    botToken: cfg.botToken,
    chatId: cfg.chatId,
    text,
    apiUrl: cfg.apiUrl,
    fetchImpl: opts.fetchImpl || globalThis.fetch,
    ...(opts.sleep ? { sleep: opts.sleep } : {}),
    now: opts.now || Date.now,
  });
}

/**
 * Start the periodic digest timer. Returns `null` when
 * `KANBAN_TELEGRAM_DIGEST_INTERVAL_MS <= 0` or when bot token / chat id are
 * missing. Always calls `timer.unref()` so it never keeps the process alive.
 */
export function startDigestTimer(opts = {}) {
  stopDigestTimer();
  const cfg = digestConfig(opts.env || process.env);
  if (!cfg.enabled) return null;

  digestTimer = setInterval(() => {
    sendDigestOnce(opts).catch(() => {
      // Never throw from a background timer.
    });
  }, cfg.intervalMs);

  if (typeof digestTimer.unref === 'function') {
    digestTimer.unref();
  }
  return digestTimer;
}

/**
 * Stop the periodic digest timer if running.
 */
export function stopDigestTimer() {
  if (digestTimer !== null) {
    clearInterval(digestTimer);
    digestTimer = null;
  }
}

/**
 * Returns true if the background digest timer is currently active.
 */
export function digestTimerRunning() {
  return digestTimer !== null;
}
