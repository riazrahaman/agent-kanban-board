// v3.22.0: harness attribution on the client — the card chip, the harness
// filter (same matching rule as the server's GET /api/tasks?harness=), and
// the source contracts that keep it inside the design rules.
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { test } from 'node:test'

const __dirname = dirname(fileURLToPath(import.meta.url))

async function load(entry) {
  const result = await build({
    entryPoints: [join(__dirname, entry)],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    target: 'node20',
  })
  const dir = await mkdtemp(join(tmpdir(), 'harness-test-'))
  const file = join(dir, 'mod.mjs')
  await writeFile(file, result.outputFiles[0].text)
  const mod = await import(pathToFileURL(file).href)
  await rm(dir, { recursive: true, force: true })
  return mod
}

const { harnessChipLabel, harnessChipTitle } = await load('harness.ts')
const { filterTasks, isFilterActive, taskHasHarness, collectHarnesses } = await load('filterTasks.ts')

const base = { project: 'p', title: 't', description: '', status: 'IN_PROGRESS', priority: 'medium', assigned_agent: null, agent_logs: [], metadata: {}, version: 1 }
const TASKS = [
  { ...base, id: 'A', stage_harnesses: { IN_PROGRESS: 'codex' }, last_actor: { agent_id: 'b1', role: 'builder', harness: 'codex' } },
  { ...base, id: 'B', stage_harnesses: { IN_REVIEW: 'claude' }, last_actor: { agent_id: 'r1', role: 'reviewer', harness: null } },
  { ...base, id: 'C', last_actor: { agent_id: 'x', role: null, harness: 'agy' } },
  { ...base, id: 'OLD' },
]

test('chip renders "harness · role" from last_actor', () => {
  assert.equal(harnessChipLabel(TASKS[0]), 'codex · builder')
  assert.equal(harnessChipLabel(TASKS[2]), 'agy', 'no role: harness alone')
  assert.match(harnessChipTitle(TASKS[0]), /b1.*builder.*codex/)
})

test('no chip for cards older than 3.22.0 or a last actor without a harness', () => {
  assert.equal(harnessChipLabel(TASKS[3]), null)
  assert.equal(harnessChipLabel(TASKS[1]), null)
  assert.equal(harnessChipLabel({ last_actor: null }), null)
  assert.equal(harnessChipLabel({ last_actor: { agent_id: 'a', role: 'builder', harness: '  ' } }), null)
})

test('harness filter matches any stage harness or the last actor harness', () => {
  assert.equal(taskHasHarness(TASKS[0], 'CODEX'), true)
  assert.equal(taskHasHarness(TASKS[1], 'claude'), true, 'stage match even when last_actor has none')
  assert.equal(taskHasHarness(TASKS[2], 'agy'), true)
  assert.equal(taskHasHarness(TASKS[3], 'codex'), false)
  const ids = (h) => filterTasks(TASKS, { search: '', priority: 'all', assignee: 'all', severity: [], harness: h }).map((t) => t.id)
  assert.deepEqual(ids('codex'), ['A'])
  assert.deepEqual(ids('claude'), ['B'])
  assert.deepEqual(ids('all'), ['A', 'B', 'C', 'OLD'])
})

test('harness is optional in FilterCriteria and counts toward isFilterActive', () => {
  const plain = { search: '', priority: 'all', assignee: 'all', severity: [] }
  assert.equal(isFilterActive(plain), false)
  assert.equal(filterTasks(TASKS, plain).length, TASKS.length, 'no harness criterion filters nothing')
  assert.equal(isFilterActive({ ...plain, harness: 'all' }), false)
  assert.equal(isFilterActive({ ...plain, harness: 'codex' }), true)
})

test('collectHarnesses lists every named harness, sorted and de-duplicated', () => {
  assert.deepEqual(collectHarnesses(TASKS), ['agy', 'claude', 'codex'])
  assert.deepEqual(collectHarnesses([TASKS[3]]), [], 'an old board yields no harnesses (select stays hidden)')
})

test('source contract: chip and select follow DESIGN.md bans and render conditionally', async () => {
  const card = await readFile(join(__dirname, '..', 'components', 'TaskCard.tsx'), 'utf8')
  const filters = await readFile(join(__dirname, '..', 'components', 'BoardFilters.tsx'), 'utf8')
  const app = await readFile(join(__dirname, '..', 'App.tsx'), 'utf8')
  assert.match(card, /\{harnessChip && \(/, 'chip only when a label exists')
  assert.match(card, /data-testid="harness-chip"/)
  assert.match(filters, /harnesses\.length > 0 && onHarnessChange && \(/, 'select only when the board names a harness')
  assert.match(filters, /aria-label="Filter tasks by harness"/)
  assert.match(filters, /max-\[56\.25rem\]:group-data-\[docked=true\]\/filters:hidden/, 'docked below 900px the select is hidden (header row budget)')
  assert.match(app, /harnesses\.includes\(harnessFilterRaw\) \? harnessFilterRaw : 'all'/, 'a hidden filter never applies')
  for (const src of [card, filters]) {
    const chipBlock = src.slice(src.indexOf('harness'), src.indexOf('harness') + 2000)
    assert.doesNotMatch(chipBlock, /shadow-|rounded-full/)
  }
  const types = await readFile(join(__dirname, '..', 'types.ts'), 'utf8')
  assert.match(types, /stage_harnesses\?: Record<string, string>/)
  assert.match(types, /last_actor\?: LastActor \| null/)
})
