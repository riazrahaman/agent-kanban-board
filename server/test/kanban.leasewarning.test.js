import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import * as store from '../store.js';
import {
  formatLeaseWarningMessage,
  notifierConfig,
  shouldNotify,
  startNotifier,
  stopNotifier,
} from '../notifier.js';
import { buildPayload, shouldDeliver, webhookConfig } from '../webhooks.js';

// Card stall-warning-wakes-holder: at 80% of a held card's lease window without
// a renewal, the reaper sweep emits ONE `lease_warning` through the reclaim's
// channel (diff listeners -> SSE / notifier / webhooks, plus audit), exactly
// like stall_warning. Not a mutation, once per lease window, re-armed by a
// renewal, and NOT re-armed by progress that does not renew the lease.

const LEASE_MS = 100000; // warn at expiry - 20000, reclaim at expiry
const BASE_ENV = { KANBAN_TELEGRAM_BOT_TOKEN: 'BOT-TOKEN-SECRET', KANBAN_TELEGRAM_CHAT_ID: '-100' };

describe('lease_warning event (reaper sweep)', () => {
  let tmpDir;
  let events = [];
  let audits = [];
  let unsubDiff;
  let unsubAudit;
  let clockMs;

  const warningsFor = (id) => events.filter((e) => e.kind === 'lease_warning' && e.task?.id === id);

  async function claimAt(id, atMs, { agent = `agent-${id}`, status = 'READY' } = {}) {
    clockMs = atMs;
    await store.createTask({ id, title: `Card ${id}`, status, round: 1 });
    const r = await store.claimTask(id, agent, undefined, { lease_ms: LEASE_MS });
    assert.equal(r.task.status, 'IN_PROGRESS');
    return store.getTask(id);
  }

  before(async () => {
    // Stall clock off: only the lease matters here.
    process.env.KANBAN_PROGRESS_STALL_MS = '0';
    process.env.KANBAN_STAGE_STALL_MS = '0';
    process.env.KANBAN_MIN_LEASE_MS = '1000';
    process.env.KANBAN_HOLDER_WRITE_RENEWS_ALL = '0';
    delete process.env.KANBAN_STORAGE_BACKEND;
    delete process.env.KANBAN_DEFAULT_PROJECT;
    delete process.env.KANBAN_ARCHIVE_AFTER_DAYS;
    process.env.KANBAN_REAP_ENABLED = 'false';
    tmpDir = await mkdtemp(path.join(os.tmpdir(), 'kanban-leasewarn-'));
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
    store.resetLeaseWarnings();
    store.setNowFn(undefined);
    await rm(tmpDir, { recursive: true, force: true });
    for (const k of [
      'KANBAN_PROGRESS_STALL_MS', 'KANBAN_STAGE_STALL_MS', 'KANBAN_MIN_LEASE_MS', 'KANBAN_HOLDER_WRITE_RENEWS_ALL',
      'KANBAN_REAP_ENABLED', 'KANBAN_DATA_FILE', 'KANBAN_DATA_DIR',
    ]) delete process.env[k];
    store.setStorage(null);
  });

  it('fires exactly at 80% of the lease window, not a millisecond before', async () => {
    const t0 = Date.now();
    const card = await claimAt('lw-timing', t0);
    assert.equal(card.claim_lease_ms, LEASE_MS);
    const expires = Date.parse(card.claim_expires_at);
    const warnAt = expires - LEASE_MS * 0.2;
    assert.equal(store.leaseWarningAtMsFor(card), warnAt);
    assert.equal(warnAt, t0 + LEASE_MS * 0.8);

    const early = await store.reapExpiredClaims({ now: warnAt - 1 });
    assert.deepEqual(early.lease_warnings, []);
    assert.equal(warningsFor('lw-timing').length, 0, 'silent before 80%');

    const due = await store.reapExpiredClaims({ now: warnAt });
    assert.deepEqual(due.lease_warnings, ['default/lw-timing']);
    assert.deepEqual(due.stall_warnings, [], 'the stall clock is off: only the lease warns');
    const [evt] = warningsFor('lw-timing');
    assert.ok(evt, 'lease_warning emitted at 80%');
    assert.equal(evt.actor, 'system');
    assert.equal(evt.reason, 'lease_warning');
    assert.equal(evt.project, 'default');
    assert.equal(evt.ts, warnAt, 'stamped with the sweep clock');
    assert.equal(evt.prev, null);
    assert.equal(evt.task.assigned_agent, 'agent-lw-timing', 'the event names the holder');
    const audit = audits.find((a) => a.kind === 'lease_warning' && a.task?.id === 'lw-timing');
    assert.ok(audit, 'the warning reaches the audit bus like a reclaim');
  });

  it('does not repeat on later sweeps within the same lease window', async () => {
    const card = store.getTask('lw-timing');
    const warnAt = store.leaseWarningAtMsFor(card);
    for (const dt of [1, 1000, 10000, LEASE_MS * 0.19]) {
      const r = await store.reapExpiredClaims({ now: warnAt + dt });
      assert.deepEqual(r.lease_warnings, [], `no repeat at +${dt}ms`);
    }
    assert.equal(warningsFor('lw-timing').length, 0);
  });

  it('is not a mutation: version, updated, last_progress_at and the stored card are untouched', async () => {
    const card = await claimAt('lw-pure', Date.now() + 1000);
    const snapshot = structuredClone(card);
    events = [];
    let snapshotFired = 0;
    const unsubChange = store.onChange(() => { snapshotFired += 1; });
    try {
      await store.reapExpiredClaims({ now: store.leaseWarningAtMsFor(card) });
    } finally {
      unsubChange();
    }
    assert.equal(warningsFor('lw-pure').length, 1);
    const afterCard = store.getTask('lw-pure');
    assert.equal(afterCard, card, 'same in-memory object: nothing was written');
    assert.deepEqual(afterCard, snapshot);
    assert.equal(snapshotFired, 0, 'no snapshot (mutation) notification');
    assert.equal(events.filter((e) => e.kind !== 'lease_warning').length, 0, 'no updated/diff event for the card');
  });

  it('a heartbeat renews the lease and re-arms it, once per new window', async () => {
    const card = await claimAt('lw-rearm', Date.now() + 2000);
    const warnAt1 = store.leaseWarningAtMsFor(card);
    await store.reapExpiredClaims({ now: warnAt1 });
    assert.equal(warningsFor('lw-rearm').length, 1);

    clockMs = warnAt1 + 100;
    const hb = await store.renewLease('lw-rearm', 'agent-lw-rearm');
    assert.equal(hb.task.claim_expires_at, new Date(clockMs + LEASE_MS).toISOString());
    const warnAt2 = store.leaseWarningAtMsFor(store.getTask('lw-rearm'));
    assert.equal(warnAt2, clockMs + LEASE_MS * 0.8);
    await store.reapExpiredClaims({ now: warnAt2 - 1 });
    assert.equal(warningsFor('lw-rearm').length, 1, 'not before 80% of the NEW window');
    await store.reapExpiredClaims({ now: warnAt2 });
    assert.equal(warningsFor('lw-rearm').length, 2, 'one fresh warning for the renewed window');
    await store.reapExpiredClaims({ now: warnAt2 + 5000 });
    assert.equal(warningsFor('lw-rearm').length, 2, 'and still only one per window');
  });

  it('progress logged under another agent id does not renew the lease or re-arm the warning', async () => {
    const card = await claimAt('lw-otherid', Date.now() + 3000, { agent: 'holder-a' });
    const expiresBefore = card.claim_expires_at;
    const warnAt = store.leaseWarningAtMsFor(card);
    await store.reapExpiredClaims({ now: warnAt });
    assert.equal(warningsFor('lw-otherid').length, 1);

    clockMs = warnAt + 100;
    await store.appendLog('lw-otherid', 'logger-b', 'progress from a different id');
    const progressed = store.getTask('lw-otherid');
    assert.notEqual(progressed.last_progress_at, card.last_progress_at, 'it IS progress');
    assert.equal(progressed.claim_expires_at, expiresBefore, 'but the holder lease did not move');
    await store.reapExpiredClaims({ now: warnAt + 200 });
    assert.equal(warningsFor('lw-otherid').length, 1, 'no re-arm');

    // ...and at expiry the card is reclaimed as lease_expired despite the log.
    const r = await store.reapExpiredClaims({ now: Date.parse(expiresBefore) });
    assert.ok(r.reclaimed.includes('default/lw-otherid'));
    const reclaim = events.find((e) => e.kind === 'reclaimed' && e.task?.id === 'lw-otherid');
    assert.equal(reclaim.reason, 'lease_expired');
  });

  it('a card first seen at its lease expiry is reclaimed, not warned', async () => {
    const card = await claimAt('lw-late', Date.now() + 4000);
    const r = await store.reapExpiredClaims({ now: Date.parse(card.claim_expires_at) });
    assert.ok(r.reclaimed.includes('default/lw-late'));
    assert.deepEqual(r.lease_warnings, []);
    assert.equal(warningsFor('lw-late').length, 0);
  });

  it('covers IN_REVIEW, and never warns uncovered cards (BACKLOG, READY_TO_SHIP)', async () => {
    const t0 = Date.now() + 5000;
    const card = await claimAt('lw-review', t0);
    card.status = 'IN_REVIEW'; // held in review, as in the reaped card that motivated this
    clockMs = t0;
    await store.createTask({ id: 'lw-backlog', title: 'b', status: 'BACKLOG', round: 1 });
    const shipped = await claimAt('lw-ship', t0);
    shipped.status = 'READY_TO_SHIP';
    assert.equal(store.leaseWarningAtMsFor(store.getTask('lw-backlog')), null);
    assert.equal(store.leaseWarningAtMsFor(shipped), null);
    const r = await store.reapExpiredClaims({ now: t0 + LEASE_MS * 0.9 });
    assert.ok(r.lease_warnings.includes('default/lw-review'));
    assert.equal(warningsFor('lw-backlog').length + warningsFor('lw-ship').length, 0);
  });

  it('uses the default claim TTL when the claim pinned no lease_ms', async () => {
    const card = await claimAt('lw-default', Date.now() + 6000);
    card.claim_lease_ms = null;
    const ttl = store.leaseWindowFor(card);
    assert.equal(store.leaseWarningAtMsFor(card), Date.parse(card.claim_expires_at) - ttl * 0.2);
  });

  it('a restart-style reset re-arms at most one warning per card', async () => {
    const card = await claimAt('lw-reset', Date.now() + 7000);
    const warnAt = store.leaseWarningAtMsFor(card);
    await store.reapExpiredClaims({ now: warnAt });
    store.resetLeaseWarnings();
    await store.reapExpiredClaims({ now: warnAt + 1 });
    await store.reapExpiredClaims({ now: warnAt + 2 });
    assert.equal(warningsFor('lw-reset').length, 2, 'one before, exactly one after the reset');
  });
});

describe('lease_warning through the Telegram notifier and webhooks', () => {
  const task = {
    id: 'lw-tg', project: 'kanbann', title: 'Fix &lt;thing&gt;', status: 'IN_REVIEW',
    assigned_agent: 'builder-1', claim_expires_at: '2026-12-17T10:30:00.000Z', claim_lease_ms: 600000,
    last_progress_at: '2026-12-17T10:00:00.000Z',
  };
  const event = { kind: 'lease_warning', reason: 'lease_warning', actor: 'system', project: 'kanbann', task, prev: null };

  after(() => {
    stopNotifier();
  });

  it('is in the default alert set and honours KANBAN_NOTIFY_EVENTS', () => {
    assert.equal(shouldNotify(event, notifierConfig(BASE_ENV)), true);
    assert.equal(
      shouldNotify(event, notifierConfig({ ...BASE_ENV, KANBAN_NOTIFY_EVENTS: 'lease_expired,stall_warning' })),
      false,
      'an explicit allow-list without lease_warning silences it',
    );
    assert.equal(
      shouldNotify({ kind: 'updated', reason: 'lease_warning', task }, notifierConfig(BASE_ENV)),
      false,
      'only the lease_warning kind matches the lease_warning filter',
    );
  });

  it('renders the expiry, holder and window, escaped for Telegram HTML', () => {
    const now = Date.parse('2026-12-17T10:24:00.000Z');
    const text = formatLeaseWarningMessage(event, notifierConfig(BASE_ENV), { now });
    assert.match(text, /Lease expiring/);
    assert.match(text, /<b>Task:<\/b> <b>lw-tg<\/b>/);
    assert.match(text, /Fix &lt;thing&gt;/, 'stored entities decoded then re-escaped once');
    assert.match(text, /builder-1/);
    assert.match(text, /Lease expires:<\/b> 2026-12-17 10:30:00 UTC \(in ~6m\)/);
    assert.match(text, /Lease window:<\/b> 10m/);
    assert.ok(!text.includes('BOT-TOKEN-SECRET'));
  });

  it('a lease_warning on the diff stream is delivered as one Telegram message', async () => {
    const sent = [];
    const fetchImpl = async (url, opts) => {
      sent.push(JSON.parse(opts.body));
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    };
    const handle = startNotifier({
      env: { ...BASE_ENV, KANBAN_NOTIFY_MIN_INTERVAL_MS: '0' }, fetchImpl, sleep: async () => {},
    });
    assert.ok(handle);
    store.emitTaskSignal({ kind: 'lease_warning', task, actor: 'system', reason: 'lease_warning', ts: Date.parse('2026-12-17T10:24:00.000Z') });
    for (let i = 0; i < 20 && sent.length === 0; i += 1) await new Promise((r) => setTimeout(r, 5));
    assert.equal(sent.length, 1);
    assert.match(sent[0].text, /Lease expiring/);
  });

  it('webhooks deliver it by kind with the holder card in the envelope', () => {
    const cfg = webhookConfig({ KANBAN_WEBHOOK_URLS: 'https://example.test/hook' });
    assert.equal(shouldDeliver(event, cfg), true);
    const only = webhookConfig({ KANBAN_WEBHOOK_URLS: 'https://example.test/hook', KANBAN_WEBHOOK_EVENTS: 'reclaimed' });
    assert.equal(shouldDeliver(event, only), false);
    const body = buildPayload({ ...event, ts: 1 });
    assert.equal(body.kind, 'lease_warning');
    assert.equal(body.task_id, 'lw-tg');
    assert.equal(body.reason, 'lease_warning');
  });
});
