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
  const cleanups = []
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
    useEffect(fn) {
      const k = i++
      if (!(k in slots)) { slots[k] = true; const c = fn(); if (c) cleanups.push(c) }
    },
  }
  const render = (p) => { i = 0; return useClaimCoordinator(p) }
  render(props)
  return { render, unmount: () => cleanups.forEach((c) => c()) }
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
  const h = mount({ agentId: AGENT, tasks: [], intervalMs: 5 })
  await sleep(80) // many ticks
  h.unmount()
  assert.equal(claims, 1, 'one claim, not one per tick')
})

test('a lost lease releases the pending claim so the next tick claims again', async () => {
  let claims = 0
  globalThis.__api = {
    nextClaim: async () => {
      claims += 1
      // Lease nearly over so the coordinator heartbeats it on the next tick.
      return { ...claimedTask(`t${claims}`), claim_lease_ms: 600000, claim_expires_at: new Date(Date.now() + 1000).toISOString() }
    },
    heartbeatTask: async () => { throw new Error('heartbeat failed (409) (not_lease_holder)') },
  }
  const h = mount({ agentId: AGENT, tasks: [], intervalMs: 5 })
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
  const h = mount({ agentId: AGENT, tasks: [], intervalMs: 5, streamUp: false })
  await sleep(40)
  h.unmount()
  assert.equal(claims, 0)
})

test('switching project keeps heartbeating the held card and does not claim a second one', async () => {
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
  const h = mount({ agentId: AGENT, tasks: [], projects: ['alpha'], intervalMs: 5, streamUp: true })
  await sleep(20)
  // Stream catches up in alpha before user switches to beta.
  h.render({ agentId: AGENT, tasks: [alphaTask(80)], projects: ['alpha'], intervalMs: 5, streamUp: true })
  await sleep(15)
  // User switches to beta: alpha-1 leaves `tasks`, beta has an unclaimed READY card.
  inBeta = true
  const betaReady = {
    id: 'beta-1', project: 'beta', title: 'beta-1', status: 'READY', version: 1,
    assigned_agent: null, claim_expires_at: null,
  }
  h.render({ agentId: AGENT, tasks: [betaReady], projects: ['beta'], intervalMs: 5, streamUp: true })
  await sleep(60)
  h.unmount()
  assert.equal(claims, 1, 'must not claim a second card after switching project')
  assert.ok(beatsAfterSwitch >= 1, `expected heartbeats to continue in alpha after switching to beta, got ${beatsAfterSwitch}`)
  assert.ok(beatProjects.every((b) => b.id === 'alpha-1' && b.project === 'alpha'))
})

test('stream outage with a live lease never claims a second card and stores every heartbeat renewal', async () => {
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
  const h = mount({ agentId: AGENT, tasks: [preExisting], intervalMs: 5, streamUp: true })
  await sleep(25)
  assert.equal(beats, 1, 'renewed once and stored fresh expiry so it does not spam heartbeats')
  // Stream drops while tasks still holds the stale pre-renewal copy whose old expiry lapses.
  h.render({ agentId: AGENT, tasks: [preExisting], intervalMs: 5, streamUp: false })
  await sleep(50)
  // Stream recovers with stale copy still in tasks: stored renewal still keeps lease live.
  h.render({ agentId: AGENT, tasks: [preExisting], intervalMs: 5, streamUp: true })
  await sleep(25)
  h.unmount()
  assert.equal(claims, 0, 'stream outage with a live lease must never claim a second card')
  assert.equal(beats, 1, 'stored renewal prevents repeated heartbeats while stream copy is stale')
})
