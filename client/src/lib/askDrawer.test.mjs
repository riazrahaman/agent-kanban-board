// Contract + unit tests for AskDrawer, SafeMarkdown, and ask.ts v3.32.0
// multi-turn / error-mapping additions.
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { readFileSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { test } from 'node:test'

const __dirname = dirname(fileURLToPath(import.meta.url))
const CLIENT_SRC = join(__dirname, '..')

const result = await build({
  entryPoints: [join(__dirname, 'ask.ts')],
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'node',
  target: 'node20',
})
const tmpDir = await mkdtemp(join(tmpdir(), 'ask-drawer-test-'))
const tmpFile = join(tmpDir, 'ask.bundle.mjs')
await writeFile(tmpFile, result.outputFiles[0].text)
const ask = await import(pathToFileURL(tmpFile).href)
await rm(tmpDir, { recursive: true, force: true })

const drawerSource = readFileSync(join(CLIENT_SRC, 'components', 'AskDrawer.tsx'), 'utf8')
const markdownSource = readFileSync(join(CLIENT_SRC, 'components', 'SafeMarkdown.tsx'), 'utf8')
const appSource = readFileSync(join(CLIENT_SRC, 'App.tsx'), 'utf8')
const aboutAskSource = readFileSync(join(CLIENT_SRC, 'about', 'Ask.tsx'), 'utf8')

// ---------------------------------------------------------------------------
// ask.ts multi-turn & error mapping
// ---------------------------------------------------------------------------

test('formatAskError maps every documented server error code cleanly', () => {
  const cases = [
    [401, 'invalid_pass', /wrong password/i],
    [429, 'too_many_attempts', /too many attempts/i],
    [429, 'daily_cap_reached', /daily/i],
    [429, 'ip_limit_reached', /hourly/i],
    [503, 'ollama_offline', /ollama.*offline/i],
    [404, 'model_not_found', /model.*not found/i],
    [504, 'timeout', /timed out/i],
    [502, 'empty_answer', /empty answer/i],
    [502, 'upstream_auth_error', /credentials/i],
    [429, 'upstream_rate_limit', /rate-limiting/i],
    [400, 'topic_declined', /only answer questions/i],
    [400, 'invalid_question', /3 and 500/i],
    [503, 'gateway_error', /temporarily unavailable/i],
  ]
  for (const [status, code, re] of cases) {
    const msg = ask.formatAskError(new ask.AskError(status, code))
    assert.match(msg, re, `expected ${code} (${status}) to match ${re}, got "${msg}"`)
  }
  assert.match(ask.formatAskError(new Error('network')), /temporarily unavailable/i)
})

test('askQuestion forwards bounded history[] and mode while preserving x-ask-pass header', async () => {
  const originalFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init })
    return new Response(
      JSON.stringify({
        answer: 'OK',
        model: 'test-model',
        fast_path: true,
        verified: false,
        sources: ['server/store.js'],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    )
  }

  try {
    const history = Array.from({ length: 10 }, (_, idx) => ({
      role: idx % 2 === 0 ? 'user' : 'assistant',
      content: `turn ${idx}`,
    }))
    const res = await ask.askQuestion('Explain leases', 'secret-pass', {
      history,
      mode: 'deep',
    })
    assert.equal(res.answer, 'OK')
    assert.equal(res.fast_path, true)
    assert.equal(res.verified, false)
    assert.deepEqual(res.sources, ['server/store.js'])

    assert.equal(calls.length, 1)
    assert.equal(calls[0].init.headers['x-ask-pass'], 'secret-pass')
    const sent = JSON.parse(calls[0].init.body)
    assert.equal(sent.question, 'Explain leases')
    assert.equal(sent.mode, 'deep')
    assert.equal(sent.history.length, ask.MAX_ASK_HISTORY)
    assert.equal(sent.history[0].content, 'turn 4')
  } finally {
    globalThis.fetch = originalFetch
  }
})

// ---------------------------------------------------------------------------
// Component contracts & DESIGN.md compliance
// ---------------------------------------------------------------------------

test('SafeMarkdown renders a pure React subset without raw HTML injection', () => {
  const bannedSink = new RegExp('dangerously' + 'SetInnerHTML')
  assert.doesNotMatch(markdownSource, bannedSink)
  assert.match(markdownSource, /```/)
  assert.match(markdownSource, /<pre\b/)
  assert.match(markdownSource, /<code\b/)
  assert.match(markdownSource, /<ul\b/)
  assert.match(markdownSource, /<ol\b/)
  assert.match(markdownSource, /<strong\b/)
})

test('AskDrawer implements compact floating popover, quick-action toolbar, follow-up chips, and single-row composer', () => {
  assert.match(drawerSource, /role="dialog"/)
  assert.match(drawerSource, /aria-modal="false"/)
  // Compact bottom-right popover on desktop, no desktop backdrop.
  assert.match(drawerSource, /sm:right-4/)
  assert.match(drawerSource, /sm:bottom-16/)
  assert.match(drawerSource, /sm:w-\[23rem\]/)
  assert.match(drawerSource, /sm:h-\[32rem\]/)
  assert.match(drawerSource, /data-testid="ask-drawer-backdrop"[\s\S]*?sm:hidden/)
  // Compact header controls.
  assert.match(drawerSource, />\s*Clear\s*</)
  assert.match(drawerSource, />\s*Lock\s*</)
  assert.match(drawerSource, />\s*×\s*</)
  // Quick-action toolbar.
  assert.match(drawerSource, /data-testid="ask-quick-toolbar"/)
  assert.match(drawerSource, />\s*Project\s*</)
  assert.match(drawerSource, />\s*Status\s*</)
  assert.match(drawerSource, />\s*Blocked\s*</)
  // Inline follow-up chips beneath the latest assistant message.
  assert.match(drawerSource, /data-testid="ask-followup-chips"/)
  assert.match(drawerSource, />\s*Simpler\s*</)
  assert.match(drawerSource, />\s*Go deeper\s*</)
  assert.match(drawerSource, />\s*Example\s*</)
  assert.match(drawerSource, /mode:\s*'deep'|sendQuestion\(msg\.question!,\s*'deep'\)/)
  // Single-row composer.
  assert.match(drawerSource, /type="text"/)
  assert.match(drawerSource, /placeholder="Ask a question…"/)
  assert.match(drawerSource, /'Send'/)
  assert.doesNotMatch(drawerSource, /<textarea\b/)
  // Password gate, badges, citations, markdown, Escape.
  assert.match(drawerSource, /Owner-only assistant/)
  assert.match(drawerSource, /fast-path/)
  assert.match(drawerSource, /Couldn&apos;t double-check this answer/)
  assert.match(drawerSource, /SafeMarkdown/)
  assert.match(drawerSource, /Sources/)
  assert.match(drawerSource, /Escape/)
})

test('App.tsx mounts AskDrawer with projects list and a dock button, and About CTA opens the drawer', () => {
  assert.match(appSource, /<AskDrawer\b/)
  assert.match(appSource, /projects=\{projectNames\}/)
  assert.match(appSource, /data-testid="ask-dock-button"/)
  assert.match(aboutAskSource, /Open Ask chat →/)
  assert.match(aboutAskSource, /export function AskArchitectureFigure/)
})

// Banned tokens assembled from fragments so this test file stays clean.
const BANNED = [
  { name: 'shad' + 'ow-', re: new RegExp('shad' + 'ow-', 'i') },
  { name: 'rounded' + '-full', re: new RegExp('rounded' + '-full', 'i') },
  { name: 'In' + 'ter', re: new RegExp('\\bIn' + 'ter\\b', 'i') },
  { name: 'Rob' + 'oto', re: new RegExp('\\bRob' + 'oto\\b', 'i') },
  { name: 'outline-' + 'none', re: new RegExp('\\boutline-' + '(?:none|hidden|0)\\b') },
  { name: 'dangerous' + 'HTML', re: new RegExp('dangerouslySetInner' + 'HTML') },
]

test('AskDrawer, SafeMarkdown, and about/Ask honour DESIGN.md bans', () => {
  for (const [label, src] of [
    ['AskDrawer.tsx', drawerSource],
    ['SafeMarkdown.tsx', markdownSource],
    ['about/Ask.tsx', aboutAskSource],
  ]) {
    for (const { name, re } of BANNED) {
      assert.doesNotMatch(src, re, `${label} must not contain ${name}`)
    }
  }
})
