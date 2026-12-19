import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import net from 'node:net';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { STATUSES } from '../state-machine.js';
import { leaseExpiryMsFor, stallWindowMsFor } from '../store/leases.js';
import {
  EXIT,
  HELD_STATUSES,
  backoffMs,
  createSseParser,
  decideFrame,
  decideGap,
  decideOutage,
  decideTick,
  initialHeld,
  isHeldBy,
  isSameClaim,
  keepaliveMessage,
  markGapReclaims,
  nearestDeadlineMs,
  parseArgs,
} from '../../scripts/agent-watch-core.mjs';

// Card stall-warning-wakes-holder: scripts/agent-watch.mjs exits (waking the
// agent) the first time a card it holds gets stall_warning / lease_warning, is
// reclaimed, or the stream fails. Its decisions live in agent-watch-core.mjs.

const NOW = Date.parse('2026-12-19T10:00:00.000Z');
const iso = (dtMs) => new Date(NOW + dtMs).toISOString();
const card = (over = {}) => ({
  id: 'c1', project: 'kanbann', status: 'IN_PROGRESS', assigned_agent: 'builder-1',
  claim_expires_at: iso(10 * 60000), stall_deadline_at: iso(30 * 60000), ...over,
});
const frame = (kind, task, extra = {}) => ({ event: `task.${kind}`, data: { kind, task, project: task.project, actor: 'system', reason: extra.reason ?? null, ts: NOW } });
const opts = { agentId: 'builder-1', nowMs: NOW };

describe('agent-watch: holder filtering', () => {
  it('a card is held only by its owner, in a held status, case-insensitively', () => {
    assert.equal(isHeldBy(card(), 'builder-1'), true);
    assert.equal(isHeldBy(card(), 'BUILDER-1'), true);
    assert.equal(isHeldBy(card(), 'builder-2'), false);
    assert.equal(isHeldBy(card({ assigned_agent: null }), 'builder-1'), false);
    for (const status of ['READY', 'BACKLOG', 'DONE', 'BLOCKED', 'READY_TO_SHIP']) {
      assert.equal(isHeldBy(card({ status }), 'builder-1'), false, `${status} is not held`);
    }
    for (const status of ['PLANNING', 'IN_REVIEW', 'VALIDATION']) {
      assert.equal(isHeldBy(card({ status }), 'builder-1'), true, `${status} is held`);
    }
  });

  it('"held" is exactly the set the reaper can warn about or reclaim, per server status', () => {
    const all = [...new Set(Object.values(STATUSES))];
    assert.ok(all.includes('READY_TO_SHIP') && all.length >= 8, 'walks every server status');
    for (const status of all) {
      const t = card({ status });
      assert.equal(
        isHeldBy(t, 'builder-1'),
        leaseExpiryMsFor(t) !== null,
        `${status}: watcher and reaper (lease_warning / lease_expired) must agree`,
      );
      // Every card the stall clock covers is watched too (stall_warning / progress_stalled).
      if (stallWindowMsFor(t) !== null) assert.equal(isHeldBy(t, 'builder-1'), true, `${status}: stall-covered => held`);
    }
    assert.deepEqual([...HELD_STATUSES].sort(), all.filter((st) => leaseExpiryMsFor(card({ status: st })) !== null).sort());
  });

  it('initialHeld keeps only the agent\'s held cards from the priming snapshot', () => {
    const held = initialHeld([
      card({ id: 'a' }), card({ id: 'b', assigned_agent: 'other' }), card({ id: 'c', status: 'DONE' }), card({ id: 'd', status: 'IN_REVIEW' }),
    ], 'builder-1');
    assert.deepEqual([...held.keys()], ['a', 'd']);
  });
});

describe('agent-watch: which events wake the agent', () => {
  it('stall_warning on a held card exits 10 with one clear line', () => {
    const held = initialHeld([card()], 'builder-1');
    const d = decideFrame(frame('stall_warning', card(), { reason: 'stall_warning' }), held, opts);
    assert.equal(d.action, 'exit');
    assert.equal(d.code, EXIT.STALL_WARNING);
    assert.match(d.line, /^stall_warning c1 /);
    assert.match(d.line, /stall_deadline_in=30m/);
    assert.ok(!d.line.includes('\n'));
  });

  it('lease_warning on a held card exits 11', () => {
    const held = initialHeld([card()], 'builder-1');
    const d = decideFrame(frame('lease_warning', card({ claim_expires_at: iso(2 * 60000) })), held, opts);
    assert.equal(d.code, EXIT.LEASE_WARNING);
    assert.match(d.line, /^lease_warning c1 .*lease_expires_in=2m/);
    const soon = decideFrame(frame('lease_warning', card({ claim_expires_at: iso(40000) })), initialHeld([card()], 'builder-1'), opts);
    assert.match(soon.line, /lease_expires_in=40s/, 'seconds under a minute');
  });

  it('a warning for a card someone else holds is ignored', () => {
    const held = initialHeld([card()], 'builder-1');
    const other = card({ id: 'c2', assigned_agent: 'builder-2' });
    assert.deepEqual(decideFrame(frame('stall_warning', other), held, opts), { action: 'continue' });
    assert.deepEqual(decideFrame(frame('lease_warning', other), held, opts), { action: 'continue' });
  });

  it('a warning still wakes when the card was claimed after the watcher started', () => {
    const held = initialHeld([], 'builder-1');
    assert.equal(decideFrame(frame('claimed', card({ id: 'new' })), held, opts).action, 'continue');
    assert.ok(held.has('new'));
    assert.equal(decideFrame(frame('lease_warning', card({ id: 'new' })), held, opts).code, EXIT.LEASE_WARNING);
  });

  it('reclaimed exits 12 for a card the agent held (the frame no longer names the holder)', () => {
    const held = initialHeld([card()], 'builder-1');
    const after = card({ status: 'READY', assigned_agent: null, claim_expires_at: null });
    const d = decideFrame(frame('reclaimed', after, { reason: 'lease_expired' }), held, opts);
    assert.equal(d.code, EXIT.RECLAIMED);
    assert.equal(d.line, 'reclaimed c1 reason=lease_expired project=kanbann');
    assert.equal(held.size, 0);
  });

  it('reclaimed for a card the agent never held is ignored', () => {
    const held = initialHeld([card()], 'builder-1');
    const d = decideFrame(frame('reclaimed', card({ id: 'zz', status: 'READY', assigned_agent: null }), { reason: 'progress_stalled' }), held, opts);
    assert.equal(d.action, 'continue');
  });

  it('ordinary updates only track the held set: renewals, handoffs, DONE, deletes', () => {
    const held = initialHeld([card({ id: 'a' }), card({ id: 'b' }), card({ id: 'c' })], 'builder-1');
    const renewed = card({ id: 'a', claim_expires_at: iso(20 * 60000) });
    assert.equal(decideFrame(frame('renewed', renewed), held, opts).action, 'continue');
    assert.equal(held.get('a').claim_expires_at, renewed.claim_expires_at);
    decideFrame(frame('updated', card({ id: 'b', status: 'VALIDATION', assigned_agent: 'tester-1' })), held, opts);
    assert.equal(held.has('b'), false, 'handed off to another stage owner');
    decideFrame(frame('deleted', card({ id: 'c' })), held, opts);
    assert.equal(held.has('c'), false);
    for (const kind of ['created', 'updated', 'claimed', 'renewed', 'unblocked']) {
      assert.equal(decideFrame(frame(kind, card({ id: 'x', assigned_agent: 'other' })), held, opts).action, 'continue');
    }
  });

  it('non-task frames (settings, malformed) never trigger', () => {
    const held = initialHeld([card()], 'builder-1');
    assert.equal(decideFrame({ event: 'settings', data: {} }, held, opts).action, 'continue');
    assert.equal(decideFrame({ event: 'task.stall_warning', data: null }, held, opts).action, 'continue');
    assert.equal(decideFrame({ event: 'task.stall_warning', data: { task: {} } }, held, opts).action, 'continue');
  });
});

describe('agent-watch: --until-free and --lease-margin', () => {
  it('--until-free exits 0 once nothing is held, and not before', () => {
    const held = initialHeld([card({ id: 'a' }), card({ id: 'b' })], 'builder-1');
    const o = { ...opts, untilFree: true };
    assert.equal(decideFrame(frame('updated', card({ id: 'a', status: 'DONE' })), held, o).action, 'continue');
    const d = decideFrame(frame('updated', card({ id: 'b', status: 'DONE' })), held, o);
    assert.deepEqual(d, { action: 'exit', code: EXIT.STOPPED, line: 'free: no cards held' });
    assert.equal(decideTick(new Map(), { nowMs: NOW, untilFree: true }).code, EXIT.STOPPED);
    assert.equal(decideTick(new Map(), { nowMs: NOW, untilFree: false }).action, 'continue', 'without the flag an idle agent keeps watching');
  });

  it('the lease margin wakes at expiry - margin, not a millisecond before; 0 disables it', () => {
    const held = initialHeld([card({ claim_expires_at: iso(5 * 60000) })], 'builder-1');
    const marginMs = 2 * 60000;
    assert.equal(decideTick(held, { nowMs: NOW + 3 * 60000 - 1, marginMs }).action, 'continue');
    const d = decideTick(held, { nowMs: NOW + 3 * 60000, marginMs });
    assert.equal(d.code, EXIT.LEASE_WARNING);
    assert.match(d.line, /^lease_warning c1 lease_expires_in=2m \(within --lease-margin\)/);
    assert.equal(decideTick(held, { nowMs: NOW + 4.9 * 60000, marginMs: 0 }).action, 'continue');
  });

  it('a renewal seen on the stream pushes the margin out', () => {
    const held = initialHeld([card({ claim_expires_at: iso(3 * 60000) })], 'builder-1');
    decideFrame(frame('renewed', card({ claim_expires_at: iso(13 * 60000) })), held, opts);
    assert.equal(decideTick(held, { nowMs: NOW + 2 * 60000, marginMs: 2 * 60000 }).action, 'continue');
  });
});

describe('agent-watch: READY_TO_SHIP is finished work, not held', () => {
  it('the lease margin never fires for a READY_TO_SHIP card, even with its lease running out', () => {
    const shipped = card({ status: 'READY_TO_SHIP', assigned_agent: 'tester-1', claim_expires_at: iso(30000) });
    const held = initialHeld([shipped], 'tester-1');
    assert.equal(held.size, 0);
    assert.equal(decideTick(held, { nowMs: NOW, marginMs: 2 * 60000 }).action, 'continue');
  });

  it('--until-free frees a tester whose only card is READY_TO_SHIP', () => {
    const shipped = card({ status: 'READY_TO_SHIP', assigned_agent: 'tester-1' });
    assert.equal(decideTick(initialHeld([shipped], 'tester-1'), { nowMs: NOW, untilFree: true }).code, EXIT.STOPPED);
  });

  it('advancing a held card to READY_TO_SHIP drops it (and frees under --until-free)', () => {
    const held = initialHeld([card({ status: 'VALIDATION', assigned_agent: 'tester-1' })], 'tester-1');
    const o = { agentId: 'tester-1', nowMs: NOW, untilFree: true };
    const d = decideFrame(frame('updated', card({ status: 'READY_TO_SHIP', assigned_agent: 'tester-1', claim_expires_at: iso(1000) })), held, o);
    assert.equal(held.size, 0);
    assert.equal(d.code, EXIT.STOPPED);
    assert.equal(decideTick(held, { nowMs: NOW + 999, marginMs: 2 * 60000 }).action, 'continue', 'no exit-11 loop');
  });
});

describe('agent-watch: SSE parsing and arguments', () => {
  it('parses frames across chunk boundaries and drops ping comments', () => {
    const feed = createSseParser();
    assert.deepEqual(feed(': ping\n\nevent: task.lease_warning\ndata: {"a"'), []);
    assert.deepEqual(feed(':1}\n\nevent: settings\r\ndata: {}\r\n\r\n'), [
      { event: 'task.lease_warning', data: '{"a":1}' },
      { event: 'settings', data: '{}' },
    ]);
  });

  it('handles mixed line breaks between frames (\\r\\n\\n and \\n\\r\\n) without eating the next frame', () => {
    const feed = createSseParser();
    assert.deepEqual(feed('event: task.a\r\ndata: 1\r\n\nevent: task.b\ndata: 2\n\r\nevent: task.c\ndata: 3\n\n'), [
      { event: 'task.a', data: '1' },
      { event: 'task.b', data: '2' },
      { event: 'task.c', data: '3' },
    ]);
  });

  it('reads env defaults and flags; requires project and agent', () => {
    const { opts: o, errors } = parseArgs(['--project', 'kanbann', '--agent=builder-1', '--lease-margin', '5', '--until-free'], {});
    assert.deepEqual(errors, []);
    assert.equal(o.url, 'http://localhost:4000/api');
    assert.equal(o.leaseMarginMin, 5);
    assert.equal(o.untilFree, true);
    const env = parseArgs([], { KANBAN_URL: 'https://b.example/api/', KANBAN_PROJECT: 'p', KANBAN_AGENT_ID: 'a' });
    assert.deepEqual(env.errors, []);
    assert.equal(env.opts.url, 'https://b.example/api');
    assert.equal(env.opts.leaseMarginMin, 2, 'default margin');
    assert.equal(parseArgs([], {}).errors.length, 2);
    assert.ok(parseArgs(['--project', 'p', '--agent', 'a', '--lease-margin', '-1'], {}).errors.length > 0);
    const empty = parseArgs(['--project', 'p', '--agent', 'a', '--lease-margin='], {});
    assert.equal(empty.errors.length, 1, 'an empty --lease-margin= is invalid, not 0');
    assert.match(empty.errors[0], /--lease-margin/);
    assert.equal(parseArgs(['--project', 'p', '--agent', 'a', '--lease-margin=0'], {}).opts.leaseMarginMin, 0, 'an explicit 0 still disables');
    assert.equal(parseArgs([], { KANBAN_PROJECT: 'p', KANBAN_AGENT_ID: 'a', KANBAN_WATCH_LEASE_MARGIN_MIN: ' ' }).opts.leaseMarginMin, 2, 'blank env = default');
  });

  it('refuses a token on the command line without echoing it', () => {
    const { errors } = parseArgs(['--project', 'p', '--agent', 'a', '--token', 's3cret-value'], {});
    assert.equal(errors.length, 1);
    assert.ok(!errors[0].includes('s3cret-value'));
    assert.match(errors[0], /KANBAN_TOKEN/);
  });

  it('the script reads the token from KANBAN_TOKEN only and scrubs it from output', () => {
    const src = readFileSync(fileURLToPath(new URL('../../scripts/agent-watch.mjs', import.meta.url)), 'utf8');
    assert.match(src, /process\.env\.KANBAN_TOKEN/);
    assert.match(src, /from '\.\/agent-watch-core\.mjs'/);
    assert.match(src, /function scrub/);
    assert.doesNotMatch(src, /^import .* from '(?!\.\/)/m, 'zero dependencies: only relative imports');
  });
});

describe('agent-watch: a board that stalls before sending headers', () => {
  const script = fileURLToPath(new URL('../../scripts/agent-watch.mjs', import.meta.url));

  async function runAgainstBlackHole(extraEnv) {
    // Accepts TCP connections and never answers: both the ticket mint and the
    // /events request hang before headers.
    const sockets = new Set();
    const server = net.createServer((sock) => { sockets.add(sock); sock.on('error', () => {}); });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address();
    const started = Date.now();
    try {
      return await new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [script, '--project', 'p', '--agent', 'a'], {
          env: {
            PATH: process.env.PATH,
            KANBAN_URL: `http://127.0.0.1:${port}/api`,
            KANBAN_WATCH_PING_TIMEOUT_MS: '600',
            // v3.29.0: connect failures are retried; a watcher that never
            // connects gives up after the startup grace (2 min by default).
            KANBAN_WATCH_STARTUP_GRACE_MS: '1500',
            KANBAN_WATCH_BACKOFF_BASE_MS: '100',
            KANBAN_WATCH_BACKOFF_MAX_MS: '200',
            KANBAN_WATCH_TICK_MS: '100',
            ...extraEnv,
          },
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        let out = '';
        child.stdout.on('data', (d) => { out += d; });
        child.stderr.on('data', (d) => { out += d; });
        const killer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`watcher did not exit; output: ${out}`)); }, 10000);
        child.on('exit', (code) => { clearTimeout(killer); resolve({ code, out, ms: Date.now() - started }); });
      });
    } finally {
      for (const s of sockets) s.destroy();
      await new Promise((r) => server.close(r));
    }
  }

  it('retries, then exits 13 "stream lost" after the startup grace when /events never answers', async () => {
    const r = await runAgainstBlackHole({});
    assert.equal(r.code, EXIT.STREAM_LOST);
    assert.match(r.out, /^stream lost: no response from the board/m);
    assert.match(r.out, /reconnecting in/, 'it retried before giving up');
    assert.match(r.out, /never connected; gave up after/);
    assert.ok(r.ms >= 1400 && r.ms < 6000, `took ${r.ms}ms`);
  });

  it('also when the ticket mint hangs first (token set), and the token is never printed', async () => {
    const r = await runAgainstBlackHole({ KANBAN_TOKEN: 'tok-never-print-me' });
    assert.equal(r.code, EXIT.STREAM_LOST);
    assert.match(r.out, /^stream lost:/m);
    assert.ok(!r.out.includes('tok-never-print-me'));
    assert.ok(r.ms < 6000, `took ${r.ms}ms`);
  });
});


// ---------------------------------------------------------------------------
// v3.29.0: --keepalive and reconnect (card keepalive-and-wait).
// ---------------------------------------------------------------------------

describe('agent-watch --keepalive: decisions', () => {
  const ka = { nowMs: NOW, keepalive: true, stallMarginMs: 8 * 60000, marginMs: 2 * 60000 };

  it('keeps alive inside the stall margin, not outside it', () => {
    const held = initialHeld([card({ stall_deadline_at: iso(9 * 60000), claim_expires_at: iso(60 * 60000) })], 'builder-1');
    assert.equal(decideTick(held, ka).action, 'continue', '9m left, 8m margin');
    const d = decideTick(held, { ...ka, nowMs: NOW + 60000 });
    assert.equal(d.action, 'keepalive');
    assert.equal(d.id, 'c1');
    assert.match(d.why, /stall_deadline_in=8m/);
    // The default (non-keepalive) tick never looks at the stall deadline.
    assert.equal(decideTick(held, { nowMs: NOW + 60000, marginMs: 2 * 60000 }).action, 'continue');
  });

  it('keeps alive inside the lease margin too (instead of exit 11)', () => {
    const held = initialHeld([card({ stall_deadline_at: iso(60 * 60000), claim_expires_at: iso(90000) })], 'builder-1');
    const d = decideTick(held, ka);
    assert.equal(d.action, 'keepalive');
    assert.match(d.why, /lease_expires_in/);
    assert.equal(decideTick(held, { ...ka, skip: new Set(['c1']) }).action, 'continue', 'a throttled card is skipped');
  });

  it('a stall_warning / lease_warning frame becomes a keep-alive, a reclaim still exits 12', () => {
    const held = initialHeld([card()], 'builder-1');
    const o = { ...opts, keepalive: true };
    const d = decideFrame(frame('stall_warning', card()), held, o);
    assert.equal(d.action, 'keepalive');
    assert.deepEqual(d.targets, [{ id: 'c1', why: 'stall_warning', project: 'kanbann' }]);
    assert.equal(decideFrame(frame('lease_warning', card()), held, o).action, 'keepalive');
    const after = card({ status: 'READY', assigned_agent: null });
    assert.equal(decideFrame(frame('reclaimed', after, { reason: 'progress_stalled' }), held, o).code, EXIT.RECLAIMED);
  });

  it('a warning missed during a reconnect gap still triggers a keep-alive (from the local deadlines)', () => {
    // Window 30m, deadline in 4m => the 80% point was 2m ago, inside the gap.
    const primed = initialHeld([card({ stall_deadline_at: iso(4 * 60000), stall_window_ms: 30 * 60000 })], 'builder-1');
    const before = initialHeld([card({ stall_deadline_at: iso(4 * 60000), stall_window_ms: 30 * 60000 })], 'builder-1');
    const gap = { nowMs: NOW, gapStartMs: NOW - 5 * 60000 };
    assert.equal(decideGap(before, primed, { ...gap, keepalive: true }).action, 'keepalive');
    const plain = decideGap(before, primed, gap);
    assert.equal(plain.code, EXIT.STALL_WARNING, 'without --keepalive the missed warning still wakes (exit 10)');
    assert.match(plain.line, /missed during a stream gap/);
    // Warning point before the gap: the stream delivered it already.
    assert.equal(decideGap(before, primed, { nowMs: NOW, gapStartMs: NOW - 60000, keepalive: true }).action, 'continue');
    // And the tick backstop catches it anyway once inside the margin.
    assert.equal(decideTick(primed, { nowMs: NOW, keepalive: true, stallMarginMs: 8 * 60000 }).action, 'keepalive');
  });

  it('a pinned-lease warning missed in the gap is reported too', () => {
    const primed = initialHeld([card({ stall_deadline_at: iso(60 * 60000), stall_window_ms: 120 * 60000, claim_expires_at: iso(5 * 60000), claim_lease_ms: 60 * 60000 })], 'builder-1');
    assert.equal(decideGap(null, primed, { nowMs: NOW, gapStartMs: NOW - 10 * 60000 }).code, EXIT.LEASE_WARNING);
  });

  it('a card reclaimed during the gap exits 12 on re-prime; a plain handoff does not', () => {
    const before = initialHeld([card({ id: 'a', reclaim_count: 0 }), card({ id: 'b', reclaim_count: 1 })], 'builder-1');
    const list = [card({ id: 'a', status: 'READY', assigned_agent: null, reclaim_count: 1 }), card({ id: 'b', status: 'IN_REVIEW', assigned_agent: 'reviewer-1', reclaim_count: 1 })];
    markGapReclaims(before, list);
    const d = decideGap(before, initialHeld(list, 'builder-1'), { nowMs: NOW, gapStartMs: NOW - 1000 });
    assert.equal(d.code, EXIT.RECLAIMED);
    assert.match(d.line, /^reclaimed a during a stream gap/);
    const onlyB = initialHeld([card({ id: 'b', reclaim_count: 1 })], 'builder-1');
    markGapReclaims(onlyB, [list[1]]);
    assert.equal(decideGap(onlyB, new Map(), { nowMs: NOW, gapStartMs: NOW - 1000 }).action, 'continue');
  });

  it('an outage gives up only at the nearest held deadline minus the guard; never-connected after the grace', () => {
    const held = initialHeld([card({ stall_deadline_at: iso(10 * 60000), claim_expires_at: iso(30 * 60000) })], 'builder-1');
    assert.equal(nearestDeadlineMs(held), NOW + 10 * 60000);
    const o = { outageSinceMs: NOW - 1000, guardMs: 2 * 60000 };
    assert.equal(decideOutage(held, { ...o, nowMs: NOW }).action, 'continue');
    assert.equal(decideOutage(held, { ...o, nowMs: NOW + 8 * 60000 - 1 }).action, 'continue');
    assert.equal(decideOutage(held, { ...o, nowMs: NOW + 8 * 60000 }).code, EXIT.STREAM_LOST);
    assert.equal(decideOutage(new Map(), { ...o, nowMs: NOW + 99 * 3600000 }).action, 'continue', 'nothing held: retry forever');
    assert.equal(decideOutage(null, { outageSinceMs: NOW, nowMs: NOW + 119999 }).action, 'continue');
    assert.equal(decideOutage(null, { outageSinceMs: NOW, nowMs: NOW + 120000 }).code, EXIT.STREAM_LOST);
    assert.equal(decideOutage(held, { outageSinceMs: null, nowMs: NOW + 99 * 3600000 }).action, 'continue', 'connected');
  });

  it('backoff is jittered, 1 s doubling to a 30 s cap', () => {
    assert.equal(backoffMs(0, { rand: () => 1 }), 1000);
    assert.equal(backoffMs(0, { rand: () => 0 }), 500);
    assert.equal(backoffMs(3, { rand: () => 1 }), 8000);
    assert.equal(backoffMs(10, { rand: () => 1 }), 30000);
    assert.equal(backoffMs(50, { rand: () => 0 }), 15000);
  });

  it('flags: --keepalive needs --wait-reason and KANBAN_TOKEN; --max-wait defaults to 120; keepalive flags need --keepalive', () => {
    const env = { KANBAN_TOKEN: 'tok-flags' };
    const ok = parseArgs(['--project', 'p', '--agent', 'a', '--keepalive', '--wait-reason', 'CI on main'], env);
    assert.deepEqual(ok.errors, []);
    assert.equal(ok.opts.maxWaitMin, 120);
    assert.equal(ok.opts.stallMarginMin, 8);
    assert.equal(ok.opts.waitReason, 'CI on main');
    assert.match(parseArgs(['--project', 'p', '--agent', 'a', '--keepalive'], env).errors.join(), /--wait-reason/);
    assert.match(parseArgs(['--project', 'p', '--agent', 'a', '--keepalive', '--wait-reason', 'x'], {}).errors.join(), /KANBAN_TOKEN/);
    assert.match(parseArgs(['--project', 'p', '--agent', 'a', '--keepalive', '--wait-reason', 'x', '--max-wait', '0'], env).errors.join(), /--max-wait/);
    assert.match(parseArgs(['--project', 'p', '--agent', 'a', '--wait-reason', 'x'], env).errors.join(), /only valid with --keepalive/);
    assert.equal(keepaliveMessage('CI on main', 3, 'stall_warning'), 'waiting: CI on main (agent-watch keep-alive #3, stall_warning)');
  });
});

// A scriptable fake board: /auth/stream-ticket, /events (SSE, primed),
// /tasks/:id/logs. Each /events connection runs `onStream(res, n)`.
async function fakeBoard({ tasks = [], onStream, onLog, onGet, eventsStatus = 200, mintStatus = 200 } = {}) {
  const state = { streams: 0, mints: 0, logs: [], gets: [], open: new Set() };
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    if (req.method === 'POST' && url.pathname === '/api/auth/stream-ticket') {
      state.mints += 1;
      res.writeHead(mintStatus, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(mintStatus === 200 ? { ticket: `t${state.mints}` } : { error: 'no' }));
    }
    if (url.pathname === '/api/events') {
      if (eventsStatus !== 200) { res.writeHead(eventsStatus); return res.end(); }
      state.streams += 1;
      state.open.add(res);
      res.on('close', () => state.open.delete(res));
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const list = typeof tasks === 'function' ? tasks(state.streams) : tasks;
      res.write(`event: tasks\ndata: ${JSON.stringify(list)}\n\n`);
      return onStream ? onStream(res, state.streams, state) : undefined;
    }
    const m = url.pathname.match(/^\/api\/tasks\/([^/]+)\/logs$/);
    if (req.method === 'POST' && m) {
      let raw = '';
      for await (const c of req) raw += c;
      const entry = { id: decodeURIComponent(m[1]), headers: req.headers, body: JSON.parse(raw), project: url.searchParams.get('project') };
      state.logs.push(entry);
      // v3.29.1: onLog may return a promise, to hold a response back.
      const [status, body] = onLog ? await onLog(entry, state) : [200, {}];
      res.writeHead(status, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(body));
    }
    const g = url.pathname.match(/^\/api\/tasks\/([^/]+)$/);
    if (req.method === 'GET' && g && onGet) {
      state.gets.push(decodeURIComponent(g[1]));
      const [status, body] = await onGet(decodeURIComponent(g[1]), state); // may be a promise (v3.29.1)
      res.writeHead(status, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(body));
    }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return {
    state,
    url: `http://127.0.0.1:${server.address().port}/api`,
    async close() {
      for (const r of state.open) r.destroy();
      server.closeAllConnections?.();
      await new Promise((r) => server.close(r));
    },
  };
}

const watchScript = fileURLToPath(new URL('../../scripts/agent-watch.mjs', import.meta.url));
function runWatch(board, args, { env = {}, until, timeoutMs = 10000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [watchScript, '--project', 'kanbann', '--agent', 'builder-1', ...args], {
      env: {
        PATH: process.env.PATH,
        KANBAN_URL: board.url,
        KANBAN_WATCH_TICK_MS: '50',
        KANBAN_WATCH_BACKOFF_BASE_MS: '50',
        KANBAN_WATCH_BACKOFF_MAX_MS: '100',
        KANBAN_WATCH_PING_TIMEOUT_MS: '3000',
        ...env,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let killed = false;
    const onData = (d) => {
      out += d;
      // Signal once: a second SIGTERM racing process.exit() would surface as
      // a signal death (code null) instead of the watcher's exit 0.
      if (!killed && until && until(out, board.state)) { killed = true; child.kill('SIGTERM'); }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    const killer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`watcher did not exit; output:\n${out}`)); }, timeoutMs);
    child.on('exit', (code) => { clearTimeout(killer); resolve({ code, out }); });
  });
}

const liveCard = (over = {}) => ({
  id: 'k1', project: 'kanbann', status: 'IN_PROGRESS', assigned_agent: 'builder-1', reclaim_count: 0,
  claim_expires_at: new Date(Date.now() + 60 * 60000).toISOString(),
  stall_deadline_at: new Date(Date.now() + 60 * 60000).toISOString(), stall_window_ms: 30 * 60000, ...over,
});

describe('agent-watch: reconnect and keep-alive against a fake board', () => {
  it('a closed stream is reopened and re-primed; the watcher stays up (board redeploy)', async () => {
    const board = await fakeBoard({
      tasks: [liveCard()],
      onStream: (res, n) => { if (n === 1) setTimeout(() => res.end(), 100); },
    });
    try {
      const r = await runWatch(board, [], { env: { KANBAN_TOKEN: 'tok-reconnect' }, until: (out) => /reconnected /.test(out) });
      assert.equal(r.code, EXIT.STOPPED, r.out);
      assert.match(r.out, /^watching project=kanbann agent=builder-1 holding=k1$/m);
      assert.match(r.out, /^stream lost: server closed the stream; reconnecting in/m);
      assert.match(r.out, /^reconnected project=kanbann agent=builder-1 holding=k1$/m);
      assert.equal(board.state.streams, 2);
      assert.equal(board.state.mints, 2, 'a fresh single-use ticket per connection');
    } finally { await board.close(); }
  });

  it('--keepalive posts a holder log "waiting: <reason>" with the holder headers and a wait, and never prints the token', async () => {
    const TOKEN = 'tok-keepalive-never-print';
    const board = await fakeBoard({
      tasks: [liveCard({ stall_deadline_at: new Date(Date.now() + 5 * 60000).toISOString() })],
      onLog: (entry) => [200, liveCard({ stall_deadline_at: new Date(Date.now() + 90 * 60000).toISOString(), waiting_until: 'x' })],
    });
    try {
      const r = await runWatch(board, ['--keepalive', '--wait-reason', 'CI on main', '--max-wait', '60'], {
        env: { KANBAN_TOKEN: TOKEN, KANBAN_AGENT_ROLE: 'builder', KANBAN_AGENT_HARNESS: 'claude-code' },
        until: (out) => /^keepalive k1 #1/m.test(out),
      });
      assert.equal(r.code, EXIT.STOPPED, r.out);
      assert.equal(board.state.logs.length, 1, 'one write: the response pushed the deadline out');
      const [log] = board.state.logs;
      assert.equal(log.id, 'k1');
      assert.equal(log.project, 'kanbann');
      assert.equal(log.headers['x-agent-id'], 'builder-1');
      assert.equal(log.headers['x-agent-role'], 'builder');
      assert.equal(log.headers['x-agent-harness'], 'claude-code');
      assert.equal(log.headers.authorization, `Bearer ${TOKEN}`);
      assert.equal(log.body.agent_id, 'builder-1');
      assert.match(log.body.message, /^waiting: CI on main \(agent-watch keep-alive #1/);
      assert.equal(log.body.wait.reason, 'CI on main');
      assert.ok(log.body.wait.for_ms > 59 * 60000 && log.body.wait.for_ms <= 60 * 60000, 'bounded by --max-wait');
      assert.match(r.out, /mode=keepalive/);
      assert.ok(!r.out.includes(TOKEN), 'token never printed');
    } finally { await board.close(); }
  });

  it('a stall_warning on the stream triggers a keep-alive instead of exit 10', async () => {
    const board = await fakeBoard({
      tasks: [liveCard()],
      onStream: (res) => setTimeout(() => res.write(`event: task.stall_warning\ndata: ${JSON.stringify({ kind: 'stall_warning', task: liveCard() })}\n\n`), 100),
    });
    try {
      const r = await runWatch(board, ['--keepalive', '--wait-reason', 'owner review'], {
        env: { KANBAN_TOKEN: 'tok-fake-board' }, until: (out) => /^keepalive k1 #1 \(stall_warning\)/m.test(out),
      });
      assert.equal(r.code, EXIT.STOPPED, r.out);
      assert.equal(board.state.logs.length, 1);
    } finally { await board.close(); }
  });

  it('--max-wait stops keep-alive writes and exits 14', async () => {
    // The fake never moves the deadline, so the watcher would write every tick.
    const near = () => liveCard({ stall_deadline_at: new Date(Date.now() + 60000).toISOString() });
    const board = await fakeBoard({ tasks: [near()], onLog: () => [200, near()] });
    try {
      const r = await runWatch(board, ['--keepalive', '--wait-reason', 'x', '--max-wait', '0.02'], { env: { KANBAN_TOKEN: 'tok-fake-board' } });
      assert.equal(r.code, EXIT.KEEPALIVE_EXPIRED, r.out);
      assert.match(r.out, /^keepalive expired: --max-wait 0.02m elapsed after \d+ keep-alive write\(s\); writes stopped, still holding k1$/m);
      const writes = board.state.logs.length;
      assert.ok(writes >= 1, 'it kept alive before expiring');
      await new Promise((r2) => setTimeout(r2, 300));
      assert.equal(board.state.logs.length, writes, 'no writes after exit');
    } finally { await board.close(); }
  });

  it('401 on the stream exits 13 at once, without retrying', async () => {
    const board = await fakeBoard({ eventsStatus: 401 });
    try {
      const r = await runWatch(board, [], {});
      assert.equal(r.code, EXIT.STREAM_LOST);
      assert.match(r.out, /^stream lost: \/events answered HTTP 401$/m);
      assert.doesNotMatch(r.out, /reconnecting/);
    } finally { await board.close(); }
  });

  it('a 403 stream-ticket mint also exits 13 without retrying', async () => {
    const board = await fakeBoard({ mintStatus: 403 });
    try {
      const r = await runWatch(board, [], { env: { KANBAN_TOKEN: 'tok-403' } });
      assert.equal(r.code, EXIT.STREAM_LOST);
      assert.match(r.out, /stream ticket refused \(HTTP 403\)/);
      assert.ok(!r.out.includes('tok-403'));
    } finally { await board.close(); }
  });

  it('without --keepalive the exit codes are unchanged: 10, 11, 12 from stream frames, no writes', async () => {
    for (const [kind, code] of [['stall_warning', EXIT.STALL_WARNING], ['lease_warning', EXIT.LEASE_WARNING], ['reclaimed', EXIT.RECLAIMED]]) {
      const task = kind === 'reclaimed' ? liveCard({ status: 'READY', assigned_agent: null, reclaim_count: 1 }) : liveCard();
      const board = await fakeBoard({
        tasks: [liveCard()],
        onStream: (res) => setTimeout(() => res.write(`event: task.${kind}\ndata: ${JSON.stringify({ kind, task, reason: kind === 'reclaimed' ? 'progress_stalled' : kind })}\n\n`), 100),
      });
      try {
        const r = await runWatch(board, [], { env: { KANBAN_TOKEN: 'tok-fake-board' } });
        assert.equal(r.code, code, `${kind}: ${r.out}`);
        assert.match(r.out, new RegExp(`^${kind} k1`, 'm'));
        assert.equal(board.state.logs.length, 0, 'the default mode never writes');
      } finally { await board.close(); }
    }
  });
});


// ---------------------------------------------------------------------------
// Review round 1 (Astra): every eligible card, effective lease window, no
// plain-log fallback, 409 reconciliation.
// ---------------------------------------------------------------------------

describe('agent-watch --keepalive: review fixes (decisions)', () => {
  it('a tick returns EVERY eligible card, skipping throttled ones', () => {
    const held = initialHeld([
      card({ id: 'a', stall_deadline_at: iso(60000) }),
      card({ id: 'b', stall_deadline_at: iso(60 * 60000), claim_expires_at: iso(30000) }),
      card({ id: 'c', stall_deadline_at: iso(60 * 60000), claim_expires_at: iso(60 * 60000) }),
    ], 'builder-1');
    const o = { nowMs: NOW, keepalive: true, stallMarginMs: 8 * 60000, marginMs: 2 * 60000 };
    const d = decideTick(held, o);
    assert.deepEqual(d.targets.map((t) => t.id), ['a', 'b']);
    assert.deepEqual(decideTick(held, { ...o, skip: new Set(['a']) }).targets.map((t) => t.id), ['b']);
    assert.equal(decideTick(held, { ...o, skip: new Set(['a', 'b']) }).action, 'continue');
  });

  it('gap recovery keeps alive every card whose warning fell in the gap', () => {
    const list = [
      card({ id: 'a', stall_deadline_at: iso(4 * 60000), stall_window_ms: 30 * 60000 }),
      card({ id: 'b', stall_deadline_at: iso(5 * 60000), stall_window_ms: 30 * 60000 }),
    ];
    const d = decideGap(null, initialHeld(list, 'builder-1'), { nowMs: NOW, gapStartMs: NOW - 10 * 60000, keepalive: true });
    assert.deepEqual(d.targets.map((t) => t.id), ['a', 'b']);
  });

  it('a missed lease warning on an UNPINNED lease is found via lease_window_ms', () => {
    const t = card({ stall_deadline_at: iso(60 * 60000), stall_window_ms: 120 * 60000, claim_expires_at: iso(60000), claim_lease_ms: null, lease_window_ms: 10 * 60000 });
    const primed = initialHeld([t], 'builder-1');
    assert.equal(decideGap(null, primed, { nowMs: NOW, gapStartMs: NOW - 5 * 60000 }).code, EXIT.LEASE_WARNING);
    const old = initialHeld([{ ...t, lease_window_ms: undefined }], 'builder-1');
    assert.equal(decideGap(null, old, { nowMs: NOW, gapStartMs: NOW - 5 * 60000 }).action, 'continue', 'older servers: no window known');
  });

  it('the backoff sleep removes its abort listener when the timer fires', () => {
    const src = readFileSync(watchScript, 'utf8');
    assert.match(src, /removeEventListener\('abort', onAbort\)/);
  });
});

describe('agent-watch --keepalive: review fixes (fake board)', () => {
  const near = (over = {}) => liveCard({ stall_deadline_at: new Date(Date.now() + 60000).toISOString(), ...over });
  const KA = ['--keepalive', '--wait-reason', 'gates'];
  const env = { KANBAN_TOKEN: 'tok-review-fixes' };

  it('a 400 on the wait stops that card: no plain-log retry; with nothing left to keep it exits 14', async () => {
    const board = await fakeBoard({ tasks: [near()], onLog: () => [400, { error: 'declared waits are disabled' }] });
    try {
      const r = await runWatch(board, KA, { env });
      assert.equal(r.code, EXIT.KEEPALIVE_EXPIRED, r.out);
      assert.match(r.out, /^keepalive k1 stopped: wait refused \(HTTP 400: declared waits are disabled\)/m);
      assert.match(r.out, /^keepalive stopped: every held card refused a wait/m);
      assert.equal(board.state.logs.length, 1, 'exactly one attempt, no fallback');
      assert.ok(board.state.logs.every((l) => l.body.wait), 'every write is a declared wait');
    } finally { await board.close(); }
  });

  it('409 wait_budget_exhausted stops only that card; the others keep being kept alive', async () => {
    const board = await fakeBoard({
      tasks: [near({ id: 'k1' }), near({ id: 'k2' })],
      onLog: (e) => (e.id === 'k1'
        ? [409, { error: 'Wait budget exhausted', reason: 'wait_budget_exhausted' }]
        : [200, liveCard({ id: 'k2', stall_deadline_at: new Date(Date.now() + 90 * 60000).toISOString() })]),
    });
    try {
      const r = await runWatch(board, KA, { env, until: (out) => /k1 stopped/.test(out) && /^keepalive k2 #/m.test(out) });
      assert.equal(r.code, EXIT.STOPPED, r.out);
      assert.equal(board.state.logs.filter((l) => l.id === 'k1').length, 1, 'k1 is not retried');
      assert.ok(board.state.logs.some((l) => l.id === 'k2'), 'both cards handled in the same tick');
    } finally { await board.close(); }
  });

  it('a 409 not_lease_holder that beats the reclaim frame is reconciled by GET: reclaimed -> exit 12', async () => {
    const board = await fakeBoard({
      tasks: [near({ reclaim_count: 0 })],
      onLog: () => [409, { error: 'not holder', reason: 'not_lease_holder' }],
      onGet: () => [200, liveCard({ status: 'READY', assigned_agent: null, reclaim_count: 1 })],
    });
    try {
      const r = await runWatch(board, KA, { env });
      assert.equal(r.code, EXIT.RECLAIMED, r.out);
      assert.match(r.out, /^reclaimed k1 reclaimed \(seen on a refused keep-alive; reclaim_count 0 -> 1, status=READY, no owner\)/m);
      assert.deepEqual(board.state.gets, ['k1']);
    } finally { await board.close(); }
  });

  it('a 409 not_lease_holder on a card still ours but past its lease exits 11', async () => {
    const board = await fakeBoard({
      tasks: [near()],
      onLog: () => [409, { error: 'not holder', reason: 'not_lease_holder' }],
      onGet: () => [200, liveCard({ claim_expires_at: new Date(Date.now() - 1000).toISOString() })],
    });
    try {
      const r = await runWatch(board, KA, { env });
      assert.equal(r.code, EXIT.LEASE_WARNING, r.out);
      assert.match(r.out, /^lease_warning k1 lease expired; keep-alive refused/m);
    } finally { await board.close(); }
  });

  it('a 409 for a card now held by another agent also exits 12 (not ours), never silently 0', async () => {
    const board = await fakeBoard({
      tasks: [near()],
      onLog: () => [409, { error: 'not holder', reason: 'not_lease_holder' }],
      onGet: () => [200, liveCard({ status: 'IN_REVIEW', assigned_agent: 'reviewer-1' })],
    });
    try {
      const r = await runWatch(board, [...KA, '--until-free'], { env });
      assert.equal(r.code, EXIT.RECLAIMED, r.out);
      assert.match(r.out, /no longer ours .*now held by reviewer-1/);
    } finally { await board.close(); }
  });
});


// ---------------------------------------------------------------------------
// Review round 2 (Astra): reclaim + same-agent re-claim, all-stopped after a
// custody change, unique keep-alive sequence numbers.
// ---------------------------------------------------------------------------

describe('agent-watch: review round 2', () => {
  const near = (over = {}) => liveCard({ stall_deadline_at: new Date(Date.now() + 60000).toISOString(), ...over });
  const KA = ['--keepalive', '--wait-reason', 'gates'];
  const env = { KANBAN_TOKEN: 'tok-review-round-2' };

  it('a card reclaimed and re-claimed by the same agent during a gap still exits 12', () => {
    const before = initialHeld([card({ reclaim_count: 0 })], 'builder-1');
    const list = [card({ reclaim_count: 1 })]; // ours again, but reclaimed in between
    markGapReclaims(before, list);
    for (const keepalive of [false, true]) {
      const d = decideGap(before, initialHeld(list, 'builder-1'), { nowMs: NOW, gapStartMs: NOW - 1000, keepalive });
      assert.equal(d.code, EXIT.RECLAIMED, `keepalive=${keepalive}`);
      assert.match(d.line, /^reclaimed c1 during a stream gap \(re-claimed by this agent since\)/);
    }
  });

  it('a 409 whose GET shows the card ours again but with a higher reclaim_count exits 12', async () => {
    const board = await fakeBoard({
      tasks: [near({ reclaim_count: 0 })],
      onLog: () => [409, { error: 'not holder', reason: 'not_lease_holder' }],
      onGet: () => [200, liveCard({ reclaim_count: 1 })],
    });
    try {
      const r = await runWatch(board, KA, { env });
      assert.equal(r.code, EXIT.RECLAIMED, r.out);
      assert.match(r.out, /reclaim_count 0 -> 1, status=IN_PROGRESS, re-claimed by this agent since/);
    } finally { await board.close(); }
  });

  it('card A refused, then card B leaves custody: the watcher exits 14 instead of idling', async () => {
    const board = await fakeBoard({
      tasks: [near({ id: 'k1' }), near({ id: 'k2' })],
      onLog: (e) => (e.id === 'k1'
        ? [400, { error: 'declared waits are disabled' }]
        : [200, liveCard({ id: 'k2', stall_deadline_at: new Date(Date.now() + 90 * 60000).toISOString() })]),
      onStream: (res) => setTimeout(() => res.write(`event: task.updated\ndata: ${JSON.stringify({ kind: 'updated', task: liveCard({ id: 'k2', status: 'DONE' }) })}\n\n`), 600),
    });
    try {
      const r = await runWatch(board, KA, { env });
      assert.equal(r.code, EXIT.KEEPALIVE_EXPIRED, r.out);
      assert.match(r.out, /^keepalive k1 stopped:/m);
      assert.match(r.out, /^keepalive k2 #/m, 'k2 was kept alive first');
      assert.match(r.out, /^keepalive stopped: every held card refused a wait \(k1: /m);
    } finally { await board.close(); }
  });

  it('concurrent keep-alives get distinct sequence numbers', async () => {
    const pushed = (id) => liveCard({ id, stall_deadline_at: new Date(Date.now() + 90 * 60000).toISOString() });
    const board = await fakeBoard({
      tasks: [near({ id: 'k1' }), near({ id: 'k2' }), near({ id: 'k3' })],
      onLog: (e) => [200, pushed(e.id)],
    });
    try {
      const r = await runWatch(board, KA, { env, until: (_out, st) => st.logs.length >= 3 });
      assert.equal(r.code, EXIT.STOPPED, r.out);
      const seqs = board.state.logs.map((l) => Number(l.body.message.match(/keep-alive #(\d+)/)[1]));
      assert.equal(new Set(seqs).size, seqs.length, `unique: ${seqs.join(',')}`);
    } finally { await board.close(); }
  });
});

// ---------------------------------------------------------------------------
// v3.29.1 (Codex follow-up agent-watch-stale-response-generation): a keep-alive
// response that arrives after the card's claim was replaced by a newer one
// (released and re-claimed, or reclaimed) must not touch the newer claim.
// ---------------------------------------------------------------------------

describe('agent-watch: stale keep-alive responses are discarded by claim generation', () => {
  const near = (over = {}) => liveCard({ stall_deadline_at: new Date(Date.now() + 60000).toISOString(), ...over });
  const far = (over = {}) => liveCard({ stall_deadline_at: new Date(Date.now() + 90 * 60000).toISOString(), ...over });
  const KA = ['--keepalive', '--wait-reason', 'gates'];
  const env = { KANBAN_TOKEN: 'tok-stale-generation' };
  const sse = (kind, task) => `event: task.${kind}\ndata: ${JSON.stringify({ kind, task })}\n\n`;

  it('a record keeps its generation while the same claim continues, and gets a new one for a new claim', () => {
    const held = initialHeld([card({ reclaim_count: 0 })], 'builder-1');
    const g0 = held.get('c1').gen;
    assert.ok(Number.isInteger(g0));
    assert.ok(isSameClaim(held, 'c1', g0));
    decideFrame(frame('updated', card({ reclaim_count: 0, status: 'IN_REVIEW', claim_expires_at: iso(20 * 60000) })), held, opts);
    assert.equal(held.get('c1').gen, g0, 'a renewal / handoff within the claim keeps it');
    decideFrame(frame('updated', card({ status: 'READY', assigned_agent: null })), held, opts);
    assert.equal(isSameClaim(held, 'c1', g0), false, 'left custody');
    decideFrame(frame('claimed', card({ reclaim_count: 0 })), held, opts);
    const g1 = held.get('c1').gen;
    assert.notEqual(g1, g0, 're-claimed: a new generation even with the same reclaim_count');
    assert.equal(isSameClaim(held, 'c1', g0), false);
    decideFrame(frame('updated', card({ reclaim_count: 1 })), held, opts);
    assert.notEqual(held.get('c1').gen, g1, 'a moved reclaim_count is a new claim');
    // A re-prime carries the generation of a claim that is still the same one.
    const g2 = held.get('c1').gen;
    const reprimed = initialHeld([card({ reclaim_count: 1 })], 'builder-1', held);
    assert.equal(reprimed.get('c1').gen, g2);
    assert.notEqual(initialHeld([card({ reclaim_count: 2 })], 'builder-1', held).get('c1').gen, g2);
    assert.equal(isSameClaim(held, 'nope', g2), false);
    assert.equal(isSameClaim(held, 'c1', undefined), false);
  });

  it('a delayed 409 wait_budget_exhausted for the OLD claim does not stop the newer claim (no exit 14)', async () => {
    const board = await fakeBoard({
      tasks: [near()],
      onStream: (res, _n, st) => { st.res = res; },
      onLog: (_e, st) => new Promise((resolve) => {
        if (st.logs.length > 1) return resolve([200, far()]);
        // While the first keep-alive is in flight the card is released and
        // re-claimed by this agent (same reclaim_count): a new claim.
        st.res.write(sse('updated', liveCard({ status: 'READY', assigned_agent: null })));
        st.res.write(sse('claimed', far()));
        setTimeout(() => resolve([409, { error: 'Wait budget exhausted', reason: 'wait_budget_exhausted' }]), 300);
      }),
    });
    try {
      const r = await runWatch(board, KA, { env, until: (out) => /discarding a response for an older claim/.test(out) });
      assert.equal(r.code, EXIT.STOPPED, r.out);
      assert.doesNotMatch(r.out, /k1 stopped/, 'the newer claim keeps its keep-alive');
      assert.doesNotMatch(r.out, /every held card refused a wait/);
    } finally { await board.close(); }
  });

  it('a delayed 200 for the OLD claim does not overwrite the newer claim\'s deadlines', async () => {
    const board = await fakeBoard({
      tasks: [near()],
      onStream: (res, _n, st) => {
        st.res = res;
        // Once the stale answer has been discarded, release the card so
        // --until-free ends the run on its own.
        st.finishLater = () => setTimeout(() => res.write(sse('updated', liveCard({ status: 'DONE' }))), 800);
      },
      onLog: (_e, st) => new Promise((resolve) => {
        if (st.logs.length > 1) return resolve([200, far({ reclaim_count: 1 })]);
        // A newer claim without leaving custody: reclaim_count moved (the
        // card was reclaimed and re-claimed while the request was in flight).
        st.res.write(sse('updated', far({ reclaim_count: 1 })));
        // The stale body still carries the OLD, near deadline: applied to the
        // new claim, it would trigger another keep-alive within a tick.
        setTimeout(() => { resolve([200, near()]); st.finishLater(); }, 300);
      }),
    });
    try {
      const r = await runWatch(board, [...KA, '--until-free'], { env });
      assert.equal(r.code, EXIT.STOPPED, r.out);
      assert.match(r.out, /^keepalive k1 #1: discarding a response for an older claim/m);
      assert.match(r.out, /^free: no cards held/m);
      assert.equal(board.state.logs.length, 1, 'no second keep-alive driven by the stale deadline');
    } finally { await board.close(); }
  });
});

// ---------------------------------------------------------------------------
// v3.29.1 review round 1 (Codex): the generation is the server's claim_id, so
// a same-agent /assign (reclaim_count unchanged) and a release + re-claim
// during an outage are new claims; a reconnect also invalidates in-flight
// requests; a delayed reconcile GET is discarded the same way.
// ---------------------------------------------------------------------------

describe('agent-watch: claim_id generations and reconnect invalidation', () => {
  const near = (over = {}) => liveCard({ stall_deadline_at: new Date(Date.now() + 60000).toISOString(), ...over });
  const far = (over = {}) => liveCard({ stall_deadline_at: new Date(Date.now() + 90 * 60000).toISOString(), ...over });
  const KA = ['--keepalive', '--wait-reason', 'gates'];
  const env = { KANBAN_TOKEN: 'tok-claim-id' };
  const sse = (kind, task) => `event: task.${kind}\ndata: ${JSON.stringify({ kind, task })}\n\n`;
  // Inside the 8 min stall margin (so it is kept alive at once) but outside
  // the outage guard (>= 1 min), so a short stream loss is ridden out.
  const soon = (over = {}) => liveCard({ stall_deadline_at: new Date(Date.now() + 3 * 60000).toISOString(), ...over });
  const until = (pred, everyMs = 20, capMs = 5000) => new Promise((resolve) => {
    const start = Date.now();
    const t = setInterval(() => { if (pred() || Date.now() - start > capMs) { clearInterval(t); resolve(); } }, everyMs);
  });

  it('with claim_id the generation follows it: a same-agent assign (same reclaim_count, still held) is a new claim', () => {
    const held = initialHeld([card({ reclaim_count: 0, claim_id: 'A' })], 'builder-1');
    const gA = held.get('c1').gen;
    decideFrame(frame('renewed', card({ reclaim_count: 0, claim_id: 'A', claim_expires_at: iso(20 * 60000) })), held, opts);
    assert.equal(held.get('c1').gen, gA, 'renewal keeps it');
    decideFrame(frame('claimed', card({ reclaim_count: 0, claim_id: 'B' })), held, opts);
    const gB = held.get('c1').gen;
    assert.notEqual(gB, gA, 'assign to the same agent: new claim id, new generation');
    assert.equal(initialHeld([card({ claim_id: 'B' })], 'builder-1', held).get('c1').gen, gB, 're-prime, same claim id');
    assert.notEqual(initialHeld([card({ claim_id: 'C' })], 'builder-1', held).get('c1').gen, gB, 're-prime, new claim id (release + re-claim in the gap)');
  });

  it('a delayed 409 for the old claim is discarded after a same-agent assign', async () => {
    const board = await fakeBoard({
      tasks: [near({ claim_id: 'A' })],
      onStream: (res, _n, st) => { st.res = res; },
      onLog: (_e, st) => new Promise((resolve) => {
        if (st.logs.length > 1) return resolve([200, far({ claim_id: 'B' })]);
        // Held throughout, same reclaim_count: only claim_id says it is new.
        st.res.write(sse('claimed', far({ claim_id: 'B' })));
        setTimeout(() => resolve([409, { error: 'Wait budget exhausted', reason: 'wait_budget_exhausted' }]), 300);
      }),
    });
    try {
      const r = await runWatch(board, KA, { env, until: (out) => /discarding a response for an older claim/.test(out) });
      assert.equal(r.code, EXIT.STOPPED, r.out);
      assert.doesNotMatch(r.out, /k1 stopped/);
    } finally { await board.close(); }
  });

  it('release + re-claim during a stream outage: the answer to a pre-outage keep-alive is discarded', async () => {
    const board = await fakeBoard({
      tasks: (n) => (n === 1 ? [soon({ claim_id: 'A' })] : [far({ claim_id: 'B' })]),
      onStream: (res, n, st) => { st.res = res; },
      onLog: async (_e, st) => {
        if (st.logs.length > 1) return [200, far({ claim_id: 'B' })];
        st.res.end(); // the board redeploys while the keep-alive is in flight
        await until(() => st.streams >= 2);
        await new Promise((r) => setTimeout(r, 200));
        return [409, { error: 'Wait budget exhausted', reason: 'wait_budget_exhausted' }];
      },
    });
    try {
      const r = await runWatch(board, KA, { env, until: (out) => /discarding a response for an older claim/.test(out) });
      assert.equal(r.code, EXIT.STOPPED, r.out);
      assert.match(r.out, /^reconnected /m);
      assert.match(r.out, /stream re-primed since/);
      assert.doesNotMatch(r.out, /k1 stopped/);
    } finally { await board.close(); }
  });

  it('a reconnect alone (same claim) also invalidates the in-flight answer; the next tick re-sends', async () => {
    const board = await fakeBoard({
      tasks: () => [soon({ claim_id: 'A' })],
      onStream: (res, n, st) => { st.res = res; },
      onLog: async (_e, st) => {
        if (st.logs.length > 1) return [200, far({ claim_id: 'A' })];
        st.res.end();
        await until(() => st.streams >= 2);
        await new Promise((r) => setTimeout(r, 200));
        return [400, { error: 'declared waits are disabled' }];
      },
    });
    try {
      const r = await runWatch(board, KA, { env, until: (_out, st) => st.logs.length >= 2 });
      assert.equal(r.code, EXIT.STOPPED, r.out);
      assert.match(r.out, /stream re-primed since/);
      assert.doesNotMatch(r.out, /k1 stopped/, 'the pre-reconnect 400 did not stop the card');
    } finally { await board.close(); }
  });

  it('a delayed reconcile GET that lands after a newer claim is discarded (no exit 12)', async () => {
    const board = await fakeBoard({
      tasks: [near({ claim_id: 'A' })],
      onStream: (res, _n, st) => { st.res = res; },
      onLog: (_e, st) => (st.logs.length > 1 ? [200, far({ claim_id: 'B' })] : [409, { error: 'not holder', reason: 'not_lease_holder' }]),
      onGet: (_id, st) => new Promise((resolve) => {
        st.res.write(sse('claimed', far({ claim_id: 'B' })));
        // A snapshot from between the two claims: no owner.
        setTimeout(() => resolve([200, liveCard({ status: 'READY', assigned_agent: null, claim_id: null })]), 300);
      }),
    });
    try {
      const r = await runWatch(board, KA, { env, until: (out) => /discarding a reconcile for an older claim/.test(out) });
      assert.equal(r.code, EXIT.STOPPED, r.out);
      assert.doesNotMatch(r.out, /^reclaimed /m);
    } finally { await board.close(); }
  });

  it('a reconcile GET showing a NEWER claim of ours (stream not caught up) retries instead of refreshing the old record', async () => {
    const board = await fakeBoard({
      tasks: [near({ claim_id: 'A' })],
      onLog: () => [409, { error: 'not holder', reason: 'not_lease_holder' }],
      onGet: () => [200, far({ claim_id: 'B' })],
    });
    try {
      const r = await runWatch(board, KA, { env, until: (out) => /a newer claim of ours is in place/.test(out) });
      assert.equal(r.code, EXIT.STOPPED, r.out);
    } finally { await board.close(); }
  });
});

// ---------------------------------------------------------------------------
// v3.29.1 review round 2 (Codex):
//   1. stopped set is keyed by (id, claim generation) so a same-agent /assign
//      (or new claim on re-prime) clears the stop and resumes keep-alives,
//      while exit 14 still triggers when every held card's current claim stops.
//   2. watcher sends expected_claim_id when known and treats 409
//      claim_id_mismatch as a stale-claim signal (reconcile, never stop new).
// ---------------------------------------------------------------------------

describe('agent-watch: stopped-per-generation and expected_claim_id', () => {
  const near = (over = {}) => liveCard({ stall_deadline_at: new Date(Date.now() + 60000).toISOString(), ...over });
  const far = (over = {}) => liveCard({ stall_deadline_at: new Date(Date.now() + 90 * 60000).toISOString(), ...over });
  const KA = ['--keepalive', '--wait-reason', 'gates'];
  const env = { KANBAN_TOKEN: 'tok-round-2-codex' };
  const sse = (kind, task) => `event: task.${kind}\ndata: ${JSON.stringify({ kind, task })}\n\n`;
  const soon = (over = {}) => liveCard({ stall_deadline_at: new Date(Date.now() + 3 * 60000).toISOString(), ...over });
  const until = (pred, everyMs = 20, capMs = 5000) => new Promise((resolve) => {
    const start = Date.now();
    const t = setInterval(() => { if (pred() || Date.now() - start > capMs) { clearInterval(t); resolve(); } }, everyMs);
  });

  it('two-card: card A exhausts while B is held; same-agent assign gives A a new claim_id -> A gets keep-alives again; exit 14 when all remaining claims stop', async () => {
    let assignedA2 = false;
    let k1A2Succeeded = false;
    const board = await fakeBoard({
      tasks: [near({ id: 'k1', claim_id: 'A1' }), near({ id: 'k2', claim_id: 'B1' })],
      onStream: (res, _n, st) => { st.res = res; },
      onLog: (entry, st) => {
        if (entry.id === 'k2') {
          return [200, far({ id: 'k2', claim_id: 'B1' })];
        }
        // k1: A1 exhausts; A2 succeeds once, then exhausts while k2 leaves custody.
        if (entry.body.expected_claim_id === 'A1') {
          if (!assignedA2) {
            assignedA2 = true;
            setTimeout(() => st.res.write(sse('claimed', near({ id: 'k1', claim_id: 'A2' }))), 80);
          }
          return [409, { error: 'Wait budget exhausted', reason: 'wait_budget_exhausted' }];
        }
        if (entry.body.expected_claim_id === 'A2') {
          if (!k1A2Succeeded) {
            k1A2Succeeded = true;
            return [200, near({ id: 'k1', claim_id: 'A2' })];
          }
          // Now A2 also exhausts and k2 finishes -> only k1 remains held and its current claim is stopped -> exit 14.
          setTimeout(() => st.res.write(sse('updated', liveCard({ id: 'k2', status: 'DONE' }))), 40);
          return [409, { error: 'Wait budget exhausted', reason: 'wait_budget_exhausted' }];
        }
        return [500, { error: `unexpected expected_claim_id: ${entry.body.expected_claim_id}` }];
      },
    });
    try {
      const r = await runWatch(board, KA, { env });
      assert.equal(r.code, EXIT.KEEPALIVE_EXPIRED, r.out);
      assert.ok(k1A2Succeeded, 'k1 received keep-alive again after same-agent assign');
      const k1Claims = board.state.logs.filter((l) => l.id === 'k1').map((l) => l.body.expected_claim_id);
      assert.deepEqual(k1Claims, ['A1', 'A2', 'A2']);
      assert.match(r.out, /^keepalive k1 stopped: wait budget exhausted/m);
      assert.match(r.out, /^keepalive stopped: every held card refused a wait \(k1: /m);
    } finally { await board.close(); }
  });

  it('three-card reconnect re-prime: stopped card B keeps its stop when claim_id is unchanged while A and C keep getting keep-alives', async () => {
    let dropped = false;
    const board = await fakeBoard({
      tasks: () => [
        soon({ id: 'A', claim_id: 'A1' }),
        soon({ id: 'B', claim_id: 'B1' }),
        soon({ id: 'C', claim_id: 'C1' }),
      ],
      onStream: (res, n, st) => {
        st.res = res;
        if (n === 2) st.reconnectedAt = st.logs.length;
      },
      onLog: (entry) => {
        if (entry.id === 'B') {
          return [409, { error: 'Wait budget exhausted', reason: 'wait_budget_exhausted' }];
        }
        return [200, soon({ id: entry.id, claim_id: entry.body.expected_claim_id })];
      },
    });
    try {
      const r = await runWatch(board, KA, {
        env,
        until: (out, st) => {
          if (!dropped && /^keepalive B stopped:/m.test(out)) {
            dropped = true;
            st.res.end();
          }
          if (st.reconnectedAt === undefined) return false;
          const after = st.logs.slice(st.reconnectedAt);
          return after.filter((l) => l.id === 'A').length >= 2 && after.filter((l) => l.id === 'C').length >= 2;
        },
      });
      assert.equal(r.code, EXIT.STOPPED, r.out);
      assert.match(r.out, /^keepalive B stopped: wait budget exhausted/m);
      assert.match(r.out, /^reconnected project=kanbann agent=builder-1 mode=keepalive holding=A,B,C$/m);
      assert.doesNotMatch(r.out, /every held card refused a wait/);
      assert.equal(board.state.streams, 2);
      const after = board.state.logs.slice(board.state.reconnectedAt);
      assert.deepEqual(
        board.state.logs.filter((l) => l.id === 'B').map((l) => l.body.expected_claim_id),
        ['B1'],
        'B was only written once before its budget exhausted',
      );
      assert.equal(after.filter((l) => l.id === 'B').length, 0, 'no further keep-alive writes for B after reconnect');
      assert.ok(after.filter((l) => l.id === 'A').length >= 2, 'A still gets keep-alives after reconnect');
      assert.ok(after.filter((l) => l.id === 'C').length >= 2, 'C still gets keep-alives after reconnect');
    } finally { await board.close(); }
  });

  it('three-card reconnect re-prime: if stopped card B gets a new claim_id (same-agent reassign), the stop is cleared and B gets keep-alives again', async () => {
    let dropped = false;
    const board = await fakeBoard({
      tasks: (n) => [
        soon({ id: 'A', claim_id: 'A1' }),
        soon({ id: 'B', claim_id: n === 1 ? 'B1' : 'B2' }),
        soon({ id: 'C', claim_id: 'C1' }),
      ],
      onStream: (res, n, st) => {
        st.res = res;
        if (n === 2) st.reconnectedAt = st.logs.length;
      },
      onLog: (entry) => {
        if (entry.id === 'B' && entry.body.expected_claim_id === 'B1') {
          return [409, { error: 'Wait budget exhausted', reason: 'wait_budget_exhausted' }];
        }
        return [200, soon({ id: entry.id, claim_id: entry.body.expected_claim_id })];
      },
    });
    try {
      const r = await runWatch(board, KA, {
        env,
        until: (out, st) => {
          if (!dropped && /^keepalive B stopped:/m.test(out)) {
            dropped = true;
            st.res.end();
          }
          if (st.reconnectedAt === undefined) return false;
          const after = st.logs.slice(st.reconnectedAt);
          return after.some((l) => l.id === 'B' && l.body.expected_claim_id === 'B2')
            && after.some((l) => l.id === 'A')
            && after.some((l) => l.id === 'C');
        },
      });
      assert.equal(r.code, EXIT.STOPPED, r.out);
      assert.match(r.out, /^keepalive B stopped: wait budget exhausted/m);
      assert.match(r.out, /^reconnected project=kanbann agent=builder-1 mode=keepalive holding=A,B,C$/m);
      assert.doesNotMatch(r.out, /every held card refused a wait/);
      assert.equal(board.state.streams, 2);
      const after = board.state.logs.slice(board.state.reconnectedAt);
      assert.ok(after.some((l) => l.id === 'B' && l.body.expected_claim_id === 'B2'), 'B gets keep-alives again under B2');
      assert.equal(board.state.logs.filter((l) => l.id === 'B')[0].body.expected_claim_id, 'B1');
      assert.ok(after.some((l) => l.id === 'A'), 'A keeps getting keep-alives');
      assert.ok(after.some((l) => l.id === 'C'), 'C keeps getting keep-alives');
    } finally { await board.close(); }
  });

  it('sends expected_claim_id when known and omits it when claim_id is absent', async () => {
    const board = await fakeBoard({
      tasks: [near({ id: 'k1', claim_id: 'cid-known' }), near({ id: 'k2', claim_id: null })],
      onLog: (e) => [200, far({ id: e.id, claim_id: e.id === 'k1' ? 'cid-known' : null })],
    });
    try {
      const r = await runWatch(board, KA, { env, until: (_out, st) => st.logs.length >= 2 });
      assert.equal(r.code, EXIT.STOPPED, r.out);
      const l1 = board.state.logs.find((l) => l.id === 'k1');
      const l2 = board.state.logs.find((l) => l.id === 'k2');
      assert.equal(l1.body.expected_claim_id, 'cid-known');
      assert.equal('expected_claim_id' in l2.body, false, 'omitted when server has no claim_id');
    } finally { await board.close(); }
  });

  it('409 claim_id_mismatch reconciles without stopping the new claim and sends the new expected_claim_id once SSE updates', async () => {
    const board = await fakeBoard({
      tasks: [near({ claim_id: 'A' })],
      onStream: (res, _n, st) => { st.res = res; },
      onLog: (entry, st) => {
        if (entry.body.expected_claim_id === 'A') {
          return [409, { error: 'Claim mismatch', reason: 'claim_id_mismatch' }];
        }
        return [200, far({ claim_id: 'B' })];
      },
      onGet: (_id, st) => {
        // First reconcile returns newer claim B; shortly after, SSE delivers claimed B.
        setTimeout(() => st.res.write(sse('claimed', near({ claim_id: 'B' }))), 80);
        return [200, far({ claim_id: 'B' })];
      },
    });
    try {
      const r = await runWatch(board, KA, {
        env,
        until: (_out, st) => st.logs.some((l) => l.body.expected_claim_id === 'B'),
      });
      assert.equal(r.code, EXIT.STOPPED, r.out);
      assert.match(r.out, /a newer claim of ours is in place/);
      assert.doesNotMatch(r.out, /k1 stopped/);
      assert.ok(board.state.logs.some((l) => l.body.expected_claim_id === 'B'));
    } finally { await board.close(); }
  });
});
