import { addressOwnerKey } from '../utils/addressKey.js';
import express from 'express';
import { tokensMatch } from '../utils/constantTime.js';
import { buildSystemPrompt, FILE_MAP, gatherSnapshot, gatherTaskDetails, gatherBoardFacts, gatherSourceContext, gatherRecentCommits, estimateTokens, DEFAULT_MAX_PROMPT_TOKENS } from '../askKnowledge.js';
import { tryAskFastPath } from '../askFastPath.js';
import {
  checkAskTopic,
  declineMessageFor,
  validateAndExtractCitations,
  verifyDraftAnswer,
  isVerifyPassEnabled,
} from '../askGuard.js';
import { safeLogValue } from './bugReports.js';
import * as storeModule from '../store.js';

/**
 * Ask-the-Board (v3.4.0) — a read-only, password-gated Q&A endpoint.
 *
 * UNAUTHENTICATED by the board's token model, but gated by a shared password
 * (`x-ask-pass`) and mounted in server.js BEFORE the auth middleware, exactly
 * like `/api/bug-reports` — see the mount-order comment there. It never writes
 * the board and accepts no token: the only board data it sees is assembled
 * in-process by `gatherSnapshot(store)` and `gatherTaskDetails(store, ...)`.
 *
 * Off (fail-closed). The password is ALWAYS required; the OpenRouter key is
 * required only for the `openrouter` provider (see resolveProvider below):
 *   KANBAN_ASK_PASSWORD             (secret) the gate on POST /api/ask
 *   KANBAN_ASK_OPENROUTER_API_KEY   (secret) required for provider=openrouter
 * Provider selection (v3.7.0):
 *   KANBAN_ASK_PROVIDER             'openrouter' (default) | 'ollama'; an
 *                                   explicit value always wins. With no
 *                                   explicit value, KANBAN_ASK_OLLAMA_HOST set
 *                                   and no OpenRouter key selects 'ollama'.
 *   KANBAN_ASK_OLLAMA_HOST          default: http://localhost:11434
 *   KANBAN_ASK_OLLAMA_AUTH_HEADER   (secret) bearer for a tunnel/gateway
 * Optional knobs (all default, all read here):
 *   KANBAN_ASK_MODEL                default: openai/gpt-oss-20b (openrouter),
 *                                   qwen3.6:latest (ollama)
 *   KANBAN_ASK_DAILY_CAP            default: 50 (global, per UTC day)
 *   KANBAN_ASK_PER_IP_PER_HOUR      default: 3
 *   KANBAN_ASK_TIMEOUT_MS           default: 45000
 *   KANBAN_ASK_MAX_PROMPT_TOKENS    default: 24000 — IGNORED for a local
 *                                   Ollama (loopback / not :cloud): no prompt
 *                                   budget is applied there at all (v3.11.0)
 *   KANBAN_ASK_INCLUDE_LOGS         'redacted' (default) | 'raw'. Raw sends card
 *                                   log/comment text verbatim — including anything
 *                                   an agent pasted into a log entry.
 *   KANBAN_ASK_MAX_OUTPUT_TOKENS    default: 1500 — but on the ollama provider
 *                                   max_tokens is OMITTED entirely unless this
 *                                   is set, because the cap also bounds a
 *                                   reasoning model's chain of thought (v3.7.2)
 *   KANBAN_AUTH_RATE_LIMIT_PER_MIN  wrong-password backoff ceiling (default 10;
 *                                   shared name with the auth middleware, but
 *                                   this router keeps its OWN counter)
 *
 * NEVER returned or logged: the API key, the password, or the raw upstream
 * error body. The model is told, in the system prompt, that it may never
 * claim/move a card or reveal a token (see askKnowledge.js).
 *
 * The HTTP STATUS of a failed upstream call, and a short hint keyed on it, ARE
 * logged (v3.6.1). Until then this path logged nothing whatsoever, so a dead
 * key, an exhausted balance and a genuine outage were indistinguishable from
 * each other and from a working feature — the user saw one generic message and
 * the deploy log said nothing at all. That is the same blind spot bug reports
 * had before v3.2.5; this is the same fix, with the same rate limiting and the
 * same secret redaction. A status is not a secret; a response body might be,
 * so the body is still never logged.
 */

const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';
const OPENROUTER_REFERER = 'https://agent-kanban.riazrahaman.com';
// ASCII ONLY. An HTTP header value is a ByteString: every character must fit
// in one byte. This constant previously used an em dash (U+2014), which made
// `fetch` throw `TypeError: Cannot convert argument to a ByteString ...` before
// a single packet left the process — so Ask-the-Board failed on every request
// from v3.4.0 until v3.6.3, while the deploy logs showed no outbound
// connection at all. The project's prose style uses em dashes freely; headers
// are the one place they cannot go. Guarded by a test that runs the real
// `Headers` validator over the request this route actually builds.
const OPENROUTER_TITLE = 'Agent Kanban Board - Ask';
const DEFAULT_OPENROUTER_MODEL = 'openai/gpt-oss-20b';
const DEFAULT_OLLAMA_MODEL = 'qwen3.6:latest';
const DEFAULT_OLLAMA_HOST = 'http://localhost:11434';
const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;
const SWEEP_INTERVAL_MS = 10 * 60 * 1000;
const MIN_QUESTION_LEN = 3;
const MAX_QUESTION_LEN = 500;
export const MAX_HISTORY_TURNS = 6;
export const MAX_HISTORY_ENTRY_CHARS = 1500;
export const MAX_HISTORY_TOTAL_CHARS = 6000;
const SHORT_MODE_INSTRUCTION =
  'RESPONSE STYLE (short mode): Give a direct, concise answer first (aim for up to ~180 words). Use up to 3 crisp bullets when helpful. Avoid filler.';
const DEEP_MODE_INSTRUCTION =
  'RESPONSE STYLE (deep mode): Provide a thorough, structured explanation backed by specific evidence from the snapshot, card details, board facts, or source excerpts.';
const LOG_PREFIX = '[kanban ask]';
const LOG_WINDOW_MS = 60 * 1000;

/**
 * Validates, sanitizes, and caps optional multi-turn conversation history.
 * Accepts `{ role: 'user' | 'assistant', content: string }[]`. Invalid shapes
 * or entries are dropped cleanly; caps keep the most recent turns within
 * MAX_HISTORY_TURNS, MAX_HISTORY_ENTRY_CHARS per entry, and
 * MAX_HISTORY_TOTAL_CHARS total.
 */
export function normalizeHistory(rawHistory) {
  if (!Array.isArray(rawHistory) || rawHistory.length === 0) return [];
  const valid = [];
  for (const entry of rawHistory) {
    if (!entry || typeof entry !== 'object') continue;
    const role = entry.role;
    if (role !== 'user' && role !== 'assistant') continue;
    if (typeof entry.content !== 'string') continue;
    const trimmed = entry.content.trim();
    if (!trimmed) continue;
    valid.push({ role, content: trimmed.slice(0, MAX_HISTORY_ENTRY_CHARS) });
  }
  const recent = valid.slice(-MAX_HISTORY_TURNS);
  const kept = [];
  let totalChars = 0;
  for (let i = recent.length - 1; i >= 0; i -= 1) {
    const turn = recent[i];
    if (totalChars + turn.content.length > MAX_HISTORY_TOTAL_CHARS) break;
    kept.push(turn);
    totalChars += turn.content.length;
  }
  kept.reverse();
  return kept;
}

/** Resolves optional response verbosity mode: 'short' (default) | 'deep'. */
export function resolveMode(rawMode) {
  if (typeof rawMode === 'string' && rawMode.trim().toLowerCase() === 'deep') {
    return 'deep';
  }
  return 'short';
}

/** Maps an upstream HTTP status code to a safe, client-facing error code. */
export function classifyUpstreamStatus(status) {
  if (status === 404) return 'model_not_found';
  if (status === 401 || status === 403) return 'upstream_auth_error';
  if (status === 429) return 'upstream_rate_limit';
  return 'gateway_error';
}

/**
 * Shape-only check on the OpenRouter key, for a boot-time nudge. It never
 * disables the feature and never sees the network — the whole point is to
 * catch a placeholder before it becomes a silent 401 on every question, which
 * is the failure mode this file had no way of reporting.
 */
export function looksLikeOpenRouterKey(key) {
  return typeof key === 'string' && /^sk-or-[A-Za-z0-9._-]{16,}$/.test(key.trim());
}

/** Short operator-facing hint keyed on OpenRouter or Ollama HTTP status. */
export function hintForUpstreamStatus(status, provider = 'openrouter') {
  if (provider === 'ollama') {
    switch (status) {
      case 404:
        return 'model not found on Ollama instance — run `ollama pull <model>` or check KANBAN_ASK_MODEL';
      case 401:
      case 403:
        return 'unauthorized — check KANBAN_ASK_OLLAMA_AUTH_HEADER or tunnel secret';
      default:
        return status >= 500 ? 'Ollama internal server error' : 'unexpected status from Ollama';
    }
  }

  switch (status) {
    case 400:
      return 'bad request — often a prompt over the model context; try lowering KANBAN_ASK_MAX_PROMPT_TOKENS';
    case 401:
      return 'KANBAN_ASK_OPENROUTER_API_KEY invalid, revoked or a placeholder';
    case 402:
      return 'OpenRouter credit exhausted — top up the account';
    case 403:
      return 'key not permitted to use this model (check KANBAN_ASK_MODEL and the key scope)';
    case 404:
      return 'KANBAN_ASK_MODEL not found — check the id against openrouter.ai/models';
    case 408:
      return 'upstream timeout';
    case 429:
      return "OpenRouter's own rate limit — retry later or raise the plan";
    case 502:
    case 503:
      return 'the selected provider is down or at capacity; OpenRouter found no route';
    default:
      return status >= 500 ? 'OpenRouter outage' : 'unexpected status';
  }
}

/** Positive integer from an env value, else the fallback (0/negative/garbage → fallback). */
function intFrom(raw, fallback) {
  const n = parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function isNonEmpty(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

/**
 * Resolves the active provider: 'openrouter' or 'ollama'.
 * Auto-detects if unset: defaults to 'ollama' if KANBAN_ASK_OLLAMA_HOST is set
 * without an OpenRouter key, otherwise defaults to 'openrouter'.
 */
export function resolveProvider(env) {
  if (isNonEmpty(env.KANBAN_ASK_PROVIDER)) {
    const p = env.KANBAN_ASK_PROVIDER.trim().toLowerCase();
    if (p === 'ollama') return 'ollama';
    return 'openrouter';
  }
  if (!isNonEmpty(env.KANBAN_ASK_OPENROUTER_API_KEY) && isNonEmpty(env.KANBAN_ASK_OLLAMA_HOST)) {
    return 'ollama';
  }
  return 'openrouter';
}

/**
 * Reads every `KANBAN_ASK_*` key literally off `process.env` so the config
 * generator (scripts/gen-config-reference.mjs) and the config drift test
 * (server/test/kanban.config.test.js) discover each one by name. `deps.env`
 * lets tests supply a fixed environment object instead of mutating the
 * process — production uses this default.
 */
function readEnv() {
  return {
    KANBAN_ASK_PROVIDER: process.env.KANBAN_ASK_PROVIDER,
    KANBAN_ASK_OLLAMA_HOST: process.env.KANBAN_ASK_OLLAMA_HOST,
    KANBAN_ASK_OLLAMA_AUTH_HEADER: process.env.KANBAN_ASK_OLLAMA_AUTH_HEADER,
    KANBAN_ASK_OPENROUTER_API_KEY: process.env.KANBAN_ASK_OPENROUTER_API_KEY,
    KANBAN_ASK_PASSWORD: process.env.KANBAN_ASK_PASSWORD,
    KANBAN_ASK_MODEL: process.env.KANBAN_ASK_MODEL,
    KANBAN_ASK_DAILY_CAP: process.env.KANBAN_ASK_DAILY_CAP,
    KANBAN_ASK_PER_IP_PER_HOUR: process.env.KANBAN_ASK_PER_IP_PER_HOUR,
    KANBAN_ASK_TIMEOUT_MS: process.env.KANBAN_ASK_TIMEOUT_MS,
    KANBAN_ASK_MAX_PROMPT_TOKENS: process.env.KANBAN_ASK_MAX_PROMPT_TOKENS,
    KANBAN_ASK_MAX_OUTPUT_TOKENS: process.env.KANBAN_ASK_MAX_OUTPUT_TOKENS,
    KANBAN_ASK_INCLUDE_LOGS: process.env.KANBAN_ASK_INCLUDE_LOGS,
    KANBAN_ASK_SNAPSHOT_PROJECTS: process.env.KANBAN_ASK_SNAPSHOT_PROJECTS,
    KANBAN_ASK_VERIFY_PASS: process.env.KANBAN_ASK_VERIFY_PASS,
    KANBAN_AUTH_RATE_LIMIT_PER_MIN: process.env.KANBAN_AUTH_RATE_LIMIT_PER_MIN,
  };
}

/**
 * Fail-closed gate:
 * - Always requires KANBAN_ASK_PASSWORD.
 * - If provider is openrouter: requires KANBAN_ASK_OPENROUTER_API_KEY.
 * - If provider is ollama: requires KANBAN_ASK_PASSWORD (host defaults to http://localhost:11434).
 */
function isEnabled(env) {
  if (!isNonEmpty(env.KANBAN_ASK_PASSWORD)) return false;
  const provider = resolveProvider(env);
  if (provider === 'ollama') return true;
  return isNonEmpty(env.KANBAN_ASK_OPENROUTER_API_KEY);
}

function modelName(env) {
  if (isNonEmpty(env.KANBAN_ASK_MODEL)) return env.KANBAN_ASK_MODEL.trim();
  const provider = resolveProvider(env);
  return provider === 'ollama' ? DEFAULT_OLLAMA_MODEL : DEFAULT_OPENROUTER_MODEL;
}

/**
 * v3.9.2 — optional snapshot scope.
 *
 * The Ask password is an OWNER credential: by default the snapshot covers every
 * project on the board, because the person using the board is entitled to see
 * it. `KANBAN_ASK_SNAPSHOT_PROJECTS` exists for the other case — a deployment
 * that shares the password and wants the assistant to see only some projects.
 *
 * Unset / empty / whitespace -> null, meaning "all projects" (the historical
 * behaviour, and the one this board runs with). A non-empty list is parsed and
 * de-duplicated; an entry that names no existing project simply matches nothing,
 * so a typo narrows the answer rather than silently widening it.
 */
export function snapshotProjects(env) {
  const raw = env.KANBAN_ASK_SNAPSHOT_PROJECTS;
  if (!isNonEmpty(raw)) return null;
  const list = raw.split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  return list.length > 0 ? Array.from(new Set(list)) : null;
}

/** Errnos that mean the request never reached the provider (not billed). */
const NOT_REACHED_CODES = new Set(['ECONNREFUSED', 'ENOTFOUND', 'ECONNRESET', 'EAI_AGAIN']);

function ollamaHost(env) {
  if (isNonEmpty(env.KANBAN_ASK_OLLAMA_HOST)) {
    return env.KANBAN_ASK_OLLAMA_HOST.trim().replace(/\/+$/, '');
  }
  return DEFAULT_OLLAMA_HOST;
}

/**
 * Returns true if Ollama is configured to run against a local model/host,
 * rather than a hosted cloud Ollama endpoint (e.g. ollama.com) or cloud model (:cloud).
 */
export function isLocalOllama(env) {
  if (resolveProvider(env) !== 'ollama') return false;
  const host = ollamaHost(env).toLowerCase();
  const model = modelName(env).toLowerCase();
  if (host.includes('ollama.com') || host.includes('ollama.ai') || model.endsWith(':cloud')) {
    return false;
  }
  return true;
}

/**
 * @param {object} deps
 * @param {typeof fetch} [deps.fetch] injectable so tests never hit OpenRouter.
 * @param {() => number} [deps.now] injectable clock for the rate-limit tests.
 * @param {object} [deps.store] injectable store module for gatherSnapshot.
 * @param {object} [deps.env] injectable environment; defaults to process.env.
 */
export function createAskRouter(deps = {}) {
  const fetchImpl = deps.fetch || globalThis.fetch;
  const now = deps.now || (() => Date.now());
  const store = deps.store || storeModule;
  const env = deps.env || readEnv();
  const router = express.Router();
  const logger = deps.logger || console;
  const retryDelayMs = deps.retryDelayMs !== undefined
    ? deps.retryDelayMs
    : (deps.fetch || process.env.NODE_ENV === 'test' ? 1 : 750);

  const provider = resolveProvider(env);

  // Deep-review extension of the em-dash lesson: the static X-Title constant
  // was fixed, but env-derived HEADER values are still pasted by operators.
  // Node throws 'Cannot convert argument to a ByteString' on any value beyond
  // ISO-8859-1 before a byte leaves the process — flag it here with the exact
  // variable name instead of surfacing as an unexplained gateway_error.
  for (const key of ['KANBAN_ASK_OPENROUTER_API_KEY', 'KANBAN_ASK_OLLAMA_AUTH_HEADER', 'KANBAN_ASK_PASSWORD']) {
    const v = env[key];
    if (typeof v === 'string' && v !== '' && !/^[\x00-\xFF]*$/.test(v)) {
      logger.warn(`[kanban ask] ${key} contains non-Latin-1 characters — outbound auth headers will throw; paste the plain ASCII value.`);
    }
  }

  // Boot-time nudge, matching routes/bugReports.js. A placeholder key is the
  // single most likely cause of a feature that is "on" but answers nothing,
  // and before v3.6.1 it produced no output anywhere at all.
  if (provider === 'openrouter' && isEnabled(env) && !looksLikeOpenRouterKey(env.KANBAN_ASK_OPENROUTER_API_KEY)) {
    logger.warn(
      `${LOG_PREFIX} WARNING: KANBAN_ASK_OPENROUTER_API_KEY does not look like an OpenRouter key (placeholder?)`,
    );
  }

  // One line per failed request, not one per cause-of-failure and not one per
  // retry, de-duplicated per kind for LOG_WINDOW_MS so an outage or a flood
  // cannot fill the deploy log.
  const lastLoggedAt = new Map();

  /** Strip our own secrets out of anything about to be logged. */
  function redactSecrets(line) {
    let out = String(line);
    for (const secret of [
      env.KANBAN_ASK_OPENROUTER_API_KEY,
      env.KANBAN_ASK_PASSWORD,
      env.KANBAN_ASK_OLLAMA_AUTH_HEADER,
    ]) {
      if (!secret || secret.length < 8) continue;
      out = out.split(secret).join('[redacted]');
      const escaped = JSON.stringify(secret).slice(1, -1);
      if (escaped !== secret) out = out.split(escaped).join('[redacted]');
    }
    return out;
  }

  function logFailure(kind, detail) {
    const nowTs = now();
    const last = lastLoggedAt.get(kind);
    if (last !== undefined && nowTs - last < LOG_WINDOW_MS) return;
    lastLoggedAt.set(kind, nowTs);
    logger.warn(
      redactSecrets(`${LOG_PREFIX} request failed: ${detail} [provider=${provider}, model=${modelName(env)}]`),
    );
  }

  /**
   * Emits ONE structured metadata-only info log per completed request.
   * NEVER includes question text, answer text, password, or API key.
   */
  function logRequest(meta) {
    const fields = {
      provider: meta.provider,
      model: meta.model,
      mode: meta.mode,
      history_turns: meta.history_turns,
      prompt_tokens_est: meta.prompt_tokens_est,
      latency_ms: Math.max(0, Math.round(meta.latency_ms)),
      fast_path: Boolean(meta.fast_path),
      status: meta.status,
    };
    const line = `${LOG_PREFIX} request ${JSON.stringify(fields)}`;
    if (typeof logger.info === 'function') logger.info(line);
    else if (typeof logger.log === 'function') logger.log(line);
  }

  // ---------------------------------------------------------------------
  // In-memory rate limiting — same proven peek/consume pattern as
  // routes/bugReports.js. Counters are process-local (reset on redeploy) and
  // bounded: they are pruned per request and by a periodic unref'd sweep.
  // `checkLimits` is PEEK-only (in-flight reservations included). A slot is
  // CHARGED (`consume`) once an upstream call was actually sent and the
  // provider may have billed it: 2xx (even empty/unparseable), 5xx, timeout,
  // client abort. It is REFUNDED when nothing billable happened: validation or
  // auth failure, an exception before the fetch, a provider 4xx answer, or a
  // connection failure where nothing reached the provider.
  // ---------------------------------------------------------------------
  const globalTimestamps = [];
  const ipTimestamps = new Map(); // ip -> number[]

  // Wrong-password attempts get their OWN fixed 60s-window counter per IP, so
  // a password-guessing burst cannot spend OpenRouter quota (it never reaches
  // the upstream call) and is retried more slowly after the limit.
  const failedAuth = new Map(); // ip -> { count, windowStartMs }, oldest window first
  const MAX_FAILED_AUTH_ENTRIES = 10000;
  const OVERFLOW_KEY = '\u0000overflow';

  function pruneGlobal() {
    const cutoff = now() - DAY_MS;
    while (globalTimestamps.length > 0 && globalTimestamps[0] < cutoff) globalTimestamps.shift();
  }

  function pruneIp(ip) {
    const list = ipTimestamps.get(ip);
    if (!list) return [];
    const cutoff = now() - HOUR_MS;
    while (list.length > 0 && list[0] < cutoff) list.shift();
    if (list.length === 0) ipTimestamps.delete(ip);
    return list;
  }

  function pruneFailedAuth() {
    const cutoff = now() - MINUTE_MS;
    for (const [ip, rec] of failedAuth) {
      if (rec.windowStartMs < cutoff) failedAuth.delete(ip);
    }
  }

  // Unref'd so it never keeps the process alive (matches the reaper/backup
  // timers elsewhere in server.js).
  const sweepTimer = setInterval(() => {
    pruneGlobal();
    for (const ip of Array.from(ipTimestamps.keys())) pruneIp(ip);
    pruneFailedAuth();
  }, SWEEP_INTERVAL_MS);
  if (typeof sweepTimer.unref === 'function') sweepTimer.unref();

  function dailyCap() {
    if (isLocalOllama(env)) {
      return isNonEmpty(env.KANBAN_ASK_DAILY_CAP) ? intFrom(env.KANBAN_ASK_DAILY_CAP, Infinity) : Infinity;
    }
    return intFrom(env.KANBAN_ASK_DAILY_CAP, 50);
  }

  function perIpHourlyLimit() {
    if (isLocalOllama(env)) {
      return isNonEmpty(env.KANBAN_ASK_PER_IP_PER_HOUR) ? intFrom(env.KANBAN_ASK_PER_IP_PER_HOUR, Infinity) : Infinity;
    }
    return intFrom(env.KANBAN_ASK_PER_IP_PER_HOUR, 3);
  }

  function checkLimits(ip) {
    const daily = dailyCap();
    const hourly = perIpHourlyLimit();
    if (!Number.isFinite(daily) && !Number.isFinite(hourly)) {
      return null;
    }
    pruneGlobal();
    // In-flight requests count against the caps so concurrent requests cannot
    // all pass the peek before any of them spends a slot.
    if (Number.isFinite(daily) && globalTimestamps.length + inflightGlobal >= daily) return 'daily_cap_reached';
    const list = pruneIp(ip);
    if (Number.isFinite(hourly) && list.length + (inflightByIp.get(ip) || 0) >= hourly) return 'ip_limit_reached';
    return null;
  }

  let inflightGlobal = 0;
  const inflightByIp = new Map();

  /** Reserve a slot synchronously (right after the peek); returns an idempotent release. */
  function reserve(ip) {
    inflightGlobal += 1;
    inflightByIp.set(ip, (inflightByIp.get(ip) || 0) + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      inflightGlobal -= 1;
      const n = (inflightByIp.get(ip) || 1) - 1;
      if (n <= 0) inflightByIp.delete(ip);
      else inflightByIp.set(ip, n);
    };
  }

  function consume(ip) {
    const daily = dailyCap();
    const hourly = perIpHourlyLimit();
    if (!Number.isFinite(daily) && !Number.isFinite(hourly)) {
      return;
    }
    const ts = now();
    if (Number.isFinite(daily)) globalTimestamps.push(ts);
    if (Number.isFinite(hourly)) {
      if (!ipTimestamps.has(ip)) ipTimestamps.set(ip, []);
      ipTimestamps.get(ip).push(ts);
    }
  }

  /** ms until the oldest timestamp in the exhausted window ages out. */
  function retryAfterMs(reason, ip) {
    const ts = now();
    if (reason === 'daily_cap_reached') {
      const oldest = globalTimestamps[0];
      return oldest !== undefined ? Math.max(0, oldest + DAY_MS - ts) : DAY_MS;
    }
    const list = ipTimestamps.get(ip) || [];
    return list.length > 0 ? Math.max(0, list[0] + HOUR_MS - ts) : HOUR_MS;
  }

  function authLimit() {
    return intFrom(env.KANBAN_AUTH_RATE_LIMIT_PER_MIN, 10);
  }

  /**
   * The failure-counter key for an address: its own entry when it has one or
   * there is room; otherwise the shared overflow entry. Live counters are never
   * deleted to make room (that would let a flood reset a lockout): expired ones
   * are swept from the head first, and if the table is still full new addresses
   * share one overflow counter, which can lock the overflow group out but never
   * resets a tracked address.
   */
  function failedAuthKey(ip, sweep) {
    if (failedAuth.has(ip)) return ip;
    const tracked = () => failedAuth.size - (failedAuth.has(OVERFLOW_KEY) ? 1 : 0);
    if (tracked() >= MAX_FAILED_AUTH_ENTRIES && sweep) {
      const ts = now();
      for (const [k, r] of failedAuth) {
        if (ts - r.windowStartMs < MINUTE_MS) break;
        failedAuth.delete(k);
      }
    }
    return tracked() < MAX_FAILED_AUTH_ENTRIES ? ip : OVERFLOW_KEY;
  }

  /** Records a failed password attempt and returns the count in the current 60s window. */
  function recordFailedAuth(ip) {
    const ts = now();
    const key = failedAuthKey(ip, true);
    const rec = failedAuth.get(key);
    if (!rec || ts - rec.windowStartMs >= MINUTE_MS) {
      // Re-insert so the map stays ordered by window start (oldest first).
      failedAuth.delete(key);
      failedAuth.set(key, { count: 1, windowStartMs: ts });
      return 1;
    }
    rec.count += 1;
    return rec.count;
  }

  /** True while this IP has exceeded the failed-attempt limit in the live window. */
  function isLockedOut(ip) {
    // Only an address's OWN counter locks it out before the password is compared.
    // The shared overflow counter is consulted only after a failed comparison, so
    // a correct password from an untracked address always gets through.
    const rec = failedAuth.get(ip);
    if (!rec) return false;
    if (now() - rec.windowStartMs >= MINUTE_MS) return false;
    return rec.count > authLimit();
  }

  function failedAuthRetryAfterMs(ip) {
    const rec = failedAuth.get(failedAuthKey(ip, false));
    if (!rec) return MINUTE_MS;
    return Math.max(0, rec.windowStartMs + MINUTE_MS - now());
  }

  function clientIp(req) {
    const raw = req.ip || req.socket?.remoteAddress || 'unknown';
    // IPv6 groups by /64, IPv4-mapped IPv6 unwraps to IPv4.
    return addressOwnerKey(raw) ?? raw;
  }

  // Unauthenticated callers (and anyone without a valid password) get only the
  // on/off + gated flags. The provider, model and snapshot scope are returned
  // only with a valid `x-ask-pass`. A supplied password is checked with the same
  // lockout-before-compare logic as POST /api/ask and a wrong one counts
  // against the same failed-auth limiter, so this is not a bypass of the
  // lockout. A header-less call is not counted (the UI loads it before the
  // visitor has typed anything).
  router.get('/config', (req, res) => {
    if (!isEnabled(env)) return res.json({ enabled: false });
    const limited = { enabled: true, gated: true };
    const provided = req.get('x-ask-pass');
    if (provided === undefined) return res.json(limited);
    const ip = clientIp(req);
    if (isLockedOut(ip)) return res.json(limited);
    if (!tokensMatch(provided, env.KANBAN_ASK_PASSWORD)) {
      recordFailedAuth(ip);
      return res.json(limited);
    }
    const scoped = snapshotProjects(env);
    res.json({
      ...limited,
      provider,
      model: modelName(env),
      // v3.9.2: 'all' means the password is an owner credential over the whole
      // board; a list means this deployment deliberately narrowed the snapshot.
      scope: scoped ? scoped : 'all',
    });
  });

  // express.json() already ran globally in server.js before this router is
  // mounted, so req.body is parsed.
  router.post('/', async (req, res) => {
    if (!isEnabled(env)) return res.status(404).json({ error: 'not_found' });

    const ip = clientIp(req);

    // 1. Password gate. Same generic 401 for missing AND wrong — never hint
    //    which. A failure is counted so a guessing burst backs off.
    //    A locked-out client is refused BEFORE any credential comparison, so the
    //    lockout holds whatever was supplied.
    if (isLockedOut(ip)) {
      const ms = failedAuthRetryAfterMs(ip);
      res.set('Retry-After', String(Math.max(1, Math.ceil(ms / 1000))));
      return res.status(429).json({ error: 'too_many_attempts', retry_after_ms: ms });
    }
    const provided = req.get('x-ask-pass');
    if (!tokensMatch(provided, env.KANBAN_ASK_PASSWORD)) {
      const count = recordFailedAuth(ip);
      if (count > authLimit()) {
        const ms = failedAuthRetryAfterMs(ip);
        res.set('Retry-After', String(Math.max(1, Math.ceil(ms / 1000))));
        return res.status(429).json({ error: 'too_many_attempts', retry_after_ms: ms });
      }
      return res.status(401).json({ error: 'invalid_pass' });
    }

    // 2. Validate the question: string, trimmed length 3..500.
    const question = typeof req.body?.question === 'string' ? req.body.question.trim() : '';
    if (question.length < MIN_QUESTION_LEN || question.length > MAX_QUESTION_LEN) {
      return res.status(400).json({ error: 'invalid_question' });
    }

    // 3. Peek-only rate limit.
    const limitError = checkLimits(ip);
    if (limitError) {
      const ms = retryAfterMs(limitError, ip);
      res.set('Retry-After', String(Math.max(1, Math.ceil(ms / 1000))));
      return res.status(429).json({ error: limitError, retry_after_ms: ms });
    }
    // Reserve synchronously (no await since the peek). The slot is held until
    // the HANDLER finishes (finally below), not until the client goes away.
    // Charging rule: a call that was SENT and may have been billed is charged
    // (success, provider 5xx, timeout, client abort: the provider may bill it,
    // and a local model carries the load). A provider 4xx answer, a connection
    // that never reached the provider, and a request that never left the process
    // are refunded.
    const releaseSlot = reserve(ip);
    let sent = false;
    let billable = false;
    let settled = false;
    const settle = () => {
      if (settled) return;
      settled = true;
      releaseSlot();
      if (sent && billable) consume(ip);
    };
    try {
    // A disconnected client stops the upstream call for Ollama only: OpenRouter
    // is non-streaming and bills the call regardless, so aborting saves nothing.
    const clientAbort = new AbortController();
    let clientGone = false;
    res.once('close', () => {
      if (res.writableFinished) return;
      clientGone = true;
      if (provider === 'ollama') clientAbort.abort();
    });

    // 4. Parse optional multi-turn history + response mode, run the rule-first
    //    topic guard (never bills an LLM call), then check the deterministic
    //    zero-LLM fast-path before assembling the full prompt.
    const reqStartedAt = now();
    const history = normalizeHistory(req.body?.history);
    const mode = resolveMode(req.body?.mode);
    const projectsScope = snapshotProjects(env);

    const guardCheck = checkAskTopic(question);
    if (guardCheck.decision === 'decline') {
      settle();
      logRequest({
        provider: 'guard',
        model: 'rule',
        mode,
        history_turns: history.length,
        prompt_tokens_est: 0,
        latency_ms: now() - reqStartedAt,
        fast_path: false,
        status: 200,
      });
      return res.json({
        answer: declineMessageFor(guardCheck.reason),
        provider: 'guard',
        model: 'rule',
        declined: true,
        verified: true,
        sources: [],
      });
    }

    const fastHit = tryAskFastPath(question, { store, projects: projectsScope, now });
    if (fastHit) {
      settle();
      logRequest({
        provider: 'fast-path',
        model: 'deterministic',
        mode,
        history_turns: history.length,
        prompt_tokens_est: 0,
        latency_ms: now() - reqStartedAt,
        fast_path: true,
        status: 200,
      });
      return res.json({
        answer: fastHit.answer,
        provider: 'fast-path',
        model: 'deterministic',
        fast_path: true,
        sources: fastHit.sources,
        verified: true,
      });
    }

    // 5. Build the prompt from the protocol pack + retrieved source + the cards
    //    the question names + a live read-only snapshot.
    //    Local Ollama gets NO prompt budget: the owner runs the model, so
    //    trimming detail to protect a hosted token bill makes no sense there.
    const maxPromptTokens = isLocalOllama(env)
      ? Number.POSITIVE_INFINITY
      : intFrom(env.KANBAN_ASK_MAX_PROMPT_TOKENS, DEFAULT_MAX_PROMPT_TOKENS);
    const retrieved = gatherSourceContext(question.trim(), { history });
    // v3.10.4: commit-level history (public GitHub API, cached) so questions
    // about "what changed recently in the code" are answered from fact.
    const recentCommits = await gatherRecentCommits({ fetchImpl: deps.commitsFetch });
    // v3.11.0: full record (fields, log tail, comments) of the cards the
    // question names. Redacted unless the operator opts into raw text.
    const includeRawLogs = String(env.KANBAN_ASK_INCLUDE_LOGS || '').trim().toLowerCase() === 'raw';
    const taskDetails = await gatherTaskDetails(store, question.trim(), {
      projects: projectsScope,
      includeRaw: includeRawLogs,
    });
    const snapshot = gatherSnapshot(store, { projects: projectsScope });
    const fallback = !snapshot || snapshot.available === false;
    // v3.11.0: milestones, archive/trash, backup health and the short audit
    // trail — board data that is a disk file or an accessor, not a route the
    // model could reach on its own.
    const boardFacts = await gatherBoardFacts(store, { projects: projectsScope });
    if (fallback) {
      console.warn('[kanban ask] live board snapshot unavailable; answering from the static knowledge pack');
    }
    const modeInstruction = mode === 'deep' ? DEEP_MODE_INSTRUCTION : SHORT_MODE_INSTRUCTION;
    const systemPrompt = `${buildSystemPrompt({
      snapshot,
      taskDetails,
      boardFacts,
      retrieved,
      recentCommits,
      maxTokens: maxPromptTokens,
    })}\n\n${modeInstruction}`;
    const model = modelName(env);
    // 1500, not 600: a question spanning every project produced a table that
    // was cut off mid-sentence. The budget is a ceiling, not a reservation —
    // a short answer still costs what it costs.
    const maxOutputTokens = intFrom(env.KANBAN_ASK_MAX_OUTPUT_TOKENS, 1500);
    const timeoutMs = intFrom(env.KANBAN_ASK_TIMEOUT_MS, 45000);

    // 6. Call upstream model provider (OpenRouter or Ollama).
    let upstream;
    const startedAt = now();
    const isOllama = provider === 'ollama';
    const targetUrl = isOllama
      ? `${ollamaHost(env)}/v1/chat/completions`
      : OPENROUTER_URL;

    const headers = {
      'Content-Type': 'application/json',
    };

    if (isOllama) {
      // Option 1 (Cloudflare Tunnel) or custom auth gateway support
      if (isNonEmpty(env.KANBAN_ASK_OLLAMA_AUTH_HEADER)) {
        const authVal = env.KANBAN_ASK_OLLAMA_AUTH_HEADER.trim();
        headers['Authorization'] = authVal.startsWith('Bearer ') ? authVal : `Bearer ${authVal}`;
      }
    } else {
      headers['Authorization'] = `Bearer ${env.KANBAN_ASK_OPENROUTER_API_KEY}`;
      headers['HTTP-Referer'] = OPENROUTER_REFERER;
      headers['X-Title'] = OPENROUTER_TITLE;
    }

    const providerLabel = isOllama ? 'Ollama' : 'OpenRouter';
    const messages = [
      { role: 'system', content: systemPrompt },
      ...history,
      { role: 'user', content: question },
    ];
    const promptTokensEst = estimateTokens(messages.map((m) => m.content).join('\n'));

    const reqBody = {
      model,
      messages,
      temperature: 0.2,
    };
    if (isOllama) {
      reqBody.keep_alive = -1;
    }
    // For OpenRouter: clamp output tokens to prevent runaway credit spend.
    // For Ollama (local): do not impose a token limit unless explicitly set
    // in KANBAN_ASK_MAX_OUTPUT_TOKENS, so thinking/reasoning models (qwen3.6)
    // are not truncated during their thought chain.
    if (!isOllama) {
      reqBody.max_tokens = maxOutputTokens;
    } else if (isNonEmpty(env.KANBAN_ASK_MAX_OUTPUT_TOKENS)) {
      reqBody.max_tokens = maxOutputTokens;
    }

    const maxAttempts = isOllama ? 3 : 1;
    let lastErr = null;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      lastErr = null;
      if (clientGone) return; // client left before (re)sending: nothing sent, no charge
      try {
        sent = true;
        upstream = await fetchImpl(targetUrl, {
          method: 'POST',
          headers,
          body: JSON.stringify(reqBody),
          signal: isOllama
            ? AbortSignal.any([AbortSignal.timeout(timeoutMs), clientAbort.signal])
            : AbortSignal.timeout(timeoutMs),
        });
      } catch (err) {
        lastErr = err;
        // undici surfaces a connect failure as TypeError('fetch failed') with
        // the errno on err.cause.code; nothing reached the provider then.
        const errCode = err?.cause?.code || err?.code;
        const isAbort = err && (err.name === 'AbortError' || err.name === 'TimeoutError' || err.code === 'ABORT_ERR');
        if (isAbort || !NOT_REACHED_CODES.has(errCode)) billable = true;
        if (clientAbort.signal.aborted) return; // client is gone; nothing to answer
        const aborted =
          err && (err.name === 'AbortError' || err.name === 'TimeoutError' || err.code === 'ABORT_ERR');
        // The upstream BODY is still never logged — only the shape of the
        // failure, which is what an operator needs and a visitor cannot abuse.
        if (aborted) {
          // Cold-start: a local Ollama is slow to load the model, so a bare
          // timeout on attempt 1-of-3 is exactly the transient it should retry
          // (deep-review). Only give up when attempts are exhausted.
          if (attempt < maxAttempts) {
            if (retryDelayMs > 0) await new Promise((r) => setTimeout(r, retryDelayMs));
            continue;
          }
          logFailure('timeout', `timed out after ${now() - startedAt}ms (KANBAN_ASK_TIMEOUT_MS=${timeoutMs})`);
          logRequest({
            provider,
            model,
            mode,
            history_turns: history.length,
            prompt_tokens_est: promptTokensEst,
            latency_ms: now() - reqStartedAt,
            fast_path: false,
            status: 503,
          });
          return res.status(503).json({ error: 'timeout', code: 'timeout' });
        }
        if (attempt < maxAttempts) {
          if (retryDelayMs > 0) await new Promise((r) => setTimeout(r, retryDelayMs));
        }
        // Final attempt: fall out with lastErr set so the network-log branch
        // below reports the errno (do NOT clear it here).
        continue;
      }
      if (upstream && !(upstream.status >= 400 && upstream.status < 500)) billable = true;
      // Deep-review: an HTTP 5xx (model loading / Ollama capacity) is also the
      // transient a local provider should retry — previously only thrown
      // transport errors did.
      if (upstream && !upstream.ok && upstream.status >= 500 && attempt < maxAttempts) {
        upstream = null;
        if (retryDelayMs > 0) await new Promise((r) => setTimeout(r, retryDelayMs));
        continue;
      }
      break;
    }

    if (lastErr) {
      // `fetch` reports a transport failure as a bare `TypeError` whose
      // MESSAGE and `cause` carry the only useful part — the errno. Logging
      // just the name (v3.6.1) produced "TypeError" and nothing else, which
      // narrowed nothing: DNS failure, refused connection, unreachable
      // network and a TLS error all look identical from the name alone.
      const cause = lastErr?.cause;
      const detail = [
        lastErr?.name,
        lastErr?.message,
        cause?.code || cause?.errno,
        cause?.message && cause.message !== lastErr?.message ? cause.message : null,
        cause?.hostname ? `host=${cause.hostname}` : null,
      ]
        .filter(Boolean)
        .join(' | ');
      logFailure('network', `could not reach ${providerLabel}: ${safeLogValue(detail || 'unknown', 400)}`);
      const errCode = cause?.code || lastErr?.code;
      const code = isOllama && NOT_REACHED_CODES.has(errCode) ? 'ollama_offline' : 'gateway_error';
      logRequest({
        provider,
        model,
        mode,
        history_turns: history.length,
        prompt_tokens_est: promptTokensEst,
        latency_ms: now() - reqStartedAt,
        fast_path: false,
        status: 502,
      });
      return res.status(502).json({ error: 'gateway_error', code });
    }

    if (!upstream || !upstream.ok) {
      const status = upstream?.status ?? 0;
      logFailure(`http_${status}`, `${providerLabel} answered ${status} — ${hintForUpstreamStatus(status, provider)}`);
      const code = classifyUpstreamStatus(status);
      logRequest({
        provider,
        model,
        mode,
        history_turns: history.length,
        prompt_tokens_est: promptTokensEst,
        latency_ms: now() - reqStartedAt,
        fast_path: false,
        status: 502,
      });
      return res.status(502).json({ error: 'gateway_error', code });
    }

    let data;
    try {
      data = await upstream.json();
    } catch {
      if (clientGone) return; // client aborted mid-read: not a provider fault, socket is closed
      logFailure('unparseable', `${providerLabel} returned a 2xx that was not JSON`);
      logRequest({
        provider,
        model,
        mode,
        history_turns: history.length,
        prompt_tokens_est: promptTokensEst,
        latency_ms: now() - reqStartedAt,
        fast_path: false,
        status: 502,
      });
      return res.status(502).json({ error: 'gateway_error', code: 'gateway_error' });
    }

    const answer = data?.choices?.[0]?.message?.content;
    if (typeof answer !== 'string' || answer.trim().length === 0) {
      // A 2xx with no content is the shape an upstream refusal or a
      // length/filter stop takes, so surface the reason the API gives.
      const why = data?.choices?.[0]?.finish_reason || data?.error?.code || 'no content';
      logFailure('empty', `${providerLabel} returned 200 with an empty answer (${safeLogValue(why)})`);
      logRequest({
        provider,
        model,
        mode,
        history_turns: history.length,
        prompt_tokens_est: promptTokensEst,
        latency_ms: now() - reqStartedAt,
        fast_path: false,
        status: 502,
      });
      return res.status(502).json({ error: 'gateway_error', code: 'empty_answer' });
    }

    // 7. Optional second-pass fact-check (KANBAN_ASK_VERIFY_PASS=1) at
    //    temperature 0 against the same source context. Degrades safely to the
    //    original draft with verified: false on error/empty response.
    const verifyEnabled = isVerifyPassEnabled(env);
    const verifyResult = await verifyDraftAnswer({
      draft: answer,
      systemPrompt,
      question,
      maxOutputTokens,
      enabled: verifyEnabled,
      callModel: async ({ systemPrompt: verifySys, messages: verifyMessages, temperature, maxOutputTokens: verifyMaxTokens }) => {
        const verifyBody = {
          model,
          messages: verifyMessages || [
            { role: 'system', content: verifySys },
            { role: 'user', content: question },
          ],
          temperature,
        };
        if (isOllama) {
          verifyBody.keep_alive = -1;
        }
        if (!isOllama || isNonEmpty(env.KANBAN_ASK_MAX_OUTPUT_TOKENS)) {
          verifyBody.max_tokens = verifyMaxTokens;
        }
        const vRes = await fetchImpl(targetUrl, {
          method: 'POST',
          headers,
          body: JSON.stringify(verifyBody),
          signal: isOllama
            ? AbortSignal.any([AbortSignal.timeout(timeoutMs), clientAbort.signal])
            : AbortSignal.timeout(timeoutMs),
        });
        if (!vRes || !vRes.ok) {
          throw new Error(`verify upstream ${vRes?.status ?? 0}`);
        }
        const vData = await vRes.json();
        return vData?.choices?.[0]?.message?.content || '';
      },
    });

    // 8. Code-checked citation validation: strip unknown [file:...] / [card:...]
    //    citations and build sources[] strictly from valid IDs.
    const validFilePaths = new Set([
      ...FILE_MAP.map((f) => f.path),
      ...(Array.isArray(retrieved?.files) ? retrieved.files : []),
    ]);
    const validCardIds = new Set();
    if (typeof store.getTasks === 'function') {
      try {
        const scopeSet = projectsScope ? new Set(projectsScope) : null;
        for (const task of store.getTasks() || []) {
          if (!task || typeof task.id !== 'string') continue;
          if (scopeSet && !scopeSet.has(task.project || 'default')) continue;
          validCardIds.add(task.id);
          if (typeof task.project === 'string' && task.project) {
            validCardIds.add(`${task.project}:${task.id}`);
          }
        }
      } catch {
        // best-effort empty set if store read fails
      }
    }
    if (Array.isArray(taskDetails)) {
      for (const td of taskDetails) {
        if (td && typeof td.id === 'string') {
          validCardIds.add(td.id);
          if (typeof td.project === 'string' && td.project) {
            validCardIds.add(`${td.project}:${td.id}`);
          }
        }
      }
    }
    const citationResult = validateAndExtractCitations(verifyResult.answer, {
      validCardIds,
      validFilePaths,
    });
    const finalAnswer = citationResult.text;

    // Charge before responding so the next request sees the spent slot.
    settle();
    logRequest({
      provider,
      model,
      mode,
      history_turns: history.length,
      prompt_tokens_est: promptTokensEst,
      latency_ms: now() - reqStartedAt,
      fast_path: false,
      status: 200,
    });

    const responsePayload = {
      answer: finalAnswer,
      model,
      provider,
      sources: citationResult.sources,
      dropped_citations: citationResult.dropped_citations,
    };
    if (fallback) responsePayload.fallback = true;
    if (verifyResult.verified !== 'skipped') responsePayload.verified = verifyResult.verified;
    res.json(responsePayload);
    } finally {
      settle();
    }
  });

  return router;
}
