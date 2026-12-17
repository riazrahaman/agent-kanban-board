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
  globalThis.__api = {
    nextClaim: async () => {
      claims += 1
      // Lease nearly over so the coordinator heartbeats it on the next tick.
      return { ...claimedTask(`t${claims}`), claim_lease_ms: 600000, claim_expires_at: new Date(clock.now() + 1000).toISOString() }
    },
    heartbeatTask: async () => { throw new Error('heartbeat failed (409) (not_lease_holder)') },
  }
  const h = mount({ agentId: AGENT, tasks: [], ready: true, intervalMs: 5000 })
  t.after(h.unmount)
  await clock.flush()
  assert.equal(claims, 1)

  await clock.advance(5000)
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
    claim_expires_at: new Date(clock.now() + 1000).toISOString(),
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
  const paused = h.render({ ...props, projects: ['another-project'], authEpoch: 1 })
  assert.match(paused.lastError ?? '', /credential-agent/)
  assert.equal(paused.lastClaimedId, null)
  await sleep(25)
  assert.deepEqual(claims, [AGENT])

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

test('a mismatch after a held lease is lost stays paused across a project switch and reconnect', async (t) => {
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
  assert.match(h.render(next).lastError ?? '', /bound-agent/)
  await sleep(25)
  assert.equal(claims.length, 2)

  h.render({ ...next, agentId: bound })
  await sleep(25)
  assert.deepEqual(claims[2], [bound, 'beta'])
  assert.equal(claims.length, 3)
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
