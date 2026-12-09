import assert from 'node:assert/strict'
import { test } from 'node:test'
import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'

const result = await build({
  entryPoints: [fileURLToPath(new URL('./boardStream.ts', import.meta.url))],
  bundle: true, write: false, format: 'esm', platform: 'node', target: 'node20',
})
const { hasCurrentBoardSnapshot } = await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`)

test('a board stream is usable only after priming the current project and credentials', () => {
  const alpha = { project: 'alpha', authEpoch: 1 }
  assert.equal(hasCurrentBoardSnapshot(null, 'alpha', 1), false)
  assert.equal(hasCurrentBoardSnapshot(alpha, 'alpha', 1), true)
  assert.equal(hasCurrentBoardSnapshot(alpha, 'beta', 1), false)
  assert.equal(hasCurrentBoardSnapshot(alpha, 'alpha', 2), false)
  assert.equal(hasCurrentBoardSnapshot({ project: '', authEpoch: 2 }, '', 2), true)
})
