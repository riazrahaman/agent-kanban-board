#!/usr/bin/env node
// agent-watch: protect the cards an agent holds while it waits. Zero
// dependencies (Node >= 20.3, global fetch).
//
// Follows the board's SSE diff stream for one project. Default mode WAKES the
// agent: it EXITS, printing one line, the first time a card held by the given
// agent id gets:
//
//   stall_warning <id> ...   exit 10  (80% of the progress-stall window)
//   lease_warning <id> ...   exit 11  (80% of the lease, or within --lease-margin)
//   reclaimed <id> ...       exit 12  (the reaper took it back to READY)
//   stream lost ...          exit 13  (401/403; never connected; or an outage
//                                      that reached a held deadline)
//   keepalive expired ...    exit 14  (--keepalive only: --max-wait elapsed)
//
// --keepalive mode KEEPS the cards instead of waking: when a held card comes
// within --stall-margin of its stall deadline (or --lease-margin of its lease),
// or a stall_warning / lease_warning arrives - including one missed while the
// stream was down - it posts a holder log "waiting: <--wait-reason>" as the
// holder agent id, declaring a bounded wait (POST /tasks/:id/logs `wait`,
// v3.29.0+ servers; older servers just take the log). That moves the stall
// clock and renews the lease by the normal holder-write rule. After --max-wait
// it stops writing and exits 14, so a wedged agent is still reaped. A reclaim
// still exits 12.
//
// Since v3.29.0 the stream is RECONNECTED instead of ending the watch: on a
// connect failure, a closed stream (a board redeploy) or a silent one, it
// retries with jittered backoff (1 s -> 30 s), mints a fresh stream ticket and
// re-primes the held map; a warning or reclaim missed in the gap is reported
// from the local deadlines. It gives up (exit 13) only on 401/403, when it has
// never connected for 2 minutes, or when an outage lasts until within
// max(--lease-margin, 1 min) of the nearest held deadline.
//
// Exit 0 only on SIGTERM/SIGINT, or with --until-free once the agent holds no
// cards. Usage errors exit 64. Meant to run in a terminal that wakes the agent
// when the process exits (for example an AgentGrid spawn_terminal with
// notifyOnExit).
//
//   KANBAN_TOKEN=... node scripts/agent-watch.mjs --project kanbann --agent builder-1
//   KANBAN_TOKEN=... node scripts/agent-watch.mjs --project kanbann --agent builder-1 \
//       --keepalive --wait-reason "CI on main" --max-wait 90
//
// Options (env fallback in brackets):
//   --url <base>          board API base [KANBAN_URL, default http://localhost:4000/api]
//   --project <name>      project to watch [KANBAN_PROJECT]  (required)
//   --agent <id>          holder agent id to watch [KANBAN_AGENT_ID]  (required)
//   --lease-margin <min>  lease margin, checked locally [KANBAN_WATCH_LEASE_MARGIN_MIN,
//                         default 2; 0 disables]
//   --until-free          exit 0 as soon as the agent holds no cards
//   --keepalive           keep held cards alive instead of waking (needs KANBAN_TOKEN)
//   --wait-reason <text>  what the agent waits for (required with --keepalive)
//   --max-wait <min>      stop keep-alive writes and exit 14 after N minutes (default 120)
//   --stall-margin <min>  keep-alive this long before the stall deadline (default 8)
// Token: KANBAN_TOKEN only (never a CLI argument, never printed). Optional
// KANBAN_AGENT_ROLE (default builder) and KANBAN_AGENT_HARNESS headers.
//
// Auth follows the browser client: with a token, mint a single-use stream
// ticket (POST /auth/stream-ticket) and open /events?ticket=...; if minting is
// not available, fall back to the bearer header. Without a token the stream is
// opened anonymously (works when KANBAN_READ_AUTH is off).

import {
  EXIT,
  backoffMs,
  createSseParser,
  decideFrame,
  decideGap,
  decideOutage,
  decideTick,
  fmtLeft,
  initialHeld,
  keepaliveMessage,
  markGapReclaims,
  parseArgs,
} from './agent-watch-core.mjs';

// Test-only knobs (all optional). The server pings every 20 s; the watchdog
// also bounds connecting (armed BEFORE the ticket mint and /events request).
const envMs = (name, dflt) => (Number(process.env[name]) > 0 ? Number(process.env[name]) : dflt);
const PING_TIMEOUT_MS = envMs('KANBAN_WATCH_PING_TIMEOUT_MS', 65_000);
const MINT_TIMEOUT_MS = Math.min(15_000, Math.floor(PING_TIMEOUT_MS / 3));
const TICK_MS = envMs('KANBAN_WATCH_TICK_MS', 15_000);
const BACKOFF_BASE_MS = envMs('KANBAN_WATCH_BACKOFF_BASE_MS', 1_000);
const BACKOFF_MAX_MS = envMs('KANBAN_WATCH_BACKOFF_MAX_MS', 30_000);
const STARTUP_GRACE_MS = envMs('KANBAN_WATCH_STARTUP_GRACE_MS', 120_000);
const POST_TIMEOUT_MS = 15_000;

const USAGE = 'usage: KANBAN_TOKEN=... node scripts/agent-watch.mjs --project <p> --agent <id> [--url <api>] [--lease-margin <min>] [--until-free] [--keepalive --wait-reason <text> [--max-wait <min>] [--stall-margin <min>]]\n';
const { opts, errors } = parseArgs(process.argv.slice(2), process.env);
if (opts.help) {
  process.stdout.write(USAGE);
  process.exit(EXIT.STOPPED);
}
if (errors.length) {
  for (const e of errors) process.stderr.write(`agent-watch: ${e}\n`);
  process.exit(EXIT.USAGE);
}

const token = process.env.KANBAN_TOKEN || '';
const marginMs = opts.leaseMarginMin * 60_000;
const stallMarginMs = opts.stallMarginMin * 60_000;
const guardMs = Math.max(marginMs, 60_000);
const startedMs = Date.now();
const maxWaitEndMs = startedMs + opts.maxWaitMin * 60_000;
const controller = new AbortController(); // the whole watcher
let conn = null; // AbortController of the current connection
let finished = false;
let tickTimer = null;
let pingTimer = null;
let backoffTimer = null;
let held = null; // id -> record, set by the first priming `tasks` frame
let outageSinceMs = startedMs; // not connected yet
let gapStartMs = null; // last moment the stream was known alive, during a gap
let lastError = 'no response from the board';
let keepaliveCount = 0;
let serverTakesWait = true;
const inflight = new Set();
const lastKeepaliveMs = new Map();

function scrub(s) {
  const text = String(s ?? '');
  return token ? text.split(token).join('[redacted]') : text;
}

function say(line) {
  process.stdout.write(`${scrub(line)}\n`);
}

function finish(code, line) {
  if (finished) return;
  finished = true;
  clearInterval(tickTimer);
  clearTimeout(pingTimer);
  clearTimeout(backoffTimer);
  controller.abort();
  if (line) say(line);
  process.exitCode = code;
  // Let stdout flush, then leave even if a socket lingers.
  setTimeout(() => process.exit(code), 50).unref();
}

function onDecision(d) {
  if (!d || finished) return;
  if (d.action === 'exit') finish(d.code, d.line);
  else if (d.action === 'keepalive') void keepAlive(d.id, d.why);
}

for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => finish(EXIT.STOPPED, `stopped (${sig})`));
}

function baseHeaders() {
  const h = { 'X-Agent-Id': opts.agentId, 'X-Agent-Role': process.env.KANBAN_AGENT_ROLE || 'builder' };
  if (process.env.KANBAN_AGENT_HARNESS) h['X-Agent-Harness'] = process.env.KANBAN_AGENT_HARNESS;
  return h;
}

class AuthRefused extends Error {}

async function mintTicket(signal) {
  if (!token) return null;
  let res;
  try {
    res = await fetch(`${opts.url}/auth/stream-ticket`, {
      method: 'POST',
      headers: { ...baseHeaders(), 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ project: opts.project }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(MINT_TIMEOUT_MS)]),
    });
  } catch {
    return null;
  }
  if (res.status === 401 || res.status === 403) throw new AuthRefused(`stream ticket refused (HTTP ${res.status})`);
  if (!res.ok) return null;
  try {
    const body = await res.json();
    return typeof body?.ticket === 'string' ? body.ticket : null;
  } catch {
    return null;
  }
}

function armPing(what = 'no data or ping') {
  clearTimeout(pingTimer);
  const c = conn;
  pingTimer = setTimeout(() => {
    lastError = `${what} for ${PING_TIMEOUT_MS / 1000}s`;
    c?.abort();
  }, PING_TIMEOUT_MS);
}

// ---------------------------------------------------------------------------
// Keep-alive writes (--keepalive). One in flight per card, at most one per
// card per tick interval; the response's deadlines replace the local record.
// ---------------------------------------------------------------------------
async function keepAlive(id, why) {
  if (!opts.keepalive || finished) return;
  if (Date.now() >= maxWaitEndMs) return expire();
  if (inflight.has(id)) return;
  const last = lastKeepaliveMs.get(id);
  if (last !== undefined && Date.now() - last < THROTTLE_MS) return;
  inflight.add(id);
  lastKeepaliveMs.set(id, Date.now());
  const n = keepaliveCount + 1;
  const forMs = Math.max(0, Math.floor(maxWaitEndMs - Date.now()));
  const body = { agent_id: opts.agentId, message: keepaliveMessage(opts.waitReason, n, why) };
  if (serverTakesWait && forMs >= 1000) body.wait = { reason: opts.waitReason, for_ms: forMs };
  const project = held?.get(id)?.project || opts.project;
  try {
    const post = () => fetch(`${opts.url}/tasks/${encodeURIComponent(id)}/logs?project=${encodeURIComponent(project)}`, {
      method: 'POST',
      headers: { ...baseHeaders(), 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(POST_TIMEOUT_MS)]),
    });
    let res = await post();
    if (finished) return;
    if (res.status === 400 && body.wait) {
      // A server with declared waits disabled (KANBAN_MAX_WAIT_MS=0): a plain
      // holder log still moves the stall clock.
      serverTakesWait = false;
      delete body.wait;
      res = await post();
      if (finished) return;
    }
    if (res.status === 401 || res.status === 403) {
      return finish(EXIT.STREAM_LOST, `stream lost: keep-alive for ${id} refused (HTTP ${res.status})`);
    }
    if (res.status === 404 || res.status === 409) {
      // Gone, or no longer ours (not_lease_holder). A reclaim arrives on the
      // stream (exit 12); a handoff simply drops the card from the watch.
      held?.delete(id);
      say(`keepalive ${id} skipped: HTTP ${res.status} (no longer held)`);
      if (opts.untilFree && held && held.size === 0) finish(EXIT.STOPPED, 'free: no cards held');
      return;
    }
    if (!res.ok) {
      say(`keepalive ${id} failed: HTTP ${res.status}; retrying`);
      lastKeepaliveMs.delete(id);
      return;
    }
    keepaliveCount = n;
    let task = null;
    try { task = await res.json(); } catch { /* keep the old record */ }
    if (task && held?.has(id)) {
      const rec = held.get(id);
      if (task.stall_deadline_at !== undefined) rec.stall_deadline_at = task.stall_deadline_at;
      if (task.claim_expires_at !== undefined) rec.claim_expires_at = task.claim_expires_at;
      if (Number.isFinite(task.stall_window_ms)) rec.stall_window_ms = task.stall_window_ms;
    }
    const now = Date.now();
    const parts = [`keepalive ${id} #${n}`, why ? `(${why})` : ''];
    if (task?.stall_deadline_at) parts.push(`stall_deadline_in=${fmtLeft(Date.parse(task.stall_deadline_at) - now)}`);
    if (task?.claim_expires_at) parts.push(`lease_expires_in=${fmtLeft(Date.parse(task.claim_expires_at) - now)}`);
    parts.push(`max_wait_left=${fmtLeft(maxWaitEndMs - now)}`);
    say(parts.filter(Boolean).join(' '));
  } catch (err) {
    if (finished) return;
    say(`keepalive ${id} failed: ${err?.cause?.code || err?.name || 'error'}; retrying`);
    lastKeepaliveMs.delete(id);
  } finally {
    inflight.delete(id);
  }
}

const THROTTLE_MS = Math.min(TICK_MS, 15_000);
function throttled(now) {
  const out = new Set(inflight);
  for (const [id, at] of lastKeepaliveMs) if (now - at < THROTTLE_MS) out.add(id);
  return out;
}

function expire() {
  finish(EXIT.KEEPALIVE_EXPIRED, `keepalive expired: --max-wait ${opts.maxWaitMin}m elapsed after ${keepaliveCount} keep-alive write(s); writes stopped${held && held.size ? `, still holding ${[...held.keys()].join(',')}` : ''}`);
}

function tick() {
  if (finished) return;
  const now = Date.now();
  if (opts.keepalive && now >= maxWaitEndMs) return expire();
  if (held) onDecision(decideTick(held, { nowMs: now, marginMs, untilFree: opts.untilFree, keepalive: opts.keepalive, stallMarginMs, skip: throttled(now) }));
  if (finished) return;
  onDecision(decideOutage(held, { nowMs: now, outageSinceMs, guardMs, startupGraceMs: STARTUP_GRACE_MS, lastError }));
}

// ---------------------------------------------------------------------------
// One connection: mint, open, read until it ends. Throws AuthRefused on
// 401/403; returns normally (with lastError set) on any retryable loss.
// ---------------------------------------------------------------------------
async function connectOnce() {
  conn = new AbortController();
  const signal = AbortSignal.any([controller.signal, conn.signal]);
  armPing('no response from the board');
  const ticket = await mintTicket(signal);
  if (finished) return;
  const qs = new URLSearchParams({ project: opts.project, prime: '1' });
  if (ticket) qs.set('ticket', ticket);
  const headers = { ...baseHeaders(), Accept: 'text/event-stream' };
  if (token && !ticket) headers.Authorization = `Bearer ${token}`;

  let res;
  try {
    res = await fetch(`${opts.url}/events?${qs}`, { headers, signal });
  } catch (err) {
    if (!conn.signal.aborted) lastError = `cannot connect to ${opts.url}/events (${err?.cause?.code || err?.message || 'error'})`;
    return;
  }
  if (res.status === 401 || res.status === 403) throw new AuthRefused(`/events answered HTTP ${res.status}`);
  if (!res.ok || !res.body) {
    lastError = `/events answered HTTP ${res.status}`;
    return;
  }

  const parse = createSseParser();
  const decoder = new TextDecoder();
  armPing();
  try {
    for await (const chunk of res.body) {
      if (finished) return;
      armPing();
      if (outageSinceMs === null) gapStartMs = Date.now();
      for (const frame of parse(decoder.decode(chunk, { stream: true }))) {
        if (frame.event === 'tasks') {
          let list = [];
          try { list = JSON.parse(frame.data); } catch { /* keep empty */ }
          const prev = held;
          const next = initialHeld(list, opts.agentId);
          const reconnect = prev !== null;
          const gapFrom = reconnect ? gapStartMs : null;
          markGapReclaims(prev, list);
          held = next;
          outageSinceMs = null;
          attempt = 0;
          say(`${reconnect ? 'reconnected' : 'watching'} project=${opts.project} agent=${opts.agentId}${opts.keepalive ? ' mode=keepalive' : ''} holding=${held.size ? [...held.keys()].join(',') : 'none'}`);
          onDecision(decideGap(prev, next, { nowMs: Date.now(), gapStartMs: gapFrom, keepalive: opts.keepalive }));
          if (finished) return;
          tick();
          continue;
        }
        if (!held || !frame.event.startsWith('task.')) continue;
        let data;
        try { data = JSON.parse(frame.data); } catch { continue; }
        onDecision(decideFrame({ event: frame.event, data }, held, { agentId: opts.agentId, nowMs: Date.now(), untilFree: opts.untilFree, keepalive: opts.keepalive }));
        if (finished) return;
      }
    }
    lastError = 'server closed the stream';
  } catch (err) {
    if (finished) return;
    if (!conn.signal.aborted) lastError = err?.cause?.code || err?.message || 'read error';
  }
}

let attempt = 0;
function sleep(ms) {
  return new Promise((resolve) => {
    backoffTimer = setTimeout(resolve, ms);
    controller.signal.addEventListener('abort', () => { clearTimeout(backoffTimer); resolve(); }, { once: true });
  });
}

async function main() {
  tickTimer = setInterval(tick, TICK_MS);
  while (!finished) {
    try {
      await connectOnce();
    } catch (err) {
      if (err instanceof AuthRefused) return finish(EXIT.STREAM_LOST, `stream lost: ${err.message}`);
      lastError = err?.message || String(err);
    }
    clearTimeout(pingTimer);
    if (finished) return;
    if (outageSinceMs === null) {
      outageSinceMs = Date.now();
      // The stream was alive until its last chunk; a warning due after that
      // may have been missed.
      if (gapStartMs === null) gapStartMs = outageSinceMs;
    }
    onDecision(decideOutage(held, { nowMs: Date.now(), outageSinceMs, guardMs, startupGraceMs: STARTUP_GRACE_MS, lastError }));
    if (finished) return;
    const wait = backoffMs(attempt, { baseMs: BACKOFF_BASE_MS, maxMs: BACKOFF_MAX_MS });
    attempt += 1;
    say(`stream lost: ${lastError}; reconnecting in ${fmtLeft(wait)}`);
    await sleep(wait);
  }
}

main().catch((err) => finish(EXIT.STREAM_LOST, `stream lost: ${err?.message || err}`));
