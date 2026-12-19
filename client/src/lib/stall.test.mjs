// v3.25.0: stall countdown + reclaim badge on board cards. Pure helpers in
// lib/stall.ts, plus source contracts that keep TaskCard wired to them.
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
  const dir = await mkdtemp(join(tmpdir(), 'stall-test-'))
  const file = join(dir, 'mod.mjs')
  await writeFile(file, result.outputFiles[0].text)
  const mod = await import(pathToFileURL(file).href)
  await rm(dir, { recursive: true, force: true })
  return mod
}

const stall = await load('stall.ts')
const NOW = Date.parse('2026-12-17T12:00:00.000Z')
const MIN = 60_000
const at = (ms) => new Date(NOW + ms).toISOString()

test('formatStallRemaining: minutes, hours, and <1m under a minute', () => {
  assert.equal(stall.formatStallRemaining(12 * MIN + 30_000), '12m')
  assert.equal(stall.formatStallRemaining(59_999), '<1m')
  assert.equal(stall.formatStallRemaining(0), '<1m')
  assert.equal(stall.formatStallRemaining(60 * MIN), '1h')
  assert.equal(stall.formatStallRemaining(95 * MIN), '1h 35m')
  assert.equal(stall.formatStallRemaining(Number.NaN), '<1m')
})

test('stallWindowMs falls back to 30 min when stall_window_ms is absent, null or invalid', () => {
  assert.equal(stall.DEFAULT_STALL_WINDOW_MS, 30 * MIN)
  assert.equal(stall.stallWindowMs({}), 30 * MIN)
  assert.equal(stall.stallWindowMs({ stall_window_ms: null }), 30 * MIN)
  assert.equal(stall.stallWindowMs({ stall_window_ms: 0 }), 30 * MIN)
  assert.equal(stall.stallWindowMs({ stall_window_ms: -5 }), 30 * MIN)
  assert.equal(stall.stallWindowMs({ stall_window_ms: 10 * MIN }), 10 * MIN)
})

test('stallTone: warn in the last 20% of the window, stalled at or past the deadline', () => {
  const w = 30 * MIN
  assert.equal(stall.stallTone(7 * MIN, w), 'ok')
  assert.equal(stall.stallTone(6 * MIN, w), 'warn') // exactly 20%
  assert.equal(stall.stallTone(1, w), 'warn')
  assert.equal(stall.stallTone(0, w), 'stalled')
  assert.equal(stall.stallTone(-MIN, w), 'stalled')
})

test('stallCountdown: "stalls in 12m" on IN_PROGRESS and PLANNING', () => {
  for (const status of ['IN_PROGRESS', 'PLANNING', 'BUILDING']) {
    const c = stall.stallCountdown({ status, stall_deadline_at: at(12 * MIN) }, NOW)
    assert.equal(c.label, 'stalls in 12m', status)
    assert.equal(c.tone, 'ok')
    assert.match(c.title, /heartbeats do not count/)
  }
})

test('stallCountdown: warn threshold follows stall_window_ms, else 30 min', () => {
  // 30 min default: warn at <= 6 min left. A 60 min window: warn at <= 12 min.
  assert.equal(stall.stallCountdown({ status: 'IN_PROGRESS', stall_deadline_at: at(5 * MIN) }, NOW).tone, 'warn')
  assert.equal(stall.stallCountdown({ status: 'IN_PROGRESS', stall_deadline_at: at(8 * MIN) }, NOW).tone, 'ok')
  assert.equal(
    stall.stallCountdown({ status: 'IN_PROGRESS', stall_deadline_at: at(8 * MIN), stall_window_ms: 60 * MIN }, NOW).tone,
    'warn',
  )
})

test('stallCountdown: "stalled" past the deadline', () => {
  const c = stall.stallCountdown({ status: 'PLANNING', stall_deadline_at: at(-3 * MIN) }, NOW)
  assert.equal(c.tone, 'stalled')
  assert.equal(c.label, 'stalled')
  assert.ok(c.remainingMs < 0)
})

test('stallCountdown: null for older servers, null deadlines, bad dates and other statuses', () => {
  assert.equal(stall.stallCountdown({ status: 'IN_PROGRESS' }, NOW), null)
  assert.equal(stall.stallCountdown({ status: 'IN_PROGRESS', stall_deadline_at: null }, NOW), null)
  assert.equal(stall.stallCountdown({ status: 'IN_PROGRESS', stall_deadline_at: 'not a date' }, NOW), null)
  for (const status of ['READY', 'IN_REVIEW', 'VALIDATION', 'DONE', 'BLOCKED', 'BACKLOG']) {
    assert.equal(stall.stallCountdown({ status, stall_deadline_at: at(12 * MIN) }, NOW), null, status)
  }
})

test('reclaimBadge: "reclaimed ×N" titled with the reaper reason, only when N > 0', () => {
  assert.deepEqual(stall.reclaimBadge({ reclaim_count: 2 }), {
    label: 'reclaimed ×2',
    title: 'reclaimed by progress_stalled',
  })
  assert.equal(stall.reclaimBadge({ reclaim_count: 0 }), null)
  assert.equal(stall.reclaimBadge({}), null)
  assert.equal(stall.reclaimBadge({ reclaim_count: null }), null)
})

test('TaskCard renders the stall chip and reclaim badge from lib/stall on a coarse shared clock', async () => {
  const card = await readFile(join(__dirname, '../components/TaskCard.tsx'), 'utf8')
  const clock = await readFile(join(__dirname, 'useNow.ts'), 'utf8')
  assert.match(card, /from '\.\.\/lib\/stall'/)
  assert.match(card, /data-testid="stall-countdown"/)
  assert.match(card, /data-testid="reclaim-badge"/)
  assert.match(card, /useNow\(\)/)
  // Not hidden while a lease is live: no claim_expires_at gate on the chip.
  assert.doesNotMatch(card, /claim_expires_at/)
  assert.match(clock, /setInterval\(/)
  assert.match(clock, /STALL_TICK_MS/)
  assert.doesNotMatch(clock, /requestAnimationFrame/)
  assert.ok(stall.STALL_TICK_MS >= 10_000, 'coarse tick, not per frame')
})

test('waitChip: "waiting: <reason> · until HH:MM" only while the declared wait is in the future', () => {
  const until = at(45 * MIN)
  const d = new Date(until)
  const hhmm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  const chip = stall.waitChip({ waiting_until: until, waiting_reason: 'CI &amp; deploy' }, NOW, (s) => s.replace('&amp;', '&'))
  assert.equal(chip.label, `waiting: CI & deploy · until ${hhmm}`)
  assert.match(chip.title, /lease does not/)
  assert.equal(stall.waitChip({ waiting_until: until, waiting_reason: null }, NOW).label, `waiting · until ${hhmm}`, 'summary readers get no reason')
  assert.equal(stall.waitChip({ waiting_until: at(-1) }, NOW), null, 'ended')
  assert.equal(stall.waitChip({ waiting_until: at(0) }, NOW), null, 'ends exactly at waiting_until')
  assert.equal(stall.waitChip({ waiting_until: null }, NOW), null)
  assert.equal(stall.waitChip({}, NOW), null, 'older servers')
  assert.equal(stall.waitChip({ waiting_until: 'nope' }, NOW), null)
})

test('TaskCard shows the quiet wait chip in the meta row, decoded, on the shared clock', async () => {
  const card = await readFile(join(__dirname, '../components/TaskCard.tsx'), 'utf8')
  assert.match(card, /data-testid="wait-chip"/)
  assert.match(card, /waitChip\(task, now, decodeStored\)/)
  const cls = card.match(/data-testid="wait-chip"\s+className="([^"]+)"/)[1]
  assert.match(cls, /\bborder-line\b/, 'quiet: line border, not a warn/fail tone')
  assert.match(cls, /\btext-muted\b/)
  assert.match(cls, /\bfont-sans\b/)
  assert.match(cls, /\btruncate\b/, 'a long reason ellipsises inside the card')
  const row = card.slice(card.indexOf('<div className="flex min-w-0 flex-wrap items-center gap-1.5">'))
  assert.ok(row.indexOf('<WaitChip') > 0 && row.indexOf('<WaitChip') < row.indexOf('data-testid="reclaim-badge"'), 'sits beside the stall chip')
})
