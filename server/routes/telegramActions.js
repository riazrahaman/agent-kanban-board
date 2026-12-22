/**
 * Safe Telegram bot actions & inline-keyboard callback handlers.
 *
 * Caller identity for every action:
 *   { id: 'tg:<user_id>', agent_id: 'tg:<user_id>', role: 'human',
 *     privileged: true, adminCredential: false, harness: 'agy' }
 *
 * `adminCredential: false` ensures NO destructive operation (delete, purge,
 * hard-delete) can ever succeed through this surface. Destructive commands
 * are never registered here and remain unconditionally refused in
 * `telegramWebhook.js`.
 *
 * Registered callbacks:
 *   unblock:<project>:<id>[:<version>]   Unblock a BLOCKED card -> READY
 *   logs:<project>:<id>                  Send last 5 logs (HTML-escaped, <= 4096)
 *
 * Registered commands:
 *   /unblock <project:id> [note]
 *   /block <project:id> <reason>
 *   /comment <project:id> <text>
 *   /assign <project:id> <agent>
 *   /priority <project:id> high|medium|low
 *   /backup
 *
 * Reply-to-alert:
 *   Replying with non-command text to a bot alert message appends a comment
 *   to the referenced card (resolved via bounded message_id map or fallback
 *   card-ref parsing from the replied message text).
 */
import * as defaultStore from '../store.js';
import { runBackupNow as defaultRunBackupNow } from '../store/backups.js';
import { lookupAlertMessage, resolveCallbackRef } from '../notifier.js';
import {
  escapeHtml,
  formatLogsFromTask,
  parseCardRef,
  truncateTelegramText,
} from './telegramCommands.js';
import {
  registerCallbackHandler,
  registerCommandHandler,
  registerMessageHandler,
} from './telegramWebhook.js';

export const ACTION_COMMAND_NAMES = [
  'unblock',
  'block',
  'comment',
  'assign',
  'priority',
  'backup',
];

const VALID_PRIORITIES = new Set(['high', 'medium', 'low']);
const INLINE_LOG_LIMIT = 5;

/**
 * Build the caller object for Telegram-originated mutations.
 * Explicitly sets `adminCredential: false` so destructive operations are impossible.
 */
export function makeTelegramCaller(userId) {
  const id = `tg:${userId}`;
  return {
    id,
    agent_id: id,
    role: 'human',
    privileged: true,
    adminCredential: false,
    harness: 'agy',
  };
}

function knownProjects(store) {
  const summaries = typeof store.getProjectSummaries === 'function'
    ? store.getProjectSummaries()
    : [];
  return new Set(summaries.map((s) => s.project).filter(Boolean));
}

function emitActionAudit(ctx, { project, taskId, reason }) {
  const emit = ctx.emitAudit || ctx.store?.emitAudit || defaultStore.emitAudit;
  if (typeof emit !== 'function') return;
  try {
    const ts = typeof ctx.now === 'function' ? new Date(ctx.now()).toISOString() : new Date().toISOString();
    emit({
      ts,
      kind: 'telegram_action',
      project: project || 'telegram',
      task: taskId || null,
      prev: null,
      actor: ctx.actor,
      reason,
    });
  } catch {/* audit failure must never crash action handling */}
}

function formatUtcIso(nowFn) {
  const ms = typeof nowFn === 'function' ? nowFn() : Date.now();
  return new Date(ms).toISOString().replace('T', ' ').replace(/\.\d+Z$/, ' UTC');
}

function resolveTask(store, rawRef, usage) {
  const parsed = parseCardRef(rawRef, store);
  if (!parsed.ok) {
    return {
      ok: false,
      error: parsed.reason === 'missing' ? `Usage: <code>${escapeHtml(usage)}</code>` : parsed.message,
    };
  }
  const known = knownProjects(store);
  if (known.size > 0 && !known.has(parsed.project)) {
    return { ok: false, error: `Unknown project: <code>${escapeHtml(parsed.project)}</code>` };
  }
  const task = typeof store.getTask === 'function' ? store.getTask(parsed.id, parsed.project) : null;
  if (!task) {
    return {
      ok: false,
      error: `Card not found: <code>${escapeHtml(parsed.project)}:${escapeHtml(parsed.id)}</code>`,
    };
  }
  return { ok: true, project: parsed.project, id: parsed.id, task };
}

/**
 * Parse `payload` after `<prefix>:` from callback_data.
 * Supports:
 *   #<16-hex>                        (resolved from notifier short-ref map)
 *   <project>:<id>
 *   <project>:<id>:<version>
 */
export function parseCallbackPayload(payload) {
  const raw = typeof payload === 'string' ? payload.trim() : '';
  if (!raw) return null;
  if (raw.startsWith('#')) {
    const resolved = resolveCallbackRef(raw);
    if (!resolved || !resolved.project || !resolved.id) return null;
    return {
      project: resolved.project,
      id: resolved.id,
      version: Number.isInteger(resolved.version) ? resolved.version : null,
    };
  }
  const parts = raw.split(':');
  if (parts.length < 2 || parts.length > 3) return null;
  const project = parts[0].trim();
  const id = parts[1].trim();
  if (!project || !id) return null;
  let version = null;
  if (parts.length === 3 && parts[2].trim() !== '') {
    if (!/^\d+$/.test(parts[2].trim())) return null;
    version = Number(parts[2].trim());
  }
  return { project, id, version };
}

/**
 * Fallback parser for reply-to-alert when the message_id is not in the
 * bounded in-memory map (e.g. after a server restart).
 */
export function parseCardRefFromText(text) {
  if (typeof text !== 'string' || !text.trim()) return null;

  // Match explicit `Ref: <project>:<id>` (with optional HTML tags).
  const refLine = /Ref:\s*(?:<[^>]+>)*([a-zA-Z0-9._-]+):([a-zA-Z0-9._-]+)/i.exec(text);
  if (refLine) return { project: refLine[1], id: refLine[2] };

  // Match `Project: <project>` + `Task: <id>` lines from notifier alerts.
  const projMatch = /Project:\s*(?:<[^>]+>)*([a-zA-Z0-9._-]+)/i.exec(text);
  const taskMatch = /Task:\s*(?:<[^>]+>)*([a-zA-Z0-9._-]+)/i.exec(text);
  if (projMatch && taskMatch) {
    return { project: projMatch[1], id: taskMatch[1] };
  }

  return null;
}

// ---------------------------------------------------------------------------
// Callback query handlers
// ---------------------------------------------------------------------------

export async function handleUnblockCallback(ctx) {
  const store = ctx.store || defaultStore;
  const ref = parseCallbackPayload(ctx.payload);
  if (!ref) {
    await ctx.answerCallback('Invalid unblock button payload.', true);
    return;
  }

  const task = typeof store.getTask === 'function' ? store.getTask(ref.id, ref.project) : null;
  if (!task) {
    await ctx.answerCallback(`Card not found: ${ref.project}:${ref.id}`, true);
    return;
  }

  // Stale-tap protection: check live status FIRST before attempting any write.
  if (task.status !== 'BLOCKED') {
    await ctx.answerCallback(`Already in ${task.status}`, true);
    return;
  }

  if (ref.version !== null && task.version !== ref.version) {
    await ctx.answerCallback(`Version conflict (card is now v${task.version})`, true);
    return;
  }

  const caller = makeTelegramCaller(ctx.userId);
  const result = await store.unblockTask(ref.id, {
    caller,
    project: ref.project,
    expected_version: task.version,
    reason: 'Unblocked via Telegram button',
  });

  if (result?.error) {
    await ctx.answerCallback(result.error.slice(0, 180), true);
    return;
  }

  emitActionAudit(ctx, {
    project: ref.project,
    taskId: ref.id,
    reason: 'unblock_callback',
  });

  const tsUtc = formatUtcIso(ctx.now);
  await ctx.answerCallback(`Unblocked ${ref.project}:${ref.id} -> READY`);

  if (ctx.messageId !== undefined && ctx.messageId !== null && typeof ctx.editMessage === 'function') {
    const baseText = typeof ctx.callbackQuery?.message?.text === 'string'
      ? escapeHtml(ctx.callbackQuery.message.text)
      : `<b>${escapeHtml(`${ref.project}:${ref.id}`)}</b>`;
    const suffix = `\n\n\u2705 Unblocked to <b>READY</b> by <code>${escapeHtml(ctx.actor)}</code> at ${escapeHtml(tsUtc)}`;
    const updated = truncateTelegramText(baseText + suffix);
    await ctx.editMessage(ctx.messageId, updated, {
      replyMarkup: { inline_keyboard: [] },
    });
  }
}

export async function handleLogsCallback(ctx) {
  const store = ctx.store || defaultStore;
  const ref = parseCallbackPayload(ctx.payload);
  if (!ref) {
    await ctx.answerCallback('Invalid logs button payload.', true);
    return;
  }

  const task = typeof store.getTask === 'function' ? store.getTask(ref.id, ref.project) : null;
  if (!task) {
    await ctx.answerCallback(`Card not found: ${ref.project}:${ref.id}`, true);
    return;
  }

  const text = formatLogsFromTask(task, INLINE_LOG_LIMIT);
  await ctx.send(text);
  await ctx.answerCallback(`Sent last ${Math.min(INLINE_LOG_LIMIT, Array.isArray(task.agent_logs) ? task.agent_logs.length : 0)} logs`);
}

// ---------------------------------------------------------------------------
// Safe action slash commands
// ---------------------------------------------------------------------------

export async function handleUnblockCommand(ctx) {
  const store = ctx.store || defaultStore;
  const resolved = resolveTask(store, ctx.args?.[0], '/unblock <project:id> [note]');
  if (!resolved.ok) {
    await ctx.send(resolved.error);
    return;
  }
  const { project, id, task } = resolved;
  if (task.status !== 'BLOCKED') {
    await ctx.send(`Card <code>${escapeHtml(`${project}:${id}`)}</code> is already in <b>${escapeHtml(task.status)}</b>.`);
    return;
  }
  const note = (ctx.args || []).slice(1).join(' ').trim() || 'Unblocked via Telegram command';
  const caller = makeTelegramCaller(ctx.userId);
  const result = await store.unblockTask(id, {
    caller,
    project,
    expected_version: task.version,
    reason: note,
  });
  if (result?.error) {
    await ctx.send(`Failed to unblock: ${escapeHtml(result.error)}`);
    return;
  }
  emitActionAudit(ctx, { project, taskId: id, reason: 'command:/unblock' });
  await ctx.send(
    `Unblocked <code>${escapeHtml(`${project}:${id}`)}</code> \u2192 <b>READY</b> by <code>${escapeHtml(ctx.actor)}</code>.`,
  );
}

export async function handleBlockCommand(ctx) {
  const store = ctx.store || defaultStore;
  const resolved = resolveTask(store, ctx.args?.[0], '/block <project:id> <reason>');
  if (!resolved.ok) {
    await ctx.send(resolved.error);
    return;
  }
  const reason = (ctx.args || []).slice(1).join(' ').trim();
  if (!reason) {
    await ctx.send('Usage: <code>/block &lt;project:id&gt; &lt;reason&gt;</code>');
    return;
  }
  const { project, id, task } = resolved;
  const caller = makeTelegramCaller(ctx.userId);
  const result = await store.patchTask(
    id,
    { status: 'BLOCKED', expected_version: task.version },
    { caller, project },
  );
  if (result?.error) {
    await ctx.send(`Failed to block: ${escapeHtml(result.error)}`);
    return;
  }
  if (typeof store.appendLog === 'function') {
    await store.appendLog(id, ctx.actor, `Blocked via Telegram: ${reason}`, project, { caller });
  }
  emitActionAudit(ctx, { project, taskId: id, reason: 'command:/block' });
  await ctx.send(
    `Blocked <code>${escapeHtml(`${project}:${id}`)}</code> by <code>${escapeHtml(ctx.actor)}</code>: ${escapeHtml(reason)}`,
  );
}

export async function handleCommentCommand(ctx) {
  const store = ctx.store || defaultStore;
  const resolved = resolveTask(store, ctx.args?.[0], '/comment <project:id> <text>');
  if (!resolved.ok) {
    await ctx.send(resolved.error);
    return;
  }
  const text = (ctx.args || []).slice(1).join(' ').trim();
  if (!text) {
    await ctx.send('Usage: <code>/comment &lt;project:id&gt; &lt;text&gt;</code>');
    return;
  }
  const { project, id } = resolved;
  const caller = makeTelegramCaller(ctx.userId);
  const result = await store.addComment(id, ctx.actor, text, project, { caller });
  if (result?.error) {
    await ctx.send(`Failed to add comment: ${escapeHtml(result.error)}`);
    return;
  }
  emitActionAudit(ctx, { project, taskId: id, reason: 'command:/comment' });
  await ctx.send(
    `Comment added to <code>${escapeHtml(`${project}:${id}`)}</code> by <code>${escapeHtml(ctx.actor)}</code>.`,
  );
}

export async function handleAssignCommand(ctx) {
  const store = ctx.store || defaultStore;
  const resolved = resolveTask(store, ctx.args?.[0], '/assign <project:id> <agent>');
  if (!resolved.ok) {
    await ctx.send(resolved.error);
    return;
  }
  const agent = (ctx.args?.[1] || '').trim();
  if (!agent || ctx.args.length > 2) {
    await ctx.send('Usage: <code>/assign &lt;project:id&gt; &lt;agent&gt;</code>');
    return;
  }
  const { project, id, task } = resolved;
  const caller = makeTelegramCaller(ctx.userId);
  const result = await store.patchTask(
    id,
    { assigned_agent: agent, expected_version: task.version },
    { caller, project },
  );
  if (result?.error) {
    await ctx.send(`Failed to assign: ${escapeHtml(result.error)}`);
    return;
  }
  emitActionAudit(ctx, { project, taskId: id, reason: `command:/assign:${agent}` });
  await ctx.send(
    `Assigned <code>${escapeHtml(`${project}:${id}`)}</code> to <code>${escapeHtml(agent)}</code> by <code>${escapeHtml(ctx.actor)}</code>.`,
  );
}

export async function handlePriorityCommand(ctx) {
  const store = ctx.store || defaultStore;
  const resolved = resolveTask(store, ctx.args?.[0], '/priority <project:id> high|medium|low');
  if (!resolved.ok) {
    await ctx.send(resolved.error);
    return;
  }
  const priority = (ctx.args?.[1] || '').trim().toLowerCase();
  if (!VALID_PRIORITIES.has(priority)) {
    await ctx.send('Invalid priority. Use one of: <code>high</code>, <code>medium</code>, <code>low</code>.');
    return;
  }
  const { project, id, task } = resolved;
  const caller = makeTelegramCaller(ctx.userId);
  const result = await store.patchTask(
    id,
    { priority, expected_version: task.version },
    { caller, project },
  );
  if (result?.error) {
    await ctx.send(`Failed to update priority: ${escapeHtml(result.error)}`);
    return;
  }
  emitActionAudit(ctx, { project, taskId: id, reason: `command:/priority:${priority}` });
  await ctx.send(
    `Set priority of <code>${escapeHtml(`${project}:${id}`)}</code> to <b>${escapeHtml(priority)}</b> by <code>${escapeHtml(ctx.actor)}</code>.`,
  );
}

export async function handleBackupCommand(ctx) {
  const runBackup = ctx.runBackupNow || ctx.store?.runBackupNow || defaultRunBackupNow;
  if (typeof runBackup !== 'function') {
    await ctx.send('Backup runner is unavailable.');
    return;
  }
  try {
    const dest = await runBackup();
    emitActionAudit(ctx, { project: 'system', taskId: null, reason: 'command:/backup' });
    const label = typeof dest === 'string' && dest ? 'snapshot created' : 'completed';
    await ctx.send(`Backup ${escapeHtml(label)} (requested by <code>${escapeHtml(ctx.actor)}</code>).`);
  } catch (err) {
    const msg = err && err.message ? err.message : 'backup failed';
    await ctx.send(`Backup failed: ${escapeHtml(msg)}`);
  }
}

// ---------------------------------------------------------------------------
// Reply-to-alert comment handler
// ---------------------------------------------------------------------------

export async function handleReplyToAlert(ctx) {
  const replyMsg = ctx.replyToMessage;
  if (!replyMsg) return false;

  const text = typeof ctx.rawText === 'string' ? ctx.rawText.trim() : '';
  if (!text || text.startsWith('/')) return false;

  const ref =
    lookupAlertMessage(replyMsg.message_id) ||
    parseCardRefFromText(replyMsg.text);
  if (!ref) return false;

  const store = ctx.store || defaultStore;
  const task = typeof store.getTask === 'function' ? store.getTask(ref.id, ref.project) : null;
  if (!task) {
    await ctx.send(`Reply ignored: card <code>${escapeHtml(`${ref.project}:${ref.id}`)}</code> not found.`);
    return true;
  }

  const caller = makeTelegramCaller(ctx.userId);
  const result = await store.addComment(ref.id, ctx.actor, text, ref.project, { caller });
  if (result?.error) {
    await ctx.send(`Failed to add reply comment: ${escapeHtml(result.error)}`);
    return true;
  }

  emitActionAudit(ctx, {
    project: ref.project,
    taskId: ref.id,
    reason: 'reply_to_alert_comment',
  });
  await ctx.send(
    `Comment added to <code>${escapeHtml(`${ref.project}:${ref.id}`)}</code> from reply by <code>${escapeHtml(ctx.actor)}</code>.`,
  );
  return true;
}

// ---------------------------------------------------------------------------
// Registration helper
// ---------------------------------------------------------------------------

/**
 * Register all safe Telegram action commands, inline-button callbacks, and the
 * reply-to-alert message handler. Returns a single unregister function.
 */
export function registerActionCommands(
  registerCmd = registerCommandHandler,
  registerCb = registerCallbackHandler,
  registerMsg = registerMessageHandler,
) {
  const unregisters = [
    registerCmd('unblock', handleUnblockCommand),
    registerCmd('block', handleBlockCommand),
    registerCmd('comment', handleCommentCommand),
    registerCmd('assign', handleAssignCommand),
    registerCmd('priority', handlePriorityCommand),
    registerCmd('backup', handleBackupCommand),
    registerCb('unblock', handleUnblockCallback),
    registerCb('logs', handleLogsCallback),
    registerMsg(handleReplyToAlert),
  ];
  return () => {
    for (const unreg of unregisters) {
      if (typeof unreg === 'function') unreg();
    }
  };
}
