// Design hybrid, release 1 (board card design-hybrid-release-1). The owner
// kept the cream/navy themes, the status palette, the serif wordmark, square
// corners and uppercase mono for STRUCTURE, and took from the Linear review:
// sentence-case sans for descriptive metadata, plus four accessibility fixes.
// These guards read the real tokens in index.css and the component source,
// and compute WCAG 2.x contrast rather than trusting a comment.
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(join(SRC, rel), 'utf8')
const css = read('index.css')

/** Every .ts/.tsx under `dir`, as paths relative to client/src. */
function sourceFiles(dir) {
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((e) => e.isFile() && /\.tsx?$/.test(e.name))
    .map((e) => relative(SRC, join(e.parentPath ?? e.path, e.name)))
}

function block(selector) {
  const start = css.indexOf(`\n${selector} {`)
  assert.ok(start >= 0, `index.css must define ${selector}`)
  return css.slice(start, css.indexOf('\n}', start))
}

function tokens(selector) {
  const out = {}
  for (const [, name, value] of block(selector).matchAll(/--([\w-]+):\s*([^;]+);/g)) out[name] = value.trim()
  return out
}

const LIGHT = tokens(':root')
const DARK = { ...LIGHT, ...tokens('.dark') }

function rgba(value) {
  const hex = value.match(/^#([0-9a-f]{6})$/i)
  if (hex) return [0, 2, 4].map((i) => parseInt(hex[1].slice(i, i + 2), 16)).concat(1)
  const fn = value.match(/^rgba\(([^)]+)\)$/)
  assert.ok(fn, `unsupported colour ${value}`)
  return fn[1].split(',').map(Number)
}

/** Composite `top` (with an extra opacity multiplier) over an opaque `under`. */
function over(top, under, opacity = 1) {
  const [r, g, b, a] = rgba(top)
  const alpha = a * opacity
  const base = rgba(under)
  return '#' + [r, g, b].map((c, i) => Math.round(c * alpha + base[i] * (1 - alpha)).toString(16).padStart(2, '0')).join('')
}

function luminance(value) {
  const [r, g, b] = rgba(value).slice(0, 3).map((c) => {
    const s = c / 255
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

test('the kept themes are untouched: cream light and navy dark tokens', () => {
  assert.equal(LIGHT.bg, '#f6f2e8', 'the cream page stays (the owner found white too bright)')
  assert.equal(LIGHT.surface, '#fdfbf5')
  assert.equal(DARK.bg, '#0c1726', 'the navy page stays')
  assert.equal(DARK.surface, '#13243b')
})

test('"unassigned" on a card reaches 4.5:1 in both themes (was text-muted/60: 2.44 / 3.68)', () => {
  const card = read('components/TaskCard.tsx')
  const label = card.match(/data-testid="unassigned-label" className="([^"]+)"/)
  assert.ok(label, 'the unassigned label must carry data-testid="unassigned-label"')
  assert.match(label[1], /\btext-muted\b/)
  assert.doesNotMatch(label[1], /text-muted\/\d+/, 'no opacity modifier on the label colour')
  assert.doesNotMatch(card, /text-muted\/60/, 'the failing /60 treatment must be gone from the card')

  for (const [name, t] of [['light', LIGHT], ['dark', DARK]]) {
    // The card is bg-surface, and hover:bg-muted-bg/50 composites over it.
    const surfaces = { surface: t.surface, hover: over(t['muted-bg'], t.surface, 0.5) }
    for (const [where, bg] of Object.entries(surfaces)) {
      const ratio = contrast(t.muted, bg)
      assert.ok(ratio >= 4.5, `${name} unassigned on ${where}: ${ratio.toFixed(2)}:1 < 4.5:1`)
    }
  }
})

test('one solid 2px focus ring, >= 3:1 against the page and surface in both themes', () => {
  const rule = css.match(/@layer base \{\s*:focus-visible \{([^}]+)\}/)
  assert.ok(rule, 'index.css must define the shared :focus-visible ring in @layer base')
  assert.match(rule[1], /outline:\s*2px solid var\(--ink\)/)
  for (const [name, t] of [['light', LIGHT], ['dark', DARK]]) {
    for (const where of ['bg', 'surface']) {
      const ratio = contrast(t.ink, t[where])
      assert.ok(ratio >= 3, `${name} focus ring on ${where}: ${ratio.toFixed(2)}:1 < 3:1`)
    }
  }
  // Nothing may switch the ring off again, and nothing may draw a rival one.
  // Every .ts/.tsx under client/src is scanned (About and its figures too),
  // so a new component cannot quietly opt out. A legitimate exception must be
  // added to FOCUS_EXCEPTIONS with the file and the reason; there are none.
  const FOCUS_EXCEPTIONS = new Map([
    // ['relative/path.tsx', 'why this element needs no visible ring'],
  ])
  const files = sourceFiles(SRC)
  assert.ok(files.length > 40, `expected to scan the whole client source, found ${files.length} files`)
  for (const file of files) {
    if (FOCUS_EXCEPTIONS.has(file)) continue
    const source = read(file)
    assert.doesNotMatch(source, /\boutline-none\b|\boutline-hidden\b|\boutline-0\b/, `${file} must not suppress the focus ring`)
    assert.doesNotMatch(source, /ring-blue/, `${file} must not use the undefined ring-blue`)
  }
  assert.doesNotMatch(css, /outline:\s*(none|0)\b/, 'index.css must not switch the outline off either')
})

test('no edge fade hides the peeking column header (and its count)', () => {
  const board = read('components/Board.tsx')
  assert.doesNotMatch(board, /bg-gradient-to-[lr]/, 'the board-viewport edge gradients must stay removed')
  assert.match(board, /aria-label="Scroll columns right"/, 'the explicit scroll affordance remains')
})

test('severity filter bubbles carry a letter cue and a short accessible name', () => {
  const filters = read('components/BoardFilters.tsx')
  const bubbles = [...filters.matchAll(/key: '(green|amber|red)',\s*letter: '([A-Z])',\s*label: '([^']+)'/g)]
  assert.deepEqual(bubbles.map((m) => [m[1], m[2]]), [['green', 'G'], ['amber', 'A'], ['red', 'R']])
  for (const [, key, , label] of bubbles) assert.match(label.toLowerCase(), new RegExp(`^${key} severity`))
  assert.match(filters, /aria-label=\{label\}/, 'each bubble is named by its label')
  assert.match(filters, /<span aria-hidden="true">\{letter\}<\/span>/, 'the visible letter renders inside the bubble')
  assert.match(filters, /role="group" aria-label="Filter by solo-run severity"/)

  // The letter ink is fixed because the fills are fixed hexes, not tokens.
  const ink = filters.match(/SEVERITY_CUE_INK = '(#[0-9a-f]{6})'/i)[1]
  const ownership = read('lib/ownership.ts')
  for (const key of ['green', 'amber', 'red']) {
    const fill = ownership.match(new RegExp(`${key}: '(#[0-9a-f]{6})'`, 'i'))[1]
    const ratio = contrast(ink, fill)
    assert.ok(ratio >= 4.5, `${key} letter cue: ${ratio.toFixed(2)}:1 < 4.5:1`)
  }
})

test('descriptive metadata is sentence-case sans; structure stays uppercase mono', () => {
  const card = read('components/TaskCard.tsx')
  for (const id of ['harness-chip', 'reclaim-badge']) {
    const cls = card.match(new RegExp(`data-testid="${id}"\\s+className="([^"]+)"`))[1]
    assert.match(cls, /\bfont-sans\b/, `${id} is sans`)
    assert.doesNotMatch(cls, /uppercase|tracking-/, `${id} is untracked sentence case`)
  }
  const milestone = card.match(/className="([^"]+)"\s+title=\{`Milestone:/)[1]
  assert.match(milestone, /\bfont-sans\b/)
  const stall = card.match(/data-testid="stall-countdown"[\s\S]*?className=\{`([^`]+)`\}/)[1]
  assert.match(stall, /\bfont-sans\b/)
  assert.match(card, /className="min-w-0 truncate font-sans text-ink tabular-nums"\s+title=\{task\.assigned_agent\}/, 'assignee line is sans')
  // Kept: the card id is mono, the priority chip is uppercase tracked mono.
  assert.match(card, /font-mono text-xs tabular-nums text-ink tracking-wider"\s+title=\{task\.id\}/)
  assert.match(card, /font-mono text-\[10px\] uppercase tracking-wider \$\{priorityBadgeClass/)

  const rail = read('components/SignalRail.tsx')
  const actor = rail.match(/data-testid="activity-actor"\s+className="([^"]+)"/)[1]
  assert.match(actor, /\bfont-sans\b/)
  assert.doesNotMatch(actor, /uppercase|tracking-/)
  assert.doesNotMatch(actor, /max-w-\[70px\]/, 'room for "orchestrator" in full')
  assert.match(rail, /font-mono text-\[10px\] font-semibold uppercase tracking-\[0\.14em\] text-muted">\s*Activity/, 'the ACTIVITY eyebrow stays structural mono')

  const filters = read('components/BoardFilters.tsx')
  const selects = [...filters.matchAll(/<select[\s\S]*?className="([^"]+)"/g)].map((m) => m[1])
  assert.ok(selects.length >= 4)
  for (const cls of selects) {
    assert.match(cls, /\bfont-sans\b/)
    assert.doesNotMatch(cls, /font-mono|uppercase/)
  }
  for (const label of ['All priorities', 'All assignees', 'All harnesses']) assert.ok(filters.includes(label), label)
})

test('the milestone chip shares the wrapping meta row with the stall and harness chips', () => {
  const card = read('components/TaskCard.tsx')
  const row = card.slice(card.indexOf('<div className="flex min-w-0 flex-wrap items-center gap-1.5">'))
  const end = row.indexOf('\n        </div>')
  const group = row.slice(0, end)
  for (const marker of ['<StallChip', 'data-testid="harness-chip"', 'task.milestone &&']) {
    assert.ok(group.includes(marker), `${marker} must sit in the one meta row`)
  }
  // Chips are not interactive, so wrapping never shrinks a touch target. The
  // milestone chip may ellipsise inside the row but never widens it.
  const milestone = group.slice(group.indexOf('task.milestone &&'))
  assert.match(milestone, /className="max-w-full min-w-0 truncate /, 'the milestone chip truncates inside the row')
  assert.ok(group.indexOf('task.milestone &&') > group.indexOf('data-testid="harness-chip"'), 'milestone follows the harness chip in the same row')
})

test('the task sheet uses the same sans metadata; ids, stages and timestamps stay mono', () => {
  const sheet = read('components/TaskSheet.tsx')
  for (const marker of ['title={`Project: ${task.project}`}', 'title={`Milestone: ${task.milestone}`}', 'title={task.assigned_agent}']) {
    const at = sheet.indexOf(marker)
    assert.ok(at > 0, marker)
    const cls = sheet.slice(0, at).match(/className="([^"]+)"\s*$/)[1]
    assert.match(cls, /\bfont-sans\b/, `${marker} chip is sans`)
    assert.doesNotMatch(cls, /uppercase|tracking-/, `${marker} chip is untracked sentence case`)
  }
  for (const id of ['comment-actor', 'log-actor']) {
    const cls = sheet.match(new RegExp(`data-testid="${id}"\\s+className="([^"]+)"`))[1]
    assert.match(cls, /\bfont-sans\b/, `${id} is sans`)
    assert.doesNotMatch(cls, /font-mono|uppercase|tracking-/, `${id} is untracked sentence case`)
  }
  assert.match(sheet, /font-mono text-xs tabular-nums text-ink tracking-wider"\s+title=\{task\.id\}/, 'the sheet id stays mono')
  assert.match(sheet, /font-mono uppercase tracking-wider \$\{PRIORITY_BADGE/, 'the priority chip stays uppercase mono')
  assert.match(sheet, /font-mono text-\[11px\] text-muted"\s+title=\{formatStageOwners/, 'stage owners (stage names) stay mono')
})

// Design hybrid R2: the strong red means trouble, never importance.
const DANGER = /\b(?:bg|text|border(?:-[lrtb])?)-(?:fail|down)(?:-bg)?\b/

test('HIGH priority uses the --prio accent, never the danger (fail/down) token', () => {
  const priority = read('priority.ts')
  const badge = Object.fromEntries([...priority.matchAll(/^\s+(high|medium|low): '([^']+)',$/gm)].map((m) => [m[1], m[2]]))
  assert.deepEqual(Object.keys(badge), ['high', 'medium', 'low'])
  assert.match(badge.high, /\btext-prio\b/)
  assert.match(badge.high, /\bbg-prio-bg\b/)
  for (const [level, cls] of Object.entries(badge)) assert.doesNotMatch(cls, DANGER, `${level} priority must not use the danger token`)
  // HIGH is the only warm priority: medium no longer borrows the review amber.
  assert.doesNotMatch(badge.medium, /warn|prio/)
  assert.equal(badge.medium, 'bg-muted-bg text-ink border-line', 'medium is the plain neutral chip')
  const edge = priority.match(/PRIORITY_HIGH_EDGE = '([^']+)'/)[1]
  assert.match(edge, /\bborder-r-prio\b/)
  assert.doesNotMatch(edge, DANGER)

  const card = read('components/TaskCard.tsx')
  assert.match(card, /isHigh \? PRIORITY_HIGH_EDGE : ''/)
  assert.doesNotMatch(card, /border-r-fail/)
  const sheet = read('components/TaskSheet.tsx')
  assert.match(sheet, /import \{[^}]*\bPRIORITY_BADGE\b[^}]*\} from '\.\.\/priority'/, 'the sheet reads the shared priority map')
  assert.doesNotMatch(sheet, /const PRIORITY_BADGE/, 'no forked sheet-only priority palette')
  assert.match(css, /--color-prio: var\(--prio\);/)
  assert.match(css, /--color-prio-bg: var\(--prio-bg\);/)
})

test('the --prio accent clears 4.5:1 text and 3:1 non-text, and differs from danger, in both themes', () => {
  for (const [name, t] of [['light', LIGHT], ['dark', DARK]]) {
    assert.ok(t.prio && t['prio-bg'], `${name} defines --prio and --prio-bg`)
    assert.notEqual(t.prio.toLowerCase(), t.fail === 'var(--down)' ? t.down.toLowerCase() : t.fail.toLowerCase())
    const chip = over(t['prio-bg'], t.surface)
    const text = contrast(t.prio, chip)
    assert.ok(text >= 4.5, `${name} HIGH chip text: ${text.toFixed(2)}:1 < 4.5:1`)
    for (const where of ['surface', 'bg']) {
      const edge = contrast(t.prio, t[where])
      assert.ok(edge >= 3, `${name} HIGH edge on ${where}: ${edge.toFixed(2)}:1 < 3:1`)
    }
  }
})

/** Follow a `var(--x)` alias to its literal value within one theme. */
function resolve(t, name) {
  const alias = t[name].match(/^var\(--([\w-]+)\)$/)
  return alias ? resolve(t, alias[1]) : t[name]
}

test('every foreground token clears 4.5:1 on its own tint, the surface and the page, in both themes', () => {
  // Discovered from index.css, so a new `--x` / `--x-bg` pair is covered too.
  const names = Object.keys(LIGHT).filter((n) => LIGHT[`${n}-bg`])
  for (const n of ['muted', 'pass', 'fail', 'warn', 'prio', 'block', 'live', 'test']) assert.ok(names.includes(n), `--${n} pair found`)
  const low = []
  const check = (label, fg, bg) => {
    const ratio = contrast(fg, bg)
    if (ratio < 4.5) low.push(`${label}: ${ratio.toFixed(2)}:1`)
  }
  for (const [theme, t] of [['light', LIGHT], ['dark', DARK]]) {
    // A chip sits on a card, and a hovered card is bg-muted-bg/50 over surface.
    const under = { surface: t.surface, page: t.bg, 'hovered card': over(t['muted-bg'], t.surface, 0.5) }
    for (const name of names) {
      const fg = resolve(t, name)
      const tint = resolve(t, `${name}-bg`)
      for (const [where, bg] of Object.entries(under)) {
        check(`${theme} --${name} on --${name}-bg over ${where}`, fg, over(tint, bg))
        check(`${theme} --${name} on ${where}`, fg, bg)
      }
    }
    check(`${theme} --ink on --muted-bg`, t.ink, over(t['muted-bg'], t.surface))
  }
  assert.deepEqual(low, [], 'text pairs below 4.5:1')
})

test('BLOCKED uses the danger token on the status chip, card stripe and column accent', async () => {
  const { statusStyle } = await import('../status.js')
  const blocked = statusStyle('BLOCKED')
  assert.equal(blocked.stripe, 'border-l-fail')
  assert.match(blocked.badge, /\bbg-fail-bg\b/)
  assert.match(blocked.badge, /\btext-fail\b/)
  for (const status of ['BACKLOG', 'READY', 'PLANNING', 'IN_PROGRESS', 'IN_REVIEW', 'VALIDATION', 'READY_TO_SHIP', 'DONE']) {
    const s = statusStyle(status)
    assert.doesNotMatch(`${s.stripe} ${s.badge}`, DANGER, `${status} must not borrow the danger token`)
  }
  assert.match(read('components/Column.tsx'), /BLOCKED: 'border-t-2 border-t-fail'/)
  for (const [name, t] of [['light', LIGHT], ['dark', DARK]]) {
    const fail = t.fail === 'var(--down)' ? t.down : t.fail
    const failBg = t['fail-bg'] === 'var(--down-bg)' ? t['down-bg'] : t['fail-bg']
    const ratio = contrast(fail, over(failBg, t.surface))
    assert.ok(ratio >= 4.5, `${name} BLOCKED chip text: ${ratio.toFixed(2)}:1 < 4.5:1`)
  }
})

test('stage icons: only BLOCKED and DONE get one, decorative and aria-hidden', () => {
  const icon = read('components/StageIcon.tsx')
  assert.match(icon, /STAGE_ICON_STATUSES = \['BLOCKED', 'DONE'\] as const/)
  assert.match(icon, /if \(normalized !== 'BLOCKED' && normalized !== 'DONE'\) return null/)
  assert.match(icon, /aria-hidden="true"/)
  assert.match(icon, /focusable="false"/)
  assert.match(icon, /stroke="currentColor"/, 'monochrome: inherits the label colour')
  assert.doesNotMatch(icon, /aria-label|role="img"|<title>/, 'the text label carries the meaning')
  // No icon dependency: inline SVG only.
  const pkg = JSON.parse(readFileSync(join(SRC, '..', 'package.json'), 'utf8'))
  assert.deepEqual(Object.keys(pkg.dependencies).sort(), ['react', 'react-dom'])

  // Shown on the status chip (card + sheet both render StatusBadge) and the column header.
  const badge = read('components/StatusBadge.tsx')
  assert.match(badge, /<StageIcon status=\{normalized\} \/>\s*\{marker\}\{normalized\}/)
  const column = read('components/Column.tsx')
  assert.match(column, /<StageIcon status=\{normalizedStatus\}[^>]*\/>\s*<h2/)
  for (const file of ['components/TaskCard.tsx', 'components/TaskSheet.tsx']) assert.match(read(file), /<StatusBadge status=/, `${file} shows the status chip`)

  // Nothing else draws a stage icon, and no other stage name appears in the icon.
  for (const file of sourceFiles(SRC)) {
    if (/StageIcon\.tsx$|StatusBadge\.tsx$|Column\.tsx$/.test(file)) continue
    assert.doesNotMatch(read(file), /<StageIcon\b/, `${file} must not add stage icons elsewhere`)
  }
  // Whole-word match: \bREADY\b does not hit READY_TO_SHIP and vice versa.
  for (const other of ['BACKLOG', 'READY', 'PLANNING', 'IN_PROGRESS', 'IN_REVIEW', 'VALIDATION', 'READY_TO_SHIP']) {
    assert.doesNotMatch(icon, new RegExp(`\\b${other}\\b`), `${other} gets no icon`)
  }
})
