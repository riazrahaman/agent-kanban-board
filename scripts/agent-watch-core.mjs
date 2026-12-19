// Pure decision logic for scripts/agent-watch.mjs (no I/O, no timers, no env).
// Kept in its own module so server/test/kanban.agentwatch.test.js can pin it.
//
// The watcher tracks the cards one agent holds and decides, per SSE frame or
// per clock tick, whether the agent must be woken (the script then exits with a
// non-zero code and one line), whether it is free (exit 0 under --until-free),
// or whether to keep watching.

export const EXIT = Object.freeze({
  STOPPED: 0, // SIGTERM/SIGINT, or --until-free and nothing is held
  STALL_WARNING: 10,
  LEASE_WARNING: 11,
  RECLAIMED: 12,
  STREAM_LOST: 13,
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

/** A held-card record: only the fields the decisions need. */
function record(task) {
  return {
    id: String(task.id),
    project: task.project ?? null,
    status: task.status ?? null,
    claim_expires_at: task.claim_expires_at ?? null,
    stall_deadline_at: task.stall_deadline_at ?? null,
  };
}

/** Build the initial held map (id -> record) from a GET /tasks list. */
export function initialHeld(tasks, agentId) {
  const held = new Map();
  for (const t of Array.isArray(tasks) ? tasks : []) {
    if (isHeldBy(t, agentId)) held.set(String(t.id), record(t));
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
export function decideFrame({ event, data }, held, { agentId, nowMs = Date.now(), untilFree = false } = {}) {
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
    held.set(id, record(task));
    return wake(kind === 'stall_warning' ? EXIT.STALL_WARNING : EXIT.LEASE_WARNING, kind, id, describe(task, nowMs));
  }

  if (GONE_KINDS.has(kind) || !heldNow) held.delete(id);
  else held.set(id, record(task));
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
 */
export function decideTick(held, { nowMs = Date.now(), marginMs = 0, untilFree = false } = {}) {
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
    help: false,
  };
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
  }
  opts.url = String(opts.url).replace(/\/+$/, '');
  return { opts, errors };
}
