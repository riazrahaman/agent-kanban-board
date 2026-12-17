// COR-03 hook wiring: useClaimCoordinator must record its own claim, so with
// the live stream delivering nothing it claims once, not on every tick. Runs
// the REAL hook source with `react` and `../api` replaced by small fakes (no
// DOM): a minimal hook runner provides useState/useRef/useEffect.
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { test } from 'node:test'

const __dirname = dirname(fileURLToPath(import.meta.url))

const fakes = {
  name: 'fakes',
  setup(b) {
    b.onResolve({ filter: /^react$/ }, () => ({ path: 'react', namespace: 'fake' }))
    b.onResolve({ filter: /^\.\.\/api$/ }, () => ({ path: 'api', namespace: 'fake' }))
    b.onLoad({ filter: /.*/, namespace: 'fake' }, (args) => ({
      loader: 'js',
      contents: args.path === 'react'
        ? `export const useState = (...a) => globalThis.__hooks.useState(...a)
           export const useRef = (...a) => globalThis.__hooks.useRef(...a)
           export const useEffect = (...a) => globalThis.__hooks.useEffect(...a)`
        : `export const nextClaim = (...a) => globalThis.__api.nextClaim(...a)
           export const heartbeatTask = (...a) => globalThis.__api.heartbeatTask(...a)`,
    }))
  },
}

const result = await build({
  entryPoints: [join(__dirname, 'useClaimCoordinator.ts')],
  bundle: true, write: false, format: 'esm', platform: 'node', target: 'node20',
  plugins: [fakes],
})
const tmpDir = await mkdtemp(join(tmpdir(), 'claimCoordinatorHook-test-'))
const tmpFile = join(tmpDir, 'hook.bundle.mjs')
await writeFile(tmpFile, result.outputFiles[0].text)
const { useClaimCoordinator } = await import(pathToFileURL(tmpFile).href)
// The App-side stream helpers, for the cross-cutting header tests at the end.
const streamBuild = await build({
  entryPoints: [join(__dirname, 'boardStream.ts')],
  bundle: true, write: false, format: 'esm', platform: 'node', target: 'node20',
})
const streamFile = join(tmpDir, 'boardStream.bundle.mjs')
await writeFile(streamFile, streamBuild.outputFiles[0].text)
const boardStream = await import(pathToFileURL(streamFile).href)
await rm(tmpDir, { recursive: true, force: true })

/** Minimal single-component hook runner. */
function mount(props) {
  const slots = []
  let effects = []
  let i = 0
  let stateChanges = 0
  globalThis.__hooks = {
    useState(init) {
      const k = i++
      if (!(k in slots)) slots[k] = { v: init }
      const s = slots[k]
      return [s.v, (u) => {
        const next = typeof u === 'function' ? u(s.v) : u
        if (!Object.is(s.v, next)) {
          s.v = next
          stateChanges += 1
        }
      }]
    },
    useRef(init) {
      const k = i++
      if (!(k in slots)) slots[k] = { current: init }
      return slots[k]
    },
    useEffect(fn, deps) {
      const k = i++
      const previous = slots[k]
      if (previous && deps.every((dep, index) => Object.is(dep, previous.deps[index]))) return
      effects.push(() => {
        previous?.cleanup?.()
        slots[k] = { isEffect: true, deps, fn, cleanup: fn() }
      })
    },
  }
  const render = (p) => {
    i = 0
    effects = []
    const result = useClaimCoordinator(p)
    effects.forEach((effect) => effect())
    return result
  }
  const remountEffects = () => {
    for (const slot of slots) {
      if (slot?.isEffect) slot.cleanup?.()
    }
    for (const slot of slots) {
      if (slot?.isEffect) slot.cleanup = slot.fn()
    }
  }
  render(props)
  return {
    render,
    unmount: () => slots.forEach((slot) => slot.cleanup?.()),
    remountEffects,
    stateChanges: () => stateChanges,
  }
}

/** Deterministic clock + timer scheduler so tests never rely on wall-clock sleeps. */
function withFakeClock(t, startMs = 1_700_000_000_000) {
  let now = startMs
  let nextId = 1
  const pending = new Map()
  const real = {
    now: Date.now,
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
  }
  Date.now = () => now
  globalThis.setTimeout = (fn, delay = 0) => {
    const id = nextId++
    pending.set(id, { at: now + Math.max(0, Number(delay) || 0), fn })
    return id
  }
  globalThis.clearTimeout = (id) => {
    pending.delete(id)
  }
  t.after(() => {
    Date.now = real.now
    globalThis.setTimeout = real.setTimeout
    globalThis.clearTimeout = real.clearTimeout
  })
  const flush = async () => {
    for (let i = 0; i < 20; i += 1) await Promise.resolve()
  }
  const advance = async (ms) => {
    now += ms
    await flush()
    for (;;) {
      const due = [...pending.entries()]
        .filter(([, entry]) => entry.at <= now)
        .sort((a, b) => a[1].at - b[1].at || a[0] - b[0])
      if (due.length === 0) break
      const [id, entry] = due[0]
      pending.delete(id)
      entry.fn()
      await flush()
    }
  }
  return { now: () => now, flush, advance, pendingCount: () => pending.size }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const AGENT = 'ui-agent'
function claimedTask(id) {
  return {
    id, project: 'default', title: id, status: 'IN_PROGRESS', version: 2,
    assigned_agent: AGENT, claim_expires_at: new Date(Date.now() + 600000).toISOString(),
  }
}

test('with the stream delivering nothing, the hook claims once and then holds', async () => {
  let claims = 0
  globalThis.__api = {
    nextClaim: async () => claimedTask(`t${(claims += 1)}`),
    heartbeatTask: async (id) => claimedTask(id),
  }
  const h = mount({ agentId: AGENT, tasks: [], ready: true, intervalMs: 5 })
  await sleep(80) // many ticks
  h.unmount()
  assert.equal(claims, 1, 'one claim, not one per tick')
})

test('a lost lease releases the held claim so the next tick claims again', async (t) => {
  const clock = withFakeClock(t)
  let claims = 0
  const beats = []
  globalThis.__api = {
    nextClaim: async () => {
      claims += 1
      // Inside the renew window (200s of a 600s lease) and far beyond one tick,
      // so the lease is still live and due when the next tick heartbeats it. A
      // deadline shorter than the tick (the old +1000) expired first, the
      // heartbeat never ran, and the re-claim assertion passed vacuously.
      return { ...claimedTask(`t${claims}`), claim_lease_ms: 600000, claim_expires_at: new Date(clock.now() + 200000).toISOString() }
    },
    heartbeatTask: async (id) => { beats.push(id); throw new Error('heartbeat failed (409) (not_lease_holder)') },
  }
  const h = mount({ agentId: AGENT, tasks: [], ready: true, intervalMs: 5000 })
  t.after(h.unmount)
  await clock.flush()
  assert.equal(claims, 1)
  assert.deepEqual(beats, [], 'a fresh claim is not heartbeated in the tick that claimed it')

  await clock.advance(5000)
  assert.deepEqual(beats, ['t1'], 'the live lease was really heartbeated and rejected')
  assert.equal(claims, 2, 'lost lease on tick 1 immediately allows one re-claim in the same tick')
})

test('streamUp=false pauses auto-claim', async () => {
  let claims = 0
  globalThis.__api = {
    nextClaim: async () => claimedTask(`t${(claims += 1)}`),
    heartbeatTask: async (id) => claimedTask(id),
  }
  const h = mount({ agentId: AGENT, tasks: [], ready: true, intervalMs: 5, streamUp: false })
  await sleep(40)
  h.unmount()
  assert.equal(claims, 0)
})

test('an empty task list cannot trigger a claim until the snapshot is ready', async (t) => {
  let claims = 0
  globalThis.__api = {
    nextClaim: async () => claimedTask(`t${++claims}`),
  }
  const props = { agentId: AGENT, tasks: [], intervalMs: 5, ready: false }
  const h = mount(props)
  t.after(h.unmount)

  await sleep(25)
  assert.equal(claims, 0)
  h.render({ ...props, ready: true })
  await sleep(25)
  assert.equal(claims, 1)
})

test('a busy first snapshot prevents auto-claim while allowing heartbeats', async (t) => {
  const clock = withFakeClock(t)
  let claims = 0
  let heartbeats = 0
  const holding = {
    ...claimedTask('held'),
    claim_lease_ms: 600000,
    // Live for the whole test, so the snapshot itself stays busy.
    claim_expires_at: new Date(clock.now() + 200000).toISOString(),
  }
  globalThis.__api = {
    nextClaim: async () => claimedTask(`t${++claims}`),
    heartbeatTask: async (id) => {
      heartbeats += 1
      return { ...claimedTask(id), claim_expires_at: new Date(clock.now() + 600000).toISOString() }
    },
  }
  const props = { agentId: AGENT, tasks: [holding], intervalMs: 5000, ready: false }
  const h = mount(props)
  t.after(h.unmount)

  await clock.flush()
  assert.equal(heartbeats, 1)
  h.render({ ...props, ready: true })
  await clock.advance(5000)
  assert.equal(heartbeats, 1)
  assert.equal(claims, 0)
})

test('cleanup aborts a delayed claim and discards its late result', async () => {
  let resolveClaim
  let signal
  globalThis.__api = {
    nextClaim: (_, options) => {
      signal = options.signal
      return new Promise((resolve) => { resolveClaim = resolve })
    },
  }
  const props = { agentId: AGENT, tasks: [], ready: true }
  const h = mount(props)
  const before = h.render(props)

  h.unmount()
  resolveClaim(claimedTask('late'))
  await sleep(0)
  assert.equal(signal?.aborted, true)
  assert.deepEqual(h.render(props), before)
})

test('an identity mismatch pauses claims until the agent is rebound', async (t) => {
  const claims = []
  const bound = 'credential-agent'
  globalThis.__api = {
    nextClaim: async (agentId) => {
      claims.push(agentId)
      return { ...claimedTask('t1'), assigned_agent: bound }
    },
  }
  const props = { agentId: AGENT, tasks: [], intervalMs: 5, ready: true }
  const h = mount(props)
  t.after(h.unmount)

  await sleep(25)
  const paused = h.render(props)
  assert.match(paused.lastError ?? '', /credential-agent/)
  assert.equal(paused.lastClaimedId, null)
  await sleep(25)
  assert.deepEqual(claims, [AGENT], 'the latch holds: one claim, not one per tick')

  h.render({ ...props, agentId: bound })
  await sleep(25)
  assert.deepEqual(claims, [AGENT, bound])
  assert.equal(h.render({ ...props, agentId: bound }).lastClaimedId, 't1')
})

test('a heartbeat failure remains visible after the tick completes', async (t) => {
  const holding = {
    ...claimedTask('held'),
    claim_lease_ms: 600000,
    claim_expires_at: new Date(Date.now() + 1000).toISOString(),
  }
  globalThis.__api = {
    heartbeatTask: async () => { throw new Error('heartbeat failed (503)') },
  }
  const props = { agentId: AGENT, tasks: [holding], ready: true }
  const h = mount(props)
  t.after(h.unmount)

  await sleep(0)
  assert.equal(h.render(props).lastError, 'heartbeat failed (503)')
})

test('permanent claim errors pause retries until claim configuration changes', async (t) => {
  let claims = 0
  globalThis.__api = {
    nextClaim: async (agentId) => {
      const status = [400, 401, 403][claims++]
      if (status) throw Object.assign(new Error(`next-claim failed (${status})`), { status })
      return { ...claimedTask('recovered'), assigned_agent: agentId }
    },
  }
  const props = { agentId: AGENT, tasks: [], intervalMs: 5, ready: true }
  const h = mount(props)
  t.after(h.unmount)

  const scoped = { ...props, projects: ['p'] }
  const authenticated = { ...scoped, authEpoch: 1 }
  const rebound = { ...authenticated, agentId: 'new-agent' }
  for (const [index, config] of [props, scoped, authenticated].entries()) {
    h.render(config)
    await sleep(25)
    assert.equal(claims, index + 1)
    assert.match(h.render(config).lastError ?? '', /auto-claim paused/i)
  }

  h.render(rebound)
  await sleep(25)
  assert.equal(claims, 4)
  assert.equal(h.render(rebound).lastError, null)
})

test('an AbortError is silent and transient claim failures still retry', async (t) => {
  let claims = 0
  globalThis.__api = {
    nextClaim: async () => {
      claims += 1
      if (claims === 1) throw new DOMException('cancelled', 'AbortError')
      if (claims === 2) throw Object.assign(new Error('next-claim failed (429)'), { status: 429 })
      return claimedTask('recovered')
    },
  }
  const props = { agentId: AGENT, tasks: [], ready: true, intervalMs: 50 }
  const h = mount(props)
  t.after(h.unmount)

  await Promise.resolve()
  assert.equal(h.render(props).lastError, null)
  await sleep(120)
  assert.equal(claims, 3)
  assert.equal(h.render(props).lastClaimedId, 'recovered')
})
test('switching project keeps heartbeating the held card and does not claim a second one', async (t) => {
  const clock = withFakeClock(t)
  let claims = 0
  const beatProjects = []
  let inBeta = false
  let beatsAfterSwitch = 0
  const alphaTask = (ttlMs = 80) => ({
    ...claimedTask('alpha-1'),
    project: 'alpha',
    claim_lease_ms: 200,
    claim_expires_at: new Date(clock.now() + ttlMs).toISOString(),
  })
  globalThis.__api = {
    nextClaim: async () => {
      claims += 1
      return alphaTask(80)
    },
    heartbeatTask: async (id, _who, opts) => {
      beatProjects.push({ id, project: opts?.project })
      if (inBeta) beatsAfterSwitch += 1
      return alphaTask(80)
    },
  }
  const h = mount({ agentId: AGENT, tasks: [], projects: ['alpha'], intervalMs: 50, ready: true, streamUp: true })
  t.after(h.unmount)
  await clock.flush()
  // Stream catches up in alpha before user switches to beta.
  h.render({ agentId: AGENT, tasks: [alphaTask(80)], projects: ['alpha'], intervalMs: 50, ready: true, streamUp: true })
  await clock.advance(50)
  // User switches to beta: alpha-1 leaves `tasks`, beta has an unclaimed READY card.
  inBeta = true
  const betaReady = {
    id: 'beta-1', project: 'beta', title: 'beta-1', status: 'READY', version: 1,
    assigned_agent: null, claim_expires_at: null,
  }
  h.render({ agentId: AGENT, tasks: [betaReady], projects: ['beta'], intervalMs: 50, ready: true, streamUp: true })
  await clock.advance(50)
  await clock.advance(50)
  assert.equal(claims, 1, 'must not claim a second card after switching project')
  assert.equal(beatsAfterSwitch, 2, 'each tick after switching to beta heartbeats the held alpha card once')
  assert.ok(beatProjects.every((b) => b.id === 'alpha-1' && b.project === 'alpha'))
})

test('stream outage with a live lease never claims a second card and stores every heartbeat renewal', async (t) => {
  let claims = 0
  let beats = 0
  const preExisting = {
    ...claimedTask('live-1'),
    project: 'alpha',
    claim_lease_ms: 600000,
    claim_expires_at: new Date(Date.now() + 40).toISOString(),
  }
  globalThis.__api = {
    nextClaim: async () => {
      claims += 1
      return claimedTask(`unexpected-${claims}`)
    },
    heartbeatTask: async (id) => {
      beats += 1
      return {
        ...preExisting,
        id,
        claim_expires_at: new Date(Date.now() + 600000).toISOString(),
      }
    },
  }
  // Pre-existing card (not from nextClaim) is near expiry; first heartbeat renews it.
  const h = mount({ agentId: AGENT, tasks: [preExisting], intervalMs: 5, ready: true, streamUp: true })
  t.after(h.unmount)
  await sleep(25)
  assert.equal(beats, 1, 'renewed once and stored fresh expiry so it does not spam heartbeats')
  // Stream drops while tasks still holds the stale pre-renewal copy whose old expiry lapses.
  h.render({ agentId: AGENT, tasks: [preExisting], intervalMs: 5, ready: true, streamUp: false })
  await sleep(50)
  // Stream recovers with stale copy still in tasks: stored renewal still keeps lease live.
  h.render({ agentId: AGENT, tasks: [preExisting], intervalMs: 5, ready: true, streamUp: true })
  await sleep(25)
  assert.equal(claims, 0, 'stream outage with a live lease must never claim a second card')
  assert.equal(beats, 1, 'stored renewal prevents repeated heartbeats while stream copy is stale')
})

test('a project switch during an outage renews the old lease and stays idle after the new snapshot', async (t) => {
  const heartbeats = []
  const claims = []
  const alpha = {
    ...claimedTask('held'),
    project: 'alpha',
    claim_lease_ms: 600000,
    claim_expires_at: new Date(Date.now() + 1000).toISOString(),
  }
  globalThis.__api = {
    nextClaim: async (_, opts) => { claims.push(opts.project); return null },
    heartbeatTask: async (id, _, opts) => {
      heartbeats.push([id, opts.project])
      return { ...alpha, claim_expires_at: new Date(Date.now() + 600000).toISOString() }
    },
  }
  const props = { agentId: AGENT, tasks: [alpha], projects: ['alpha'], intervalMs: 5, ready: true, streamUp: true }
  const h = mount(props)
  t.after(h.unmount)

  const switching = { ...props, tasks: [], projects: ['beta'], ready: false, streamUp: false }
  h.render(switching)
  await sleep(25)
  assert.deepEqual(heartbeats, [['held', 'alpha']])
  assert.deepEqual(claims, [])

  h.render({ ...switching, ready: true, streamUp: true })
  await sleep(25)
  assert.deepEqual(claims, [])
})

test('a mismatch after a held lease is lost retries once per new project scope, then stays paused', async (t) => {
  const claims = []
  const bound = 'bound-agent'
  const nearExpiry = {
    ...claimedTask('held'),
    project: 'alpha',
    claim_lease_ms: 600000,
    claim_expires_at: new Date(Date.now() + 1000).toISOString(),
  }
  globalThis.__api = {
    nextClaim: async (who, opts) => {
      claims.push([who, opts.project])
      if (claims.length === 1) return nearExpiry
      return { ...claimedTask('new'), project: opts.project, assigned_agent: bound }
    },
    heartbeatTask: async () => { throw new Error('heartbeat failed (409) (progress_stalled)') },
  }
  const props = { agentId: AGENT, tasks: [], projects: ['alpha'], intervalMs: 5, ready: true, streamUp: true }
  const h = mount(props)
  t.after(h.unmount)

  await sleep(25)
  assert.deepEqual(claims, [[AGENT, 'alpha'], [AGENT, 'alpha']])
  const next = { ...props, projects: ['beta'] }
  h.render({ ...next, ready: false, streamUp: false })
  await sleep(25)
  assert.equal(claims.length, 2, 'no claim before the new scope has a snapshot')
  // A token may be agent-bound in one project and unbound in another, so a new
  // scope gets one attempt; the mismatch then latches again.
  h.render(next)
  await sleep(25)
  assert.deepEqual(claims[2], [AGENT, 'beta'])
  assert.match(h.render(next).lastError ?? '', /bound-agent/)
  await sleep(25)
  assert.equal(claims.length, 3)

  h.render({ ...next, agentId: bound })
  await sleep(25)
  assert.deepEqual(claims[3], [bound, 'beta'])
  assert.equal(claims.length, 4)
})

test('opening a connection after a project switch still requires its snapshot', async (t) => {
  const projects = []
  globalThis.__api = {
    nextClaim: async (_, opts) => {
      projects.push(opts.project)
      return { ...claimedTask('new'), project: opts.project }
    },
  }
  const props = { agentId: AGENT, tasks: [], projects: ['alpha'], intervalMs: 5, ready: false, streamUp: false }
  const h = mount(props)
  t.after(h.unmount)

  const next = { ...props, projects: ['beta'] }
  h.render({ ...next, ready: true })
  await sleep(25)
  h.render({ ...next, streamUp: true })
  await sleep(25)
  assert.deepEqual(projects, [])

  h.render({ ...next, ready: true, streamUp: true })
  await sleep(25)
  assert.deepEqual(projects, ['beta'])
})

test('a successful claim response without an expiry prevents another claim on stale ticks', async (t) => {
  let claims = 0
  globalThis.__api = {
    nextClaim: async () => {
      claims += 1
      return { ...claimedTask('held'), claim_expires_at: null }
    },
  }
  const props = { agentId: AGENT, tasks: [], ready: true, intervalMs: 5 }
  const h = mount(props)
  t.after(h.unmount)

  await sleep(25)
  assert.equal(h.render(props).lastClaimedId, 'held')
  assert.equal(claims, 1)
})

test('a successful heartbeat without an expiry keeps a lease absent from the snapshot', async (t) => {
  let claims = 0
  let beats = 0
  const holding = {
    ...claimedTask('held'),
    claim_lease_ms: 600000,
    claim_expires_at: new Date(Date.now() + 1000).toISOString(),
  }
  globalThis.__api = {
    heartbeatTask: async () => {
      beats += 1
      return { ...holding, claim_expires_at: undefined }
    },
    nextClaim: async () => { claims += 1; return null },
  }
  const props = { agentId: AGENT, tasks: [holding], ready: true, intervalMs: 5 }
  const h = mount(props)
  t.after(h.unmount)
  h.render({ ...props, tasks: [] })

  await sleep(25)
  assert.equal(beats, 1)
  assert.equal(claims, 0)
})

test('rebinding while next-claim is in flight discards its result', async (t) => {
  let resolveClaim
  globalThis.__api = {
    nextClaim: () => new Promise((resolve) => { resolveClaim = resolve }),
  }
  const props = { agentId: AGENT, tasks: [], ready: true }
  const h = mount(props)
  t.after(h.unmount)

  const rebound = { ...props, agentId: 'other-agent', ready: false }
  h.render(rebound)
  resolveClaim(claimedTask('old-agent-card'))
  await sleep(0)
  assert.equal(h.render(rebound).lastClaimedId, null)
})

test('rebinding clears the old claim, pause, and observed lease window', async (t) => {
  const oldCard = claimedTask('old-agent-card')
  let claims = 0
  let beats = 0
  globalThis.__api = {
    nextClaim: async () => {
      if (++claims === 1) return oldCard
      throw Object.assign(new Error('next-claim failed (403)'), { status: 403 })
    },
    heartbeatTask: async () => { beats += 1; return oldCard },
  }
  const props = { agentId: AGENT, tasks: [], ready: true, intervalMs: 5 }
  const h = mount(props)
  t.after(h.unmount)

  await sleep(25)
  const released = { ...oldCard, assigned_agent: null, version: oldCard.version + 1 }
  const oldProps = { ...props, tasks: [released] }
  h.render(oldProps)
  await sleep(25)
  assert.equal(h.render(oldProps).lastClaimedId, oldCard.id)
  assert.match(h.render(oldProps).lastError ?? '', /auto-claim paused/i)

  const otherCard = {
    ...claimedTask('new-agent-card'),
    assigned_agent: 'other-agent',
    claim_expires_at: new Date(Date.now() + 30000).toISOString(),
  }
  const rebound = { ...props, agentId: 'other-agent', tasks: [otherCard] }
  h.render(rebound)
  await sleep(25)
  assert.equal(h.render(rebound).lastClaimedId, null)
  assert.equal(h.render(rebound).lastError, null)
  assert.equal(beats, 0, 'the old agent’s longer TTL cannot make this lease immediately due')
})

test('a DONE card the agent still owns is never heartbeated and does not block claiming', async (t) => {
  // Restores the spirit of the removed client stall test: a card the agent
  // owns but is no longer working on must not be kept alive by the browser.
  let claims = 0
  const beats = []
  const done = {
    ...claimedTask('finished'),
    status: 'DONE',
    claim_lease_ms: 600000,
    claim_expires_at: new Date(Date.now() + 1000).toISOString(),
  }
  globalThis.__api = {
    nextClaim: async () => { claims += 1; return claimedTask('fresh') },
    heartbeatTask: async (id) => { beats.push(id); return done },
  }
  const props = { agentId: AGENT, tasks: [done], ready: true, intervalMs: 5 }
  const h = mount(props)
  t.after(h.unmount)
  await sleep(40)
  assert.deepEqual(beats, [], 'a DONE card is not heartbeated')
  assert.equal(claims, 1, 'a DONE card does not block claiming')
  assert.equal(h.render(props).lastClaimedId, 'fresh')
})

test('a READY card the agent owns is ignored until it re-enters an active stage', async (t) => {
  let claims = 0
  const beats = []
  const owned = {
    ...claimedTask('returned'),
    status: 'READY',
    version: 4,
    claim_lease_ms: 600000,
    claim_expires_at: new Date(Date.now() + 1000).toISOString(),
  }
  globalThis.__api = {
    nextClaim: async () => { claims += 1; return null },
    heartbeatTask: async (id) => {
      beats.push(id)
      return { ...owned, status: 'IN_PROGRESS', version: 5, claim_expires_at: new Date(Date.now() + 600000).toISOString() }
    },
  }
  const props = { agentId: AGENT, tasks: [owned], ready: true, intervalMs: 5 }
  const h = mount(props)
  t.after(h.unmount)
  await sleep(25)
  assert.deepEqual(beats, [])
  assert.ok(claims >= 1, 'a READY card does not block claiming')

  const working = { ...owned, status: 'IN_PROGRESS', version: 5 }
  const claimsBefore = claims
  h.render({ ...props, tasks: [working] })
  await sleep(25)
  assert.ok(beats.length >= 1, 'heartbeats resume once the card is active again')
  assert.equal(claims, claimsBefore, 'an active held card blocks claiming again')
})

test('a trailing-dash id claims as its header form and is not paused as a mismatch', async (t) => {
  const claims = []
  globalThis.__api = {
    // The server takes identity from X-Agent-Id, i.e. the header-safe form.
    nextClaim: async (who) => { claims.push(who); return { ...claimedTask('t1'), assigned_agent: 'ui-agent' } },
    heartbeatTask: async (id) => claimedTask(id),
  }
  const props = { agentId: 'ui-agent-', tasks: [], ready: true, intervalMs: 5 }
  const h = mount(props)
  t.after(h.unmount)
  await sleep(40)
  assert.deepEqual(claims, ['ui-agent'], 'one claim, under the id the server sees')
  const r = h.render(props)
  assert.equal(r.lastError, null)
  assert.equal(r.lastClaimedId, 't1')
})

test('a non-ASCII id claims as its header form and is not paused as a mismatch', async (t) => {
  const claims = []
  globalThis.__api = {
    nextClaim: async (who) => { claims.push(who); return { ...claimedTask('t1'), assigned_agent: '7' } },
    heartbeatTask: async (id) => ({ ...claimedTask(id), assigned_agent: '7' }),
  }
  const props = { agentId: 'агент-7', tasks: [], ready: true, intervalMs: 5 }
  const h = mount(props)
  t.after(h.unmount)
  await sleep(40)
  assert.deepEqual(claims, ['7'])
  assert.equal(h.render(props).lastError, null)
})

test('an id with nothing printable never coordinates', async (t) => {
  let calls = 0
  globalThis.__api = {
    nextClaim: async () => { calls += 1; return null },
    heartbeatTask: async () => { calls += 1 },
  }
  const h = mount({ agentId: 'агент', tasks: [], ready: true, intervalMs: 5 })
  t.after(h.unmount)
  await sleep(25)
  assert.equal(calls, 0, 'never claims as the shared "agent" stand-in')
})

test('a remount with a stored unclean id recognises its own card and does not leak another', async () => {
  const claims = []
  const card = { ...claimedTask('mine'), assigned_agent: 'ui-agent' }
  globalThis.__api = {
    nextClaim: async (who) => { claims.push(who); return card },
    heartbeatTask: async () => card,
  }
  const first = mount({ agentId: 'ui-agent-', tasks: [], ready: true, intervalMs: 5 })
  await sleep(25)
  first.unmount()
  assert.equal(claims.length, 1)
  // Reload: fresh hook state, the stream now shows the card owned by 'ui-agent'.
  const props = { agentId: 'ui-agent-', tasks: [card], ready: true, intervalMs: 5 }
  const second = mount(props)
  await sleep(25)
  second.unmount()
  assert.equal(claims.length, 1, 'the remounted hook holds its card instead of claiming another')
  assert.equal(second.render(props).lastError, null)
})

test('an identity mismatch pause clears when the board token changes', async (t) => {
  const claims = []
  let owner = 'credential-agent'
  globalThis.__api = {
    nextClaim: async (who) => { claims.push(who); return { ...claimedTask(`t${claims.length}`), assigned_agent: owner } },
    heartbeatTask: async (id) => claimedTask(id),
  }
  const props = { agentId: AGENT, tasks: [], ready: true, intervalMs: 5, authEpoch: 0 }
  const h = mount(props)
  t.after(h.unmount)
  await sleep(25)
  assert.equal(claims.length, 1)
  assert.match(h.render(props).lastError ?? '', /credential-agent/)

  // Still mismatched under the new token: exactly one more attempt, then latched.
  const rotated = { ...props, authEpoch: 1 }
  h.render(rotated)
  await sleep(25)
  assert.equal(claims.length, 2)
  await sleep(25)
  assert.equal(claims.length, 2)

  // A token whose identity matches resumes normal claiming.
  owner = AGENT
  const fixed = { ...props, authEpoch: 2 }
  h.render(fixed)
  await sleep(25)
  assert.equal(claims.length, 3)
  assert.equal(h.render(fixed).lastError, null)
  assert.equal(h.render(fixed).lastClaimedId, 't3')
})

/** Runs `count` scheduled ticks on the fake clock, recording which tick each call lands on. */
async function runTicks(clock, intervalMs, count, onTick) {
  for (let k = 1; k <= count; k += 1) {
    onTick(k)
    await clock.advance(intervalMs)
  }
}

test('a 409 claim_limit backs off exponentially (tick-counted, capped ~60s)', async (t) => {
  const clock = withFakeClock(t)
  let tick = 0
  const attempts = []
  globalThis.__api = {
    nextClaim: async () => {
      attempts.push(tick)
      throw Object.assign(new Error('next-claim failed (409) (claim_limit)'), { status: 409, reason: 'claim_limit' })
    },
  }
  const props = { agentId: AGENT, tasks: [], ready: true, intervalMs: 5000 }
  const h = mount(props)
  t.after(h.unmount)
  await clock.flush()
  await runTicks(clock, 5000, 40, (k) => { tick = k })
  // Next tick, then 2, 4, 8 intervals, then the 60s cap (12 ticks of 5s).
  assert.deepEqual(attempts, [0, 1, 3, 7, 15, 27, 39])
  assert.match(h.render(props).lastError ?? '', /claim_limit.*retrying auto-claim in ~60s/i)

  // A credential change resets the backoff: the very next tick tries again.
  h.render({ ...props, authEpoch: 1 })
  await runTicks(clock, 5000, 1, (k) => { tick = 40 + k })
  assert.deepEqual(attempts.slice(-1), [41])
})

test('a 429 honours Retry-After and a successful answer resets the backoff', async (t) => {
  const clock = withFakeClock(t)
  let tick = 0
  let fail = true
  const attempts = []
  globalThis.__api = {
    nextClaim: async () => {
      attempts.push(tick)
      if (fail) {
        fail = false
        throw Object.assign(new Error('next-claim failed (429) (Too many requests)'), { status: 429, retryAfterMs: 60000 })
      }
      return null
    },
  }
  const props = { agentId: AGENT, tasks: [], ready: true, intervalMs: 5000 }
  const h = mount(props)
  t.after(h.unmount)
  await clock.flush()
  assert.match(h.render(props).lastError ?? '', /429.*~60s/)
  await runTicks(clock, 5000, 14, (k) => { tick = k })
  // Nothing before the server's 60s; then a 204 resets to per-tick polling.
  assert.deepEqual(attempts, [0, 12, 13, 14])
  assert.equal(h.render(props).lastError, null)
})

test('a heartbeat 401 pauses heartbeats until the board token changes', async (t) => {
  const clock = withFakeClock(t)
  let beats = 0
  let status = 401
  const holding = {
    ...claimedTask('held'),
    claim_lease_ms: 600000,
    // Inside the renew window, so it is due on every tick while held.
    claim_expires_at: new Date(clock.now() + 200000).toISOString(),
  }
  globalThis.__api = {
    nextClaim: async () => null,
    heartbeatTask: async (id) => {
      beats += 1
      if (status) throw Object.assign(new Error(`heartbeat failed (${status}) (Unauthorized)`), { status })
      return { ...holding, id, claim_expires_at: new Date(clock.now() + 200000).toISOString() }
    },
  }
  const props = { agentId: AGENT, tasks: [holding], ready: true, intervalMs: 5000 }
  const h = mount(props)
  t.after(h.unmount)
  await clock.flush()
  await runTicks(clock, 5000, 3, () => {})
  assert.equal(beats, 1, 'one rejected heartbeat, then paused')
  assert.match(h.render(props).lastError ?? '', /heartbeats paused/i)

  status = 0
  const rotated = { ...props, authEpoch: 1 }
  h.render(rotated)
  await runTicks(clock, 5000, 2, () => {})
  assert.equal(beats, 3, 'a new token resumes heartbeats on every due tick')
  assert.equal(h.render(rotated).lastError, null)
})

test('a lost lease is not re-absorbed from a stale stream copy', async (t) => {
  const clock = withFakeClock(t)
  const beats = []
  let claims = 0
  const stale = {
    ...claimedTask('gone'),
    version: 7,
    claim_lease_ms: 600000,
    // Live-looking and due: without the tombstone it is heartbeated every tick.
    claim_expires_at: new Date(clock.now() + 200000).toISOString(),
  }
  globalThis.__api = {
    heartbeatTask: async (id) => { beats.push(id); throw new Error('heartbeat failed (409) (not_lease_holder)') },
    nextClaim: async () => { claims += 1; return null },
  }
  const props = { agentId: AGENT, tasks: [stale], ready: true, intervalMs: 5000 }
  const h = mount(props)
  t.after(h.unmount)
  await clock.flush()
  await runTicks(clock, 5000, 5, () => {})
  assert.deepEqual(beats, ['gone'], 'one failing heartbeat, not one per tick')
  assert.equal(claims, 6, 'the agent is idle again and polls for work every tick')

  // The stream later shows the card re-claimed by this agent at a newer version.
  const reclaimed = { ...stale, version: 8 }
  globalThis.__api.heartbeatTask = async (id) => {
    beats.push(id)
    return { ...reclaimed, claim_expires_at: new Date(clock.now() + 600000).toISOString() }
  }
  h.render({ ...props, tasks: [reclaimed] })
  await runTicks(clock, 5000, 1, () => {})
  assert.equal(beats.length, 2, 'a newer version is held and heartbeated again')
})

test('rebinding aborts the old binding’s in-flight claim and publishes nothing from it', async (t) => {
  let resolveClaim
  const signals = []
  globalThis.__api = {
    nextClaim: (_, options) => {
      signals.push(options.signal)
      return new Promise((resolve) => { resolveClaim = resolve })
    },
  }
  const props = { agentId: AGENT, tasks: [], ready: true, intervalMs: 5 }
  const h = mount(props)
  t.after(h.unmount)
  await sleep(0)
  assert.equal(signals.length, 1)
  assert.equal(signals[0].aborted, false)

  const rebound = { ...props, agentId: 'other-agent', ready: false }
  h.render(rebound)
  assert.equal(signals[0].aborted, true, 'the rebind aborts the old binding’s request')
  resolveClaim(claimedTask('old-agent-card'))
  await sleep(15)
  const after = h.render(rebound)
  assert.equal(after.lastClaimedId, null)
  assert.equal(after.lastError, null)
})

test('rebinding aborts an in-flight heartbeat and does not publish its count', async (t) => {
  let resolveBeat
  let signal
  const holding = {
    ...claimedTask('held'),
    claim_lease_ms: 600000,
    claim_expires_at: new Date(Date.now() + 1000).toISOString(),
  }
  globalThis.__api = {
    heartbeatTask: (_, __, options) => {
      signal ??= options.signal
      return new Promise((resolve) => { resolveBeat ??= resolve })
    },
    nextClaim: async () => null,
  }
  const props = { agentId: AGENT, tasks: [holding], ready: true, intervalMs: 5 }
  const h = mount(props)
  t.after(h.unmount)
  await sleep(0)
  assert.equal(signal?.aborted, false)

  const rebound = { ...props, agentId: 'other-agent' }
  h.render(rebound)
  assert.equal(signal.aborted, true)
  resolveBeat({ ...holding, claim_expires_at: new Date(Date.now() + 600000).toISOString() })
  await sleep(15)
  assert.equal(h.render(rebound).lastHeartbeatCount, 0)
})

test('changing the interval aborts the old loop but the new loop gets a live signal', async (t) => {
  const signals = []
  globalThis.__api = {
    nextClaim: (_, options) => { signals.push(options.signal); return new Promise(() => {}) },
  }
  const props = { agentId: AGENT, tasks: [], ready: true, intervalMs: 5 }
  const h = mount(props)
  t.after(h.unmount)
  await sleep(0)
  h.render({ ...props, intervalMs: 6 })
  await sleep(0)
  assert.equal(signals.length, 2)
  assert.equal(signals[0].aborted, true)
  assert.equal(signals[1].aborted, false)
})

test('StrictMode double-mount aborts the first pass, discards its late result, and keeps one polling loop', async (t) => {
  const clock = withFakeClock(t)
  const pendingClaims = []
  globalThis.__api = {
    nextClaim: (_who, opts) => new Promise((resolve) => {
      pendingClaims.push({ signal: opts.signal, resolve })
    }),
  }
  const props = { agentId: AGENT, tasks: [], ready: true, intervalMs: 5000 }
  const h = mount(props)
  t.after(h.unmount)

  assert.equal(pendingClaims.length, 1)
  assert.equal(pendingClaims[0].signal.aborted, false)

  // Simulate React StrictMode mount -> cleanup -> mount preserving state/refs.
  h.remountEffects()
  assert.equal(pendingClaims[0].signal.aborted, true, 'cleanup aborts the first mount request')
  assert.equal(pendingClaims.length, 2, 'remount immediately starts the second mount request')
  assert.equal(pendingClaims[1].signal.aborted, false)

  // Even if the aborted first request resolves with a task, it must be ignored.
  pendingClaims[0].resolve(claimedTask('stale-first-mount'))
  await clock.flush()
  assert.equal(h.render(props).lastClaimedId, null)

  // The live second mount resolves cleanly and schedules exactly one timer.
  pendingClaims[1].resolve({
    ...claimedTask('live-second-mount'),
    claim_lease_ms: 600000,
    claim_expires_at: new Date(clock.now() + 600000).toISOString(),
  })
  await clock.flush()
  assert.equal(h.render(props).lastClaimedId, 'live-second-mount')
  assert.equal(clock.pendingCount(), 1, 'only one polling timer may remain scheduled')

  // Next scheduled tick holds the second-mount claim without issuing another claim.
  await clock.advance(5000)
  assert.equal(pendingClaims.length, 2)
  assert.equal(clock.pendingCount(), 1)
})

test('no-op polling ticks keep the previous result object reference', async (t) => {
  const clock = withFakeClock(t)
  let claims = 0
  globalThis.__api = {
    nextClaim: async () => {
      claims += 1
      return null
    },
  }
  const props = { agentId: AGENT, tasks: [], ready: true, intervalMs: 5000 }
  const h = mount(props)
  t.after(h.unmount)

  await clock.flush()
  const initialResult = h.render(props)
  const changesAfterMount = h.stateChanges()
  assert.equal(claims, 1)

  await clock.advance(5000)
  await clock.advance(5000)
  await clock.advance(5000)
  assert.equal(claims, 4)
  assert.strictEqual(h.render(props), initialResult, 'idle ticks must not allocate a new result object')
  assert.equal(h.stateChanges(), changesAfterMount)
})

// --- cross-cutting: core fixes x polish wiring ----------------------------

test('cross: a 429 backoff and a stream drop both show in the header, then clear together', async (t) => {
  const clock = withFakeClock(t)
  // App state driven through the real stream handlers.
  const app = { tasks: [], loading: true, snapshot: null, streamError: null }
  const handlers = boardStream.createBoardStreamHandlers({
    project: 'alpha',
    authEpoch: 0,
    isCancelled: () => false,
    setTasks: (v) => { app.tasks = v },
    setLoading: (v) => { app.loading = v },
    setStreamSnapshot: (v) => { app.snapshot = v },
    setStreamError: (v) => { app.streamError = v },
  })
  const props = () => ({
    agentId: AGENT,
    tasks: app.tasks,
    projects: ['alpha'],
    intervalMs: 5000,
    ...boardStream.coordinatorStreamFlags(app.loading, app.snapshot, 'alpha', 0),
  })
  const header = () => boardStream.formatClaimHeaderSummary(h.render(props()), app.streamError)

  let fail = true
  let claims = 0
  globalThis.__api = {
    nextClaim: async (_, opts) => {
      claims += 1
      if (fail) throw Object.assign(new Error('next-claim failed (429) (Too many requests)'), { status: 429, retryAfterMs: 15000 })
      return { ...claimedTask('won'), project: opts.project }
    },
  }
  handlers.onTasks([])
  const h = mount(props())
  t.after(h.unmount)
  await clock.flush()
  assert.equal(claims, 1)
  assert.match(header(), /^next-claim failed \(429\).*~15s\.$/)

  // The stream drops mid-backoff: the header carries both reasons, not a bare dash.
  handlers.onConnectionChange(false)
  handlers.onError('stream_disconnected')
  h.render(props())
  assert.match(header(), /^stream reconnecting · next-claim failed \(429\)/)

  // The backoff runs out while the stream is still down: streamUp=false holds the claim.
  fail = false
  await clock.advance(5000)
  await clock.advance(5000)
  await clock.advance(5000)
  assert.equal(claims, 1, 'no claim while the stream is down, even with the backoff over')

  // The stream reconnects with a fresh snapshot: error cleared, claim goes through.
  handlers.onTasks([])
  h.render(props())
  await clock.advance(5000)
  assert.equal(claims, 2)
  assert.equal(header(), 'won')
})

test('cross: a rebind after a lost lease aborts the old claim, and the new agent ignores the tombstoned card', async (t) => {
  const clock = withFakeClock(t)
  const beats = []
  const claimSignals = []
  let resolveOldClaim
  const stale = {
    ...claimedTask('gone'),
    version: 3,
    claim_lease_ms: 600000,
    claim_expires_at: new Date(clock.now() + 200000).toISOString(),
  }
  globalThis.__api = {
    heartbeatTask: async (id, who) => { beats.push([id, who]); throw new Error('heartbeat failed (409) (not_lease_holder)') },
    nextClaim: (who, opts) => {
      claimSignals.push([who, opts.signal])
      if (who === AGENT) return new Promise((resolve) => { resolveOldClaim = resolve })
      return Promise.resolve({ ...claimedTask('fresh'), assigned_agent: who })
    },
  }
  const props = { agentId: AGENT, tasks: [stale], ready: true, intervalMs: 5000 }
  const h = mount(props)
  t.after(h.unmount)
  await clock.flush()
  // Lost lease -> tombstone -> the same tick asks for new work (still in flight).
  assert.deepEqual(beats, [['gone', AGENT]])
  assert.equal(claimSignals.length, 1)

  const rebound = { ...props, agentId: 'other-agent' }
  h.render(rebound)
  assert.equal(claimSignals[0][1].aborted, true, 'the rebind aborts the old agent’s claim')
  resolveOldClaim({ ...claimedTask('late'), assigned_agent: AGENT })
  await clock.flush()
  assert.equal(h.render(rebound).lastClaimedId, null, 'the late claim is never published')

  await clock.advance(5000)
  assert.deepEqual(beats, [['gone', AGENT]], 'the stale card is not the new agent’s to heartbeat')
  assert.deepEqual(claimSignals.map(([who]) => who), [AGENT, 'other-agent'])
  assert.equal(claimSignals[1][1].aborted, false)
  assert.equal(h.render(rebound).lastClaimedId, 'fresh')
})

test('cross: a held card answered as DONE while the stream is down stops heartbeating at once', async (t) => {
  const clock = withFakeClock(t)
  let beats = 0
  let claims = 0
  const held = {
    ...claimedTask('shipping'),
    version: 4,
    claim_lease_ms: 600000,
    // Just outside the renew window: due from the second tick on.
    claim_expires_at: new Date(clock.now() + 302000).toISOString(),
  }
  // A privileged move to DONE kept owner + lease; the server still renews it.
  const done = { ...held, status: 'DONE', version: 5 }
  globalThis.__api = {
    heartbeatTask: async () => { beats += 1; return { ...done, claim_expires_at: new Date(clock.now() + 302000).toISOString() } },
    nextClaim: async () => { claims += 1; return null },
  }
  const props = { agentId: AGENT, tasks: [held], ready: true, intervalMs: 5000, streamUp: true }
  const h = mount(props)
  t.after(h.unmount)
  await clock.flush()
  assert.equal(beats, 0, 'not yet due on the first tick')
  assert.equal(claims, 0, 'the held card blocks claiming')

  // The stream drops; App keeps its last (stale, IN_PROGRESS) copy in `tasks`.
  // The lease falls due and the heartbeat answers with the card already DONE.
  h.render({ ...props, streamUp: false })
  await clock.advance(5000)
  assert.equal(beats, 1)
  await clock.advance(5000)
  await clock.advance(5000)
  assert.equal(beats, 1, 'the DONE answer released the lease and the stale copy is not re-absorbed')
  assert.equal(claims, 0, 'auto-claim stays paused while the stream is down')

  // The stream returns showing DONE: the agent is idle and claims again.
  h.render({ ...props, tasks: [done], streamUp: true })
  await clock.advance(5000)
  assert.equal(beats, 1)
  assert.equal(claims, 1)
})

test('holding an active card clears the claim backoff and its retry message', async (t) => {
  const clock = withFakeClock(t)
  let claims = 0
  let limited = true
  globalThis.__api = {
    nextClaim: async () => {
      claims += 1
      if (limited) throw Object.assign(new Error('next-claim failed (409) (claim_limit)'), { status: 409, reason: 'claim_limit' })
      return null
    },
    heartbeatTask: async (id) => ({ ...claimedTask(id), claim_expires_at: new Date(clock.now() + 600000).toISOString() }),
  }
  const props = { agentId: AGENT, tasks: [], ready: true, intervalMs: 5000 }
  const h = mount(props)
  t.after(h.unmount)
  await clock.flush()
  await clock.advance(5000) // failure 2 -> skip one tick
  assert.equal(claims, 2)
  assert.match(h.render(props).lastError ?? '', /retrying auto-claim/i)

  // The stream shows the agent working a card (claimed elsewhere, e.g. the CLI).
  const working = { ...claimedTask('busy'), claim_expires_at: new Date(clock.now() + 600000).toISOString() }
  h.render({ ...props, tasks: [working] })
  await clock.advance(5000)
  assert.equal(h.render({ ...props, tasks: [working] }).lastError, null, 'no stale "retrying" while working')

  // Once the card is done the next limit starts again from the first step
  // (retry on the very next tick), not from where the old streak left off.
  const done = { ...working, status: 'DONE', version: working.version + 1 }
  h.render({ ...props, tasks: [done] })
  await clock.advance(5000)
  assert.equal(claims, 3)
  await clock.advance(5000)
  assert.equal(claims, 4, 'failures were reset while holding: first-step backoff retries next tick')
})

// --- second, independent coverage for thinly-covered mutations ------------

test('a heartbeat answered as READY releases the card even while the stream copy is stale (stream up)', async (t) => {
  // c2: renewed-but-no-longer-active must tombstone. Independent of the
  // stream-down DONE test: here the stream is up but has not delivered the
  // move yet, and the agent is free to claim again straight away.
  const clock = withFakeClock(t)
  let beats = 0
  let claims = 0
  const held = {
    ...claimedTask('returned'),
    version: 2,
    claim_lease_ms: 600000,
    claim_expires_at: new Date(clock.now() + 200000).toISOString(),
  }
  globalThis.__api = {
    heartbeatTask: async () => {
      beats += 1
      return { ...held, status: 'READY', version: 3, claim_expires_at: new Date(clock.now() + 200000).toISOString() }
    },
    nextClaim: async () => { claims += 1; return null },
  }
  const props = { agentId: AGENT, tasks: [held], ready: true, intervalMs: 5000, streamUp: true }
  const h = mount(props)
  t.after(h.unmount)
  await clock.flush()
  assert.equal(beats, 1)
  assert.equal(claims, 1, 'released in the same tick, so the agent asks for work')
  await clock.advance(5000)
  await clock.advance(5000)
  assert.equal(beats, 1, 'the stale IN_PROGRESS copy is not heartbeated again')
  assert.equal(claims, 3)
})

test('every heartbeat carries the binding signal, and unmount aborts it', async (t) => {
  // d4: the abort signal must reach heartbeatTask (not only nextClaim).
  const clock = withFakeClock(t)
  const signals = []
  const held = {
    ...claimedTask('held'),
    claim_lease_ms: 600000,
    claim_expires_at: new Date(clock.now() + 200000).toISOString(),
  }
  globalThis.__api = {
    heartbeatTask: (_, __, options) => { signals.push(options?.signal); return new Promise(() => {}) },
    nextClaim: async () => null,
  }
  const h = mount({ agentId: AGENT, tasks: [held], ready: true, intervalMs: 5000 })
  await clock.flush()
  assert.equal(signals.length, 1)
  assert.ok(signals[0] instanceof AbortSignal, 'heartbeatTask receives an AbortSignal')
  assert.equal(signals[0].aborted, false)
  h.unmount()
  assert.equal(signals[0].aborted, true, 'unmount cancels the in-flight heartbeat')
})

test('a heartbeat 403 pause survives a project switch and clears only on a token change', async (t) => {
  // e4: the pause is keyed on authEpoch (not project, not time).
  const clock = withFakeClock(t)
  let beats = 0
  let status = 403
  const held = {
    ...claimedTask('held'),
    project: 'alpha',
    claim_lease_ms: 600000,
    claim_expires_at: new Date(clock.now() + 200000).toISOString(),
  }
  globalThis.__api = {
    heartbeatTask: async (id) => {
      beats += 1
      if (status) throw Object.assign(new Error(`heartbeat failed (${status}) (Forbidden)`), { status })
      return { ...held, id, claim_expires_at: new Date(clock.now() + 200000).toISOString() }
    },
    nextClaim: async () => null,
  }
  const props = { agentId: AGENT, tasks: [held], projects: ['alpha'], ready: true, intervalMs: 5000 }
  const h = mount(props)
  t.after(h.unmount)
  await clock.flush()
  assert.equal(beats, 1)

  status = 0
  const beta = { ...props, tasks: [], projects: ['beta'] }
  h.render(beta)
  await clock.advance(5000)
  await clock.advance(5000)
  assert.equal(beats, 1, 'a project switch does not lift a credential pause')
  assert.match(h.render(beta).lastError ?? '', /heartbeats paused/i)

  h.render({ ...beta, authEpoch: 7 })
  await clock.advance(5000)
  assert.equal(beats, 2, 'the new token resumes heartbeats for the held alpha card')
})
