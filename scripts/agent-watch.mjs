#!/usr/bin/env node
// agent-watch: wake an agent when a card it holds is about to be (or has been)
// taken away. Zero dependencies (Node >= 20.3, global fetch).
//
// Follows the board's SSE diff stream for one project and EXITS, printing one
// line, the first time a card held by the given agent id gets:
//
//   stall_warning <id> ...   exit 10  (80% of the progress-stall window)
//   lease_warning <id> ...   exit 11  (80% of the lease, or within --lease-margin)
//   reclaimed <id> ...       exit 12  (the reaper took it back to READY)
//   stream lost ...          exit 13  (connect/auth failure, stream ended, no ping)
//
// Exit 0 only on SIGTERM/SIGINT, or with --until-free once the agent holds no
// cards. Usage errors exit 64. Meant to run in a terminal that wakes the agent
// when the process exits (for example an AgentGrid spawn_terminal with
// notifyOnExit), so a long wait on the owner, CI or a worker cannot silently
// cost the agent its card.
//
//   KANBAN_TOKEN=... node scripts/agent-watch.mjs --project kanbann --agent builder-1
//
// Options (env fallback in brackets):
//   --url <base>          board API base [KANBAN_URL, default http://localhost:4000/api]
//   --project <name>      project to watch [KANBAN_PROJECT]  (required)
//   --agent <id>          holder agent id to watch [KANBAN_AGENT_ID]  (required)
//   --lease-margin <min>  also wake when a held lease is within N minutes of
//                         expiry, checked locally [KANBAN_WATCH_LEASE_MARGIN_MIN,
//                         default 2; 0 disables]
//   --until-free          exit 0 as soon as the agent holds no cards
// Token: KANBAN_TOKEN only (never a CLI argument, never printed). Optional
// KANBAN_AGENT_ROLE (default builder) and KANBAN_AGENT_HARNESS headers.
//
// Auth follows the browser client: with a token, mint a single-use stream
// ticket (POST /auth/stream-ticket) and open /events?ticket=...; if minting is
// not available, fall back to the bearer header. Without a token the stream is
// opened anonymously (works when KANBAN_READ_AUTH is off).

import { EXIT, createSseParser, decideFrame, decideTick, initialHeld, parseArgs } from './agent-watch-core.mjs';

// The server pings every 20 s. The same watchdog also bounds connecting:
// it is armed BEFORE the ticket mint and the /events request, so a proxy that
// stalls before sending headers fails as "stream lost" within this window.
// KANBAN_WATCH_PING_TIMEOUT_MS overrides it (tests only).
const PING_TIMEOUT_MS = Number(process.env.KANBAN_WATCH_PING_TIMEOUT_MS) > 0
  ? Number(process.env.KANBAN_WATCH_PING_TIMEOUT_MS) : 65_000;
// A stalled ticket mint gives up early and falls back to the bearer header.
const MINT_TIMEOUT_MS = Math.min(15_000, Math.floor(PING_TIMEOUT_MS / 3));
const TICK_MS = 15_000;

const { opts, errors } = parseArgs(process.argv.slice(2), process.env);
if (opts.help) {
  process.stdout.write('usage: KANBAN_TOKEN=... node scripts/agent-watch.mjs --project <p> --agent <id> [--url <api>] [--lease-margin <min>] [--until-free]\n');
  process.exit(EXIT.STOPPED);
}
if (errors.length) {
  for (const e of errors) process.stderr.write(`agent-watch: ${e}\n`);
  process.exit(EXIT.USAGE);
}

const token = process.env.KANBAN_TOKEN || '';
const marginMs = opts.leaseMarginMin * 60_000;
const controller = new AbortController();
let finished = false;
let tickTimer = null;
let pingTimer = null;

function scrub(s) {
  const text = String(s ?? '');
  return token ? text.split(token).join('[redacted]') : text;
}

function finish(code, line) {
  if (finished) return;
  finished = true;
  clearInterval(tickTimer);
  clearTimeout(pingTimer);
  controller.abort();
  if (line) process.stdout.write(`${scrub(line)}\n`);
  process.exitCode = code;
  // Let stdout flush, then leave even if a socket lingers.
  setTimeout(() => process.exit(code), 50).unref();
}

function onDecision(d) {
  if (d && d.action === 'exit') finish(d.code, d.line);
}

for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => finish(EXIT.STOPPED, `stopped (${sig})`));
}

function baseHeaders() {
  const h = { 'X-Agent-Id': opts.agentId, 'X-Agent-Role': process.env.KANBAN_AGENT_ROLE || 'builder' };
  if (process.env.KANBAN_AGENT_HARNESS) h['X-Agent-Harness'] = process.env.KANBAN_AGENT_HARNESS;
  return h;
}

async function mintTicket() {
  if (!token) return null;
  try {
    const res = await fetch(`${opts.url}/auth/stream-ticket`, {
      method: 'POST',
      headers: { ...baseHeaders(), 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ project: opts.project }),
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(MINT_TIMEOUT_MS)]),
    });
    if (!res.ok) return null;
    const body = await res.json();
    return typeof body?.ticket === 'string' ? body.ticket : null;
  } catch {
    return null;
  }
}

function armPing(what = 'no data or ping') {
  clearTimeout(pingTimer);
  pingTimer = setTimeout(() => finish(EXIT.STREAM_LOST, `stream lost: ${what} for ${PING_TIMEOUT_MS / 1000}s`), PING_TIMEOUT_MS);
}

async function main() {
  // Pre-armed: finish() aborts the controller, which cancels a hung fetch.
  armPing('no response from the board');
  const ticket = await mintTicket();
  if (finished) return;
  const qs = new URLSearchParams({ project: opts.project, prime: '1' });
  if (ticket) qs.set('ticket', ticket);
  const headers = { ...baseHeaders(), Accept: 'text/event-stream' };
  if (token && !ticket) headers.Authorization = `Bearer ${token}`;

  let res;
  try {
    res = await fetch(`${opts.url}/events?${qs}`, { headers, signal: controller.signal });
  } catch (err) {
    if (finished) return;
    return finish(EXIT.STREAM_LOST, `stream lost: cannot connect to ${opts.url}/events (${err?.cause?.code || err?.message || 'error'})`);
  }
  if (!res.ok || !res.body) {
    return finish(EXIT.STREAM_LOST, `stream lost: /events answered HTTP ${res.status}`);
  }

  let held = null; // set by the priming `tasks` frame
  const parse = createSseParser();
  const decoder = new TextDecoder();
  armPing();
  tickTimer = setInterval(() => {
    if (held) onDecision(decideTick(held, { nowMs: Date.now(), marginMs, untilFree: opts.untilFree }));
  }, TICK_MS);

  try {
    for await (const chunk of res.body) {
      if (finished) return;
      armPing();
      for (const frame of parse(decoder.decode(chunk, { stream: true }))) {
        if (frame.event === 'tasks') {
          let list = [];
          try { list = JSON.parse(frame.data); } catch { /* keep empty */ }
          held = initialHeld(list, opts.agentId);
          process.stdout.write(`watching project=${opts.project} agent=${opts.agentId} holding=${held.size ? [...held.keys()].join(',') : 'none'}\n`);
          onDecision(decideTick(held, { nowMs: Date.now(), marginMs, untilFree: opts.untilFree }));
          continue;
        }
        if (!held || !frame.event.startsWith('task.')) continue;
        let data;
        try { data = JSON.parse(frame.data); } catch { continue; }
        onDecision(decideFrame({ event: frame.event, data }, held, { agentId: opts.agentId, nowMs: Date.now(), untilFree: opts.untilFree }));
        if (finished) return;
      }
    }
  } catch (err) {
    if (finished) return;
    return finish(EXIT.STREAM_LOST, `stream lost: ${err?.cause?.code || err?.message || 'read error'}`);
  }
  finish(EXIT.STREAM_LOST, 'stream lost: server closed the stream');
}

main().catch((err) => finish(EXIT.STREAM_LOST, `stream lost: ${err?.message || err}`));
