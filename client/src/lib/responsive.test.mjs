// MOB-5 regression guard: the mobile-responsive invariants introduced by
// "feat(client): make the board mobile-friendly" (c2d4e7d) must not silently
// regress. This is a *source-contract* test in the same spirit as the server's
// DESIGN.md guard in server/test/kanban.test.js: it reads the real client
// source off disk and asserts the responsive contract holds.
//
// No DOM, no browser, no new dependency — plain node:test + node:assert/strict
// over file contents.
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { readAboutSources } from './aboutSources.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const CLIENT_SRC = join(__dirname, '..')

const APP_PATH = join(CLIENT_SRC, 'App.tsx')
const COLUMN_PATH = join(CLIENT_SRC, 'components', 'Column.tsx')
const BOARD_PATH = join(CLIENT_SRC, 'components', 'Board.tsx')
const TASK_CARD_PATH = join(CLIENT_SRC, 'components', 'TaskCard.tsx')
const TASK_SHEET_PATH = join(CLIENT_SRC, 'components', 'TaskSheet.tsx')
const ERROR_BOUNDARY_PATH = join(CLIENT_SRC, 'components', 'ErrorBoundary.tsx')
const ABOUT_PATH = join(CLIENT_SRC, 'components', 'About.tsx')
const PORTFOLIO_PATH = join(CLIENT_SRC, 'components', 'Portfolio.tsx')
const CSS_PATH = join(CLIENT_SRC, 'index.css')

const appSource = readFileSync(APP_PATH, 'utf8')
const columnSource = readFileSync(COLUMN_PATH, 'utf8')
const boardSource = readFileSync(BOARD_PATH, 'utf8')
const taskCardSource = readFileSync(TASK_CARD_PATH, 'utf8')
const taskSheetSource = readFileSync(TASK_SHEET_PATH, 'utf8')
const errorBoundarySource = readFileSync(ERROR_BOUNDARY_PATH, 'utf8')
const aboutSource = readAboutSources()
const portfolioSource = readFileSync(PORTFOLIO_PATH, 'utf8')
const cssSource = readFileSync(CSS_PATH, 'utf8')

// ---------------------------------------------------------------------------
// App.tsx
// ---------------------------------------------------------------------------

test('App header wraps (flex-wrap) instead of forcing a single row', () => {
  const headerTag = appSource.match(/<header\b[^>]*>/)?.[0]
  assert.ok(headerTag, 'App.tsx must render a <header> element')
  assert.match(
    headerTag,
    /\bflex-wrap\b/,
    'the <header> className must include `flex-wrap` so it wraps on narrow viewports instead of forcing one row (which caused 858px overflow on phones)',
  )
})

// v3.2.4 (GH #103 follow-up): outside the phone layout the shell is a plain
// `h-screen` (100dvh) flex shell with internal scrolling — no `position:
// fixed; inset: 0` + forced `100lvh` (an earlier 3.2.4 attempt), which on a
// tablet/landscape phone with a visible URL bar would clip the bottom.
test('App shell is a plain h-screen flex shell carrying the .app-shell hook', () => {
  const shellTag = appSource.match(/<div className="([^"]*app-shell[^"]*)">/)?.[1]
  assert.ok(shellTag, 'App.tsx root div must carry the app-shell class')
  assert.match(shellTag, /\bh-screen\b/, 'the shell must use h-screen (100dvh via index.css)')
  assert.match(shellTag, /\bflex\b[\s\S]*\bflex-col\b/)
})

test('App exposes a mobile-only signal-rail toggle (aria-label + md:hidden)', () => {
  const toggleClass = appSource.match(
    /<button\b[\s\S]*?aria-label="Toggle signal rail"[\s\S]*?className="([^"]*)"/,
  )?.[1]
  assert.ok(
    toggleClass,
    'App.tsx must render the signal-rail toggle <button aria-label="Toggle signal rail"> with a className',
  )
  assert.match(
    toggleClass,
    /\bmd:hidden\b/,
    'the signal-rail toggle must carry `md:hidden` so it only shows below the md breakpoint (desktop keeps the docked rail)',
  )
})

test('App header inputs expand on tablet/desktop viewports (sm:w-64 agentDraft, sm:w-36 tokenDraft)', () => {
  const agentInput = appSource.match(/placeholder="agent id"[\s\S]*?className="([^"]*)"/)?.[1]
  assert.ok(agentInput, 'App.tsx must render agentDraft input')
  assert.match(
    agentInput,
    /\bsm:w-64\b/,
    'agentDraft input must use sm:w-64 so placeholder is not truncated on tablet viewports',
  )

  // v2.17.0: tokenDraft's className became a template literal (it now also
  // carries a bugReportEnabled-only width reduction — see App.tsx's
  // "bug icon" comment on this input), so it is no longer a plain
  // `className="..."` string; match either form. The placeholder itself is
  // "token" (round 4 — shortened from "api token" so it is never clipped
  // once the clawback above shrinks this input on a coarse pointer; see
  // the test below for the dedicated regression guard).
  // Master password: the lock mark sits INSIDE the box, so the input is now
  // wrapped in a positioned <span> that is the flex item and carries the
  // width classes (the input itself is `w-full`). The footprint contract is
  // therefore on the wrapper.
  const tokenWrap = appSource.match(
    /<span className=\{`(relative [^`]*)`\}>\s*<input\s+type="password"/,
  )?.[1]
  assert.ok(tokenWrap, 'App.tsx must wrap the tokenDraft input in its width-carrying span')
  assert.match(tokenWrap, /\$\{tokenInputBugIconClawback\}/, 'the wrapper must carry the bug-icon clawback')
  assert.match(tokenWrap, /(?:^|\s)w-28(?:\s|$)/, 'the wrapper keeps the phone width')
  const tokenInputMatch = appSource.match(
    /placeholder="token"[\s\S]*?className=(?:"([^"]*)"|\{`([^`]*)`\})/,
  )
  const tokenInputOwn = tokenInputMatch?.[1] ?? tokenInputMatch?.[2]
  assert.ok(tokenInputOwn, 'App.tsx must render tokenDraft input')
  assert.match(tokenInputOwn, /(?:^|\s)w-full(?:\s|$)/, 'the input fills its wrapper')
  assert.match(tokenInputOwn, /(?:^|\s)pr-6(?:\s|$)/, 'the input reserves room for the lock mark')
  const tokenInput = tokenWrap
  assert.match(
    tokenInput,
    /\bsm:w-36\b/,
    'tokenDraft input must use sm:w-36 on tablet/desktop viewports',
  )
})

// v3.2.3 (GH #103 follow-up, round 1): regression guard for the crushed
// agent-id field. `flex-1` (flex: 1 1 0%, a zero basis) got 0 share of a
// flex-wrap row's shrink deficit while its fixed-basis siblings
// (ProjectPicker, the token input) kept full width, squeezing this input to
// ~76px ("ag") on a real 390px phone. `flex-initial` plus the `w-36` floor
// is what keeps it usable; see App.tsx's comment on this input.
test('agentDraft input stays flex-initial (not flex-1) with a usable min width', () => {
  const agentInput = appSource.match(/placeholder="agent id"[\s\S]*?className="([^"]*)"/)?.[1]
  assert.ok(agentInput, 'App.tsx must render agentDraft input')
  assert.match(
    agentInput,
    /\bflex-initial\b/,
    'agentDraft input must be flex-initial so it carries a real (non-zero) flex-basis',
  )
  assert.doesNotMatch(
    agentInput,
    /(?<!sm:)(?<!-)\bflex-1\b/,
    'agentDraft input must NOT be (unscoped) flex-1 — a zero flex-basis is what caused it to collapse to ~76px on a real phone',
  )
  assert.match(
    agentInput,
    /\bw-36\b/,
    'agentDraft input must keep its w-36 (144px) base width as the usable floor below sm',
  )
})

test('tokenDraft width reduction (bug-icon slack absorption) applies at every md+ width, with no xl reset', () => {
  // v2.17.0 round 3 (tester-caught WebKit header-wrap defect, fixed via
  // App.tsx + scripts/check-header-layout.mjs): the icon's own footprint
  // (27px mouse / 44px coarse) has to come from somewhere in the
  // header-controls row or it wraps one line earlier with the icon on than
  // off (verified with a live Chromium + WebKit sweep, see CHANGELOG
  // 2.17.0). This is scoped to md (the only band where the row is tight)
  // and reset at xl (the row has slack again there) so a regression that
  // widens the scope — or drops the reset — doesn't silently reintroduce a
  // ON-vs-OFF mismatch outside the one band it was measured for.
  // The input's className interpolates a `tokenInputBugIconClawback` const
  // (computed once above the component's `return`, with the full mechanism
  // comment) rather than inlining the ternary — resolve that const's
  // bugReportEnabled-true value from source.
  const tokenInput = appSource.match(
    /const tokenInputBugIconClawback = bugReportEnabled\s*\n\s*\?\s*'([^']*)'/,
  )?.[1]
  assert.ok(tokenInput, 'App.tsx must declare the tokenInputBugIconClawback const')
  assert.match(
    tokenInput,
    /(?:^|\s)md:w-\[calc\(9rem-27px\)\](?:\s|$)/,
    'tokenDraft must cut 27px (the mouse-pointer bug icon width) from its md width',
  )
  assert.match(
    tokenInput,
    /(?:^|\s)md:pointer-coarse:w-\[calc\(9rem-44px\)\](?:\s|$)/,
    'tokenDraft must cut 44px (the coarse-pointer bug icon width) from its md width under pointer-coarse',
  )
  // Until the board filter row was docked into the header, the reduction
  // reset to w-36 at xl ("the row has slack again there"). With the filters
  // docked the header is tight at EVERY desktop width — the one-row threshold
  // now sits near 1920px — so a right-hand group 27px wider with the icon on
  // would wrap a row earlier than with it off. The clawback therefore has to
  // persist from md up; scripts/check-header-layout.mjs sweeps that threshold
  // ON vs OFF.
  assert.doesNotMatch(
    tokenInput,
    /(?:^|\s)(?:xl|2xl):w-/,
    'tokenDraft must NOT reset its width at xl/2xl — the bug icon would then cost a header row near the one-row threshold',
  )
})

test('tokenDraft placeholder is short enough to survive the bug-icon width clawback, in BOTH feature states', () => {
  // v2.17.0 round 4 (tester-caught clip, coarse pointer, 768-1100px,
  // feature ON): "api token" needed ~86-89px at 16px mono but this input's
  // inner width drops to ~84px once bugReportEnabled's clawback (see the
  // test above) shrinks it to 100px on a coarse pointer — a 2-5px clip.
  // "token" is unconditional (not inside the bugReportEnabled ternary)
  // precisely so the placeholder's own width is never a second,
  // feature-dependent variable in the ON==OFF header invariant: it must
  // read the same regardless of whether the clawback is active.
  assert.match(
    appSource,
    /placeholder="token"/,
    'tokenDraft placeholder must be the short "token" (not "api token", which clips once the bug-icon clawback shrinks the input)',
  )
  assert.doesNotMatch(
    appSource,
    /placeholder="api token"/,
    'the old, longer "api token" placeholder must not reappear',
  )
  // The accessible name stays fully descriptive — only the visible
  // placeholder shortened.
  const tokenInputBlock = appSource.slice(
    appSource.indexOf('placeholder="token"'),
    appSource.indexOf('placeholder="token"') + 400,
  )
  assert.match(
    tokenInputBlock,
    /aria-label="API token for mutating requests"/,
    'tokenDraft must keep its full, descriptive aria-label even though the placeholder shortened',
  )
})

// ---------------------------------------------------------------------------
// components/Column.tsx
// ---------------------------------------------------------------------------

test('Column is responsive (w-[85vw] below md, md:w-72 from md up) and snap-start', async (t) => {
  assert.ok(
    columnSource.includes('w-[85vw]'),
    'Column.tsx must declare the phone column width literal `w-[85vw]`',
  )
  assert.ok(
    columnSource.includes('md:w-72'),
    'Column.tsx must upgrade to `md:w-72` on desktop',
  )
  assert.match(
    columnSource,
    /\bsnap-start\b/,
    'Column.tsx must include `snap-start` so scroll snapping aligns to a column edge',
  )
  // GH #87 regression: v2.15.10 gave this element touch-action: pan-y and
  // Board.tsx's scroll container touch-action: pan-x. Per the touch-action
  // spec, the *effective* touch-action on a touched element is the
  // intersection of its own touch-action and every ancestor's — intersecting
  // pan-y (child) with pan-x (ancestor) resolves to none, which suppressed
  // ALL swiping (horizontal board scroll *and* vertical column scroll) on
  // touch devices. The fix drops both single-axis declarations entirely (the
  // browser's default touch-action: auto already lets each scroll container
  // claim whichever axis it actually scrolls) and uses overscroll-y-contain
  // instead, purely to stop vertical column scrolling from chaining to the
  // body — a non-conflicting, same-axis-only rule.
  assert.match(
    columnSource,
    /\boverscroll-y-contain\b/,
    'Column.tsx task list must include `overscroll-y-contain` so vertical scrolling does not chain to the page',
  )
  // The two Tailwind class names below are assembled from concatenated
  // string fragments rather than written out as a single contiguous literal,
  // because Tailwind v4's content scanner has no JS parser — it just scans
  // raw file bytes for candidate class names — so writing the banned names
  // out in full here (even inside a regex) would itself get scanned and emit
  // an unused utility into the compiled CSS.
  const bannedPanY = new RegExp('\\b' + 'touch-' + 'pan-y\\b')
  const bannedPanX = new RegExp('\\b' + 'touch-' + 'pan-x\\b')
  assert.doesNotMatch(
    columnSource,
    bannedPanY,
    'Column.tsx must not reintroduce touch-action: pan-y — intersected with Board.tsx\'s horizontal pan rule this resolves to touch-action: none and blocks all swiping (GH #87)',
  )
  assert.doesNotMatch(
    columnSource,
    bannedPanX,
    'Column.tsx must not carry touch-action: pan-x either — any single-axis touch-action here can conflict with Board.tsx\'s scroll container',
  )

  // The other half of the responsive contract: a card must never be able to
  // widen its column. These live as a subtest (not a new top-level `test(`)
  // because about.test.mjs counts top-level declarations and cross-checks them
  // against aboutContent.ts's "client tests" metric — see the note there.
  await t.test('TaskCard wraps long unbroken tokens instead of widening the column', () => {
    // Regression: a title consisting of one 59-char unspaced token
    // (AOV_BUILD_PROGRESS/TEST_REPORT/HANDOVER/CLAUDE.md/CHANGELOG) grew the
    // title <p> past the card, which grew the card past the DONE column, whose
    // `overflow-y-auto` list computes overflow-x:auto and so silently scrolled
    // sideways. Measured live at 1280px: the title <p> was 242px wide but
    // overflowed by 278px, and the DONE list was clientWidth 286 /
    // scrollWidth 543. Length alone was not the cause — control titles of
    // 45/52/79 chars with a longest token of 29 chars never overflowed.
    //
    // `break-words` (overflow-wrap:break-word) alone is insufficient: it does
    // not break a token that exceeds the line box in every engine, so
    // `[overflow-wrap:anywhere]` is required too. `overflow-wrap:anywhere`
    // uniquely also shrinks min-content size, which is what stops the card
    // from forcing the column wider. `break-all` would break the token as well
    // but discards the preference for breaking at spaces first, so it is not
    // used.
    const titleTag = taskCardSource.match(/<p\b[^>]*>/)?.[0]
    assert.ok(titleTag, 'TaskCard.tsx must render the title <p>')
    assert.match(
      titleTag,
      /\[overflow-wrap:anywhere\]/,
      'the title <p> must carry `[overflow-wrap:anywhere]` so one long unspaced token breaks inside the card',
    )
    assert.match(
      titleTag,
      /\bbreak-words\b/,
      'the title <p> must carry `break-words` so titles with spaces still break at spaces first',
    )

    // Task ids are unspaced tokens too — but an id is an IDENTIFIER, not prose,
    // and wrapping it was a regression. `overflow-wrap:anywhere` lowers the
    // element's min-content size; inside the header's flex row, where the span
    // had `min-width:auto` and `flex-shrink:1`, that let the span absorb nearly
    // all the shrink and collapse the 28-char `init-agent-investment-advisor`
    // into a ~30px sliver wrapped character-by-character over 11 lines (header
    // row 176px tall vs 21px for a normal card). 64 of 142 live cards had a
    // multi-line header id. The id must therefore stay on ONE line and
    // ellipsise, with the badge group pinned so it cannot be squeezed.
    const idTag = taskCardSource.match(/<span[^>]*>\s*\{task\.id\}/)?.[0]
    assert.ok(idTag, 'TaskCard.tsx must render the task id <span>{task.id}</span>')
    assert.match(
      idTag,
      /\btruncate\b/,
      'the task id <span> must carry `truncate` so an over-long id ellipsises on ONE line instead of wrapping',
    )
    assert.match(
      idTag,
      /min-w-\[4ch\]/,
      'the task id <span> must carry `min-w-[4ch]`: a readable floor, so the flex row cannot collapse it to a sliver',
    )
    assert.match(
      idTag,
      /\bflex-1\b/,
      'the task id <span> must carry `flex-1` so it claims the row rather than being squeezed by the badge group',
    )
    assert.doesNotMatch(
      idTag,
      /\[overflow-wrap:anywhere\]/,
      'the task id <span> must NOT carry `[overflow-wrap:anywhere]` — it lowers min-content and caused the sliver regression',
    )
    assert.match(
      idTag,
      /title=\{task\.id\}/,
      'the task id <span> must expose the full value via `title` since it can be ellipsised',
    )
    // v3.9.1 (option C): the header badge group is pinned (`shrink-0`) and
    // carries only priority + status. Project / milestone / estimate moved to
    // a wrapping footer row, so the old full-width-on-phones workaround is no
    // longer needed — and `sm:flex-nowrap` must never come back, because it
    // made a 10rem milestone chip overflow the card.
    const badgeGroup = taskCardSource.match(
      /<div className="([^"]*shrink-0[^"]*items-center gap-1\.5[^"]*)"/,
    )?.[1]
    assert.ok(badgeGroup, 'the card header must render a badge group')
    assert.match(
      badgeGroup,
      /\bshrink-0\b/,
      'the header badge group must carry `shrink-0` so it cannot squeeze the id',
    )
    assert.doesNotMatch(
      badgeGroup,
      /\bsm:flex-nowrap\b/,
      'the header badge group must never be pinned to one unshrinkable row',
    )
    assert.match(
      taskCardSource,
      /flex min-w-0 flex-wrap items-center gap-1\.5/,
      'project / milestone / estimate must live in a wrapping footer row',
    )

    assert.doesNotMatch(
      taskCardSource,
      /\bbreak-all\b/,
      'TaskCard.tsx must not use `break-all`: it breaks mid-word even when a space break was available',
    )

    // A 9th site, found by sweeping the live board rather than by reading the
    // drawer: the card's assigned_agent span. Measured 266px past its row at
    // 1280px (row 242px wide, span grew to 508px), and the row is a flex row
    // with no wrapping, so the card itself was pushed wider.
    //
    // An agent id is an IDENTIFIER, so the same correction as the header id
    // applies: it must stay on one line and ellipsise rather than wrap, or the
    // flex row shrinks it into a sliver. The full value stays reachable via
    // `title`, and the sibling issues badge is pinned with `shrink-0`.
    const agentCls = taskCardSource.match(
      /className="([^"]*)"[^>]*>\s*\{task\.assigned_agent\}/,
    )?.[1]
    assert.ok(agentCls, 'TaskCard.tsx must render the assigned_agent <span>')
    assert.match(
      agentCls,
      /\btruncate\b/,
      'the TaskCard assigned_agent <span> must carry `truncate`: an agent id is an identifier and must stay on ONE line',
    )
    assert.match(
      agentCls,
      /\bmin-w-0\b/,
      'the TaskCard assigned_agent <span> must carry `min-w-0` so the flex row cannot shrink it to a sliver',
    )
    assert.doesNotMatch(
      agentCls,
      /\[overflow-wrap:anywhere\]/,
      'the TaskCard assigned_agent <span> must NOT carry `[overflow-wrap:anywhere]`: it lowers min-content and invites the sliver regression',
    )
    assert.match(
      taskCardSource,
      /title=\{task\.assigned_agent\}/,
      'the assigned_agent <span> must expose the full value via `title` since it can be ellipsised',
    )
    assert.match(
      taskCardSource,
      /shrink-0 font-sans text-\[11px\] leading-4 tabular-nums text-warn/,
      'the card issues badge must carry `shrink-0` so it cannot squeeze the agent id',
    )
  })
})

// ---------------------------------------------------------------------------
// components/TaskSheet.tsx — the task detail drawer
// ---------------------------------------------------------------------------

// The same long-unbroken-token defect fixed on TaskCard was found on 8 more
// render sites in the drawer. Measured live at 1280px by injecting
// `AOV_BUILD_PROGRESS/TEST_REPORT/HANDOVER/CLAUDE.md/CHANGELOG_SUMMARY_AND_NOTES`
// (no hyphens, no spaces — slashes/underscores are not break opportunities) and
// comparing the text node's widest Range rect against the parent's content-box
// right edge. Overflows before the fix, in px:
//   id 213, title 405, project 81, assigned_agent 81,
//   description 270, stage_owners 99, log.agent_id 121, log.message 205.
//
// One systemic `p, span, h1…{overflow-wrap:anywhere}` rule was measured and
// REJECTED: it also re-wrapped unrelated badges that were fine (the status
// badge `BACKLOG` broke mid-word to 2 lines, 19px -> 34px tall, at normal
// content), because a global rule cannot tell a layout container from a leaf.
// So each site carries the class explicitly, mirroring the TaskCard fix.
test('TaskSheet wraps every unbroken-token render site (and not the nowrap ones)', async (t) => {
  // Each entry: a stable JSX pattern whose captured className is asserted. The
  // pattern matches the element even when the class is absent, so the assertion
  // below is what fails — the guard cannot pass vacuously.
  //
  // `kind` splits the two contracts. PROSE (title, description, log message,
  // raw error text) must WRAP: one long unspaced token would otherwise paint
  // outside the drawer. IDENTIFIERS (task id, project slug, agent ids) must NOT
  // wrap — they must stay on ONE line and ellipsise, because wrapping lowers
  // min-content size and a flex row will then shrink the element into a sliver.
  // That is exactly the 2.3.8 regression: `init-agent-investment-advisor`
  // collapsed to 30px wide, wrapped character-by-character over 11 lines.
  const SITES = [
    ['id', /className="([^"]*)"[^>]*>\s*\{task\.id\}/, 213, 'identifier'],
    ['title', /className="([^"]*)"[^>]*>\s*\{decodeStored\(task\.title\)\}/, 405, 'prose'],
    ['project', /className="([^"]*)"[^>]*>\s*\{task\.project\}/, 81, 'identifier'],
    ['assigned_agent', /className="([^"]*)"[^>]*>\s*\{task\.assigned_agent\}/, 81, 'identifier'],
    ['description', /className="([^"]*)"[^>]*>\s*\{decodeStored\(task\.description\)/, 270, 'prose'],
    ['stage_owners', /className="([^"]*)"[^>]*>\s*\{formatStageOwners\(task\.stage_owners\)\}/, 99, 'identifier'],
    ['log.agent_id', /className="([^"]*)"[^>]*>\s*\{log\.agent_id\}/, 121, 'identifier'],
    ['log.message', /className="([^"]*)"[^>]*>\s*\{decodeStored\(log\.message\)\}/, 205, 'prose'],
  ]

  let verified = 0
  for (const [name, pattern, measuredOverflowPx, kind] of SITES) {
    const cls = taskSheetSource.match(pattern)?.[1]
    assert.ok(
      cls,
      `TaskSheet.tsx must still render the \`${name}\` element (pattern ${pattern}) — ` +
        'if this node was renamed, update this guard rather than dropping the site',
    )
    if (kind === 'prose') {
      assert.match(
        cls,
        /\[overflow-wrap:anywhere\]/,
        `TaskSheet \`${name}\` is prose and must carry \`[overflow-wrap:anywhere]\`: it overflowed by ${measuredOverflowPx}px ` +
          'at 1280px with one long unspaced token, because `anywhere` (unlike `break-word`) also shrinks ' +
          "the element's min-content size",
      )
      assert.match(
        cls,
        /\bbreak-words\b/,
        `TaskSheet \`${name}\` must also carry \`break-words\` so content with spaces breaks at spaces first`,
      )
    } else {
      assert.match(
        cls,
        /\btruncate\b/,
        `TaskSheet \`${name}\` is an IDENTIFIER (overflowed ${measuredOverflowPx}px before the fix) and must carry \`truncate\` ` +
          'so it stays on ONE line and ellipsises instead of wrapping',
      )
      assert.match(
        cls,
        /\bmin-w-0\b/,
        `TaskSheet \`${name}\` must carry \`min-w-0\`: in a flex row, \`min-width:auto\` lets it be squeezed into a sliver`,
      )
      assert.doesNotMatch(
        cls,
        /\[overflow-wrap:anywhere\]/,
        `TaskSheet \`${name}\` must NOT carry \`[overflow-wrap:anywhere]\`: wrapping an identifier lowers min-content and caused the sliver regression`,
      )
    }
    verified += 1
  }
  assert.equal(verified, 8, 'all 8 measured drawer sites must be covered by this guard')

  // Every identifier site must also expose its full value, since it ellipsises.
  // The tooltip may carry a label prefix (e.g. `Project: ${task.project}`), so
  // match the interpolated expression rather than the whole attribute value.
  for (const [name, pattern, , kind] of SITES) {
    if (kind !== 'identifier') continue
    const expr = { id: 'task\\.id', project: 'task\\.project', assigned_agent: 'task\\.assigned_agent',
      stage_owners: 'formatStageOwners\\(task\\.stage_owners\\)', 'log.agent_id': 'log\\.agent_id' }[name]
    assert.match(
      taskSheetSource,
      new RegExp(`title=\\{[^}]*${expr}[^}]*\\}`),
      `TaskSheet \`${name}\` must expose the full value via \`title\` because it can be ellipsised`,
    )
  }

  // The timestamp that shares the log-agent flex row must be pinned, or it can
  // squeeze the agent badge instead.
  assert.match(
    taskSheetSource,
    /shrink-0 font-mono text-\[10px\] tabular-nums text-ink/,
    'the log timestamp must carry `shrink-0` so it cannot squeeze the agent id',
  )

  // `break-all` would also stop the overflow but breaks mid-word even when a
  // space break was available, so it must not be used as the fix.
  assert.doesNotMatch(
    taskSheetSource,
    /\bbreak-all\b/,
    'TaskSheet.tsx must not use `break-all`',
  )

  // The other end of the same class of bug: a node that renders a raw thrown
  // message. `err.message` is arbitrary text — it can be one unbroken
  // path/URL/identifier — and this `p` sits in a `p-4` box with no clipping,
  // so an unbroken message painted past the form edge. The log composer is
  // hidden at the owner's request (commented out, not deleted), so this
  // asserts the kept code inside that hidden block stays wrap-safe.
  const hiddenComposers = [...taskSheetSource.matchAll(/\{\/\*[\s\S]*?\*\/\}/g)]
    .map((m) => m[0])
    .find((c) => c.includes('Comment composer and log composer hidden'))
  assert.ok(hiddenComposers, 'TaskSheet.tsx must keep the hidden composer block')
  const submitErr = hiddenComposers.match(
    /className="([^"]*)"[^>]*>\{error\}/,
  )?.[1]
  assert.ok(submitErr, 'the hidden log composer must keep {error && <p>{error}</p>}')
  assert.match(
    submitErr,
    /\[overflow-wrap:anywhere\]/,
    'the failed-submit error <p> must carry `[overflow-wrap:anywhere]` for a raw unbroken message',
  )
  assert.match(
    submitErr,
    /\bbreak-words\b/,
    'the failed-submit error <p> must also carry `break-words` for messages with spaces',
  )

  // The one drawer node that must NOT be wrapped: the metadata <pre> already
  // scrolls itself (`overflow-auto`), and wrapping it would reformat JSON.
  const preTag = taskSheetSource.match(/<pre className="([^"]*)">/)?.[1]
  assert.ok(preTag, 'TaskSheet.tsx must render the metadata <pre>')
  assert.match(preTag, /\boverflow-auto\b/, 'the metadata <pre> must keep scrolling itself')
  assert.doesNotMatch(
    preTag,
    /overflow-wrap/,
    'the metadata <pre> must NOT be wrapped: it scrolls, and wrapping would reformat the JSON',
  )

  // An already-`truncate` node keeps nowrap and is clipped, so wrapping it would
  // replace an ellipsis with a wrapped (taller) box.
  await t.test('nowrap/truncate nodes are left to ellipsis', () => {
    for (const cls of [...taskSheetSource.matchAll(/className="([^"]*\btruncate\b[^"]*)"/g)].map((m) => m[1])) {
      assert.doesNotMatch(
        cls,
        /overflow-wrap/,
        `a \`truncate\` node in TaskSheet must not gain overflow-wrap: nowrap already wins, and the point of truncate here is the ellipsis (${cls})`,
      )
    }
  })
})

// ---------------------------------------------------------------------------
// components/ErrorBoundary.tsx
// ---------------------------------------------------------------------------

test('ErrorBoundary wraps a raw thrown message so it cannot paint outside the boundary', () => {
  // This node renders `error.message` verbatim — an arbitrary thrown string,
  // which may be a single unbroken path/URL/identifier. It sits inside a
  // `p-4` box with no overflow clipping, so an unbroken message painted past
  // the panel edge.
  const msgTag = errorBoundarySource.match(
    /<p className="([^"]*)">\s*\{this\.state\.error\.message\}/,
  )?.[1]
  assert.ok(msgTag, 'ErrorBoundary.tsx must render {this.state.error.message}')
  assert.match(
    msgTag,
    /\[overflow-wrap:anywhere\]/,
    'the error message <p> must carry `[overflow-wrap:anywhere]` for a raw unbroken token',
  )
  assert.match(
    msgTag,
    /\bbreak-words\b/,
    'the error message <p> must also carry `break-words` for messages with spaces',
  )
})

// ---------------------------------------------------------------------------
// components/Board.tsx
// ---------------------------------------------------------------------------

test('Board scroll container snaps horizontally and scrolls x (snap-x, scroll-pl-4, overflow-x-auto)', () => {
  const scrollContainer = boardSource.match(/<div\b[^>]*ref=\{scrollRef\}[^>]*>/)?.[0]
  assert.ok(scrollContainer, 'Board.tsx must render the scroll container via ref={scrollRef}')
  assert.match(
    scrollContainer,
    /\bsnap-x\b/,
    'the horizontal scroll container must include `snap-x`',
  )
  assert.match(
    scrollContainer,
    /\bscroll-pl-4\b/,
    'the horizontal scroll container must include `scroll-pl-4` so the first column snaps with the padding',
  )
  assert.match(
    scrollContainer,
    /\boverflow-x-auto\b/,
    'the horizontal scroll container must include `overflow-x-auto`',
  )
  assert.match(
    scrollContainer,
    /\bsnap-proximity\b/,
    'the horizontal scroll container must include `snap-proximity`',
  )
  // GH #87 regression — see the matching note in the Column.tsx test above:
  // touch-action: pan-x here, intersected with Column.tsx's former
  // touch-action: pan-y, resolved to an effective touch-action: none and
  // blocked all touch swiping/scrolling. overscroll-x-contain replaces it: it
  // only stops the board's own horizontal scroll from chaining up to a parent
  // scroller (which, left unchecked, is one way an edge swipe can get
  // reinterpreted as iOS's back/forward navigation gesture), and it does not
  // constrain which axis can pan.
  assert.match(
    scrollContainer,
    /\boverscroll-x-contain\b/,
    'the horizontal scroll container must include `overscroll-x-contain` to discourage its scroll from chaining into iOS edge-swipe navigation',
  )
  // See the matching note in the Column.tsx test above: these are assembled
  // from concatenated string fragments, not written out as a contiguous
  // literal, so Tailwind v4's text-based content scanner can't pick up the
  // banned class names and emit them as unused utilities in the compiled CSS.
  const bannedPanX = new RegExp('\\b' + 'touch-' + 'pan-x\\b')
  const bannedPanY = new RegExp('\\b' + 'touch-' + 'pan-y\\b')
  assert.doesNotMatch(
    scrollContainer,
    bannedPanX,
    'the horizontal scroll container must not reintroduce touch-action: pan-x — intersected with Column.tsx\'s vertical pan rule this resolves to touch-action: none and blocks all swiping (GH #87)',
  )
  assert.doesNotMatch(
    scrollContainer,
    bannedPanY,
    'the horizontal scroll container must not carry touch-action: pan-y either — any single-axis touch-action here can conflict with Column.tsx\'s scroll container',
  )
})

test('Board layout stretches vertically and tightens mobile padding (GH #99)', () => {
  assert.match(
    boardSource,
    /className="board-root relative flex h-full min-w-0 flex-1 items-stretch"/,
    'Board container must use items-stretch so columns extend to bottom',
  )
  assert.match(
    boardSource,
    /p-2 pb-2 sm:p-4/,
    'Board scroll container must use compact mobile padding to reclaim vertical space',
  )
  // v3.2.3 (GH #103 follow-up, round 1): the "avoid artificial 5rem padding"
  // contract this test originally guarded against is deliberately reverted
  // here, now keyed on `pointer-coarse:` + `max-md:` rather than a bare
  // width breakpoint (CLAUDE.md's touch-ergonomics convention) so a mouse
  // window resized under 768px — no floating toolbar — doesn't get 80px of
  // dead scroll space. See index.css's `.app-shell` comment for the
  // dvh-vs-lvh reasoning this padding depends on.
  assert.match(
    columnSource,
    /max-md:pointer-coarse:pb-\[calc\(5rem\+env\(safe-area-inset-bottom,0px\)\)\]/,
    'Column cards scroll container must reserve safe-area + ~5rem of bottom scroll room on coarse pointers below md, for iOS Safari\'s floating toolbar',
  )
  assert.match(
    columnSource,
    /flex h-full w-\[85vw\]/,
    'Column must carry h-full so it fills the scroller height',
  )
  assert.match(
    cssSource,
    /font-family:\s*var\(--font-sans\)\s*!important/,
    'index.css must apply proportional font-sans to coarse pointer form controls with !important',
  )
})

// ---------------------------------------------------------------------------
// index.css
// ---------------------------------------------------------------------------

test('index.css overrides .h-screen inside @supports (height:100dvh)', () => {
  assert.match(
    cssSource,
    /@supports\s*\(\s*height:\s*100dvh\s*\)\s*\{[\s\S]*?\.h-screen\s*\{[\s\S]*?height:\s*100dvh/,
    'index.css must contain an `@supports (height:100dvh)` block that overrides `.h-screen` with `height: 100dvh` (100vh overflows under mobile URL bars)',
  )
})

// The 100dvh override stays on `.h-screen` (shell + TaskSheet); nothing may
// force the large viewport (lvh) or pin the shell with position: fixed.
test('index.css: .h-screen is 100dvh; no lvh and no fixed/inset app shell', () => {
  assert.match(cssSource, /@supports\s*\(\s*height:\s*100dvh\s*\)\s*\{[\s\S]*?\.h-screen\s*\{[\s\S]*?height:\s*100dvh/)
  assert.doesNotMatch(cssSource, /100lvh/, 'forcing the large viewport clips content behind a visible URL bar outside the phone layout')
  assert.doesNotMatch(cssSource, /\.app-shell\s*\{[^}]*position:\s*fixed/, 'the shell must not be position: fixed')
  assert.doesNotMatch(cssSource, /\.app-shell\s*\{[^}]*inset:/, 'the shell must not be pinned with inset')
})

test('outside the phone layout html/body never scroll: overflow hidden both axes, no page overscroll', () => {
  const idx = cssSource.search(/^html,\s*\nbody\s*\{\s*\n\s*overflow:/m)
  assert.ok(idx >= 0, 'index.css must declare `html, body { overflow: hidden; ... }`')
  const block = cssSource.slice(idx, cssSource.indexOf('}', idx) + 1)
  assert.match(block, /overflow:\s*hidden/)
  assert.match(block, /overscroll-behavior:\s*none/, 'no rubber-band of the whole page')
})

test('TaskSheet\'s fixed <aside> does not carry app-shell and keeps its header clear of the status bar', () => {
  const asideTag = taskSheetSource.match(/<aside\b[\s\S]{0,800}?\}\s*>/)?.[0] ?? ''
  assert.ok(asideTag, 'TaskSheet.tsx must render the <aside> element')
  assert.doesNotMatch(
    asideTag,
    /app-shell/,
    'TaskSheet\'s <aside> must NOT carry app-shell — it is a fixed panel that must stay within the visible (dvh) area, not grow to the large (lvh) viewport',
  )
  assert.match(asideTag, /pt-\[env\(safe-area-inset-top,0px\)\]/, 'TaskSheet\'s top-0 <aside> must pad for the top safe-area inset')
})

test('index.css disables WebKit\'s text autosizer so explicit text-* sizes are not inflated', () => {
  assert.match(
    cssSource,
    /-webkit-text-size-adjust:\s*100%/,
    'index.css must set -webkit-text-size-adjust: 100% to stop iOS Safari inflating prose text in narrow columns',
  )
  assert.match(
    cssSource,
    /(?<!-webkit-)text-size-adjust:\s*100%/,
    'index.css must also set the standard (non-prefixed) text-size-adjust: 100%',
  )
})

// v3.2.4 (GH #103 follow-up): v3.2.3 put `touch-action: pan-x pan-y` on
// html/body/#root only, and pinch-zoom still worked on a real iPhone.
// touch-action is NOT inherited, and WebKit resets the effective value to
// `auto` at every scroll container (it intersects only up to the nearest
// ancestor with a default touch behavior) — every card sits inside two
// (.board-scroll, the column list), so the root rule never reached them.
// The rule must therefore hit EVERY element via the universal selector.
test('index.css applies touch-action: pan-x pan-y to EVERY element (universal), not just the root', () => {
  const idx = cssSource.search(/^\*,\s*\n\*::before,\s*\n\*::after\s*\{/m)
  assert.ok(idx >= 0, 'index.css must declare a top-level `*, *::before, *::after` rule')
  const block = cssSource.slice(idx, cssSource.indexOf('}', idx) + 1)
  assert.match(
    block,
    /touch-action:\s*pan-x pan-y\s*;/,
    'the universal rule must carry `touch-action: pan-x pan-y` — omitting pinch-zoom blocks pinch and double-tap zoom while keeping both scroll axes',
  )
  // Single-axis values would, per the GH #87 intersection rule, knock out
  // the other scroll axis for every scroller in the app.
  assert.doesNotMatch(block, /touch-action:\s*pan-x\s*;/, 'must not be single-axis pan-x (kills vertical scrolling)')
  assert.doesNotMatch(block, /touch-action:\s*pan-y\s*;/, 'must not be single-axis pan-y (kills the horizontal column scroll)')
})

test('index.css never re-enables zoom via touch-action: manipulation / auto / pinch-zoom', () => {
  // `manipulation` = pan-x pan-y PLUS pinch-zoom; v3.2.3 set it on
  // buttons/inputs/links, re-allowing pinch for any gesture starting on one.
  assert.doesNotMatch(cssSource, /touch-action:\s*manipulation/, 'manipulation includes pinch-zoom')
  assert.doesNotMatch(cssSource, /touch-action:\s*auto/, 'auto includes pinch-zoom')
  assert.doesNotMatch(cssSource, /touch-action:[^;]*pinch-zoom/, 'no rule may grant pinch-zoom')
  const twTouchUtility = new RegExp('\\b' + 'touch-' + '(auto|manipulation|pinch-zoom)\\b')
  for (const [name, src] of [['App.tsx', appSource], ['Board.tsx', boardSource], ['Column.tsx', columnSource], ['TaskSheet.tsx', taskSheetSource]]) {
    assert.doesNotMatch(src, twTouchUtility, `${name} must not use a Tailwind touch-* utility that grants pinch-zoom`)
  }
})

// ---------------------------------------------------------------------------
// Banned visual patterns across all client TS/TSX source
// ---------------------------------------------------------------------------

// Banned tokens are assembled from fragments on purpose: this test file itself
// must not contain the literal banned strings.
const BANNED_PATTERNS = [
  { name: 'shad' + 'ow-', re: new RegExp('shad' + 'ow-', 'i') },
  { name: 'rounded' + '-full', re: new RegExp('rounded' + '-full', 'i') },
  { name: 'In' + 'ter', re: new RegExp('\\bIn' + 'ter\\b', 'i') },
  { name: 'Rob' + 'oto', re: new RegExp('\\bRob' + 'oto\\b', 'i') },
]

function collectTsSources(dir) {
  const out = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...collectTsSources(full))
    else if (entry.isFile() && (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')))
      out.push(full)
  }
  return out
}

test('client .ts/.tsx source stays free of banned visual patterns', () => {
  const files = collectTsSources(CLIENT_SRC)
  assert.ok(files.length > 0, 'expected to discover client TS/TSX sources')
  for (const file of files) {
    const source = readFileSync(file, 'utf8')
    for (const { name, re } of BANNED_PATTERNS) {
      assert.doesNotMatch(
        source,
        re,
        `${file.includes(CLIENT_SRC) ? file.slice(CLIENT_SRC.length + 1) : file} must not contain the banned visual pattern \`${name}\``,
      )
    }
  }
})

// ---------------------------------------------------------------------------
// TaskSheet mobile layout — MOB-6
//
// On a short viewport the sheet's four flex children all competed for height and
// the description region (the only child that could shrink) collapsed to a few
// lines, or to zero with the keyboard open. The fix pins a minimum on that
// region AND lets the sheet itself scroll, because a minimum alone pushes the
// bottom composer past the `fixed` aside's edge where it is unreachable.
//
// Assertions are token-based, not whole-className matches: an earlier revision
// of this block pinned the exact string and thereby locked in a real bug (a bare
// `flex` had been added to the region, which made it a flex ROW and laid the
// Description / Assignment / Comments / Agent Log sections out side by side).
// Token checks assert the property, so an incidental class cannot pass.
//
// These are source-contract assertions: they read the real component off disk.
// ---------------------------------------------------------------------------

// Split a className into its individual utility tokens.
const tokensOf = (cls) => cls.split(/\s+/).filter(Boolean)

test('TaskSheet description region stacks its sections and cannot be squeezed away', () => {
  // The region is the only div carrying all three of these.
  const region = [...taskSheetSource.matchAll(/className="([^"]*)"/g)]
    .map((m) => m[1])
    .find((cls) => {
      const t = tokensOf(cls)
      return t.includes('flex-1') && t.includes('overflow-y-auto') && t.includes('space-y-4')
    })
  assert.ok(
    region,
    'TaskSheet must render a content region combining `flex-1 overflow-y-auto space-y-4`',
  )

  const tokens = tokensOf(region)

  // The floor: without it the region collapses to a few lines on short viewports.
  const floor = tokens.find((t) => /^min-h-(\[\d+(px|rem)\]|\d+)$/.test(t))
  assert.ok(
    floor,
    `the content region needs a \`min-h-\` floor or it collapses on short viewports (got: ${region})`,
  )
  const px = floor.includes('[')
    ? (floor.includes('px') ? Number(floor.match(/\[(\d+)px\]/)[1]) : Number(floor.match(/\[(\d+)rem\]/)[1]) * 16)
    : Number(floor.replace('min-h-', '')) * 4 // Tailwind numeric scale = 0.25rem
  assert.ok(
    px >= 140,
    `the region floor must keep the heading plus ~4 lines visible: >=140px (got ${floor} = ${px}px)`,
  )

  // A bare `flex` here turns the region into a flex ROW: the sections then sit
  // side by side in a narrow strip instead of stacking. `flex-col` is fine;
  // bare `flex` is not.
  assert.ok(
    !tokens.includes('flex') || tokens.includes('flex-col'),
    'the content region must NOT carry a bare `flex` (that makes it a flex row and lays the sections out side by side); use `flex-col` or no flex at all',
  )
})

test('TaskSheet <aside> scrolls when its fixed children exceed the viewport', () => {
  const aside = taskSheetSource.match(/<aside\b[\s\S]{0,800}?\}\s*>/)?.[0]
  assert.ok(aside, 'TaskSheet.tsx must render the <aside> element')

  const tokens = aside
    .split(/className=\{?\[?/)
    .flatMap((chunk) => [...chunk.matchAll(/'([^']+)'/g)].map((m) => m[1]))
    .join(' ')
    .split(/\s+/)
    .filter(Boolean)

  assert.ok(
    tokens.includes('overflow-y-auto'),
    'the <aside> must be scrollable — a min-height on the region without this clips the bottom composer off-screen',
  )
  assert.ok(
    tokens.includes('overscroll-contain'),
    'the <aside> must use `overscroll-contain` so sheet scrolling cannot chain to the page and collapse the iOS URL bar',
  )
  assert.ok(
    tokens.includes('h-screen') || tokens.includes('h-dvh'),
    'the <aside> must use `h-screen`/`h-dvh` (index.css upgrades h-screen to 100dvh) rather than `h-full`, which can resolve to the URL-bar-hidden height',
  )
  // Same failure mode as the region bug, one level up: if the aside ever lost
  // `flex-col` it would become a flex ROW and lay the header, region and both
  // composers side by side across the viewport.
  assert.ok(
    !tokens.includes('flex') || tokens.includes('flex-col'),
    'the <aside> must carry `flex-col` alongside `flex` — without it the sheet lays out as a row',
  )
  // The scroll-reset effect is inert unless the aside actually carries the ref.
  assert.match(
    aside,
    /ref=\{sheetRef\}/,
    'the <aside> must carry `ref={sheetRef}`, or the MOB-6 scroll reset has nothing to act on',
  )
})

test('TaskSheet header is pinned, and the hidden composers left no pinned footer behind', () => {
  // Select each element by its token set rather than by an anchor + distance
  // window. An earlier revision anchored on a nearby attribute with a character
  // window, which is fragile in both directions: too tight and the element's own
  // className falls outside it; too wide and a NEIGHBOURING element's `shrink-0`
  // satisfies the assertion. Token sets are unambiguous.
  //
  // The comment and log composers used to be pinned below the region (both
  // `shrink-0 border-t`). They are hidden at the owner's request: commented
  // out, not deleted. Commented JSX never renders, so the live sheet is the
  // source minus its {/* */} blocks, and the kept forms are asserted inside
  // the hidden block so a restore keeps their pinning.
  const jsxComments = [...taskSheetSource.matchAll(/\{\/\*[\s\S]*?\*\/\}/g)].map((m) => m[0])
  const liveSheet = taskSheetSource.replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
  const classTokens = (src) => [...src.matchAll(/className="([^"]*)"/g)].map((m) => tokensOf(m[1]))
  const live = classTokens(liveSheet)
  const find = (all, pred, label) => {
    const hit = all.filter(pred)
    assert.equal(
      hit.length,
      1,
      `expected exactly one ${label} in TaskSheet.tsx, found ${hit.length} — the selector is ambiguous, so this test must be updated`,
    )
    return hit[0]
  }

  const header = find(
    live,
    (t) => t.includes('shrink-0') && t.includes('border-b'),
    'sheet header (shrink-0 + border-b)',
  )
  assert.ok(header.includes('shrink-0'), 'the sheet header must carry `shrink-0`')

  // No pinned footer bar may be left live: the region fills the sheet.
  assert.equal(
    live.filter((t) => t.includes('shrink-0') && t.includes('border-t')).length,
    0,
    'no pinned composer/footer (shrink-0 + border-t) may render while the composers are hidden',
  )
  const region = find(
    live,
    (t) => t.includes('flex-1') && t.includes('overflow-y-auto') && t.includes('space-y-4'),
    'content region (flex-1 + overflow-y-auto + space-y-4)',
  )
  // v3.2.3 (GH #103 follow-up, round 1): the sheet's LOWEST element needs —
  // like BugReportDialog's submit footer — safe-area clearance above iOS
  // Safari's floating bottom toolbar. With the composers hidden that is the
  // content region.
  assert.ok(
    region.includes('pb-[calc(1rem_+_env(safe-area-inset-bottom))]'),
    'the content region (now the lowest element) must carry the same safe-area bottom padding as BugReportDialog\'s pinned footer',
  )

  // The kept (hidden) composers still carry their pinning for a restore.
  const hidden = jsxComments.find((c) => c.includes('Comment composer and log composer hidden'))
  assert.ok(hidden, 'the hidden composer block must be kept')
  const kept = classTokens(hidden)
  const comment = find(
    kept,
    (t) => t.includes('shrink-0') && t.includes('pb-2') && t.includes('border-t'),
    'hidden comment composer (shrink-0 + border-t + pb-2)',
  )
  const log = find(
    kept,
    (t) => t.includes('shrink-0') && t.includes('border-t') && !t.includes('pb-2'),
    'hidden log composer (shrink-0 + border-t, no pb-2)',
  )
  assert.ok(comment.includes('shrink-0'), 'the kept comment composer must carry `shrink-0`')
  assert.ok(
    log.includes('pb-[calc(1rem_+_env(safe-area-inset-bottom))]'),
    'the kept log composer keeps its safe-area padding for a restore',
  )
})

test('TaskSheet resets its scroll offset when a different card is opened', () => {
  assert.match(
    taskSheetSource,
    /use(Effect|LayoutEffect)\(\(\) => \{[\s\S]*?scrollTop = 0[\s\S]*?\}, \[task\?\.id\]\)/,
    'a now-scrollable sheet must reset scrollTop when the open task changes, otherwise a newly opened card renders mid-panel',
  )
})

// ---------------------------------------------------------------------------
// components/About.tsx
// ---------------------------------------------------------------------------

// v3.2.3 (GH #103 follow-up, round 1): same floating-toolbar clearance as
// Column.tsx/About.tsx — Portfolio also sits inside the `.app-shell`.
test('Portfolio scroll container reserves bottom clearance for the floating toolbar', () => {
  const scrollContainer = portfolioSource.match(/<div className="([^"]*overflow-auto[^"]*)">/)?.[1]
  assert.ok(scrollContainer, 'Portfolio.tsx must render an overflow-auto scroll container')
  assert.match(
    scrollContainer,
    /max-md:pointer-coarse:pb-\[calc\(5rem\+env\(safe-area-inset-bottom,0px\)\)\]/,
    'Portfolio.tsx scroll container must reserve safe-area + ~5rem of bottom scroll room on coarse pointers below md',
  )
})

test('About page responsive layout invariants', async (t) => {
  await t.test('About scroll container uses overflow-x-hidden', () => {
    // The class list is matched on its own rather than as the tag's only
    // attribute: the container also carries a ref, so pinning the whole
    // opening tag would break on an unrelated attribute being added.
    const scrollContainer = aboutSource.match(/className="([^"]*overflow-y-auto[^"]*)"/)?.[1]
    assert.ok(scrollContainer, 'About.tsx must render an overflow-y-auto scroll container')
    assert.match(
      scrollContainer,
      /\boverflow-x-hidden\b/,
      'About.tsx scroll container must include `overflow-x-hidden` to prevent horizontal clipping',
    )
    // v3.2.3 (GH #103 follow-up, round 1): same floating-toolbar clearance
    // as Column.tsx/Portfolio.tsx.
    assert.match(
      scrollContainer,
      /max-md:pointer-coarse:pb-\[calc\(5rem\+env\(safe-area-inset-bottom,0px\)\)\]/,
      'About.tsx scroll container must reserve safe-area + ~5rem of bottom scroll room on coarse pointers below md',
    )
  })

  await t.test('About caps its page width on the outer container, not the article', () => {
    // Until v3.5.0 the article itself was capped at `max-w-3xl` inside a
    // `justify-center` flex wrapper. That left a 768px column of text between
    // two wide empty margins — the "wasted space" this release was reported
    // for. The cap now lives once, on the outer container, and the article is
    // the flexible column beside the wide-screen chapter rail.
    // Since v3.6.0 the cap is `.about-shell` in index.css rather than a flat
    // Tailwind `max-w-[…]`, because it has to be computed: the reading measure
    // PLUS the chapter rail, so the rail does not come out of the text.
    const container = aboutSource.match(/className="(about-shell[^"]*)"/)?.[1]
    assert.ok(container, 'About.tsx must cap its page width on one .about-shell container')
    assert.match(container, /\bmx-auto\b/, 'the shell must stay centred')
    assert.match(container, /\bw-full\b/, 'the container must fill the width it is given')
    assert.doesNotMatch(
      container,
      /\bmax-w-\[/,
      'a flat cap here is what made the rail eat the reading column (v3.5.x)',
    )

    const articleTag = aboutSource.match(/<article className="([^"]*)">/)?.[1]
    assert.ok(articleTag, 'About.tsx must render an <article> element')
    assert.match(articleTag, /\bmin-w-0\b/, 'About article must include `min-w-0`')
    assert.match(articleTag, /\bflex-1\b/, 'About article must include `flex-1`')
    assert.doesNotMatch(
      articleTag,
      /\bmax-w-/,
      'the article must not re-cap its own width — the outer container owns that',
    )
  })

  await t.test('the wide-screen chapter rail cannot squeeze the reading column', () => {
    const rail = aboutSource.match(/<nav[^>]*className="about-rail ([^"]*)"/)?.[1]
    assert.ok(rail, 'About.tsx must render the .about-rail chapter list')
    assert.match(rail, /\bflex-none\b/, 'the rail is a fixed-width gutter, never a flex victim')
    assert.match(rail, /\bw-\[\d/, 'the rail must declare an explicit width')
  })

  await t.test('About grid items in orchestrator skill carry min-w-0', () => {
    const skillGrid = aboutSource.match(/<div className="mt-3 grid gap-3 sm:grid-cols-2">([\s\S]*?)<\/div>\s*<\/section>/)?.[1]
    assert.ok(skillGrid, 'About.tsx must render the orchestrator skill grid')
    const gridItems = [...skillGrid.matchAll(/<div className="([^"]*)">\s*<div[^>]*>\s*(?:Install|Enforces)/g)]
    assert.equal(gridItems.length, 2, 'must find Install and Enforces cards in orchestrator skill grid')
    for (const match of gridItems) {
      assert.match(
        match[1],
        /\bmin-w-0\b/,
        `orchestrator skill card (${match[1]}) must carry \`min-w-0\` to prevent pre/code overflow blowout`,
      )
    }
  })

  await t.test(
    'About strict engine capabilities container uses responsive flex stacking (divide-y divide-line, flex-col sm:flex-row)',
    () => {
      const engineSection = aboutSource.match(/<section id="strict-engine"[\s\S]*?<\/section>/)?.[0]
      assert.ok(engineSection, 'About.tsx must render #strict-engine section')
      assert.match(
        engineSection,
        /className="[^"]*\bdivide-y\b[^"]*\bdivide-line\b[^"]*"/,
        'capabilities container must carry `divide-y divide-line`',
      )
      assert.match(
        engineSection,
        /className="[^"]*\bflex\b[^"]*\bflex-col\b[^"]*\bsm:flex-row\b[^"]*"/,
        'capability row must carry `flex flex-col sm:flex-row` for responsive stacking',
      )
    },
  )
})


// ---------------------------------------------------------------------------
// v3.2.4 PHONE LAYOUT (touch AND below md): the DOCUMENT scrolls, so iOS
// Safari renders content behind its translucent floating toolbar like a
// normal website. Any shell with internal scrollers stopped at the toolbar's
// top edge on a real iPhone (3.2.3's lvh shell, then a fixed inset:0 shell).
// ---------------------------------------------------------------------------

const PHONE_MQ = /@media \(max-width: 47\.99rem\) and \(pointer: coarse\) \{/
function phoneBlock() {
  const idx = cssSource.search(PHONE_MQ)
  assert.ok(idx >= 0, 'index.css must contain the phone-layout media block')
  // the block ends at the first "\n}\n" at column 0 after its start
  return cssSource.slice(idx, cssSource.indexOf('\n}\n', idx) + 2)
}
function rule(block, selector) {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const m = block.match(new RegExp('(?:^|[\\s,])' + esc + '\\s*(?:,[^{]*)?\\{([^}]*)\\}', 'm'))
  assert.ok(m, `phone block must have a rule for ${selector}`)
  return m[1]
}

test('phone layout query matches Tailwind max-md:pointer-coarse and lib/scrollLock.ts', () => {
  phoneBlock()
  const lockSrc = readFileSync(join(dirname(CSS_PATH), 'lib', 'scrollLock.ts'), 'utf8')
  assert.match(lockSrc, /PHONE_LAYOUT_QUERY = '\(max-width: 47\.99rem\) and \(pointer: coarse\)'/)
})

test('phone layout: html is the vertical scroller; body/#root grow and are not scroll containers', () => {
  const block = phoneBlock()
  const html = rule(block, 'html')
  assert.match(html, /overflow-y:\s*auto/)
  assert.match(html, /overflow-x:\s*hidden/)
  assert.match(html, /height:\s*auto/)
  const body = rule(block, 'body')
  assert.match(body, /overflow:\s*visible/, 'a scrolling body would capture sticky positioning (the 3.2.3 failure mode)')
  assert.match(body, /height:\s*auto/)
  assert.match(block, /body\s*\{\s*overflow-x:\s*clip;/, 'body clips sideways with clip (no scroll container), not hidden')
})

test('phone layout: sticky header, non-sticky while the controls are open', () => {
  const block = phoneBlock()
  const header = rule(block, '.app-header')
  assert.match(header, /position:\s*sticky/)
  assert.match(header, /top:\s*0/)
  assert.match(block, /\.app-header\[data-controls-open='true'\]\s*\{\s*position:\s*relative;/)
  assert.match(appSource, /data-controls-open=\{headerOpen \? 'true' : 'false'\}/)
  assert.match(appSource, /className="app-header /)
})

test('phone layout: columns grow to full height (no internal vertical scroll); board strip stays horizontal', () => {
  const block = phoneBlock()
  const list = rule(block, '.column-list')
  assert.match(list, /overflow:\s*visible/)
  assert.match(list, /flex:\s*none/)
  for (const sel of ['.board-root', '.board-viewport', '.board-scroll', '.kanban-column']) {
    assert.match(block, new RegExp('\\' + sel + '[\\s\\S]*?height:\\s*auto'), `${sel} must be height: auto`)
  }
  assert.doesNotMatch(rule(block, '.board-scroll'), /overflow/, 'the snap strip keeps its own overflow-x: auto')
  assert.match(columnSource, /'kanban-column /)
  assert.match(columnSource, /className="column-list /)
  assert.match(boardSource, /className="board-viewport /)
  assert.match(appSource, /className="app-main /)
  assert.match(appSource, /className="board-pane /)
  assert.match(appSource, /className="board-frame /)
})

test('phone layout: Portfolio and About flow in the document', () => {
  const block = phoneBlock()
  assert.match(rule(block, '.portfolio-view'), /overflow-y:\s*visible/)
  assert.match(rule(block, '.portfolio-view'), /overflow-x:\s*auto/, 'the wide table stays swipeable sideways')
  assert.match(rule(block, '.about-view'), /overflow-y:\s*visible/)
  assert.match(rule(block, '.about-view'), /height:\s*auto/)
})

test('overlay scroll lock: html.scroll-locked pins body; App locks for TaskSheet, BugReportDialog and the rail drawer', () => {
  assert.match(cssSource, /html\.scroll-locked\s*\{\s*overflow:\s*hidden;/)
  assert.match(cssSource, /html\.scroll-locked body\s*\{[^}]*position:\s*fixed/)
  assert.match(appSource, /useDocumentScrollLock\(openTask !== null \|\| bugReportOpen \|\| railDrawerShown \|\| askOpen\)/)
})

test('phone layout (review round 2): short columns stay short, sticky column bar, header kept visible while locked', () => {
  const block = phoneBlock()
  assert.match(block, /\n  \.board-scroll \{\s*align-items:\s*flex-start;/, 'without this every column stretches to the tallest one')
  assert.match(block, /\.board-root\s*\{\s*flex-direction:\s*column;/)
  const ind = rule(block, '.column-indicator')
  assert.match(ind, /position:\s*sticky/)
  assert.match(ind, /top:\s*max\(var\(--app-header-h,\s*0px\),\s*env\(safe-area-inset-top,\s*0px\)\)/)
  assert.match(block, /html\.scroll-locked \.app-header:not\(\[data-controls-open='true'\]\)\s*\{\s*transform:\s*translateY\(var\(--scroll-lock-y,\s*0px\)\)/)
  assert.match(appSource, /setProperty\('--app-header-h', headerOpen \? '0px' : `\$\{header\.offsetHeight\}px`\)/, 'App publishes the sticky header height (0 while the controls are open and it is not sticky)')
})

// v3.2.4 tester finding: the phone Signal Rail drawer trapped itself. Its
// only toggle lives in the ⋯ header controls, which the open drawer covers,
// and the drawer had no close control and ignored Escape.
test('phone rail drawer: dialog with its own 44px CLOSE, Escape + backdrop close, focus returns to the toggle', () => {
  const drawer = appSource.slice(appSource.indexOf('data-testid="rail-drawer"') - 200, appSource.indexOf('<SignalRail tasks={tasks} onOpen={handleOpen} />\n                      </div>'))
  assert.match(drawer, /role="dialog"/)
  assert.match(drawer, /aria-modal="true"/)
  assert.match(drawer, /pt-\[env\(safe-area-inset-top,0px\)\] pb-\[env\(safe-area-inset-bottom,0px\)\]/, 'respects both safe-area insets')
  const close = drawer.match(/aria-label="Close signal rail"\s*className="([^"]*)"/)?.[1] ?? ''
  assert.match(close, /\bpointer-coarse:min-h-11\b/)
  assert.match(close, /\bpointer-coarse:min-w-11\b/)
  assert.match(drawer, /onClick=\{closeRail\}/, 'the close button closes the drawer')
  assert.match(appSource, /data-testid="rail-backdrop"\s*className="[^"]*"\s*onClick=\{closeRail\}/, 'the backdrop tap still closes it')
  assert.match(appSource, /if \(e\.key === 'Escape'\) closeRail\(\)/, 'Escape closes it')
  assert.match(appSource, /railToggleRef\.current\?\.focus\(\{ preventScroll: true \}\)/, 'focus returns to the toggle without scrolling the page')
  assert.match(appSource, /railCloseRef\.current\?\.focus\(\{ preventScroll: true \}\)/, 'focus moves into the drawer on open')
  // stacking: backdrop z-30 + panel z-40 sit above the header (z-20) whether sticky or relative
  assert.match(appSource, /data-testid="rail-backdrop"\s*className="fixed inset-0 z-30 /)
  assert.match(drawer, /className="fixed right-0 top-0 z-40 /)
  assert.match(cssSource, /\.app-header \{\s*position: sticky;\s*top: 0;\s*z-index: 20;/)
})

test('HeaderHelp closes on an outside TAP (pointerdown, not mousedown: iOS sends no mousedown there)', () => {
  const help = readFileSync(join(dirname(APP_PATH), 'components', 'HeaderHelp.tsx'), 'utf8')
  assert.match(help, /addEventListener\('pointerdown', onDown\)/)
  assert.doesNotMatch(help, /addEventListener\('mousedown'/)
})
