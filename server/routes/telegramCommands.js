/**
 * Read-only Telegram query commands for the inbound bot webhook.
 *
 * All data is read **in-process** via store/health accessors (never over HTTP),
 * so `KANBAN_READ_AUTH=token` cannot break any command. Commands perform zero
 * mutations to tasks or store state and never emit secrets or token values.
 *
 * Commands:
 *   /status [project]      live column counts
 *   /blocked [project]     BLOCKED cards with block_kind, age, and ref hint
 *   /stalled [project]     cards nearing stall/lease deadlines or waiting_until
 *   /card <project:id>     card summary (status, owner, harness, reclaims, etc.)
 *   /logs <project:id>     last 10 log entries (HTML-escaped, <= 4096 chars)
 *   /metrics [project]     active agents, done count, cycle time, reclaims
 *   /health                version, backup freshness, deploy drift, cred map
 */
import * as defaultStore from '../store.js';
import { VALID_STATUS_LIST, ACTIVE_STATUS_SET } from '../state-machine.js';
import { TELEGRAM_TEXT_LIMIT } from '../telegramSend.js';
import { APP_VERSION } from '../version.js';
import { deployDriftStatus as defaultDeployDriftStatus } from '../deployDrift.js';
import { checkCredentialCoverage } from '../utils/credentialMap.js';
import { parseProjectTokens as defaultParseProjectTokens } from '../middleware/auth.js';
import { registerCommandHandler } from './telegramWebhook.js';

export const QUERY_COMMAND_NAMES = [
  'status',
  'blocked',
  'stalled',
  'card',
  'logs',
  'metrics',
  'health',
];

const DEFAULT_LOG_LIMIT = 10;
const STALL_WARN_RATIO = 0.75;
const STALL_WARN_MIN_MS = 30 * 60 * 1000;
const LEASE_WARN_RATIO = 0.75;
const LEASE_WARN_MIN_MS = 15 * 60 * 1000;
const TRUNCATE_SUFFIX = '\n… (truncated)';
const HTML_VOID_TAGS = new Set(['br']);
const TELEGRAM_HTML_TAGS = new Set([
  'b', 'strong', 'i', 'em', 'u', 'ins', 's', 'strike', 'del',
  'code', 'pre', 'a', 'tg-spoiler', 'blockquote',
]);

/**
 * Escape untrusted text for safe inclusion in Telegram HTML messages.
 * Escapes &, <, >, and ".
 */
export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function findSafeCutIndex(str, maxLen) {
  if (maxLen <= 0) return 0;
  let cut = maxLen;
  // Do not split inside an HTML tag like `<code>` or `</a>`.
  const lastLt = str.lastIndexOf('<', cut - 1);
  const lastGt = str.lastIndexOf('>', cut - 1);
  if (lastLt > lastGt) cut = lastLt;

  // Do not split inside an HTML entity like `&amp;` or `&quot;`.
  const lastAmp = str.lastIndexOf('&', cut - 1);
  if (lastAmp !== -1 && lastAmp > str.lastIndexOf(';', cut - 1) && cut - lastAmp <= 10) {
    cut = lastAmp;
  }

  return Math.max(0, cut);
}

function unclosedHtmlTags(html) {
  const stack = [];
  const tagRe = /<\/?([a-zA-Z0-9-]+)(?:\s[^>]*)?>/g;
  let match;
  while ((match = tagRe.exec(html)) !== null) {
    const raw = match[0];
    const name = match[1].toLowerCase();
    if (!TELEGRAM_HTML_TAGS.has(name) || HTML_VOID_TAGS.has(name)) continue;
    if (raw.startsWith('</')) {
      for (let i = stack.length - 1; i >= 0; i -= 1) {
        if (stack[i] === name) {
          stack.splice(i, 1);
          break;
        }
      }
    } else if (!raw.endsWith('/>')) {
      stack.push(name);
    }
  }
  return stack;
}

/**
 * Truncate text to strictly <= `limit` characters (default 4096 for Telegram),
 * avoiding split HTML tags/entities and closing any open Telegram HTML tags.
 */
export function truncateTelegramText(text, limit = TELEGRAM_TEXT_LIMIT) {
  const str = String(text ?? '');
  const max = Number.isInteger(limit) && limit > 0 ? limit : TELEGRAM_TEXT_LIMIT;
  if (str.length <= max) return str;

  const suffix = max >= TRUNCATE_SUFFIX.length ? TRUNCATE_SUFFIX : '…'.slice(0, max);
  if (suffix.length >= max) return suffix.slice(0, max);

  let budget = max - suffix.length;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const cut = findSafeCutIndex(str, budget);
    const head = str.slice(0, cut);
    const closing = unclosedHtmlTags(head).reverse().map((tag) => `</${tag}>`).join('');
    const candidate = head + closing + suffix;
    if (candidate.length <= max) return candidate;
    const overflow = candidate.length - max;
    budget = Math.max(0, cut - overflow - 1);
    if (budget === 0) return suffix.slice(0, max);
  }
  return str.slice(0, Math.max(0, max - suffix.length)) + suffix;
}

function formatDuration(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return 'n/a';
  const abs = Math.abs(ms);
  if (abs < 1000) return `${Math.round(abs)}ms`;
  const secs = abs / 1000;
  if (secs < 60) return `${Math.round(secs)}s`;
  const mins = secs / 60;
  if (mins < 60) return `${Math.round(mins)}m`;
  const hours = mins / 60;
  if (hours < 48) return `${hours >= 10 ? Math.round(hours) : hours.toFixed(1)}h`;
  const days = hours / 24;
  return `${days >= 10 ? Math.round(days) : days.toFixed(1)}d`;
}

function formatAgeSince(iso, nowMs) {
  if (!iso) return 'unknown';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return 'unknown';
  return formatDuration(Math.max(0, nowMs - ts));
}

function parseMs(iso) {
  if (!iso || typeof iso !== 'string') return null;
  const ts = Date.parse(iso);
  return Number.isNaN(ts) ? null : ts;
}

function knownProjects(store) {
  const summaries = typeof store.getProjectSummaries === 'function'
    ? store.getProjectSummaries()
    : [];
  return new Set(summaries.map((s) => s.project).filter(Boolean));
}

function checkProjectArg(rawArg, store) {
  const project = typeof rawArg === 'string' ? rawArg.trim() : '';
  if (!project) return { project: null, error: null };
  if (typeof store.isValidProjectId === 'function' && !store.isValidProjectId(project)) {
    return { project: null, error: `Invalid project name: <code>${escapeHtml(project)}</code>` };
  }
  const known = knownProjects(store);
  if (!known.has(project)) {
    return { project: null, error: `Unknown project: <code>${escapeHtml(project)}</code>` };
  }
  return { project, error: null };
}

/**
 * Parse a `<project:id>` card reference strictly.
 */
export function parseCardRef(raw, store = defaultStore) {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (!value) {
    return { ok: false, reason: 'missing', message: 'Usage: <code>/card &lt;project:id&gt;</code>' };
  }
  const colonIdx = value.indexOf(':');
  if (colonIdx <= 0 || colonIdx !== value.lastIndexOf(':') || colonIdx === value.length - 1) {
    return {
      ok: false,
      reason: 'malformed',
      message: `Invalid card reference: <code>${escapeHtml(value)}</code>. Expected <code>&lt;project:id&gt;</code>.`,
    };
  }
  const project = value.slice(0, colonIdx).trim();
  const id = value.slice(colonIdx + 1).trim();
  if (!project || !id || /\s/.test(project) || /\s/.test(id)) {
    return {
      ok: false,
      reason: 'malformed',
      message: `Invalid card reference: <code>${escapeHtml(value)}</code>. Expected <code>&lt;project:id&gt;</code>.`,
    };
  }
  if (typeof store.isValidProjectId === 'function' && !store.isValidProjectId(project)) {
    return {
      ok: false,
      reason: 'malformed',
      message: `Invalid project name: <code>${escapeHtml(project)}</code>.`,
    };
  }
  if (typeof store.isValidTaskId === 'function' && !store.isValidTaskId(id)) {
    return {
      ok: false,
      reason: 'malformed',
      message: `Invalid card id: <code>${escapeHtml(id)}</code>.`,
    };
  }
  return { ok: true, project, id };
}

function getAllTasksSafe(store, project) {
  const list = typeof store.getTasks === 'function'
    ? store.getTasks(project || undefined)
    : [];
  return Array.isArray(list) ? list : [];
}

function enrichStall(store, task) {
  return typeof store.withStallFields === 'function' ? store.withStallFields(task) : task;
}

function cardRef(task) {
  return `${task.project || 'default'}:${task.id}`;
}

function lastLogEntry(task) {
  const logs = Array.isArray(task?.agent_logs) ? task.agent_logs : [];
  return logs.length > 0 ? logs[logs.length - 1] : null;
}

function harnessOf(task) {
  if (task?.last_actor?.harness) return task.last_actor.harness;
  if (task?.last_harness) return task.last_harness;
  if (task?.harness) return task.harness;
  return null;
}

function branchOf(task) {
  return task?.branch || task?.metadata?.branch || null;
}

function prLinkOf(task) {
  return task?.pr_url || task?.metadata?.pr_url || task?.metadata?.pr || null;
}

function shortSnippet(text, maxLen = 180) {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  return clean.slice(0, maxLen - 1) + '…';
}

// ---------------------------------------------------------------------------
// 1. /status [project]
// ---------------------------------------------------------------------------

export function formatStatus(rawProject, { store = defaultStore } = {}) {
  const { project, error } = checkProjectArg(rawProject, store);
  if (error) return truncateTelegramText(error);

  const tasks = getAllTasksSafe(store, project);
  const counts = Object.fromEntries(VALID_STATUS_LIST.map((s) => [s, 0]));
  const byProject = new Map();

  for (const t of tasks) {
    if (Object.prototype.hasOwnProperty.call(counts, t.status)) {
      counts[t.status] += 1;
    }
    const p = t.project || 'default';
    if (!byProject.has(p)) {
      byProject.set(p, { live: 0, done: 0, active: 0, blocked: 0 });
    }
    const entry = byProject.get(p);
    entry.live += 1;
    if (t.status === 'DONE') entry.done += 1;
    else if (t.status === 'BLOCKED') entry.blocked += 1;
    else if (ACTIVE_STATUS_SET.has(t.status)) entry.active += 1;
  }

  const lines = [];
  if (project) {
    lines.push(`<b>Status: ${escapeHtml(project)}</b> (${tasks.length} live)`);
  } else {
    lines.push(`<b>Board status</b> (${tasks.length} live across ${byProject.size} project${byProject.size === 1 ? '' : 's'})`);
  }

  const nonZero = VALID_STATUS_LIST.filter((s) => counts[s] > 0);
  if (nonZero.length === 0) {
    lines.push('No live cards.');
  } else {
    for (const s of nonZero) {
      lines.push(`• ${escapeHtml(s)}: <b>${counts[s]}</b>`);
    }
  }

  if (!project && byProject.size > 0) {
    lines.push('');
    lines.push('<b>By project</b>');
    const sorted = [...byProject.entries()].sort((a, b) => a[0].localeCompare(b[0]));
    for (const [p, s] of sorted) {
      const parts = [`live ${s.live}`];
      if (s.active > 0) parts.push(`active ${s.active}`);
      if (s.blocked > 0) parts.push(`blocked ${s.blocked}`);
      if (s.done > 0) parts.push(`done ${s.done}`);
      lines.push(`• <code>${escapeHtml(p)}</code>: ${parts.join(', ')}`);
    }
  }

  return truncateTelegramText(lines.join('\n'));
}

export async function handleStatusCommand(ctx) {
  const store = ctx.store || defaultStore;
  const text = formatStatus(ctx.args?.[0], { store });
  await ctx.send(text);
}

// ---------------------------------------------------------------------------
// 2. /blocked [project]
// ---------------------------------------------------------------------------

export function formatBlocked(rawProject, { store = defaultStore, now = Date.now } = {}) {
  const { project, error } = checkProjectArg(rawProject, store);
  if (error) return truncateTelegramText(error);

  const nowMs = typeof now === 'function' ? now() : now;
  const blocked = getAllTasksSafe(store, project)
    .filter((t) => t.status === 'BLOCKED')
    .sort((a, b) => {
      const ta = parseMs(a.blocked_at || a.updated || a.updated_at || a.created_at) ?? 0;
      const tb = parseMs(b.blocked_at || b.updated || b.updated_at || b.created_at) ?? 0;
      return ta - tb;
    });

  const scopeLabel = project ? ` (${escapeHtml(project)})` : '';
  if (blocked.length === 0) {
    return truncateTelegramText(`No blocked cards${scopeLabel}.`);
  }

  const lines = [`<b>Blocked cards${scopeLabel}</b> (${blocked.length})`];
  for (const t of blocked) {
    const age = formatAgeSince(t.blocked_at || t.updated || t.updated_at || t.created_at, nowMs);
    const meta = [`age ${age}`];
    if (t.block_kind) meta.unshift(`kind: ${escapeHtml(t.block_kind)}`);
    lines.push(
      `• <code>${escapeHtml(cardRef(t))}</code> — ${escapeHtml(t.title || t.id)} (${meta.join(', ')})`,
    );
    if (t.block_reason) {
      lines.push(`  ${escapeHtml(shortSnippet(t.block_reason, 120))}`);
    }
  }
  lines.push('');
  lines.push('Inspect with <code>/card &lt;project:id&gt;</code> or <code>/logs &lt;project:id&gt;</code>.');
  return truncateTelegramText(lines.join('\n'));
}

export async function handleBlockedCommand(ctx) {
  const store = ctx.store || defaultStore;
  const text = formatBlocked(ctx.args?.[0], { store, now: ctx.now });
  await ctx.send(text);
}

// ---------------------------------------------------------------------------
// 3. /stalled [project]
// ---------------------------------------------------------------------------

function stallReasonsForTask(task, nowMs) {
  const reasons = [];

  if (task.waiting_until) {
    const waitMs = parseMs(task.waiting_until);
    if (waitMs !== null) {
      const delta = waitMs - nowMs;
      if (delta >= 0) {
        reasons.push(`waiting ${formatDuration(delta)} (until ${escapeHtml(task.waiting_until)})`);
      } else {
        reasons.push(`wait expired ${formatDuration(-delta)} ago`);
      }
    }
  }

  const stallDeadlineMs = parseMs(task.stall_deadline_at);
  if (stallDeadlineMs !== null) {
    const remaining = stallDeadlineMs - nowMs;
    const windowMs = typeof task.stall_window_ms === 'number' && task.stall_window_ms > 0
      ? task.stall_window_ms
      : null;
    const warnThreshold = windowMs ? Math.max(windowMs * (1 - STALL_WARN_RATIO), 0) : STALL_WARN_MIN_MS;
    if (remaining <= 0) {
      reasons.push(`stalled ${formatDuration(-remaining)} ago`);
    } else if (remaining <= warnThreshold || remaining <= STALL_WARN_MIN_MS) {
      reasons.push(`stall in ${formatDuration(remaining)}`);
    }
  }

  const leaseIso = task.lease_expires_at || task.claim_expires_at || null;
  const leaseMs = parseMs(leaseIso);
  if (leaseMs !== null) {
    const remaining = leaseMs - nowMs;
    const leaseWindowMs = typeof task.claim_lease_ms === 'number' && task.claim_lease_ms > 0
      ? task.claim_lease_ms
      : typeof task.lease_window_ms === 'number' && task.lease_window_ms > 0
        ? task.lease_window_ms
        : null;
    const warnThreshold = leaseWindowMs
      ? Math.max(leaseWindowMs * (1 - LEASE_WARN_RATIO), 0)
      : LEASE_WARN_MIN_MS;
    if (remaining <= 0) {
      reasons.push(`lease expired ${formatDuration(-remaining)} ago`);
    } else if (remaining <= warnThreshold || remaining <= LEASE_WARN_MIN_MS) {
      reasons.push(`lease in ${formatDuration(remaining)}`);
    }
  }

  return reasons;
}

export function formatStalled(rawProject, { store = defaultStore, now = Date.now } = {}) {
  const { project, error } = checkProjectArg(rawProject, store);
  if (error) return truncateTelegramText(error);

  const nowMs = typeof now === 'function' ? now() : now;
  const items = [];

  for (const raw of getAllTasksSafe(store, project)) {
    if (raw.status === 'DONE') continue;
    const task = enrichStall(store, raw);
    const reasons = stallReasonsForTask(task, nowMs);
    if (reasons.length > 0) {
      items.push({ task, reasons });
    }
  }

  const scopeLabel = project ? ` (${escapeHtml(project)})` : '';
  if (items.length === 0) {
    return truncateTelegramText(`No stalled or expiring cards${scopeLabel}.`);
  }

  const lines = [`<b>Stalled / expiring cards${scopeLabel}</b> (${items.length})`];
  for (const { task, reasons } of items) {
    const owner = task.assigned_agent ? ` @${escapeHtml(task.assigned_agent)}` : '';
    lines.push(
      `• <code>${escapeHtml(cardRef(task))}</code> [${escapeHtml(task.status)}]${owner} — ${escapeHtml(task.title || task.id)}`,
    );
    lines.push(`  ${reasons.join(' | ')}`);
  }
  return truncateTelegramText(lines.join('\n'));
}

export async function handleStalledCommand(ctx) {
  const store = ctx.store || defaultStore;
  const text = formatStalled(ctx.args?.[0], { store, now: ctx.now });
  await ctx.send(text);
}

// ---------------------------------------------------------------------------
// 4. /card <project:id>
// ---------------------------------------------------------------------------

function lookupCard(rawArg, store, commandName) {
  const ref = parseCardRef(rawArg, store);
  if (!ref.ok) {
    const msg = ref.reason === 'missing'
      ? `Usage: <code>/${escapeHtml(commandName)} &lt;project:id&gt;</code>`
      : ref.message;
    return { task: null, error: msg };
  }
  const known = knownProjects(store);
  if (known.size > 0 && !known.has(ref.project)) {
    return { task: null, error: `Unknown project: <code>${escapeHtml(ref.project)}</code>` };
  }
  const task = typeof store.getTask === 'function' ? store.getTask(ref.id, ref.project) : null;
  if (!task) {
    return {
      task: null,
      error: `Card not found: <code>${escapeHtml(ref.project)}:${escapeHtml(ref.id)}</code>`,
    };
  }
  return { task, error: null };
}

export function formatCard(rawArg, { store = defaultStore } = {}) {
  const { task, error } = lookupCard(rawArg, store, 'card');
  if (error) return truncateTelegramText(error);

  const lines = [
    `<b>${escapeHtml(cardRef(task))}</b>`,
    `Title: ${escapeHtml(task.title || task.id)}`,
    `Status: <b>${escapeHtml(task.status)}</b>${task.block_kind ? ` (block_kind: ${escapeHtml(task.block_kind)})` : ''}`,
    `Owner: ${task.assigned_agent ? `<code>${escapeHtml(task.assigned_agent)}</code>` : 'unassigned'}`,
  ];

  const harness = harnessOf(task);
  lines.push(`Harness: ${harness ? `<code>${escapeHtml(harness)}</code>` : 'n/a'}`);

  const reclaimCount = Number.isInteger(task.reclaim_count) ? task.reclaim_count : 0;
  const consec = Number.isInteger(task.consecutive_reclaims) ? task.consecutive_reclaims : null;
  lines.push(
    consec !== null
      ? `Reclaims: ${reclaimCount} (consecutive: ${consec})`
      : `Reclaims: ${reclaimCount}`,
  );

  const branch = branchOf(task);
  if (branch) lines.push(`Branch: <code>${escapeHtml(branch)}</code>`);

  const pr = prLinkOf(task);
  if (pr) lines.push(`PR: ${escapeHtml(String(pr))}`);

  const last = lastLogEntry(task);
  if (last) {
    const who = last.agent_id ? `[${escapeHtml(last.agent_id)}] ` : '';
    const msg = shortSnippet(last.message ?? last.msg ?? '', 220);
    lines.push(`Last log: ${who}${escapeHtml(msg)}`);
  }

  return truncateTelegramText(lines.join('\n'));
}

export async function handleCardCommand(ctx) {
  const store = ctx.store || defaultStore;
  const text = formatCard(ctx.args?.[0], { store });
  await ctx.send(text);
}

// ---------------------------------------------------------------------------
// 5. /logs <project:id>
// ---------------------------------------------------------------------------

export function formatLogsFromTask(task, limit = DEFAULT_LOG_LIMIT) {
  const rawLogs = Array.isArray(task?.agent_logs) ? task.agent_logs : [];
  if (rawLogs.length === 0) {
    return truncateTelegramText(`No logs for <code>${escapeHtml(cardRef(task))}</code>.`);
  }
  const slice = rawLogs.slice(-limit).reverse(); // newest-first
  const lines = [
    `<b>Logs: ${escapeHtml(cardRef(task))}</b> (last ${slice.length} of ${rawLogs.length})`,
  ];
  for (const entry of slice) {
    const ts = entry.timestamp || entry.ts || '';
    const shortTs = typeof ts === 'string' && ts.length >= 16 ? ts.slice(0, 16).replace('T', ' ') : ts;
    const who = entry.agent_id || 'unknown';
    const msg = entry.message ?? entry.msg ?? '';
    lines.push(
      `• <code>${escapeHtml(shortTs || 'n/a')}</code> <b>${escapeHtml(who)}</b>: ${escapeHtml(msg)}`,
    );
  }
  return truncateTelegramText(lines.join('\n'));
}

export async function formatLogs(rawArg, { store = defaultStore, limit = DEFAULT_LOG_LIMIT } = {}) {
  const { task, error } = lookupCard(rawArg, store, 'logs');
  if (error) return truncateTelegramText(error);
  return formatLogsFromTask(task, limit);
}

export async function handleLogsCommand(ctx) {
  const store = ctx.store || defaultStore;
  const text = await formatLogs(ctx.args?.[0], { store });
  await ctx.send(text);
}

// ---------------------------------------------------------------------------
// 6. /metrics [project]
// ---------------------------------------------------------------------------

export function formatMetrics(rawProject, { store = defaultStore } = {}) {
  const { project, error } = checkProjectArg(rawProject, store);
  if (error) return truncateTelegramText(error);

  const metrics = typeof store.getMetrics === 'function'
    ? store.getMetrics(project || undefined)
    : null;
  if (!metrics || !metrics.aggregate) {
    return truncateTelegramText('Metrics unavailable.');
  }

  const target = project && Array.isArray(metrics.projects) && metrics.projects.length === 1
    ? metrics.projects[0]
    : metrics.aggregate;

  const title = project ? `Metrics: ${escapeHtml(project)}` : 'Portfolio metrics';
  const agents = Array.isArray(target.active_agents) ? target.active_agents : [];
  const agentList = agents.length > 0 ? ` (${agents.map(escapeHtml).join(', ')})` : '';
  const ct = target.cycle_time || {};
  const lines = [
    `<b>${title}</b>`,
    `Active agents: <b>${target.active_agent_count ?? agents.length}</b>${agentList}`,
    `Done: <b>${target.done_count ?? 0}</b> live` +
      (target.archived_count ? ` (${target.completed_count ?? target.done_count ?? 0} incl. archived)` : ''),
    `Cycle time: median <b>${formatDuration(ct.median_ms)}</b> | p90 <b>${formatDuration(ct.p90_ms)}</b>` +
      (ct.count ? ` (n=${ct.count})` : ''),
    `Reclaims: <b>${target.reclaim_count ?? 0}</b> (${target.reclaimed_task_count ?? 0} card${target.reclaimed_task_count === 1 ? '' : 's'})`,
  ];
  if (target.claim_contention && target.claim_contention.conflicts > 0) {
    lines.push(`Claim contention: <b>${target.claim_contention.conflicts}</b> (since boot)`);
  }
  return truncateTelegramText(lines.join('\n'));
}

export async function handleMetricsCommand(ctx) {
  const store = ctx.store || defaultStore;
  const text = formatMetrics(ctx.args?.[0], { store });
  await ctx.send(text);
}

// ---------------------------------------------------------------------------
// 7. /health
// ---------------------------------------------------------------------------

export function formatHealth({
  store = defaultStore,
  version = APP_VERSION,
  deployDriftStatus = defaultDeployDriftStatus,
  parseProjectTokens = defaultParseProjectTokens,
  now = Date.now,
} = {}) {
  const nowMs = typeof now === 'function' ? now() : now;
  const loaded = typeof store.isStoreLoaded === 'function' ? store.isStoreLoaded() : false;
  const liveCount = typeof store.getTaskCount === 'function' ? store.getTaskCount() : 0;
  const reaperEnabled = typeof store.isReaperEnabled === 'function' ? store.isReaperEnabled() : false;
  const reaperRunning = typeof store.isReaperRunning === 'function' ? store.isReaperRunning() : false;
  const overall = loaded && reaperEnabled ? 'ok' : 'degraded';

  const backup = typeof store.backupStatus === 'function' ? store.backupStatus() : null;
  let backupLine = 'Backup: unavailable';
  if (backup) {
    const fresh = backup.last_backup_at
      ? `${formatAgeSince(backup.last_backup_at, nowMs)} ago (${escapeHtml(backup.last_backup_at)})`
      : 'none';
    backupLine = `Backup: ${backup.enabled ? 'enabled' : 'disabled'} | running=${Boolean(backup.running)} | count=${backup.backup_count ?? 0} | last=${fresh}`;
  }

  let drift = null;
  try {
    drift = typeof deployDriftStatus === 'function' ? deployDriftStatus() : null;
  } catch {
    drift = null;
  }
  const driftLine = drift
    ? `Deploy drift: <b>${escapeHtml(drift.status || 'unknown')}</b>` +
      (drift.latest_tag ? ` (latest: ${escapeHtml(drift.latest_tag)})` : '') +
      (drift.reason ? ` [${escapeHtml(drift.reason)}]` : '')
    : 'Deploy drift: unavailable';

  let credLine = 'Credential map: unavailable';
  try {
    const projects = typeof store.getProjectSummaries === 'function'
      ? store.getProjectSummaries().map((s) => s.project)
      : [];
    const cov = checkCredentialCoverage(projects, parseProjectTokens());
    credLine = `Credential map: <b>${escapeHtml(cov.status)}</b> (covered=${cov.covered.length}, missing=${cov.missing.length}, extra=${cov.extra.length}, bound=${cov.credentials_bound}/${cov.credentials_total})`;
  } catch {
    credLine = 'Credential map: unavailable';
  }

  const lines = [
    `<b>Health: ${escapeHtml(overall)}</b>`,
    `Version: <code>${escapeHtml(version)}</code>`,
    `Store: loaded=${Boolean(loaded)} | live=${liveCount}`,
    `Reaper: enabled=${Boolean(reaperEnabled)} | running=${Boolean(reaperRunning)}`,
    backupLine,
    driftLine,
    credLine,
  ];
  return truncateTelegramText(lines.join('\n'));
}

export async function handleHealthCommand(ctx) {
  const store = ctx.store || defaultStore;
  const text = formatHealth({
    store,
    version: ctx.version || APP_VERSION,
    deployDriftStatus: ctx.deployDriftStatus || defaultDeployDriftStatus,
    parseProjectTokens: ctx.parseProjectTokens || defaultParseProjectTokens,
    now: ctx.now,
  });
  await ctx.send(text);
}

// ---------------------------------------------------------------------------
// Registration helper
// ---------------------------------------------------------------------------

/**
 * Register all 7 read-only query commands with the Telegram webhook router.
 * Returns a single function that unregisters all registered handlers.
 */
export function registerQueryCommands(registerFn = registerCommandHandler) {
  const unregisters = [
    registerFn('status', handleStatusCommand),
    registerFn('blocked', handleBlockedCommand),
    registerFn('stalled', handleStalledCommand),
    registerFn('card', handleCardCommand),
    registerFn('logs', handleLogsCommand),
    registerFn('metrics', handleMetricsCommand),
    registerFn('health', handleHealthCommand),
  ];
  return () => {
    for (const unreg of unregisters) {
      if (typeof unreg === 'function') unreg();
    }
  };
}
