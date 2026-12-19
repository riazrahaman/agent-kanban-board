// Pure decision logic for scripts/agent-watch.mjs (no I/O, no timers, no env).
// Kept in its own module so server/test/kanban.agentwatch.test.js can pin it.
//
// The watcher tracks the cards one agent holds and decides, per SSE frame or
// per clock tick, whether the agent must be woken (the script then exits with a
// non-zero code and one line), whether it is free (exit 0 under --until-free),
// or whether to keep watching. v3.29.0: under --keepalive a warning or a card
// near its deadline yields `{ action: 'keepalive', id }` instead of an exit,
// and the script writes a holder log ("waiting: <reason>") itself.

export const EXIT = Object.freeze({
  STOPPED: 0, // SIGTERM/SIGINT, or --until-free and nothing is held
  STALL_WARNING: 10,
  LEASE_WARNING: 11,
  RECLAIMED: 12,
  STREAM_LOST: 13, // 401/403, never connected, or an outage that reached a held deadline
  KEEPALIVE_EXPIRED: 14, // --keepalive: --max-wait elapsed, keep-alive writes stopped
  USAGE: 64,
});

// The statuses in which a card is "held" for the watcher: exactly the statuses
// the server's reaper can warn about or reclaim (server/store/leases.js
// leaseExpiryMsFor: ACTIVE_STATUSES minus READY_TO_SHIP). READY_TO_SHIP still
// carries an owner and a lease, but the reaper never warns or reclaims it, so
// it is finished work: not watched, and it does not block --until-free.
// kanban.agentwatch.test.js pins this set to the server's predicate per status.
export const HELD_STATUSES = new Set(['PLANNING', 'IN_PROGRESS', 'IN_REVIEW', 'VALIDATION']);
const GONE_KINDS = new Set(['deleted', 'removed', 'archived']);

const norm = (v) => (typeof v === 'string' ? v.trim().toLowerCase() : '');

/** Is `task` held by `agentId` right now (owner match, held status)? */
export function isHeldBy(task, agentId) {
  if (!task || typeof task !== 'object') return false;
  if (!HELD_STATUSES.has(String(task.status || '').toUpperCase())) return false;
  return norm(task.assigned_agent) !== '' && norm(task.assigned_agent) === norm(agentId);
}

// v3.29.1: a claim GENERATION per held record. Servers from v3.29.1 issue a
// `claim_id`, fresh on every claim / assign / hand-off and kept across
// renewals, so it IS the generation: same claim_id, same claim. Against an
// older server (no claim_id) the watcher numbers claims itself: a record keeps
// its predecessor's `gen` while the card stays held with an unchanged
// reclaim_count, and gets a fresh one when it enters custody or reclaim_count
// moves (a same-agent /assign is invisible there). A keep-alive captures `gen`
// at dispatch; a response that arrives after the generation moved on belongs to
// an older claim and must not touch the newer one (isSameClaim).
let genSeq = 0;
const claimIdOf = (task) => (typeof task?.claim_id === 'string' && task.claim_id !== '' ? task.claim_id : null);
function claimGen(task, prev) {
  const claimId = claimIdOf(task);
  const count = Number.isInteger(task.reclaim_count) ? task.reclaim_count : 0;
  const same = prev && Number.isInteger(prev.gen) && (claimId !== null || prev.claim_id
    ? prev.claim_id === claimId
    : (prev.reclaim_count ?? 0) === count);
  if (same) return prev.gen;
  genSeq += 1;
  return genSeq;
}

/**
 * Does the held record for `id` still belong to the claim generation `gen`
 * captured when a request was dispatched? False once the card left custody or
 * a newer claim replaced it.
 */
export function isSameClaim(held, id, gen) {
  const rec = held?.get(String(id));
  return Boolean(rec) && Number.isInteger(gen) && rec.gen === gen;
}

/** A held-card record: only the fields the decisions need. `prev` is the
 * record it replaces (same card), if any, to carry the claim generation. */
function record(task, prev = null) {
  return {
    id: String(task.id),
    project: task.project ?? null,
    status: task.status ?? null,
    claim_expires_at: task.claim_expires_at ?? null,
    claim_lease_ms: Number.isFinite(task.claim_lease_ms) ? task.claim_lease_ms : null,
    // v3.29.0 servers: the EFFECTIVE window (pinned or the default TTL).
    lease_window_ms: Number.isFinite(task.lease_window_ms) ? task.lease_window_ms : null,
    stall_deadline_at: task.stall_deadline_at ?? null,
    stall_window_ms: Number.isFinite(task.stall_window_ms) ? task.stall_window_ms : null,
    reclaim_count: Number.isInteger(task.reclaim_count) ? task.reclaim_count : 0,
    claim_id: claimIdOf(task),
    gen: claimGen(task, prev),
  };
}

/** Build the initial held map (id -> record) from a GET /tasks list. On a
 * re-prime, `prevHeld` carries the claim generation of cards still held. */
export function initialHeld(tasks, agentId, prevHeld = null) {
  const held = new Map();
  for (const t of Array.isArray(tasks) ? tasks : []) {
    if (isHeldBy(t, agentId)) held.set(String(t.id), record(t, prevHeld?.get(String(t.id)) ?? null));
  }
  return held;
}

/** Time left as `Nm`, or `Ns` under a minute. */
export function fmtLeft(ms) {
  const left = Math.max(0, ms);
  return left < 60000 ? `${Math.round(left / 1000)}s` : `${Math.round(left / 60000)}m`;
}

function timeUntil(iso, nowMs) {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return null;
  return fmtLeft(ms - nowMs);
}

function describe(task, nowMs) {
  const parts = [];
  if (task.status) parts.push(`status=${task.status}`);
  if (task.project) parts.push(`project=${task.project}`);
  const lease = task.claim_expires_at ? timeUntil(task.claim_expires_at, nowMs) : null;
  if (lease !== null) parts.push(`lease_expires_in=${lease}`);
  const stall = task.stall_deadline_at ? timeUntil(task.stall_deadline_at, nowMs) : null;
  if (stall !== null) parts.push(`stall_deadline_in=${stall}`);
  return parts.join(' ');
}

function wake(code, kind, id, detail) {
  return { action: 'exit', code, line: `${kind} ${id}${detail ? ` ${detail}` : ''}` };
}

function target(id, why, project) {
  return { id, why, project: project ?? null };
}

/** A keepalive decision for one or more cards (`targets`; id/why mirror the first). */
function keepalive(id, why, project) {
  return keepaliveAll([target(id, why, project)]);
}

function keepaliveAll(targets) {
  if (!targets.length) return null;
  return { action: 'keepalive', id: targets[0].id, why: targets[0].why, project: targets[0].project, targets };
}

/**
 * Decide on one SSE frame. `event` is the SSE event name (e.g. `task.reclaimed`),
 * `data` the parsed JSON payload. Mutates `held` to follow the agent's cards.
 * Returns `{ action: 'exit', code, line }` or `{ action: 'continue' }`.
 *
 * Triggers (only for a card held by `agentId`):
 *   task.stall_warning  -> exit STALL_WARNING
 *   task.lease_warning  -> exit LEASE_WARNING
 *   task.reclaimed      -> exit RECLAIMED (the frame's task no longer names the
 *                          holder, so "held" means: in the held map before it)
 * Everything else only updates the held map (claims, renewals, handoffs, DONE).
 */
export function decideFrame({ event, data }, held, { agentId, nowMs = Date.now(), untilFree = false, keepalive: keepaliveMode = false } = {}) {
  if (typeof event !== 'string' || !event.startsWith('task.')) return { action: 'continue' };
  const kind = event.slice('task.'.length);
  const task = data && typeof data === 'object' ? data.task : null;
  if (!task || task.id === undefined || task.id === null) return { action: 'continue' };
  const id = String(task.id);
  const wasHeld = held.has(id);
  const heldNow = isHeldBy(task, agentId);

  if (kind === 'reclaimed') {
    if (wasHeld) {
      held.delete(id);
      const reason = data.reason ? `reason=${data.reason}` : '';
      return wake(EXIT.RECLAIMED, 'reclaimed', id, [reason, task.project ? `project=${task.project}` : ''].filter(Boolean).join(' '));
    }
    return freeCheck(held, untilFree);
  }
  if ((kind === 'stall_warning' || kind === 'lease_warning') && heldNow) {
    held.set(id, record(task, held.get(id)));
    // --keepalive: answer the warning with a holder write instead of waking.
    if (keepaliveMode) return keepalive(id, kind, task.project);
    return wake(kind === 'stall_warning' ? EXIT.STALL_WARNING : EXIT.LEASE_WARNING, kind, id, describe(task, nowMs));
  }

  if (GONE_KINDS.has(kind) || !heldNow) held.delete(id);
  else held.set(id, record(task, held.get(id)));
  return freeCheck(held, untilFree);
}

function freeCheck(held, untilFree) {
  if (untilFree && held.size === 0) return { action: 'exit', code: EXIT.STOPPED, line: 'free: no cards held' };
  return { action: 'continue' };
}

/**
 * Local margin check, run on start and on a clock tick: wake when a held card's
 * lease is within `marginMs` of expiry (a backstop for a server without
 * lease_warning, or a reaper interval longer than the margin). `marginMs <= 0`
 * disables it. Returns the same shape as decideFrame.
 *
 * --keepalive (`keepalive: true`): the check runs on the LOCAL deadlines, so it
 * also covers a warning the stream never delivered (a reconnect gap, a board
 * restart). A card within `stallMarginMs` of `stall_deadline_at`, or within
 * `marginMs` of `claim_expires_at`, yields `{ action: 'keepalive', id }`.
 * `skip` (a Set of ids) passes over cards whose write is in flight, throttled
 * or stopped. Every eligible card is returned in `targets`.
 */
export function decideTick(held, { nowMs = Date.now(), marginMs = 0, untilFree = false, keepalive: keepaliveMode = false, stallMarginMs = 0, skip = null } = {}) {
  if (keepaliveMode) {
    // Every eligible card, not just the first: one card's failing or
    // throttled write must never starve the others.
    const targets = [];
    for (const card of held.values()) {
      if (skip && skip.has(card.id)) continue; // in flight / just written / stopped
      const stallMs = Date.parse(card.stall_deadline_at);
      const leaseMs = Date.parse(card.claim_expires_at);
      if (stallMarginMs > 0 && !Number.isNaN(stallMs) && stallMs - nowMs <= stallMarginMs) {
        targets.push(target(card.id, `stall_deadline_in=${fmtLeft(stallMs - nowMs)}`, card.project));
      } else if (marginMs > 0 && !Number.isNaN(leaseMs) && leaseMs - nowMs <= marginMs) {
        targets.push(target(card.id, `lease_expires_in=${fmtLeft(leaseMs - nowMs)}`, card.project));
      }
    }
    return keepaliveAll(targets) || freeCheck(held, untilFree);
  }
  if (marginMs > 0) {
    for (const card of held.values()) {
      const expiresMs = Date.parse(card.claim_expires_at);
      if (Number.isNaN(expiresMs)) continue;
      if (expiresMs - nowMs <= marginMs) {
        return wake(EXIT.LEASE_WARNING, 'lease_warning', card.id, `lease_expires_in=${fmtLeft(expiresMs - nowMs)} (within --lease-margin)${card.status ? ` status=${card.status}` : ''}`);
      }
    }
  }
  return freeCheck(held, untilFree);
}

/** The server's warning point: 80% of the window, i.e. deadline - 20%. */
const WARNING_FRACTION = 0.8;

/**
 * After a reconnect: compare the held map from before the gap with the freshly
 * primed one and report what the stream did not deliver while it was down.
 *   - a card whose reclaim_count went up was reclaimed during the gap, even if
 *     the agent has re-claimed it since -> exit RECLAIMED (both modes);
 *   - a card whose stall (or pinned-lease) warning point fell inside the gap
 *     [gapStartMs, nowMs] -> exit STALL_WARNING / LEASE_WARNING, or under
 *     --keepalive a keepalive action.
 * `nextHeld` is the primed map (already filtered to the agent); `prevHeld` may
 * be null when there was no earlier connection.
 */
export function decideGap(prevHeld, nextHeld, { nowMs = Date.now(), gapStartMs = null, keepalive: keepaliveMode = false } = {}) {
  if (prevHeld) {
    for (const [id, before] of prevHeld) {
      // A higher reclaim_count is a reclaim, whoever holds the card now: the
      // agent may already have re-claimed it during the gap (its work on the
      // old claim may be lost, so it must be told).
      if (before.reclaimedSeen) {
        const again = nextHeld.has(id) ? ' (re-claimed by this agent since)' : '';
        return wake(EXIT.RECLAIMED, 'reclaimed', id, `during a stream gap${again}${before.project ? ` project=${before.project}` : ''}`);
      }
    }
  }
  if (gapStartMs === null) return { action: 'continue' };
  const targets = [];
  for (const card of nextHeld.values()) {
    const stallMs = Date.parse(card.stall_deadline_at);
    if (!Number.isNaN(stallMs) && card.stall_window_ms) {
      const warnAt = stallMs - card.stall_window_ms * (1 - WARNING_FRACTION);
      if (warnAt >= gapStartMs && warnAt <= nowMs) {
        if (!keepaliveMode) return wake(EXIT.STALL_WARNING, 'stall_warning', card.id, `missed during a stream gap stall_deadline_in=${fmtLeft(stallMs - nowMs)}`);
        targets.push(target(card.id, 'stall_warning (missed during a stream gap)', card.project));
        continue;
      }
    }
    // The pinned window, else the server's effective window (v3.29.0
    // lease_window_ms), so an unpinned default-TTL lease is covered too.
    const leaseWindow = card.claim_lease_ms || card.lease_window_ms;
    const leaseMs = Date.parse(card.claim_expires_at);
    if (!Number.isNaN(leaseMs) && leaseWindow) {
      const warnAt = leaseMs - leaseWindow * (1 - WARNING_FRACTION);
      if (warnAt >= gapStartMs && warnAt <= nowMs) {
        if (!keepaliveMode) return wake(EXIT.LEASE_WARNING, 'lease_warning', card.id, `missed during a stream gap lease_expires_in=${fmtLeft(leaseMs - nowMs)}`);
        targets.push(target(card.id, 'lease_warning (missed during a stream gap)', card.project));
      }
    }
  }
  return keepaliveAll(targets) || { action: 'continue' };
}

/**
 * Mark the cards in `prevHeld` that the primed snapshot shows as reclaimed (a
 * higher reclaim_count, whether or not the agent holds the card again), so
 * decideGap can report them. `tasks` is the full primed list (unfiltered).
 */
export function markGapReclaims(prevHeld, tasks) {
  if (!prevHeld) return prevHeld;
  const byId = new Map((Array.isArray(tasks) ? tasks : []).map((t) => [String(t?.id), t]));
  for (const [id, before] of prevHeld) {
    const now = byId.get(id);
    const count = Number.isInteger(now?.reclaim_count) ? now.reclaim_count : 0;
    before.reclaimedSeen = Boolean(now) && count > (before.reclaim_count ?? 0);
  }
  return prevHeld;
}

/** Epoch ms of the nearest stall or lease deadline among held cards, or null. */
export function nearestDeadlineMs(held) {
  let best = null;
  for (const card of held.values()) {
    for (const iso of [card.stall_deadline_at, card.claim_expires_at]) {
      const ms = Date.parse(iso);
      if (!Number.isNaN(ms) && (best === null || ms < best)) best = ms;
    }
  }
  return best;
}

/**
 * While the stream is down (`outageSinceMs` set): give up with STREAM_LOST once
 * the outage reaches `guardMs` before the nearest held deadline - the agent has
 * to act itself from there. Before the first successful prime (`held` null)
 * nothing is known, so the watcher gives up after `startupGraceMs` instead of
 * silently protecting nothing. With no held cards it retries indefinitely.
 */
export function decideOutage(held, { nowMs = Date.now(), outageSinceMs = null, guardMs = 60000, startupGraceMs = 120000, lastError = 'stream lost' } = {}) {
  if (outageSinceMs === null) return { action: 'continue' };
  const forS = Math.round((nowMs - outageSinceMs) / 1000);
  if (!held) {
    if (nowMs - outageSinceMs >= startupGraceMs) {
      return { action: 'exit', code: EXIT.STREAM_LOST, line: `stream lost: ${lastError} (never connected; gave up after ${forS}s of retries)` };
    }
    return { action: 'continue' };
  }
  const nearest = nearestDeadlineMs(held);
  if (nearest === null) return { action: 'continue' };
  if (nowMs >= nearest - guardMs) {
    return { action: 'exit', code: EXIT.STREAM_LOST, line: `stream lost: ${lastError} (down ${forS}s; a held deadline is ${fmtLeft(nearest - nowMs)} away)` };
  }
  return { action: 'continue' };
}

/** Jittered exponential backoff: 1 s, 2 s, 4 s ... capped at 30 s, each in [d/2, d]. */
export function backoffMs(attempt, { baseMs = 1000, maxMs = 30000, rand = Math.random } = {}) {
  const d = Math.min(maxMs, baseMs * 2 ** Math.max(0, Math.min(attempt, 20)));
  return Math.round(d / 2 + rand() * (d / 2));
}

/** The keep-alive log line. Always starts with "waiting: <reason>". */
export function keepaliveMessage(reason, n, why) {
  return `waiting: ${reason} (agent-watch keep-alive #${n}${why ? `, ${why}` : ''})`;
}

/**
 * Incremental SSE parser: feed text chunks, get back complete frames
 * `{ event, data }` (data is the raw joined string). Comment lines (`: ping`)
 * are dropped; `event` defaults to `message` per the SSE spec.
 */
export function createSseParser() {
  let buf = '';
  return function feed(chunk) {
    buf += chunk;
    const frames = [];
    let idx;
    // Frames end at a blank line; accept \n\n and \r\n\r\n.
    let m;
    while ((m = /\r?\n\r?\n/.exec(buf)) !== null) {
      idx = m.index;
      const raw = buf.slice(0, idx);
      buf = buf.slice(idx + m[0].length);
      let event = 'message';
      const data = [];
      for (const line of raw.split(/\r?\n/)) {
        if (line === '' || line.startsWith(':')) continue;
        const colon = line.indexOf(':');
        const field = colon === -1 ? line : line.slice(0, colon);
        let value = colon === -1 ? '' : line.slice(colon + 1);
        if (value.startsWith(' ')) value = value.slice(1);
        if (field === 'event') event = value;
        else if (field === 'data') data.push(value);
      }
      if (data.length || event !== 'message') frames.push({ event, data: data.join('\n') });
    }
    return frames;
  };
}

/** Parse argv (no token flag on purpose: the token is read from env only). */
export function parseArgs(argv, env = {}) {
  const opts = {
    url: env.KANBAN_URL || 'http://localhost:4000/api',
    project: env.KANBAN_PROJECT || '',
    agentId: env.KANBAN_AGENT_ID || '',
    leaseMarginMin: env.KANBAN_WATCH_LEASE_MARGIN_MIN !== undefined && env.KANBAN_WATCH_LEASE_MARGIN_MIN.trim() !== ''
      ? Number(env.KANBAN_WATCH_LEASE_MARGIN_MIN) : 2,
    untilFree: false,
    keepalive: false,
    waitReason: '',
    maxWaitMin: 120,
    stallMarginMin: 8,
    help: false,
  };
  const seen = new Set();
  const errors = [];
  const take = (i, name) => {
    const v = argv[i + 1];
    if (v === undefined || v.startsWith('--')) { errors.push(`${name} needs a value`); return null; }
    return v;
  };
  for (let i = 0; i < argv.length; i += 1) {
    let a = argv[i];
    let inline = null;
    if (a.startsWith('--') && a.includes('=')) { inline = a.slice(a.indexOf('=') + 1); a = a.slice(0, a.indexOf('=')); }
    const val = () => { if (inline !== null) return inline; const v = take(i, a); if (v !== null) i += 1; return v; };
    switch (a) {
      case '--url': { const v = val(); if (v !== null) opts.url = v; break; }
      case '--project': { const v = val(); if (v !== null) opts.project = v; break; }
      case '--agent': case '--agent-id': { const v = val(); if (v !== null) opts.agentId = v; break; }
      case '--lease-margin': {
        const v = val();
        if (v === null) break;
        // Number('') is 0: an empty value must not silently disable the margin.
        opts.leaseMarginMin = v.trim() === '' ? NaN : Number(v);
        break;
      }
      case '--until-free': opts.untilFree = true; break;
      case '--keepalive': opts.keepalive = true; break;
      case '--wait-reason': { const v = val(); if (v !== null) { opts.waitReason = v.trim(); seen.add(a); } break; }
      case '--max-wait': { const v = val(); if (v !== null) { opts.maxWaitMin = v.trim() === '' ? NaN : Number(v); seen.add(a); } break; }
      case '--stall-margin': { const v = val(); if (v !== null) { opts.stallMarginMin = v.trim() === '' ? NaN : Number(v); seen.add(a); } break; }
      case '-h': case '--help': opts.help = true; break;
      case '--token':
        errors.push('--token is not accepted: pass the token in KANBAN_TOKEN');
        if (inline === null && argv[i + 1] && !argv[i + 1].startsWith('--')) i += 1; // never echo it
        break;
      default: errors.push(`unknown argument: ${a}`);
    }
  }
  if (!opts.help) {
    if (!opts.project) errors.push('project is required (--project or KANBAN_PROJECT)');
    if (!opts.agentId) errors.push('agent id is required (--agent or KANBAN_AGENT_ID)');
    if (!Number.isFinite(opts.leaseMarginMin) || opts.leaseMarginMin < 0) errors.push('--lease-margin must be a number of minutes >= 0');
    if (opts.keepalive) {
      if (!opts.waitReason) errors.push('--keepalive needs --wait-reason <text> (what the agent is waiting for)');
      else if (opts.waitReason.length > 200) errors.push('--wait-reason must be at most 200 characters');
      if (!Number.isFinite(opts.maxWaitMin) || opts.maxWaitMin <= 0) errors.push('--max-wait must be a number of minutes > 0');
      if (!Number.isFinite(opts.stallMarginMin) || opts.stallMarginMin < 0) errors.push('--stall-margin must be a number of minutes >= 0');
      if (!env.KANBAN_TOKEN) errors.push('--keepalive writes to the board: set KANBAN_TOKEN');
    } else {
      for (const flag of seen) errors.push(`${flag} is only valid with --keepalive`);
    }
  }
  opts.url = String(opts.url).replace(/\/+$/, '');
  return { opts, errors };
}
