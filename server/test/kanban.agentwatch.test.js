import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  EXIT,
  createSseParser,
  decideFrame,
  decideTick,
  initialHeld,
  isHeldBy,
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
    for (const status of ['READY', 'BACKLOG', 'DONE', 'BLOCKED']) {
      assert.equal(isHeldBy(card({ status }), 'builder-1'), false, `${status} is not held`);
    }
    for (const status of ['PLANNING', 'IN_REVIEW', 'VALIDATION', 'READY_TO_SHIP']) {
      assert.equal(isHeldBy(card({ status }), 'builder-1'), true, `${status} is held`);
    }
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

describe('agent-watch: SSE parsing and arguments', () => {
  it('parses frames across chunk boundaries and drops ping comments', () => {
    const feed = createSseParser();
    assert.deepEqual(feed(': ping\n\nevent: task.lease_warning\ndata: {"a"'), []);
    assert.deepEqual(feed(':1}\n\nevent: settings\r\ndata: {}\r\n\r\n'), [
      { event: 'task.lease_warning', data: '{"a":1}' },
      { event: 'settings', data: '{}' },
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
