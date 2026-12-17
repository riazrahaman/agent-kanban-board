// Phase 2.2: pure decision logic for the client claim coordinator. esbuild
// bundles the TS source into ESM at test time so this runs on every Node version
// CI covers (mirrors signalStats.test.mjs).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { build } from 'esbuild'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { test } from 'node:test'

const __dirname = dirname(fileURLToPath(import.meta.url))

const result = await build({
  entryPoints: [join(__dirname, 'claimCoordinator.ts')],
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'node',
  target: 'node20',
})
const apiBuild = await build({
  entryPoints: [join(__dirname, '..', 'api.ts')],
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'node',
  target: 'node20',
})
const tmpDir = await mkdtemp(join(tmpdir(), 'claimCoordinator-test-'))
const tmpFile = join(tmpDir, 'claimCoordinator.bundle.mjs')
const tmpApiFile = join(tmpDir, 'api.bundle.mjs')
await writeFile(tmpFile, result.outputFiles[0].text)
await writeFile(tmpApiFile, apiBuild.outputFiles[0].text)
const coord = await import(pathToFileURL(tmpFile).href)
const api = await import(pathToFileURL(tmpApiFile).href)
await rm(tmpDir, { recursive: true, force: true })

// A held task with a lease window of `windowMs` as of `base`.
function heldTask(overrides = {}) {
  return {
    id: 't',
    project: 'p',
    title: 'held',
    status: 'BUILDING',
    assigned_agent: 'agentA',
    agent_logs: [],
    metadata: {},
    version: 2,
    claim_expires_at: new Date(Date.now() + 60000).toISOString(),
     ...overrides,
    }
}

test('isMineHeld is true only for the holder of an unexpired lease', () => {
  const now = Date.now()
  const task = heldTask({ claim_expires_at: new Date(now + 60000).toISOString() })
  assert.equal(coord.isMineHeld(task, 'agentA', now + 1000), true)
  assert.equal(coord.isMineHeld(task, 'agentB', now + 1000), false)
})

test('isMineHeld is false once the lease has lapsed', () => {
  const now = Date.now()
  const task = heldTask({ claim_expires_at: new Date(now + 5000).toISOString() })
  assert.equal(coord.isMineHeld(task, 'agentA', now + 70000), false)
})

test('isMineHeld is false when a lease window is absent even if the task is assigned', () => {
  const now = Date.now()
  const task = heldTask({ claim_expires_at: null })
  assert.equal(coord.isMineHeld(task, 'agentA', now), false)
  assert.equal(coord.shouldAutoClaim([task], 'agentA', now), true)
})

test('needsHeartbeat only fires in the final fraction of the window', () => {
  const now = Date.now()
  const cfg = { leaseMs: 60000, renewAtFraction: 0.5 }
      // 60s lease, 30s in → 30s remaining = exactly 50% → renew.
  const near = heldTask({ claim_expires_at: new Date(now + 60000).toISOString() })
  assert.equal(coord.needsHeartbeat(near, 'agentA', now + 30000, cfg), true)
      // 10s in → 50s remaining = ~83% → no heartbeat yet.
  const early = heldTask({ claim_expires_at: new Date(now + 60000).toISOString() })
  assert.equal(coord.needsHeartbeat(early, 'agentB', now + 10000, cfg), false)
      // A foreign agent never heartbeats someone else's lease even at the edge.
  const intruder = heldTask({ claim_expires_at: new Date(now + 30000).toISOString() })
  assert.equal(coord.needsHeartbeat(intruder, 'agentB', now + 30000, cfg), false)
})

test('selectTasksToHeartbeat picks only the agent tasks whose window is nearly gone', () => {
  const now = Date.now()
  const tasks = [
      // agentA, 60s lease, 55s in → ~8% left → beat.
       heldTask({ id: 'a', claim_expires_at: new Date(now + 60000).toISOString() }),
       // foreign holder, near expiry → never beat by us.
       heldTask({ id: 'b', assigned_agent: 'other', claim_expires_at: new Date(now + 60000).toISOString() }),
       // agentA, but a fresh long lease → 145s of ~200s remains ≈ 73% → skip.
       heldTask({ id: 'c', claim_expires_at: new Date(now + 200000).toISOString() }),
       // unheld → never beat.
       {
        id: 'd',
        project: 'p',
        status: 'BACKLOG',
        assigned_agent: null,
        agent_logs: [],
        metadata: {},
        version: 1,
          },
        ]
      // Evaluate 55s into the 60s window of 'a' so ~6% remains (< 50%).
  const picked = coord.selectTasksToHeartbeat(tasks, 'agentA', now + 55000, { leaseMs: 60000, renewAtFraction: 0.5 })
   // Only 'a': 'b' is foreign ('c' also agentA but 49s remains ≈ 83% → not yet), 'd' unheld.
  assert.deepEqual(picked.map((t) => t.id), ['a'])
})

test('shouldAutoClaim is true when the agent holds nothing active', () => {
  const now = Date.now()
       // Idle: the only held task belongs to someone else.
  assert.equal(coord.shouldAutoClaim([heldTask({ assigned_agent: 'other' })], 'agentA', now + 50000), true)
       // Busy: agentA still holds an unexpired lease.
  assert.equal(coord.shouldAutoClaim([heldTask({ claim_expires_at: new Date(now + 60000).toISOString() })], 'agentA', now + 1000), false)
       // Lapsed lease counts as idle → should claim again.
  assert.equal(coord.shouldAutoClaim([heldTask({ claim_expires_at: new Date(now + 5000).toISOString() })], 'agentA', now + 70000), true)
})

test('leaseRemainingMs returns null for unclaimed tasks and a negative number after expiry', () => {
  const now = Date.now()
  assert.equal(coord.leaseRemainingMs({ assigned_agent: null, claim_expires_at: null }, now), null)
  const task = heldTask({ claim_expires_at: new Date(now + 60000).toISOString() })
  const after = coord.leaseRemainingMs(task, now + 65000)
  assert.ok(after !== null && after < 0, `expected negative remaining, got ${after}`)
})

// --- review regressions -------------------------------------------------

test('isLostLeaseError matches server heartbeat rejections and defensive stall wording', () => {
  // These are the exact strings api.ts throws: `heartbeat failed (409) (<reason>)`
  // with reason ∈ { not_lease_holder, not_claimed } from renewLease (plus defensive
  // progress_stalled). The original pattern used
  // spaces ("not a lease holder"), matched neither, and left the documented
  // drop-the-lease recovery path as dead code.
  assert.equal(coord.isLostLeaseError('heartbeat failed (409) (not_lease_holder)'), true)
  assert.equal(coord.isLostLeaseError('heartbeat failed (409) (not_claimed)'), true)
  assert.equal(coord.isLostLeaseError('heartbeat failed (409) (progress_stalled)'), true)
  assert.equal(coord.isLostLeaseError('progress_stalled'), true)
  assert.equal(coord.isLostLeaseError('progress stalled'), true)
  // Prose forms must keep working if the server is ever reworded.
  assert.equal(coord.isLostLeaseError('not a lease holder'), true)
  assert.equal(coord.isLostLeaseError('no active lease'), true)
  // A genuine failure must NOT be swallowed as a lost lease.
  assert.equal(coord.isLostLeaseError('heartbeat failed (500) (Internal Server Error)'), false)
  assert.equal(coord.isLostLeaseError('NetworkError'), false)

  // Stall detection lives on the server (KANBAN_PROGRESS_STALL_MS /
  // KANBAN_STAGE_STALL_MS); needsHeartbeat continues renewing regardless of
  // last_progress_at and relies on the reaper clearing ownership so the next
  // heartbeat gets `not_claimed`.
  const now = Date.now()
  const cfg = { leaseMs: 60000, renewAtFraction: 0.5 }
  const staleProgressTask = heldTask({
    status: 'IN_REVIEW',
    claim_expires_at: new Date(now + 20000).toISOString(),
    last_progress_at: new Date(now - 2 * 3600 * 1000).toISOString(),
  })
  assert.equal(coord.needsHeartbeat(staleProgressTask, 'agentA', now, cfg), true)
})

test('observedLeaseWindowMs calibrates to the real server TTL', () => {
  const now = Date.now()
  // A 60s server TTL: a freshly renewed lease shows ~60s remaining.
  const fresh = heldTask({ claim_expires_at: new Date(now + 60000).toISOString() })
  const estimate = coord.observedLeaseWindowMs([fresh], 'agentA', now)
  assert.equal(estimate, 60000)

  // With the real window known, a lease at 50s remaining is NOT yet due; under
  // the old hard-coded 300000 assumption it was (50000 <= 0.5 * 300000), which
  // heartbeated every held task on every 5s tick.
  assert.equal(coord.needsHeartbeat(fresh, 'agentA', now + 10000, { leaseMs: estimate }), false)
  assert.equal(coord.needsHeartbeat(fresh, 'agentA', now + 10000, {}), true)

  // Past the halfway point of the true window it IS due.
  assert.equal(coord.needsHeartbeat(fresh, 'agentA', now + 35000, { leaseMs: estimate }), true)
})

test('observedLeaseWindowMs keeps the high-water mark and ignores other agents', () => {
  const now = Date.now()
  const mine = heldTask({ claim_expires_at: new Date(now + 60000).toISOString() })
  const theirs = heldTask({
    id: 'other', assigned_agent: 'agentB',
    claim_expires_at: new Date(now + 999000).toISOString(),
    })
  const estimate = coord.observedLeaseWindowMs([mine, theirs], 'agentA', now)
  assert.equal(estimate, 60000, 'another agent lease must not skew the estimate')

  // A lease decaying toward expiry must not drag the estimate down with it.
  const decayed = coord.observedLeaseWindowMs([mine], 'agentA', now + 55000, estimate)
  assert.equal(decayed, estimate, 'the window estimate is a high-water mark')

  // Nothing held -> keep whatever we already learned.
  assert.equal(coord.observedLeaseWindowMs([], 'agentA', now, estimate), estimate)
  assert.equal(coord.observedLeaseWindowMs([], 'agentA', now, undefined), undefined)
})

test('heartbeatTargets carries each task OWN project, not the viewed one', () => {
  // Task ids are unique only within a project, so a heartbeat without a scope
  // resolves against `default` and 404s. Deriving the scope from the UI filter
  // meant an unscoped board (the default view) sent no project at all, so every
  // lease outside `default` silently lapsed and was reclaimed by the reaper.
  const now = Date.now()
  const nearExpiry = new Date(now + 10000).toISOString()
  const tasks = [
    heldTask({ id: 'a-1', project: 'atlas', claim_expires_at: nearExpiry }),
    heldTask({ id: 'o-1', project: 'orion', claim_expires_at: nearExpiry }),
    heldTask({ id: 'x-1', project: 'atlas', assigned_agent: 'someone-else', claim_expires_at: nearExpiry }),
  ]
  const targets = pm_sort(coord.heartbeatTargets(tasks, 'agentA', now, { leaseMs: 60000 }))
  assert.deepEqual(targets, [
    { id: 'a-1', project: 'atlas' },
    { id: 'o-1', project: 'orion' },
  ], 'one target per held task, each scoped to the project that task lives in')

  assert.ok(
    targets.every((t) => typeof t.project === 'string' && t.project.length > 0),
    'a target must never be emitted without a project',
  )
})

test('heartbeatTargets emits nothing when no lease is due', () => {
  const now = Date.now()
  const fresh = heldTask({ id: 'a-1', project: 'atlas', claim_expires_at: new Date(now + 60000).toISOString() })
  assert.deepEqual(coord.heartbeatTargets([fresh], 'agentA', now, { leaseMs: 60000 }), [])
})

function pm_sort(rows) {
  return [...rows].sort((a, b) => a.id.localeCompare(b.id))
}

test('contract: LOST_LEASE_PATTERN classifies every 409 reason/error emitted by server renewLease and heartbeat route', async (t) => {
  const storeSource = readFileSync(join(__dirname, '..', '..', '..', 'server', 'store.js'), 'utf8')
  const tasksRouteSource = readFileSync(join(__dirname, '..', '..', '..', 'server', 'routes', 'tasks.js'), 'utf8')

  const renewMatch = storeSource.match(/export async function renewLease\([\s\S]*?\n\}\s*\n/)
  assert.ok(renewMatch, 'server/store.js must define renewLease')
  const renewBody = renewMatch[0]

  const heartbeatMatch = tasksRouteSource.match(/router\.post\('\/:id\/heartbeat'[\s\S]*?\n\}\)\);/)
  assert.ok(heartbeatMatch, 'server/routes/tasks.js must define POST /:id/heartbeat')
  const heartbeatBody = heartbeatMatch[0]

  // Verify the route forwards both `error` and `reason` on 409 responses.
  assert.match(heartbeatBody, /if \(result\.status === 409\)/)
  assert.match(heartbeatBody, /error:\s*result\.error/)
  assert.match(heartbeatBody, /reason:\s*result\.reason/)

  // Collect every 409 `{ error, status: 409, reason }` returned by renewLease.
  const cases = [...renewBody.matchAll(/error:\s*'([^']+)',\s*status:\s*409,\s*reason:\s*'([^']+)'/g)]
    .map((m) => ({ error: m[1], reason: m[2] }))
  assert.deepEqual(
    cases.map((c) => c.reason).sort(),
    ['not_claimed', 'not_lease_holder'],
  )

  const realFetch = globalThis.fetch
  t.after(() => { globalThis.fetch = realFetch })

  const assertHeartbeatClassified = async (status, body, expectedLost) => {
    globalThis.fetch = async () => new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    })
    let thrown = null
    try {
      await api.heartbeatTask('t1', 'agentA', { project: 'p' })
    } catch (err) {
      thrown = err
    }
    assert.ok(thrown instanceof Error, `expected heartbeatTask to throw for status ${status}`)
    assert.equal(coord.isLostLeaseError(thrown.message), expectedLost, `classification for: ${thrown.message}`)
  }

  for (const { error, reason } of cases) {
    await assertHeartbeatClassified(409, { error, reason }, true)
  }

  // Non-409 server responses from renewLease / route must NOT match LOST_LEASE_PATTERN.
  assert.match(renewBody, /status:\s*404/)
  await assertHeartbeatClassified(404, { error: 'Task not found' }, false)
  await assertHeartbeatClassified(400, { error: 'agent_id is required' }, false)
  await assertHeartbeatClassified(500, { error: 'Internal Server Error' }, false)
})
