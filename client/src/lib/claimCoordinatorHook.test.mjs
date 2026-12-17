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
  globalThis.__hooks = {
    useState(init) {
      const k = i++
      if (!(k in slots)) slots[k] = { v: init }
      const s = slots[k]
      return [s.v, (u) => { s.v = typeof u === 'function' ? u(s.v) : u }]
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
        slots[k] = { deps, cleanup: fn() }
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
  render(props)
  return { render, unmount: () => slots.forEach((slot) => slot.cleanup?.()) }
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

test('a lost lease releases the held claim so the next tick claims again', async () => {
  let claims = 0
  globalThis.__api = {
    nextClaim: async () => {
      claims += 1
      // Lease nearly over so the coordinator heartbeats it on the next tick.
      return { ...claimedTask(`t${claims}`), claim_lease_ms: 600000, claim_expires_at: new Date(Date.now() + 1000).toISOString() }
    },
    heartbeatTask: async () => { throw new Error('heartbeat failed (409) (not_lease_holder)') },
  }
  const h = mount({ agentId: AGENT, tasks: [], ready: true, intervalMs: 5 })
  await sleep(60)
  h.unmount()
  assert.ok(claims >= 2, `expected a re-claim after the lost lease, got ${claims}`)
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
  let claims = 0
  let heartbeats = 0
  const holding = {
    ...claimedTask('held'),
    claim_lease_ms: 600000,
    claim_expires_at: new Date(Date.now() + 1000).toISOString(),
  }
  globalThis.__api = {
    nextClaim: async () => claimedTask(`t${++claims}`),
    heartbeatTask: async (id) => {
      heartbeats += 1
      return claimedTask(id)
    },
  }
  const props = { agentId: AGENT, tasks: [holding], intervalMs: 5, ready: false }
  const h = mount(props)
  t.after(h.unmount)

  await sleep(25)
  assert.ok(heartbeats > 0)
  h.render({ ...props, ready: true })
  await sleep(25)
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
  let claims = 0
  const beatProjects = []
  let inBeta = false
  let beatsAfterSwitch = 0
  const alphaTask = (ttlMs = 80) => ({
    ...claimedTask('alpha-1'),
    project: 'alpha',
    claim_lease_ms: 200,
    claim_expires_at: new Date(Date.now() + ttlMs).toISOString(),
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
  const h = mount({ agentId: AGENT, tasks: [], projects: ['alpha'], intervalMs: 5, ready: true, streamUp: true })
  t.after(h.unmount)
  await sleep(20)
  // Stream catches up in alpha before user switches to beta.
  h.render({ agentId: AGENT, tasks: [alphaTask(80)], projects: ['alpha'], intervalMs: 5, ready: true, streamUp: true })
  await sleep(15)
  // User switches to beta: alpha-1 leaves `tasks`, beta has an unclaimed READY card.
  inBeta = true
  const betaReady = {
    id: 'beta-1', project: 'beta', title: 'beta-1', status: 'READY', version: 1,
    assigned_agent: null, claim_expires_at: null,
  }
  h.render({ agentId: AGENT, tasks: [betaReady], projects: ['beta'], intervalMs: 5, ready: true, streamUp: true })
  await sleep(60)
  assert.equal(claims, 1, 'must not claim a second card after switching project')
  assert.ok(beatsAfterSwitch >= 1, `expected heartbeats to continue in alpha after switching to beta, got ${beatsAfterSwitch}`)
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

test('a 409 claim_limit backs off exponentially instead of retrying every tick', async (t) => {
  let claims = 0
  globalThis.__api = {
    nextClaim: async () => {
      claims += 1
      throw Object.assign(new Error('next-claim failed (409) (claim_limit)'), { status: 409, reason: 'claim_limit' })
    },
  }
  const props = { agentId: AGENT, tasks: [], ready: true, intervalMs: 5 }
  const h = mount(props)
  t.after(h.unmount)
  await sleep(150) // ~25+ ticks; attempts land on ticks 0, 1, 3, 7, 15, 31
  assert.ok(claims >= 2 && claims <= 6, `expected a handful of backed-off attempts, got ${claims}`)
  assert.match(h.render(props).lastError ?? '', /claim_limit.*retrying auto-claim/i)

  // A credential change resets the backoff: the next tick tries straight away.
  const before = claims
  h.render({ ...props, authEpoch: 1 })
  await sleep(15)
  assert.ok(claims > before, 'a new token retries without waiting out the old backoff')
})

test('a 429 honours Retry-After and a successful claim resets the backoff', async (t) => {
  let claims = 0
  let fail = true
  globalThis.__api = {
    nextClaim: async () => {
      claims += 1
      if (fail) throw Object.assign(new Error('next-claim failed (429) (Too many requests)'), { status: 429, retryAfterMs: 60000 })
      return null
    },
  }
  const props = { agentId: AGENT, tasks: [], ready: true, intervalMs: 5 }
  const h = mount(props)
  t.after(h.unmount)
  await sleep(60)
  assert.equal(claims, 1, 'no retry before the server-requested 60s')
  assert.match(h.render(props).lastError ?? '', /429/)

  // Moving to another project resets the backoff; success then keeps polling
  // every tick (a 204 is not a failure).
  fail = false
  const scoped = { ...props, projects: ['p'] }
  h.render(scoped)
  await sleep(40)
  assert.ok(claims >= 4, `expected per-tick polling after success, got ${claims}`)
  assert.equal(h.render(scoped).lastError, null)
})

test('a heartbeat 401 pauses heartbeats until the board token changes', async (t) => {
  let beats = 0
  let status = 401
  const holding = {
    ...claimedTask('held'),
    claim_lease_ms: 600000,
    claim_expires_at: new Date(Date.now() + 1000).toISOString(),
  }
  globalThis.__api = {
    nextClaim: async () => null,
    heartbeatTask: async (id) => {
      beats += 1
      if (status) throw Object.assign(new Error(`heartbeat failed (${status}) (Unauthorized)`), { status })
      return { ...claimedTask(id), claim_expires_at: new Date(Date.now() + 600000).toISOString() }
    },
  }
  const props = { agentId: AGENT, tasks: [holding], ready: true, intervalMs: 5 }
  const h = mount(props)
  t.after(h.unmount)
  await sleep(40)
  assert.equal(beats, 1, 'one rejected heartbeat, then paused')
  assert.match(h.render(props).lastError ?? '', /heartbeats paused/i)

  status = 0
  const rotated = { ...props, authEpoch: 1 }
  h.render(rotated)
  await sleep(25)
  assert.equal(beats, 2, 'a new token resumes heartbeats')
  assert.equal(h.render(rotated).lastError, null)
})

test('a lost lease is not re-absorbed from a stale stream copy', async (t) => {
  const beats = []
  let claims = 0
  const stale = {
    ...claimedTask('gone'),
    version: 7,
    claim_lease_ms: 600000,
    claim_expires_at: new Date(Date.now() + 1000).toISOString(),
  }
  globalThis.__api = {
    heartbeatTask: async (id) => { beats.push(id); throw new Error('heartbeat failed (409) (not_lease_holder)') },
    nextClaim: async () => { claims += 1; return null },
  }
  const props = { agentId: AGENT, tasks: [stale], ready: true, intervalMs: 5 }
  const h = mount(props)
  t.after(h.unmount)
  await sleep(80)
  assert.deepEqual(beats, ['gone'], 'one failing heartbeat, not one per tick')
  assert.ok(claims >= 1, 'the agent is idle again and goes back to claiming')

  // The stream later shows the card re-claimed by this agent at a newer version.
  const reclaimed = { ...stale, version: 8, claim_expires_at: new Date(Date.now() + 1000).toISOString() }
  globalThis.__api.heartbeatTask = async (id) => {
    beats.push(id)
    return { ...reclaimed, claim_expires_at: new Date(Date.now() + 600000).toISOString() }
  }
  h.render({ ...props, tasks: [reclaimed] })
  await sleep(25)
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
