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
//   keepalive expired ...    exit 14  (--keepalive only: --max-wait elapsed, or
//                                      every held card refused its wait)
//
// --keepalive mode KEEPS the cards instead of waking: when a held card comes
// within --stall-margin of its stall deadline (or --lease-margin of its lease),
// or a stall_warning / lease_warning arrives - including one missed while the
// stream was down - it posts a holder log "waiting: <--wait-reason>" as the
// holder agent id, declaring a bounded wait (POST /tasks/:id/logs `wait`;
// v3.29.0+ servers bound consecutive waits to KANBAN_MAX_WAIT_MS in total,
// older servers ignore the field and take the log). It never posts a plain
// log. A refused wait (400, or 409 wait_budget_exhausted) stops keep-alive for
// that card; a 409 not_lease_holder or claim_id_mismatch is reconciled by
// reading the card (gone to someone else or reclaimed -> exit 12, lease expired
// -> exit 11, newer claim of ours -> retry). After --max-wait, or once every
// held card is stopped, it exits 14, so a wedged agent is still reaped. A
// reclaim still exits 12.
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
  isHeldBy,
  isSameClaim,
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
let keepaliveSeq = 0; // allocated per attempt, before dispatch (unique #n)
let keepaliveCount = 0; // successful keep-alive writes
// v3.29.1: bumped on every (re-)prime. A keep-alive dispatched before a
// reconnect is answered about a board state the watcher has since replaced, so
// its answer is discarded like one for an older claim (the next tick re-sends).
let primeEpoch = 0;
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
  else if (d.action === 'keepalive') {
    for (const t of d.targets || [d]) void keepAlive(t.id, t.why);
  }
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
// card per throttle interval; the response's deadlines replace the local
// record. Every write is a DECLARED WAIT: the helper never posts a plain log
// (that would count as genuine progress and reset the server's wait budget).
// A card whose wait is refused (400, or 409 wait_budget_exhausted) is stopped:
// no more writes for it. A 409 not_lease_holder is reconciled against the card.
// ---------------------------------------------------------------------------
// v3.29.1: a stop belongs to ONE claim of the card, keyed by (id, claim
// generation). A refusal for claim A (its wait budget spent) says nothing about
// claim B of the same card (a same-agent /assign, a release + re-claim): once
// the generation moves on the entry is forgotten and B is kept alive again.
const stopped = new Map(); // id -> { gen, why } for the claim that refused

function isStopped(id) {
  const e = stopped.get(id);
  return Boolean(e) && isSameClaim(held, id, e.gen);
}

function stopCard(id, why, gen) {
  stopped.set(id, { gen, why });
  say(`keepalive ${id} stopped: ${why}; no further writes for this claim of the card`);
  heldChanged();
}

/**
 * Run after EVERY change to the held set (a stream frame, a re-prime, a drop,
 * a stop): forget stopped entries for cards that left custody, and when every
 * card still held is stopped, wake the agent (exit 14) rather than sit idle
 * until the reaper takes them.
 */
function heldChanged() {
  if (finished || !opts.keepalive || !held) return;
  // Forget stops for cards that left custody OR whose claim changed.
  for (const id of [...stopped.keys()]) {
    if (!isStopped(id)) {
      stopped.delete(id);
      if (held.has(id)) lastKeepaliveMs.delete(id);
    }
  }
  if (held.size > 0 && [...held.keys()].every((k) => isStopped(k))) {
    finish(EXIT.KEEPALIVE_EXPIRED, `keepalive stopped: every held card refused a wait (${[...stopped.entries()].map(([k, v]) => `${k}: ${v.why}`).join('; ')}); writes stopped`);
  }
}

function dropCard(id, why) {
  held?.delete(id);
  stopped.delete(id);
  say(`keepalive ${id} dropped: ${why}`);
  if (opts.untilFree && held && held.size === 0) return finish(EXIT.STOPPED, 'free: no cards held');
  heldChanged();
}

async function readJson(res) {
  try { return await res.json(); } catch { return null; }
}

// A 409 on a keep-alive can arrive before the reclaim frame (or during a
// stream gap). Read the card and decide instead of guessing. `claim` is the
// generation + reclaim_count snapshot taken when the keep-alive was dispatched:
// if a newer claim has replaced it by the time an answer lands, the answer is
// about the old claim and is discarded (v3.29.1).
async function reconcile(id, project, claim) {
  const stale = () => {
    if (claim.epoch === primeEpoch && isSameClaim(held, id, claim.gen)) return false;
    say(`keepalive ${id}: discarding a reconcile for an older claim (generation ${claim.gen}${claim.epoch !== primeEpoch ? ', stream re-primed since' : ''})`);
    lastKeepaliveMs.delete(id);
    return true;
  };
  let res;
  try {
    res = await fetch(`${opts.url}/tasks/${encodeURIComponent(id)}?project=${encodeURIComponent(project)}`, {
      headers: { ...baseHeaders(), Authorization: `Bearer ${token}` },
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(POST_TIMEOUT_MS)]),
    });
  } catch (err) {
    if (finished) return;
    say(`keepalive ${id} refused (409); cannot read the card (${err?.cause?.code || err?.name || 'error'}); retrying`);
    lastKeepaliveMs.delete(id);
    return;
  }
  if (finished) return;
  if (res.status === 401 || res.status === 403) return finish(EXIT.STREAM_LOST, `stream lost: reading ${id} refused (HTTP ${res.status})`);
  if (stale()) return;
  if (res.status === 404) return dropCard(id, 'card no longer exists (HTTP 404)');
  if (!res.ok) {
    say(`keepalive ${id} refused (409); reading the card answered HTTP ${res.status}; retrying`);
    lastKeepaliveMs.delete(id);
    return;
  }
  const task = await readJson(res);
  if (finished || stale()) return;
  const rec = held?.get(id);
  const before = claim.reclaim_count;
  const count = Number.isInteger(task?.reclaim_count) ? task.reclaim_count : before;
  // A higher reclaim_count is a reclaim even if this agent holds the card
  // again (re-claimed since): the old claim, and possibly its work, is gone.
  if (count > before) {
    held?.delete(id);
    const again = isHeldBy(task, opts.agentId) ? ', re-claimed by this agent since' : (task?.assigned_agent ? `, now held by ${task.assigned_agent}` : ', no owner');
    return finish(EXIT.RECLAIMED, `reclaimed ${id} reclaimed (seen on a refused keep-alive; reclaim_count ${before} -> ${count}, status=${task?.status ?? '?'}${again})${task?.project ? ` project=${task.project}` : ''}`);
  }
  if (!isHeldBy(task, opts.agentId)) {
    held?.delete(id);
    const owner = task?.assigned_agent ? `now held by ${task.assigned_agent}` : 'no owner';
    const how = String(task?.status).toUpperCase() === 'READY' ? 'reclaimed' : 'no longer ours';
    return finish(EXIT.RECLAIMED, `reclaimed ${id} ${how} (seen on a refused keep-alive; status=${task?.status ?? '?'}, ${owner})${task?.project ? ` project=${task.project}` : ''}`);
  }
  const expiresMs = Date.parse(task.claim_expires_at);
  if (!Number.isFinite(expiresMs) || expiresMs <= Date.now()) {
    return finish(EXIT.LEASE_WARNING, `lease_warning ${id} lease expired; keep-alive refused (not_lease_holder) status=${task.status}`);
  }
  // Still ours with a live lease, but under a NEWER claim id (a same-agent
  // /assign or a release + re-claim the stream has not shown us yet): the 409
  // was about the old claim. Leave the record to the stream and retry.
  if (claim.claim_id && typeof task.claim_id === 'string' && task.claim_id !== claim.claim_id) {
    say(`keepalive ${id}: refused for an older claim; a newer claim of ours is in place; retrying`);
    lastKeepaliveMs.delete(id);
    return;
  }
  // Still ours with a live lease: a transient refusal. Refresh and retry.
  if (rec) {
    rec.claim_expires_at = task.claim_expires_at ?? rec.claim_expires_at;
    rec.stall_deadline_at = task.stall_deadline_at ?? rec.stall_deadline_at;
  }
  lastKeepaliveMs.delete(id);
}

async function keepAlive(id, why) {
  if (!opts.keepalive || finished) return;
  if (Date.now() >= maxWaitEndMs) return expire();
  if (inflight.has(id) || isStopped(id)) return;
  const last = lastKeepaliveMs.get(id);
  if (last !== undefined && Date.now() - last < THROTTLE_MS) return;
  const forMs = Math.floor(maxWaitEndMs - Date.now());
  if (forMs < 1000) return; // about to expire: never send a wait-less log
  inflight.add(id);
  lastKeepaliveMs.set(id, Date.now());
  keepaliveSeq += 1;
  const n = keepaliveSeq;
  const dispatched = held?.get(id);
  const body = {
    agent_id: opts.agentId,
    message: keepaliveMessage(opts.waitReason, n, why),
    wait: { reason: opts.waitReason, for_ms: forMs },
    ...(dispatched?.claim_id ? { expected_claim_id: dispatched.claim_id } : {}),
  };
  const project = dispatched?.project || opts.project;
  // v3.29.1: the claim this write is for. Every answer is checked against it,
  // so a delayed response cannot update (or stop, or reconcile) a NEWER claim
  // of the same card that the stream installed while the request was in flight.
  const claim = {
    gen: dispatched?.gen,
    claim_id: dispatched?.claim_id ?? null,
    reclaim_count: dispatched?.reclaim_count ?? 0,
    epoch: primeEpoch,
  };
  const stale = () => {
    if (claim.epoch === primeEpoch && isSameClaim(held, id, claim.gen)) return false;
    say(`keepalive ${id} #${n}: discarding a response for an older claim (generation ${claim.gen}${claim.epoch !== primeEpoch ? ', stream re-primed since' : ''})`);
    lastKeepaliveMs.delete(id);
    return true;
  };
  try {
    const res = await fetch(`${opts.url}/tasks/${encodeURIComponent(id)}/logs?project=${encodeURIComponent(project)}`, {
      method: 'POST',
      headers: { ...baseHeaders(), 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(POST_TIMEOUT_MS)]),
    });
    if (finished) return;
    if (res.status === 401 || res.status === 403) {
      return finish(EXIT.STREAM_LOST, `stream lost: keep-alive for ${id} refused (HTTP ${res.status})`);
    }
    if (stale()) return;
    if (res.status === 404) return dropCard(id, 'card no longer exists (HTTP 404)');
    if (res.status === 400) {
      const err = await readJson(res);
      if (finished || stale()) return;
      return stopCard(id, `wait refused (HTTP 400${err?.error ? `: ${err.error}` : ''})`, claim.gen);
    }
    if (res.status === 409) {
      const err = await readJson(res);
      if (finished || stale()) return;
      if (err?.reason === 'wait_budget_exhausted') return stopCard(id, 'wait budget exhausted (HTTP 409 wait_budget_exhausted)', claim.gen);
      // claim_id_mismatch (v3.29.1): the server holds a different claim than
      // the one this write was for; read the card like a not_lease_holder.
      return await reconcile(id, project, claim);
    }
    if (!res.ok) {
      say(`keepalive ${id} failed: HTTP ${res.status}; retrying`);
      lastKeepaliveMs.delete(id);
      return;
    }
    keepaliveCount += 1;
    const task = await readJson(res);
    if (finished || stale()) return;
    if (task && held?.has(id)) {
      const rec = held.get(id);
      if (task.stall_deadline_at !== undefined) rec.stall_deadline_at = task.stall_deadline_at;
      if (task.claim_expires_at !== undefined) rec.claim_expires_at = task.claim_expires_at;
      if (Number.isFinite(task.stall_window_ms)) rec.stall_window_ms = task.stall_window_ms;
      if (Number.isFinite(task.lease_window_ms)) rec.lease_window_ms = task.lease_window_ms;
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
  for (const id of stopped.keys()) if (isStopped(id)) out.add(id);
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
          const next = initialHeld(list, opts.agentId, prev);
          const reconnect = prev !== null;
          const gapFrom = reconnect ? gapStartMs : null;
          markGapReclaims(prev, list);
          held = next;
          primeEpoch += 1;
          // A re-prime cannot see a same-agent /assign made during the gap on
          // a server without claim_id, so stops on such cards are retried once.
          for (const id of [...stopped.keys()]) if (!held.get(id)?.claim_id) stopped.delete(id);
          outageSinceMs = null;
          attempt = 0;
          say(`${reconnect ? 'reconnected' : 'watching'} project=${opts.project} agent=${opts.agentId}${opts.keepalive ? ' mode=keepalive' : ''} holding=${held.size ? [...held.keys()].join(',') : 'none'}`);
          onDecision(decideGap(prev, next, { nowMs: Date.now(), gapStartMs: gapFrom, keepalive: opts.keepalive }));
          if (finished) return;
          heldChanged();
          if (finished) return;
          tick();
          continue;
        }
        if (!held || !frame.event.startsWith('task.')) continue;
        let data;
        try { data = JSON.parse(frame.data); } catch { continue; }
        onDecision(decideFrame({ event: frame.event, data }, held, { agentId: opts.agentId, nowMs: Date.now(), untilFree: opts.untilFree, keepalive: opts.keepalive }));
        if (finished) return;
        heldChanged();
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
    // Remove the abort listener when the timer wins, so a long outage does
    // not pile one listener per backoff onto the watcher's signal.
    const onAbort = () => { clearTimeout(backoffTimer); resolve(); };
    backoffTimer = setTimeout(() => {
      controller.signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    controller.signal.addEventListener('abort', onAbort, { once: true });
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
