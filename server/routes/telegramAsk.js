/**
 * Inbound Telegram `/ask <question>` command.
 *
 * Reuses the Ask-the-Board knowledge layer (`server/askKnowledge.js`)
 * **in-process** (never over HTTP to `/api/ask`), so `KANBAN_READ_AUTH=token`
 * cannot break it. Provider resolution, ASCII-only header hygiene, and safe
 * error hints mirror `server/routes/ask.js`.
 *
 * Auth note: unlike the public HTTP `/api/ask` endpoint, Telegram `/ask` is
 * already authenticated by `X-Telegram-Bot-Api-Secret-Token`, `chat.id`, and
 * `KANBAN_TELEGRAM_ALLOWED_USER_IDS` inside `telegramWebhook.js`, so it does
 * not require `KANBAN_ASK_PASSWORD`.
 *
 * Security invariants:
 *   - Every outbound HTTP header value is validated as pure ASCII before fetch.
 *   - API keys, auth headers, bot tokens, webhook secrets, and raw upstream
 *     error bodies are NEVER logged or returned to Telegram.
 *   - Replies are converted from the model's Markdown to Telegram-HTML
 *     (`server/telegramMarkdown.js`, which HTML-escapes all input first) and
 *     truncated to <= 4096 characters.
 */
import * as defaultStore from '../store.js';
import {
  DEFAULT_MAX_PROMPT_TOKENS,
  buildSystemPrompt,
  gatherBoardFacts,
  gatherSnapshot,
  gatherTaskDetails,
} from '../askKnowledge.js';
import { markdownToTelegramHtml } from '../telegramMarkdown.js';
import { TELEGRAM_TEXT_LIMIT } from '../telegramSend.js';
import {
  hintForUpstreamStatus,
  isLocalOllama,
  resolveProvider,
  snapshotProjects,
} from './ask.js';
import { escapeHtml, truncateTelegramText } from './telegramCommands.js';
import { registerCommandHandler } from './telegramWebhook.js';

const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';
const OPENROUTER_REFERER = 'https://agent-kanban.riazrahaman.com';
// ASCII ONLY — HTTP header values are ByteStrings.
const OPENROUTER_TITLE = 'Agent Kanban Board - Ask';
const DEFAULT_OPENROUTER_MODEL = 'openai/gpt-oss-20b';
const DEFAULT_OLLAMA_MODEL = 'qwen3.6:latest';
const DEFAULT_OLLAMA_HOST = 'http://localhost:11434';
const DEFAULT_TIMEOUT_MS = 45000;
const DEFAULT_MAX_OUTPUT_TOKENS = 1500;
const MAX_QUESTION_LEN = 500;
const ASCII_HEADER_RE = /^[\x00-\x7F]*$/;

function isNonEmpty(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function intFrom(raw, fallback) {
  const n = parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function modelName(env) {
  if (isNonEmpty(env.KANBAN_ASK_MODEL)) return env.KANBAN_ASK_MODEL.trim();
  return resolveProvider(env) === 'ollama' ? DEFAULT_OLLAMA_MODEL : DEFAULT_OPENROUTER_MODEL;
}

function ollamaHost(env) {
  if (isNonEmpty(env.KANBAN_ASK_OLLAMA_HOST)) {
    return env.KANBAN_ASK_OLLAMA_HOST.trim().replace(/\/+$/, '');
  }
  return DEFAULT_OLLAMA_HOST;
}

/**
 * Literal env read so `gen-config-reference.mjs` and `kanban.config.test.js`
 * discover every key by name.
 */
function readAskEnv() {
  return {
    KANBAN_ASK_PROVIDER: process.env.KANBAN_ASK_PROVIDER,
    KANBAN_ASK_OLLAMA_HOST: process.env.KANBAN_ASK_OLLAMA_HOST,
    KANBAN_ASK_OLLAMA_AUTH_HEADER: process.env.KANBAN_ASK_OLLAMA_AUTH_HEADER,
    KANBAN_ASK_OPENROUTER_API_KEY: process.env.KANBAN_ASK_OPENROUTER_API_KEY,
    KANBAN_ASK_PASSWORD: process.env.KANBAN_ASK_PASSWORD,
    KANBAN_ASK_MODEL: process.env.KANBAN_ASK_MODEL,
    KANBAN_ASK_TIMEOUT_MS: process.env.KANBAN_ASK_TIMEOUT_MS,
    KANBAN_ASK_MAX_PROMPT_TOKENS: process.env.KANBAN_ASK_MAX_PROMPT_TOKENS,
    KANBAN_ASK_MAX_OUTPUT_TOKENS: process.env.KANBAN_ASK_MAX_OUTPUT_TOKENS,
    KANBAN_ASK_INCLUDE_LOGS: process.env.KANBAN_ASK_INCLUDE_LOGS,
    KANBAN_ASK_SNAPSHOT_PROJECTS: process.env.KANBAN_ASK_SNAPSHOT_PROJECTS,
  };
}

/**
 * Scrub configured secrets (raw and JSON-escaped) from any text bound for logs
 * or Telegram replies.
 */
function redactConfiguredSecrets(text, env, config) {
  let out = String(text ?? '');
  const secrets = [
    env?.KANBAN_ASK_OPENROUTER_API_KEY,
    env?.KANBAN_ASK_OLLAMA_AUTH_HEADER,
    env?.KANBAN_ASK_PASSWORD,
    config?.botToken,
    config?.webhookSecret,
  ];
  for (const secret of secrets) {
    if (typeof secret !== 'string' || secret.length < 8) continue;
    out = out.split(secret).join('[redacted]');
    const escaped = JSON.stringify(secret).slice(1, -1);
    if (escaped !== secret) out = out.split(escaped).join('[redacted]');
  }
  return out;
}

/**
 * Validate that every outbound header value is pure ASCII (0x00–0x7F).
 * Returns the first offending header name, or null when all headers are safe.
 */
export function findNonAsciiHeader(headers) {
  for (const [name, value] of Object.entries(headers)) {
    if (!ASCII_HEADER_RE.test(String(value ?? ''))) {
      return name;
    }
  }
  return null;
}

/**
 * Build provider URL, pure-ASCII headers, and request metadata from `env`.
 * Returns `{ ok: false, message }` when unconfigured or when a header contains
 * non-ASCII characters.
 */
export function buildAskRequest(env, { question, systemPrompt }) {
  const provider = resolveProvider(env);
  const isOllama = provider === 'ollama';
  const model = modelName(env);
  const timeoutMs = intFrom(env.KANBAN_ASK_TIMEOUT_MS, DEFAULT_TIMEOUT_MS);
  const maxOutputTokens = intFrom(env.KANBAN_ASK_MAX_OUTPUT_TOKENS, DEFAULT_MAX_OUTPUT_TOKENS);

  if (!isOllama && !isNonEmpty(env.KANBAN_ASK_OPENROUTER_API_KEY)) {
    return {
      ok: false,
      reason: 'unconfigured',
      message:
        'Ask is not configured: set <code>KANBAN_ASK_OPENROUTER_API_KEY</code> ' +
        '(or configure Ollama with <code>KANBAN_ASK_OLLAMA_HOST</code>).',
    };
  }

  const targetUrl = isOllama
    ? `${ollamaHost(env)}/v1/chat/completions`
    : OPENROUTER_URL;

  const headers = {
    'Content-Type': 'application/json',
  };

  if (isOllama) {
    if (isNonEmpty(env.KANBAN_ASK_OLLAMA_AUTH_HEADER)) {
      const authVal = env.KANBAN_ASK_OLLAMA_AUTH_HEADER.trim();
      headers.Authorization = authVal.startsWith('Bearer ') ? authVal : `Bearer ${authVal}`;
    }
  } else {
    headers.Authorization = `Bearer ${env.KANBAN_ASK_OPENROUTER_API_KEY.trim()}`;
    headers['HTTP-Referer'] = OPENROUTER_REFERER;
    headers['X-Title'] = OPENROUTER_TITLE;
  }

  const badHeader = findNonAsciiHeader(headers);
  if (badHeader) {
    return {
      ok: false,
      reason: 'non_ascii_header',
      badHeader,
      message:
        `Ask is misconfigured: outbound header <code>${escapeHtml(badHeader)}</code> ` +
        'contains non-ASCII characters. Use a plain ASCII credential value.',
    };
  }

  const body = {
    model,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: question },
    ],
    temperature: 0.2,
  };

  if (isOllama) {
    body.keep_alive = -1;
    if (isNonEmpty(env.KANBAN_ASK_MAX_OUTPUT_TOKENS)) {
      body.max_tokens = maxOutputTokens;
    }
  } else {
    body.max_tokens = maxOutputTokens;
  }

  return {
    ok: true,
    provider,
    providerLabel: isOllama ? 'Ollama' : 'OpenRouter',
    model,
    targetUrl,
    headers,
    body,
    timeoutMs,
  };
}

/**
 * Handler for `/ask <question>` in the Telegram webhook router.
 */
export async function handleAskCommand(ctx = {}) {
  const send = ctx.send;
  const store = ctx.store || defaultStore;
  const env = ctx.env || readAskEnv();
  const fetchImpl = ctx.fetchImpl || globalThis.fetch;
  const warn = typeof ctx.warn === 'function' ? ctx.warn : (msg) => console.warn(msg);
  const rawQuestion = ctx.argsText !== undefined
    ? String(ctx.argsText)
    : Array.isArray(ctx.args)
      ? ctx.args.join(' ')
      : '';
  const question = rawQuestion.trim();

  if (!question) {
    await send(truncateTelegramText('Usage: <code>/ask &lt;question&gt;</code>', TELEGRAM_TEXT_LIMIT));
    return { ok: false, reason: 'empty_question' };
  }
  if (question.length > MAX_QUESTION_LEN) {
    await send(
      truncateTelegramText(
        `Question is too long (${question.length} chars; max ${MAX_QUESTION_LEN}). Please shorten it.`,
        TELEGRAM_TEXT_LIMIT,
      ),
    );
    return { ok: false, reason: 'question_too_long' };
  }

  const safeWarn = (detail) => {
    warn(redactConfiguredSecrets(`[kanban telegram-ask] ${detail}`, env, ctx.config));
  };

  // Pre-check provider config before gathering board context so unconfigured
  // bots return immediately without extra work.
  const precheck = buildAskRequest(env, { question, systemPrompt: '' });
  if (!precheck.ok) {
    if (precheck.reason === 'non_ascii_header') {
      safeWarn(`rejected non-ASCII outbound header: ${precheck.badHeader}`);
    }
    await send(truncateTelegramText(precheck.message, TELEGRAM_TEXT_LIMIT));
    return { ok: false, reason: precheck.reason };
  }

  // Assemble board context in-process via store accessors (never over HTTP).
  const projects = snapshotProjects(env);
  const includeRaw = String(env.KANBAN_ASK_INCLUDE_LOGS || '').trim().toLowerCase() === 'raw';
  const maxPromptTokens = isLocalOllama(env)
    ? Number.POSITIVE_INFINITY
    : intFrom(env.KANBAN_ASK_MAX_PROMPT_TOKENS, DEFAULT_MAX_PROMPT_TOKENS);

  const snapshot = typeof store.getTasks === 'function'
    ? gatherSnapshot(store, { projects })
    : { available: false };
  const taskDetails = typeof store.getTasks === 'function'
    ? await gatherTaskDetails(store, question, { projects, includeRaw })
    : null;
  const boardFacts = typeof store.getTasks === 'function'
    ? await gatherBoardFacts(store, { projects })
    : null;
  const systemPrompt = buildSystemPrompt({
    snapshot,
    taskDetails,
    boardFacts,
    maxTokens: maxPromptTokens,
  });

  const req = buildAskRequest(env, { question, systemPrompt });
  if (!req.ok) {
    await send(truncateTelegramText(req.message, TELEGRAM_TEXT_LIMIT));
    return { ok: false, reason: req.reason };
  }

  let upstream;
  try {
    upstream = await fetchImpl(req.targetUrl, {
      method: 'POST',
      headers: req.headers,
      body: JSON.stringify(req.body),
      signal: AbortSignal.timeout(req.timeoutMs),
    });
  } catch (err) {
    const isAbort = err && (err.name === 'AbortError' || err.name === 'TimeoutError' || err.code === 'ABORT_ERR');
    const causeCode = err?.cause?.code || err?.code || '';
    const detail = isAbort
      ? `timed out after ${req.timeoutMs}ms [provider=${req.provider}, model=${req.model}]`
      : `could not reach ${req.providerLabel}${causeCode ? ` (${causeCode})` : ''} [provider=${req.provider}, model=${req.model}]`;
    safeWarn(detail);
    await send(
      truncateTelegramText(
        `Ask failed: ${isAbort ? `${req.providerLabel} timed out.` : `could not reach ${req.providerLabel}.`}`,
        TELEGRAM_TEXT_LIMIT,
      ),
    );
    return { ok: false, reason: isAbort ? 'timeout' : 'network_error' };
  }

  if (!upstream || !upstream.ok) {
    const status = upstream?.status ?? 0;
    const hint = hintForUpstreamStatus(status, req.provider);
    safeWarn(`${req.providerLabel} answered ${status} - ${hint} [provider=${req.provider}, model=${req.model}]`);
    await send(
      truncateTelegramText(
        `Ask failed: ${req.providerLabel} returned HTTP ${escapeHtml(status)} (${escapeHtml(hint)}).`,
        TELEGRAM_TEXT_LIMIT,
      ),
    );
    return { ok: false, reason: 'upstream_error', status };
  }

  let data;
  try {
    data = await upstream.json();
  } catch {
    safeWarn(`${req.providerLabel} returned a 2xx response that was not valid JSON [provider=${req.provider}, model=${req.model}]`);
    await send(
      truncateTelegramText(
        `Ask failed: ${req.providerLabel} returned an unreadable response.`,
        TELEGRAM_TEXT_LIMIT,
      ),
    );
    return { ok: false, reason: 'unparseable' };
  }

  const rawAnswer = data?.choices?.[0]?.message?.content;
  if (typeof rawAnswer !== 'string' || rawAnswer.trim().length === 0) {
    safeWarn(`${req.providerLabel} returned 200 with an empty answer [provider=${req.provider}, model=${req.model}]`);
    await send(
      truncateTelegramText(
        `Ask failed: ${req.providerLabel} returned an empty answer.`,
        TELEGRAM_TEXT_LIMIT,
      ),
    );
    return { ok: false, reason: 'empty_answer' };
  }

  const redactedAnswer = redactConfiguredSecrets(rawAnswer.trim(), env, ctx.config);
  const formatted = truncateTelegramText(
    `<b>Answer</b>\n${markdownToTelegramHtml(redactedAnswer)}`,
    TELEGRAM_TEXT_LIMIT,
  );
  await send(formatted);
  return { ok: true, provider: req.provider, model: req.model };
}

/**
 * Register `/ask` with the Telegram webhook router.
 * Returns the unregister callback.
 */
export function registerAskCommand(registerFn = registerCommandHandler) {
  return registerFn('ask', handleAskCommand);
}
