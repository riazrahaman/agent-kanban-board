import express from 'express';
import {
  DEFAULT_TELEGRAM_API_URL,
  answerCallbackQuery,
  editTelegramMessageText,
  htmlEscape,
  isProductionRuntime,
  scrubSecret,
  sendTelegramMessage,
} from '../telegramSend.js';
import { tokensMatch } from '../utils/constantTime.js';
import { emitAudit as defaultEmitAudit } from '../store.js';
import * as storeModule from '../store.js';

/**
 * Inbound Telegram Bot webhook (`/api/telegram/webhook`).
 *
 * Mounted in server.js BEFORE auth/rate-limit middleware because Telegram
 * cannot present a board bearer token. Instead it enforces its own strict
 * security gates:
 *   1. Fail-closed: returns 404 unless ALL four required env vars are set:
 *        KANBAN_TELEGRAM_BOT_TOKEN
 *        KANBAN_TELEGRAM_CHAT_ID
 *        KANBAN_TELEGRAM_WEBHOOK_SECRET
 *        KANBAN_TELEGRAM_ALLOWED_USER_IDS
 *   2. Constant-time check of `X-Telegram-Bot-Api-Secret-Token` against
 *      `KANBAN_TELEGRAM_WEBHOOK_SECRET` (401 on missing/mismatch).
 *   3. Both `chat.id` === `KANBAN_TELEGRAM_CHAT_ID` AND `from.id` ∈
 *      `KANBAN_TELEGRAM_ALLOWED_USER_IDS` for both `message` and
 *      `callback_query` updates. Unauthorized chats/users receive 200
 *      `{ ok: true, ignored: true }` so Telegram does not retry-storm.
 *   4. Destructive commands (`/delete`, `/purge`, `/hard-delete`, `/rm`) are
 *      always refused with a clear message and never dispatched to handlers.
 *   5. Accepted commands and callbacks emit an audit entry with
 *      `actor: "tg:<user_id>"`.
 *
 * Local stub override: `KANBAN_TELEGRAM_API_URL` is honored only outside
 * production (`!isProductionRuntime(env)`).
 */

export const DESTRUCTIVE_COMMANDS = new Set([
  'delete',
  'purge',
  'hard-delete',
  'hard_delete',
  'rm',
]);

const registeredCommandHandlers = new Map();
const registeredCallbackHandlers = new Map();
let registeredMessageHandler = null;

/**
 * Parse a comma-separated list of numeric Telegram user IDs into a Set of
 * normalized digit strings. Non-numeric and empty entries are ignored.
 */
export function parseAllowedUserIds(raw) {
  const out = new Set();
  if (typeof raw !== 'string') return out;
  for (const part of raw.split(',')) {
    const trimmed = part.trim();
    if (/^\d+$/.test(trimmed)) out.add(trimmed);
  }
  return out;
}

/**
 * Resolve Telegram webhook configuration from `env` (defaults to `process.env`).
 * All env vars are read literally from `process.env` so `gen-config-reference.mjs`
 * and `kanban.config.test.js` discover them.
 */
export function telegramWebhookConfig(env = process.env) {
  const pick = (literal, key) => (env === process.env ? literal : env[key]);
  const botToken = String(pick(process.env.KANBAN_TELEGRAM_BOT_TOKEN, 'KANBAN_TELEGRAM_BOT_TOKEN') ?? '').trim();
  const chatId = String(pick(process.env.KANBAN_TELEGRAM_CHAT_ID, 'KANBAN_TELEGRAM_CHAT_ID') ?? '').trim();
  const webhookSecret = String(pick(process.env.KANBAN_TELEGRAM_WEBHOOK_SECRET, 'KANBAN_TELEGRAM_WEBHOOK_SECRET') ?? '').trim();
  const allowedUserIdsRaw = pick(process.env.KANBAN_TELEGRAM_ALLOWED_USER_IDS, 'KANBAN_TELEGRAM_ALLOWED_USER_IDS');
  const allowedUserIds = parseAllowedUserIds(allowedUserIdsRaw);
  const rawApiUrl = String(pick(process.env.KANBAN_TELEGRAM_API_URL, 'KANBAN_TELEGRAM_API_URL') ?? '').trim();
  const isProd = isProductionRuntime(env);
  const apiUrl = rawApiUrl && !isProd ? rawApiUrl.replace(/\/+$/, '') : DEFAULT_TELEGRAM_API_URL;
  const apiUrlIgnoredInProd = Boolean(rawApiUrl && isProd);
  const enabled = Boolean(botToken && chatId && webhookSecret && allowedUserIds.size > 0);
  return {
    enabled,
    botToken,
    chatId,
    webhookSecret,
    allowedUserIds,
    apiUrl,
    apiUrlIgnoredInProd,
  };
}

/**
 * Register a module-level slash-command handler (e.g. `status`, `ask`, `ready`).
 * Follow-up modules can plug commands in without modifying the router mount.
 */
export function registerCommandHandler(name, fn) {
  const key = String(name ?? '').trim().replace(/^\//, '').toLowerCase();
  if (!key) throw new Error('command name must be non-empty');
  if (typeof fn !== 'function') throw new Error(`handler for /${key} must be a function`);
  registeredCommandHandlers.set(key, fn);
  return () => {
    if (registeredCommandHandlers.get(key) === fn) registeredCommandHandlers.delete(key);
  };
}

/**
 * Register a module-level callback_query handler keyed by action prefix
 * (the substring before the first `:` in `callback_query.data`).
 */
export function registerCallbackHandler(prefix, fn) {
  const key = String(prefix ?? '').trim().toLowerCase();
  if (!key) throw new Error('callback prefix must be non-empty');
  if (typeof fn !== 'function') throw new Error(`callback handler for "${key}" must be a function`);
  registeredCallbackHandlers.set(key, fn);
  return () => {
    if (registeredCallbackHandlers.get(key) === fn) registeredCallbackHandlers.delete(key);
  };
}

/**
 * Register a module-level handler for non-command text messages (used for
 * reply-to-alert commenting). Return a cleanup function.
 */
export function registerMessageHandler(fn) {
  if (typeof fn !== 'function') throw new Error('message handler must be a function');
  registeredMessageHandler = fn;
  return () => {
    if (registeredMessageHandler === fn) registeredMessageHandler = null;
  };
}

/** Test helper: remove all module-level registered handlers. */
export function resetCommandHandlers() {
  registeredCommandHandlers.clear();
  registeredCallbackHandlers.clear();
  registeredMessageHandler = null;
}

function scrubAll(text, cfg) {
  let out = String(text ?? '');
  out = scrubSecret(out, cfg?.botToken);
  out = scrubSecret(out, cfg?.webhookSecret);
  return out;
}

function lookupHandler(mapOrObj, key) {
  if (!mapOrObj) return null;
  if (mapOrObj instanceof Map) return mapOrObj.get(key) || null;
  if (typeof mapOrObj === 'object' && Object.prototype.hasOwnProperty.call(mapOrObj, key)) {
    const fn = mapOrObj[key];
    return typeof fn === 'function' ? fn : null;
  }
  return null;
}

function parseCommand(rawText) {
  if (typeof rawText !== 'string') return null;
  const trimmed = rawText.trim();
  if (!trimmed.startsWith('/')) return null;
  const match = /^\/([a-zA-Z0-9_-]+)(?:@[a-zA-Z0-9_]+)?(?:\s+([\s\S]*))?$/.exec(trimmed);
  if (!match) return null;
  const command = match[1].toLowerCase();
  const argsText = (match[2] ?? '').trim();
  const args = argsText ? argsText.split(/\s+/) : [];
  return { command, args, argsText };
}

function collectCommandNames(injected) {
  const names = new Set(['ping', 'help']);
  for (const k of registeredCommandHandlers.keys()) names.add(k);
  if (injected instanceof Map) {
    for (const k of injected.keys()) names.add(String(k).toLowerCase());
  } else if (injected && typeof injected === 'object') {
    for (const k of Object.keys(injected)) names.add(k.toLowerCase());
  }
  return [...names].sort();
}

let warnedApiUrlInProd = false;

export function createTelegramWebhookRouter(deps = {}) {
  const router = express.Router();
  const getEnv = () => deps.env || process.env;
  const fetchImpl = deps.fetchImpl || globalThis.fetch;
  const sleep = deps.sleep;
  const now = deps.now || Date.now;
  const emitAudit = deps.emitAudit || defaultEmitAudit;
  const store = deps.store || storeModule;
  const warn = deps.warn || ((msg) => console.warn(msg));
  const injectedCommands = deps.commandHandlers || null;
  const injectedCallbacks = deps.callbackHandlers || null;

  const initialCfg = telegramWebhookConfig(getEnv());
  if (initialCfg.apiUrlIgnoredInProd && !warnedApiUrlInProd) {
    warnedApiUrlInProd = true;
    warn('[kanban telegram-webhook] KANBAN_TELEGRAM_API_URL is ignored in production; using https://api.telegram.org');
  }

  router.post('/', async (req, res) => {
    const cfg = telegramWebhookConfig(getEnv());

    // 1. Fail closed when any required configuration is missing.
    if (!cfg.enabled) {
      return res.status(404).json({ error: 'not_found' });
    }

    // 2. Constant-time webhook secret verification.
    const secretHeader = req.get('X-Telegram-Bot-Api-Secret-Token');
    if (typeof secretHeader !== 'string' || !tokensMatch(secretHeader, cfg.webhookSecret)) {
      warn('[kanban telegram-webhook] rejected request with missing or invalid secret token');
      return res.status(401).json({ error: 'unauthorized' });
    }

    const update = req.body && typeof req.body === 'object' ? req.body : {};
    const isCallback = Boolean(update.callback_query && typeof update.callback_query === 'object');
    const isMessage = Boolean(update.message && typeof update.message === 'object');

    if (!isCallback && !isMessage) {
      return res.status(200).json({ ok: true, ignored: true });
    }

    const rawChatId = isCallback
      ? update.callback_query.message?.chat?.id
      : update.message.chat?.id;
    const rawUserId = isCallback
      ? update.callback_query.from?.id
      : update.message.from?.id;
    const chatId = rawChatId !== undefined && rawChatId !== null ? String(rawChatId) : '';
    const userId = rawUserId !== undefined && rawUserId !== null ? String(rawUserId) : '';

    // 3. Enforce both chat.id and from.id allow-list.
    if (!chatId || chatId !== cfg.chatId || !userId || !cfg.allowedUserIds.has(userId)) {
      const safeChat = scrubAll(chatId || 'missing', cfg);
      const safeUser = scrubAll(userId || 'missing', cfg);
      warn(`[kanban telegram-webhook] ignored unauthorized update chat=${safeChat} user=${safeUser}`);
      return res.status(200).json({ ok: true, ignored: true });
    }

    const actor = `tg:${userId}`;
    const send = (text, opts = {}) =>
      sendTelegramMessage({
        botToken: cfg.botToken,
        chatId: opts.chatId ?? cfg.chatId,
        text,
        replyMarkup: opts.replyMarkup,
        apiUrl: cfg.apiUrl,
        fetchImpl,
        ...(sleep ? { sleep } : {}),
        now,
      });
    const answerCallback = (callbackQueryId, opts = {}) =>
      answerCallbackQuery({
        botToken: cfg.botToken,
        callbackQueryId,
        text: opts.text,
        showAlert: opts.showAlert,
        apiUrl: cfg.apiUrl,
        fetchImpl,
        ...(sleep ? { sleep } : {}),
        now,
      });
    const editMessage = (messageId, text, opts = {}) =>
      editTelegramMessageText({
        botToken: cfg.botToken,
        chatId: opts.chatId ?? cfg.chatId,
        messageId,
        text,
        replyMarkup: opts.replyMarkup,
        apiUrl: cfg.apiUrl,
        fetchImpl,
        ...(sleep ? { sleep } : {}),
        now,
      });

    if (isCallback) {
      const cb = update.callback_query;
      const data = typeof cb.data === 'string' ? cb.data : '';
      const prefix = data.split(':')[0].trim().toLowerCase();
      const payload = data.includes(':') ? data.slice(data.indexOf(':') + 1) : '';

      try {
        emitAudit({
          ts: new Date(now()).toISOString(),
          kind: 'telegram_callback',
          project: 'telegram',
          task: null,
          prev: null,
          actor,
          reason: `callback:${prefix || 'empty'}`,
        });
      } catch {/* audit must not break webhook handling */}

      const handler =
        lookupHandler(injectedCallbacks, prefix) ||
        lookupHandler(registeredCallbackHandlers, prefix);

      let answered = false;
      const trackedAnswer = async (textOrOpts, showAlert = false) => {
        answered = true;
        const opts = typeof textOrOpts === 'object' && textOrOpts !== null
          ? textOrOpts
          : { text: textOrOpts, showAlert };
        return answerCallback(cb.id, opts);
      };

      try {
        if (handler) {
          await handler({
            prefix,
            data,
            payload,
            callbackQuery: cb,
            messageId: cb.message?.message_id,
            update,
            chatId,
            userId,
            actor,
            config: cfg,
            send,
            answerCallback: trackedAnswer,
            editMessage,
            store,
            emitAudit,
            now,
            htmlEscape,
          });
        }
        if (!answered && cb.id) {
          await answerCallback(cb.id, handler ? {} : { text: 'No handler for this action.' });
        }
      } catch (err) {
        const msg = scrubAll(err && err.message ? err.message : 'callback handler error', cfg);
        warn(`[kanban telegram-webhook] callback handler error prefix=${scrubAll(prefix, cfg)}: ${msg}`);
      }
      return res.status(200).json({ ok: true });
    }

    // Message update
    const rawText = typeof update.message.text === 'string' ? update.message.text : '';
    const parsed = parseCommand(rawText);
    if (!parsed) {
      const msgHandler = deps.messageHandler || registeredMessageHandler;
      if (typeof msgHandler === 'function' && update.message.reply_to_message) {
        try {
          const handled = await msgHandler({
            rawText,
            message: update.message,
            replyToMessage: update.message.reply_to_message,
            update,
            chatId,
            userId,
            actor,
            config: cfg,
            send,
            answerCallback,
            editMessage,
            store,
            emitAudit,
            now,
            htmlEscape,
          });
          if (handled) return res.status(200).json({ ok: true, handled: true });
        } catch (err) {
          const msg = scrubAll(err && err.message ? err.message : 'message handler error', cfg);
          warn(`[kanban telegram-webhook] message handler error: ${msg}`);
        }
      }
      return res.status(200).json({ ok: true, ignored: true });
    }

    const { command, args, argsText } = parsed;

    // 4. Refuse destructive commands unconditionally.
    if (DESTRUCTIVE_COMMANDS.has(command)) {
      try {
        emitAudit({
          ts: new Date(now()).toISOString(),
          kind: 'telegram_command',
          project: 'telegram',
          task: null,
          prev: null,
          actor,
          reason: `refused_destructive:/${command}`,
        });
      } catch {/* audit must not break webhook handling */}
      await send(`Refused: <code>/${htmlEscape(command)}</code> is not permitted via Telegram.`);
      return res.status(200).json({ ok: true, refused: true, command });
    }

    // 5. Audit accepted command.
    try {
      emitAudit({
        ts: new Date(now()).toISOString(),
        kind: 'telegram_command',
        project: 'telegram',
        task: null,
        prev: null,
        actor,
        reason: `command:/${command}`,
      });
    } catch {/* audit must not break webhook handling */}

    const handler =
      lookupHandler(injectedCommands, command) ||
      lookupHandler(registeredCommandHandlers, command);

    try {
      if (handler) {
        await handler({
          command,
          args,
          argsText,
          rawText,
          message: update.message,
          update,
          chatId,
          userId,
          actor,
          config: cfg,
          send,
          answerCallback,
          editMessage,
          store,
          emitAudit,
          now,
          ...(deps.runBackupNow ? { runBackupNow: deps.runBackupNow } : {}),
          htmlEscape,
        });
      } else if (command === 'ping') {
        await send('pong');
      } else if (command === 'help') {
        const list = collectCommandNames(injectedCommands)
          .map((c) => `/${htmlEscape(c)}`)
          .join(', ');
        await send(`Available commands: ${list}`);
      } else {
        await send(`Unknown command: <code>/${htmlEscape(command)}</code>. Send /help for available commands.`);
      }
    } catch (err) {
      const msg = scrubAll(err && err.message ? err.message : 'command handler error', cfg);
      warn(`[kanban telegram-webhook] command handler error command=/${scrubAll(command, cfg)}: ${msg}`);
    }

    return res.status(200).json({ ok: true });
  });

  return router;
}
