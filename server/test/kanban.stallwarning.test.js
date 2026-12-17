import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import * as store from '../store.js';
import {
  formatStallWarningMessage,
  notifierConfig,
  shouldNotify,
  startNotifier,
  stopNotifier,
} from '../notifier.js';

// Card stall-warning-event: at 80% of its stall window without progress, a
// covered card emits ONE `stall_warning` through the reclaim's channel (diff
// listeners -> SSE / notifier / webhooks, plus audit). It is not a mutation,
// does not repeat each sweep, and re-arms when progress is made.

const STALL_MS = 100000; // warn at +80000, reclaim at +100000
const BASE_ENV = { KANBAN_TELEGRAM_BOT_TOKEN: 'BOT-TOKEN-SECRET', KANBAN_TELEGRAM_CHAT_ID: '-100' };

describe('stall_warning event (reaper sweep)', () => {
  let tmpDir;
  let events = [];
  let audits = [];
  let unsubDiff;
  let unsubAudit;
  let clockMs;

  const warningsFor = (id) => events.filter((e) => e.kind === 'stall_warning' && e.task?.id === id);

  async function claimAt(id, atMs) {
    clockMs = atMs;
    await store.createTask({ id, title: `Card ${id}`, status: 'READY', round: 1 });
    const r = await store.claimTask(id, `agent-${id}`);
    assert.equal(r.task.status, 'IN_PROGRESS');
    // Lease far in the future: only the stall clock matters here.
    store.getTask(id).claim_expires_at = new Date(atMs + 10 * STALL_MS).toISOString();
    return store.getTask(id);
  }

  before(async () => {
    process.env.KANBAN_PROGRESS_STALL_MS = String(STALL_MS);
    delete process.env.KANBAN_STAGE_STALL_MS;
    delete process.env.KANBAN_STORAGE_BACKEND;
    delete process.env.KANBAN_DEFAULT_PROJECT;
    delete process.env.KANBAN_ARCHIVE_AFTER_DAYS;
    process.env.KANBAN_REAP_ENABLED = 'false';
    tmpDir = await mkdtemp(path.join(os.tmpdir(), 'kanban-stallwarn-'));
    process.env.KANBAN_DATA_FILE = path.join(tmpDir, 'tasks.json');
    process.env.KANBAN_DATA_DIR = tmpDir;
    store.setStorage(null);
    store.setStorage(new store.JsonStorage(path.join(tmpDir, 'tasks.json')));
    await store.loadStore();
    clockMs = Date.now();
    store.setNowFn(() => clockMs);
    store.notify(); // burn the diff layer's priming pass
    unsubDiff = store.onDiff((e) => events.push(e));
    unsubAudit = store.onAudit((e) => audits.push(e));
  });

  beforeEach(() => {
    events = [];
    audits = [];
  });

  after(async () => {
    unsubDiff();
    unsubAudit();
    store.resetStallWarnings();
    store.setNowFn(undefined);
    await rm(tmpDir, { recursive: true, force: true });
    delete process.env.KANBAN_PROGRESS_STALL_MS;
    delete process.env.KANBAN_REAP_ENABLED;
    delete process.env.KANBAN_DATA_FILE;
    delete process.env.KANBAN_DATA_DIR;
    store.setStorage(null);
  });

  it('fires exactly at 80% of the window, not a millisecond before', async () => {
    const t0 = Date.now();
    const card = await claimAt('sw-timing', t0);
    const warnAt = Date.parse(card.last_progress_at) + STALL_MS * 0.8;
    assert.equal(store.stallWarningAtMsFor(card), warnAt);

    const early = await store.reapExpiredClaims({ now: warnAt - 1 });
    assert.deepEqual(early.stall_warnings, []);
    assert.equal(warningsFor('sw-timing').length, 0, 'silent before 80%');

    const due = await store.reapExpiredClaims({ now: warnAt });
    assert.deepEqual(due.stall_warnings, ['default/sw-timing']);
    const [evt] = warningsFor('sw-timing');
    assert.ok(evt, 'stall_warning emitted at 80%');
    assert.equal(evt.actor, 'system');
    assert.equal(evt.reason, 'stall_warning');
    assert.equal(evt.project, 'default');
    assert.equal(evt.ts, warnAt, 'stamped with the sweep clock');
    assert.equal(evt.prev, null);
    const audit = audits.find((a) => a.kind === 'stall_warning' && a.task?.id === 'sw-timing');
    assert.ok(audit, 'the warning reaches the audit bus like a reclaim');
  });

  it('does not repeat on later sweeps within the same window', async () => {
    const card = store.getTask('sw-timing');
    const warnAt = store.stallWarningAtMsFor(card);
    for (const dt of [1, 1000, 10000, STALL_MS * 0.19]) {
      const r = await store.reapExpiredClaims({ now: warnAt + dt });
      assert.deepEqual(r.stall_warnings, [], `no repeat at +${dt}ms`);
    }
    assert.equal(warningsFor('sw-timing').length, 0);
  });

  it('is not a mutation: version, last_progress_at, updated and the stored card are untouched', async () => {
    const t0 = Date.now() + 1000;
    const card = await claimAt('sw-pure', t0);
    const snapshot = structuredClone(card);
    events = []; // drop the setup's created/claimed events
    let snapshotFired = 0;
    const unsubChange = store.onChange(() => { snapshotFired += 1; });
    try {
      await store.reapExpiredClaims({ now: store.stallWarningAtMsFor(card) });
    } finally {
      unsubChange();
    }
    assert.equal(warningsFor('sw-pure').length, 1);
    const afterCard = store.getTask('sw-pure');
    assert.equal(afterCard, card, 'same in-memory object: nothing was written');
    assert.deepEqual(afterCard, snapshot);
    assert.equal(snapshotFired, 0, 'no snapshot (mutation) notification');
    assert.equal(events.filter((e) => e.kind !== 'stall_warning').length, 0, 'no updated/diff event for the card');
  });

  it('a heartbeat does not re-arm it (not progress); progress does, once per new window', async () => {
    const t0 = Date.now() + 2000;
    const card = await claimAt('sw-rearm', t0);
    const warnAt1 = store.stallWarningAtMsFor(card);
    await store.reapExpiredClaims({ now: warnAt1 });
    assert.equal(warningsFor('sw-rearm').length, 1);

    // Heartbeat: lease renewed, last_progress_at unchanged -> still silenced.
    clockMs = warnAt1 + 100;
    const hb = await store.renewLease('sw-rearm', 'agent-sw-rearm');
    assert.equal(hb.task.last_progress_at, card.last_progress_at);
    await store.reapExpiredClaims({ now: warnAt1 + 200 });
    assert.equal(warningsFor('sw-rearm').length, 1, 'heartbeat did not re-arm the warning');

    // Progress: a log moves last_progress_at, so the next window warns again.
    await store.appendLog('sw-rearm', 'agent-sw-rearm', 'progress');
    const progressed = store.getTask('sw-rearm');
    assert.notEqual(progressed.last_progress_at, card.last_progress_at);
    progressed.claim_expires_at = new Date(Date.parse(progressed.last_progress_at) + 10 * STALL_MS).toISOString();
    const warnAt2 = store.stallWarningAtMsFor(progressed);
    await store.reapExpiredClaims({ now: warnAt2 - 1 });
    assert.equal(warningsFor('sw-rearm').length, 1, 'not before 80% of the NEW window');
    await store.reapExpiredClaims({ now: warnAt2 });
    assert.equal(warningsFor('sw-rearm').length, 2, 'one fresh warning for the new window');
    await store.reapExpiredClaims({ now: warnAt2 + 5000 });
    assert.equal(warningsFor('sw-rearm').length, 2, 'and still only one per window');
  });

  it('a card first seen past its deadline is reclaimed, not warned', async () => {
    const t0 = Date.now() + 3000;
    const card = await claimAt('sw-late', t0);
    const deadline = store.stallDeadlineMsFor(card);
    const r = await store.reapExpiredClaims({ now: deadline });
    assert.ok(r.reclaimed.includes('default/sw-late'));
    assert.equal(warningsFor('sw-late').length, 0);
    const reclaim = events.find((e) => e.kind === 'reclaimed' && e.task?.id === 'sw-late');
    assert.equal(reclaim.reason, 'progress_stalled');
  });

  it('uncovered cards never warn (BACKLOG, ownerless, READY_TO_SHIP, disabled window)', async () => {
    clockMs = Date.now() + 4000;
    await store.createTask({ id: 'sw-backlog', title: 'b', status: 'BACKLOG', round: 1 });
    const t0 = Date.now() + 5000;
    await claimAt('sw-off', t0);
    process.env.KANBAN_PROGRESS_STALL_MS = '0';
    try {
      const r = await store.reapExpiredClaims({ now: t0 + STALL_MS * 0.9 });
      assert.deepEqual(r.stall_warnings, []);
    } finally {
      process.env.KANBAN_PROGRESS_STALL_MS = String(STALL_MS);
    }
    assert.equal(warningsFor('sw-backlog').length + warningsFor('sw-off').length, 0);
  });

  it('a restart-style reset re-arms at most one warning per card', async () => {
    const t0 = Date.now() + 6000;
    const card = await claimAt('sw-reset', t0);
    const warnAt = store.stallWarningAtMsFor(card);
    await store.reapExpiredClaims({ now: warnAt });
    store.resetStallWarnings();
    await store.reapExpiredClaims({ now: warnAt + 1 });
    await store.reapExpiredClaims({ now: warnAt + 2 });
    assert.equal(warningsFor('sw-reset').length, 2, 'one before, exactly one after the reset');
  });
});

describe('stall_warning through the Telegram notifier', () => {
  const task = {
    id: 'sw-tg', project: 'kanbann', title: 'Fix &lt;thing&gt;', status: 'IN_PROGRESS',
    assigned_agent: 'builder-1', claim_expires_at: '2026-12-17T12:00:00.000Z',
    last_progress_at: '2026-12-17T10:00:00.000Z',
  };
  const event = { kind: 'stall_warning', reason: 'stall_warning', actor: 'system', project: 'kanbann', task, prev: null };

  before(() => {
    process.env.KANBAN_PROGRESS_STALL_MS = '1800000';
  });
  after(() => {
    delete process.env.KANBAN_PROGRESS_STALL_MS;
    stopNotifier();
  });

  it('is in the default alert set and honours KANBAN_NOTIFY_EVENTS', () => {
    assert.equal(shouldNotify(event, notifierConfig(BASE_ENV)), true);
    assert.equal(
      shouldNotify(event, notifierConfig({ ...BASE_ENV, KANBAN_NOTIFY_EVENTS: 'lease_expired,progress_stalled' })),
      false,
      'an explicit allow-list without stall_warning silences it',
    );
    assert.equal(
      shouldNotify({ kind: 'reclaimed', reason: 'stall_warning' }, notifierConfig(BASE_ENV)) &&
        shouldNotify({ kind: 'updated', reason: 'stall_warning' }, notifierConfig(BASE_ENV)),
      false,
      'only the stall_warning kind matches the stall_warning filter',
    );
  });

  it('renders the deadline, holder and window, escaped for Telegram HTML', () => {
    const now = Date.parse('2026-12-17T10:24:00.000Z');
    const text = formatStallWarningMessage(event, notifierConfig(BASE_ENV), { now });
    assert.match(text, /Task stalling/);
    assert.match(text, /<b>Task:<\/b> <b>sw-tg<\/b>/);
    assert.match(text, /Fix &lt;thing&gt;/, 'stored entities decoded then re-escaped once');
    assert.match(text, /builder-1/);
    assert.match(text, /Reclaim at:<\/b> 2026-12-17 10:30:00 UTC \(in ~6m\)/);
    assert.match(text, /Stall window:<\/b> 30m/);
    assert.ok(!text.includes('BOT-TOKEN-SECRET'));
  });

  it('a stall_warning on the diff stream is delivered as one Telegram message', async () => {
    const sent = [];
    const fetchImpl = async (url, opts) => {
      sent.push(JSON.parse(opts.body));
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    };
    const handle = startNotifier({
      env: { ...BASE_ENV, KANBAN_NOTIFY_MIN_INTERVAL_MS: '0' }, fetchImpl, sleep: async () => {},
    });
    assert.ok(handle);
    store.emitTaskSignal({ kind: 'stall_warning', task, actor: 'system', reason: 'stall_warning', ts: Date.parse('2026-12-17T10:24:00.000Z') });
    for (let i = 0; i < 20 && sent.length === 0; i += 1) await new Promise((r) => setTimeout(r, 5));
    assert.equal(sent.length, 1);
    assert.equal(sent[0].chat_id, '-100');
    assert.match(sent[0].text, /Task stalling/);
  });
});
