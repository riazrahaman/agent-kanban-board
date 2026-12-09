// COR-03: the claim coordinator must count its own fresh claim as held until the
// live task stream reflects it, so a stalled stream cannot cause a new claim on
// every tick. Pure decision logic, bundled from TS at test time.
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { test } from 'node:test'

const __dirname = dirname(fileURLToPath(import.meta.url))
const result = await build({
  entryPoints: [join(__dirname, 'claimCoordinator.ts')],
  bundle: true, write: false, format: 'esm', platform: 'node', target: 'node20',
})
const tmpDir = await mkdtemp(join(tmpdir(), 'claimPending-test-'))
const tmpFile = join(tmpDir, 'claimCoordinator.bundle.mjs')
await writeFile(tmpFile, result.outputFiles[0].text)
const c = await import(pathToFileURL(tmpFile).href)
await rm(tmpDir, { recursive: true, force: true })

const NOW = Date.parse('2026-01-01T00:00:00Z')
const ME = 'ui-agent'

function task(o = {}) {
  return {
    id: 't1', project: 'p', title: 't', status: 'READY', version: 1,
    assigned_agent: null, claim_expires_at: null, ...o,
  }
}
function claimed(o = {}) {
  return task({
    status: 'IN_PROGRESS', version: 2, assigned_agent: ME,
    claim_expires_at: new Date(NOW + 600000).toISOString(), ...o,
  })
}

test('recordHeldLease records project, id, version and lease expiry', () => {
  const held = c.recordHeldLease(new Map(), claimed(), ME, NOW)
  const p = held.get(c.leaseKey('p', 't1'))
  assert.deepEqual(
    { project: p.project, id: p.id, version: p.version, expiresAtMs: p.expiresAtMs },
    { project: 'p', id: 't1', version: 2, expiresAtMs: NOW + 600000 },
  )
  assert.equal(c.recordHeldLease(new Map(), claimed({ assigned_agent: 'other' }), ME, NOW).size, 0)
  assert.equal(c.recordHeldLease(new Map(), null, ME, NOW).size, 0)
  const withoutExpiry = claimed({ claim_expires_at: null })
  const snapshotLeases = c.reconcileHeldLeases(new Map(), [withoutExpiry], ME, NOW)
  assert.equal(snapshotLeases.size, 0)
  assert.equal(c.shouldAutoClaimNow([withoutExpiry], ME, NOW, { held: snapshotLeases, ready: true }), true)
})

test('a stalled stream (task absent or stale) keeps the claim held: no second auto-claim', () => {
  const held = c.recordHeldLease(new Map(), claimed(), ME, NOW)
  // Stream never delivered anything.
  assert.equal(c.shouldAutoClaimNow([], ME, NOW + 5000, { held, ready: true }), false)
  // Stream still shows the pre-claim READY revision of the card.
  assert.equal(c.shouldAutoClaimNow([task()], ME, NOW + 5000, { held, ready: true }), false)
  assert.ok(c.reconcileHeldLeases(held, [task()], ME, NOW + 5000).size)
  // Without the held claim the old logic would claim again.
  assert.equal(c.shouldAutoClaimNow([task()], ME, NOW + 5000, { ready: true }), true)
})

test('a snapshot showing the same lease keeps it in the ledger', () => {
  const held = c.recordHeldLease(new Map(), claimed(), ME, NOW)
  assert.equal(c.reconcileHeldLeases(held, [claimed()], ME, NOW + 1000).size, 1)
  assert.equal(c.shouldAutoClaimNow([claimed()], ME, NOW + 1000, { held, ready: true }), false)
})

test('a claim the stream shows as lost (newer revision, not ours) is released', () => {
  const held = c.recordHeldLease(new Map(), claimed(), ME, NOW)
  const stolen = claimed({ version: 3, assigned_agent: 'someone-else' })
  assert.equal(c.reconcileHeldLeases(held, [stolen], ME, NOW + 1000).size, 0)
  assert.equal(c.shouldAutoClaimNow([stolen], ME, NOW + 1000, { held, ready: true }), true)
})

test('a lapsed held lease is released', () => {
  const held = c.recordHeldLease(new Map(), claimed(), ME, NOW)
  assert.equal(c.reconcileHeldLeases(held, [], ME, NOW + 600000).size, 0)
  assert.equal(c.shouldAutoClaimNow([], ME, NOW + 600001, { held, ready: true }), true)
})

test('held lease matching is by project AND id', () => {
  const held = c.recordHeldLease(new Map(), claimed(), ME, NOW)
  const sameIdOtherProject = claimed({ project: 'q', version: 9 })
  assert.equal(c.reconcileHeldLeases(held, [sameIdOtherProject], ME, NOW + 1000).size, 2)
})

test('effectiveTasks substitutes the server copy so the held lease is heartbeated', () => {
  const held = c.recordHeldLease(new Map(), claimed(), ME, NOW)
  const known = c.effectiveTasks([task(), task({ id: 't2' })], held)
  assert.equal(known.length, 2)
  assert.equal(known.find((t) => t.id === 't1').assigned_agent, ME)
  // Near the end of the lease the held task is a heartbeat target.
  const targets = c.heartbeatTargets(known, ME, NOW + 400000, { leaseMs: 600000 })
  assert.deepEqual(targets, [{ id: 't1', project: 'p' }])
  assert.equal(c.effectiveTasks([task()], new Map()).length, 1)
})

test('a stream known to be down pauses auto-claim; unknown does not', () => {
  assert.equal(c.shouldAutoClaimNow([], ME, NOW, { ready: true, streamUp: false }), false)
  assert.equal(c.shouldAutoClaimNow([], ME, NOW, { ready: true, streamUp: true }), true)
  assert.equal(c.shouldAutoClaimNow([], ME, NOW, { ready: true }), true)
})

test('auto-claim requires explicit snapshot readiness', () => {
  assert.equal(c.shouldAutoClaimNow([], ME, NOW), false)
  assert.equal(c.shouldAutoClaimNow([], ME, NOW, { ready: false }), false)
})

test('reconcileHeldLeases survives project switches and keeps fresher heartbeat renewals', () => {
  let held = c.recordHeldLease(new Map(), claimed({ project: 'alpha', id: 'a1' }), ME, NOW)
  assert.equal(held.size, 1)

  // Project switch: `tasks` now belongs to `beta`; `alpha/a1` stays held and keeps heartbeating.
  const betaReady = [task({ project: 'beta', id: 'b1' })]
  held = c.reconcileHeldLeases(held, betaReady, ME, NOW + 400000)
  assert.equal(held.size, 1)
  assert.equal(c.shouldAutoClaimNow(betaReady, ME, NOW + 400000, { held, ready: true }), false)
  const known = c.effectiveTasks(betaReady, held)
  assert.deepEqual(c.heartbeatTargets(known, ME, NOW + 400000, { leaseMs: 600000 }), [{ id: 'a1', project: 'alpha' }])

  // Heartbeat response renews `a1` to NOW + 1_000_000 (version stays 2 on server).
  const renewed = claimed({
    project: 'alpha', id: 'a1', version: 2,
    claim_expires_at: new Date(NOW + 1000000).toISOString(),
  })
  held = c.recordHeldLease(held, renewed, ME, NOW + 400000)

  // Returning to a stale `alpha` stream snapshot (pre-renewal expiry at version 2) keeps the fresher renewal.
  const staleAlpha = [claimed({ project: 'alpha', id: 'a1', version: 2, claim_expires_at: new Date(NOW + 600000).toISOString() })]
  held = c.reconcileHeldLeases(held, staleAlpha, ME, NOW + 650000)
  assert.equal(held.size, 1)
  assert.equal(c.shouldAutoClaimNow(staleAlpha, ME, NOW + 650000, { held, ready: true }), false)

  // A newer revision showing ownership lost drops the lease.
  const stolen = [claimed({ project: 'alpha', id: 'a1', version: 3, assigned_agent: 'other' })]
  held = c.reconcileHeldLeases(held, stolen, ME, NOW + 650000)
  assert.equal(held.size, 0)
  assert.equal(c.shouldAutoClaimNow(stolen, ME, NOW + 650000, { held, ready: true }), true)
})

test('reconcileHeldLeases absorbs visible held cards and drops lapsed or rebound ones', () => {
  const preExisting = claimed({ project: 'alpha', id: 'a2' })
  let held = c.reconcileHeldLeases(new Map(), [preExisting], ME, NOW + 1000)
  assert.equal(held.size, 1)
  // Switching to beta before the first heartbeat still keeps a2 held.
  held = c.reconcileHeldLeases(held, [task({ project: 'beta', id: 'b2' })], ME, NOW + 2000)
  assert.equal(held.size, 1)
  // Rebinding to another agent drops it.
  assert.equal(c.reconcileHeldLeases(held, [], 'other-agent', NOW + 2000).size, 0)
  // Lapsing drops it.
  assert.equal(c.reconcileHeldLeases(held, [], ME, NOW + 600000).size, 0)
  // Explicit dropHeldLease removes only the matching (project, id).
  assert.equal(c.dropHeldLease(held, 'beta', 'a2').size, 1)
  assert.equal(c.dropHeldLease(held, 'alpha', 'a2').size, 0)
})

test('successful responses without an expiry use the card, observed, or default lease window', () => {
  const missingExpiry = claimed({ claim_expires_at: null })
  const key = c.leaseKey('p', 't1')
  const initial = c.recordHeldLease(new Map(), missingExpiry, ME, NOW)
  assert.equal(initial.get(key)?.expiresAtMs, NOW + 600000)

  const renewedAt = NOW + 400000
  const renewed = c.recordHeldLease(initial, { ...missingExpiry, claim_expires_at: 'invalid' }, ME, renewedAt, 500000)
  assert.equal(renewed.get(key)?.expiresAtMs, renewedAt + 500000)
  assert.equal(c.shouldAutoClaimNow([task()], ME, NOW + 650000, { held: renewed, ready: true }), false)
  assert.deepEqual(c.heartbeatTargets(c.effectiveTasks([task()], renewed), ME, NOW + 700000, { leaseMs: 500000 }), [{ id: 't1', project: 'p' }])

  const custom = c.recordHeldLease(renewed, { ...missingExpiry, claim_lease_ms: 900000 }, ME, renewedAt, 500000)
  assert.equal(custom.get(key)?.expiresAtMs, renewedAt + 900000)
})
