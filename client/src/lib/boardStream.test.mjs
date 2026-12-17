import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'

const result = await build({
  entryPoints: [fileURLToPath(new URL('./boardStream.ts', import.meta.url))],
  bundle: true, write: false, format: 'esm', platform: 'node', target: 'node20',
})
const {
  coordinatorStreamFlags,
  createBoardStreamHandlers,
  formatClaimHeaderSummary,
  formatStreamError,
  hasCurrentBoardSnapshot,
} = await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`)

test('a board stream is usable only after priming the current project and credentials', () => {
  const alpha = { project: 'alpha', authEpoch: 1 }
  assert.equal(hasCurrentBoardSnapshot(null, 'alpha', 1), false)
  assert.equal(hasCurrentBoardSnapshot(alpha, 'alpha', 1), true)
  assert.equal(hasCurrentBoardSnapshot(alpha, 'beta', 1), false)
  assert.equal(hasCurrentBoardSnapshot(alpha, 'alpha', 2), false)
  assert.equal(hasCurrentBoardSnapshot({ project: '', authEpoch: 2 }, '', 2), true)
})

test('board stream handlers drive ready, streamSnapshot, streamUp, and streamError transitions', () => {
  let tasks = []
  let loading = true
  let streamSnapshot = null
  let streamError = null
  let cancelled = false

  const handlers = createBoardStreamHandlers({
    project: 'alpha',
    authEpoch: 2,
    isCancelled: () => cancelled,
    setTasks: (next) => { tasks = next },
    setLoading: (next) => { loading = next },
    setStreamSnapshot: (next) => { streamSnapshot = next },
    setStreamError: (next) => { streamError = next },
  })

  // Before priming arrives, opening the socket does not mark streamUp true or ready true.
  handlers.onConnectionChange(true)
  assert.deepEqual(coordinatorStreamFlags(loading, streamSnapshot, 'alpha', 2), { ready: false, streamUp: false })
  assert.equal(streamSnapshot, null)

  // Priming snapshot marks board ready, streamUp true, and clears any stream error.
  handlers.onTasks([{ id: 't1', project: 'alpha' }])
  assert.equal(tasks.length, 1)
  assert.deepEqual(coordinatorStreamFlags(loading, streamSnapshot, 'alpha', 2), { ready: true, streamUp: true })
  assert.equal(streamError, null)

  // Stream drop clears streamSnapshot (pauses auto-claim) and surfaces a header reason.
  handlers.onConnectionChange(false)
  handlers.onError('stream_disconnected')
  assert.deepEqual(coordinatorStreamFlags(loading, streamSnapshot, 'alpha', 2), { ready: true, streamUp: false })
  assert.equal(streamError, 'stream reconnecting')
  assert.equal(
    formatClaimHeaderSummary({ lastClaimedId: null, lastError: null }, streamError),
    'stream reconnecting',
  )

  // Socket reopening still waits for the fresh priming snapshot before streamUp becomes true.
  handlers.onConnectionChange(true)
  assert.deepEqual(coordinatorStreamFlags(loading, streamSnapshot, 'alpha', 2), { ready: true, streamUp: false })
  assert.equal(streamError, 'stream reconnecting')

  // Fresh priming snapshot restores streamUp and clears the reconnecting reason.
  handlers.onTasks([{ id: 't1', project: 'alpha' }, { id: 't2', project: 'alpha' }])
  assert.deepEqual(coordinatorStreamFlags(loading, streamSnapshot, 'alpha', 2), { ready: true, streamUp: true })
  assert.equal(streamError, null)
  assert.equal(formatClaimHeaderSummary({ lastClaimedId: null, lastError: null }, streamError), '—')

  // Cancelled subscriptions ignore late callbacks.
  cancelled = true
  handlers.onConnectionChange(false)
  handlers.onError('stream_disconnected')
  handlers.onTasks([])
  assert.equal(tasks.length, 2)
  assert.equal(streamError, null)
  assert.deepEqual(coordinatorStreamFlags(loading, streamSnapshot, 'alpha', 2), { ready: true, streamUp: true })
})

test('formatStreamError and formatClaimHeaderSummary handle idle, claimed, and error combinations', () => {
  assert.equal(formatStreamError('stream_disconnected'), 'stream reconnecting')
  assert.equal(formatStreamError('stream_ticket_failed'), 'stream reconnecting')
  assert.equal(formatStreamError(''), 'stream reconnecting')
  assert.equal(formatStreamError('ticket 401'), 'ticket 401')

  assert.equal(formatClaimHeaderSummary({ lastClaimedId: null, lastError: null }, null), '—')
  assert.equal(formatClaimHeaderSummary({ lastClaimedId: 't1', lastError: null }, null), 't1')
  assert.equal(
    formatClaimHeaderSummary({ lastClaimedId: 't1', lastError: 'heartbeat failed (503)' }, null),
    't1 · heartbeat failed (503)',
  )
  assert.equal(
    formatClaimHeaderSummary({ lastClaimedId: 't1', lastError: 'heartbeat failed (503)' }, 'stream reconnecting'),
    't1 · stream reconnecting · heartbeat failed (503)',
  )
})

test('App.tsx wires coordinatorStreamFlags, createBoardStreamHandlers, subscribeToBoard, and claim summary', () => {
  const appSource = readFileSync(fileURLToPath(new URL('../App.tsx', import.meta.url)), 'utf8')
  assert.match(appSource, /coordinatorStreamFlags\(loading,\s*streamSnapshot,\s*project,\s*authEpoch\)/)
  assert.match(appSource, /ready:\s*streamFlags\.ready/)
  assert.match(appSource, /streamUp:\s*streamFlags\.streamUp/)
  assert.match(appSource, /createBoardStreamHandlers\(\{/)
  assert.match(appSource, /subscribeToBoard\(applyDiff,\s*applySettings,\s*\{\s*project:\s*scope,\s*onTasks,\s*onConnectionChange,\s*onError,\s*\}\)/)
  assert.match(appSource, /formatClaimHeaderSummary\(coordinator,\s*streamError\)/)
})
