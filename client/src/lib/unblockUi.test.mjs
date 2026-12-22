import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(join(SRC, rel), 'utf8')

test('types.ts defines optional circuit-breaker fields on Task', () => {
  const types = read('types.ts')
  assert.match(types, /block_kind\?:/)
  assert.match(types, /'dependency'/)
  assert.match(types, /'needs_input'/)
  assert.match(types, /'capability'/)
  assert.match(types, /'transient'/)
  assert.match(types, /'scheduled'/)
  assert.match(types, /consecutive_reclaims\?:\s*number/)
  assert.match(types, /block_recurrences\?:\s*number/)
  assert.match(types, /block_escalated\?:\s*boolean/)
  assert.match(types, /max_retries\?:\s*number \| null/)
})

test('api.ts exports unblockTask targeting /unblock with If-Match and expected_version', () => {
  const api = read('api.ts')
  const start = api.indexOf('export async function unblockTask(')
  assert.ok(start >= 0, 'api.ts must export unblockTask')
  const fn = api.slice(start, api.indexOf('\n}', start) + 2)
  assert.match(fn, /\/tasks\/\$\{encodeURIComponent\(taskId\)\}\/unblock/)
  assert.match(fn, /method:\s*'POST'/)
  assert.match(fn, /mutationHeaders\(\{\s*project,\s*version:\s*expectedVersion,\s*expected_version:\s*expectedVersion\s*\}\)/)
  assert.match(fn, /expected_version:\s*expectedVersion/)
  assert.match(fn, /handleVersionedResponse<Task>\(res\)/)
})

test('TaskCard.tsx renders block_kind badge on BLOCKED cards without DESIGN.md violations', () => {
  const card = read('components/TaskCard.tsx')
  assert.match(card, /const isBlocked = normalizeStatus\(task\.status\) === 'BLOCKED'/)
  assert.match(card, /data-testid="block-kind-badge"/)
  assert.match(card, /needs input/)
  assert.match(card, /block_escalated === true \|\| \(task\.block_recurrences \?\? 0\) >= 2/)
  assert.doesNotMatch(card, /\bshadow-/)
  assert.doesNotMatch(card, /\brounded-full\b/)
  assert.doesNotMatch(card, /\boutline-none\b|\boutline-hidden\b|\boutline-0\b/)
  assert.doesNotMatch(card, /border-\$\{/)
})

test('TaskSheet.tsx gates Unblock -> Ready on BLOCKED + stored token and calls unblockTask', () => {
  const sheet = read('components/TaskSheet.tsx')
  assert.match(sheet, /const isBlocked = !!task && normalizeStatus\(task\.status\) === 'BLOCKED'/)
  assert.match(sheet, /const hasStoredToken = readStoredToken\(\)\.trim\(\)\.length > 0/)
  assert.match(sheet, /const canUnblock = isBlocked && hasStoredToken/)
  assert.match(sheet, /data-testid="blocked-breaker-section"/)
  assert.match(sheet, /data-testid="sheet-block-kind-badge"/)
  assert.match(sheet, /data-testid="block-escalated-notice"/)
  assert.match(sheet, /data-testid="unblock-button"/)
  assert.match(sheet, /Unblock → Ready/)
  assert.match(sheet, /await unblockTask\(task\.project, task\.id, task\.version\)/)
  assert.match(sheet, /err instanceof ConflictError/)
  assert.match(sheet, /break-words \[overflow-wrap:anywhere\]/)
  assert.doesNotMatch(sheet, /\bshadow-/)
  assert.doesNotMatch(sheet, /\brounded-full\b/)
  assert.doesNotMatch(sheet, /\boutline-none\b|\boutline-hidden\b|\boutline-0\b/)
  assert.doesNotMatch(sheet, /border-\$\{/)
})
