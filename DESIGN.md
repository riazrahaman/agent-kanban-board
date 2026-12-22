# Design System

The visual contract for the Agent Kanban Board. This document is the reference
the code comment in `client/src/lib/responsive.test.mjs` and the guard in
`server/test/kanban.test.js` (`keeps client source on the DESIGN.md visual
contract`) already assume exists.

**Precedence.** The implementation is the source of truth; this document
describes it. If the two ever disagree, the code wins and this file is the bug.
Every token, class, and font stack below is copied from a shipped file — none is
aspirational.

Aesthetic in one line: **editorial-minimalist** — a warm paper ground, hairline
structure, and operational colour used only to encode state.

---

## 1. Principles

1. **Depth from hairlines, never shadows.** Structure is drawn with 1px borders
   in `border-line`. Shadows and heavy gradients are banned (see §12). The only
   gradients in the codebase are in the About view's CSS: the 1px drafting-grid
   lines behind the page, and the mask that fades the end of its chapter strip.
2. **Warm paper, not white.** The light theme is a cream page (`--bg #f6f2e8`),
   chosen to cut glare; surfaces sit barely above it (`--surface #fdfbf5`).
3. **Form *and* colour.** Status is never signalled by hue alone. Every status
   carries a left severity stripe and a text label, and review, running, blocked
   and done add a glyph or icon. See §6.
4. **Colour is operational, not decorative.** The accent tokens exist to
   describe task state and nothing else. There is no brand colour used for
   ornament.
5. **Structure is monospaced, description is sans.** Task ids, stage names,
   counts, metrics and timestamps use the mono stack, with `tabular-nums` on
   digits so they do not jitter and columns align. Descriptive metadata (agent
   names, project, milestone, harness) is sentence-case sans. See §3.
6. **Square corners.** The UI is rectilinear; no rounded surfaces. The few
   exceptions are listed in §4.

---

## 2. Color System

Tokens are CSS custom properties declared once per theme in
`client/src/index.css` and mapped to Tailwind v4 utilities by the `@theme` block
at the top of the same file (`--color-<name>: var(--<name>)`). There is no
`tailwind.config.js`. Components reference the **utility**, never a raw hex.

Shipped exceptions, all fixed colours that do not follow the theme:

- the ownership dot fills, `SEVERITY_COLORS` in `lib/ownership.ts` (§6.5), and
  the letter ink on the filter bubbles, `SEVERITY_CUE_INK` in `BoardFilters.tsx`;
- the OpenRouter route in the About page's Ask figure (`about/Ask.tsx`):
  `#38bdf8` in its SVG, plus stock `sky-500` / `amber-500` utilities;
- the `bg-black/40` (`/60` in dark) scrims behind the sheets and the rail drawer,
  and the black/white play overlay in `about/VideoShowcase.tsx`.

### 2.1 Neutral / surface tokens

| Token | Utility | Light (`:root`) | Dark (`.dark`) | Role |
|---|---|---|---|---|
| `--bg` | `bg-bg` | `#f6f2e8` | `#0c1726` | Page ground (warm cream / deep navy) |
| `--surface` | `bg-surface` | `#fdfbf5` | `#13243b` | Cards, sheets, header/footer panels |
| `--line` | `border-line` | `#e6dfd0` | `#26405f` | The 1px hairline — all structure |
| `--ink` | `text-ink` | `#211f1a` | `#e7edf6` | Primary text (14.73:1 / 15.3:1 on `--bg`) |
| `--muted` | `text-muted` | `#6e6857` | `#a9b7cb` | Secondary text (4.97:1 / 8.85:1 on `--bg`) |
| `--muted-bg` | `bg-muted-bg` | `#efe9db` | `rgba(120,170,255,.08)` | Chips, badges, subtle fills |

### 2.2 Scrollbar tokens (board only)

| Token | Light | Dark | Role |
|---|---|---|---|
| `--scroll-track` | `#ece5d6` | `rgba(12,23,38,.7)` | Board scroll track |
| `--scroll-thumb` | `#b8ad95` | `rgba(169,183,203,.35)` | Board scroll thumb |
| `--scroll-thumb-hover` | `#9b8f74` | `rgba(169,183,203,.55)` | Thumb hover |

The board needs a **visible** scrollbar (off-screen columns were undiscoverable);
the global document scrollbar stays a faint `--line` hairline. See §7.3.

### 2.3 Operational tokens

Each pair is `--<name>` (foreground) + `--<name>-bg` (tint). The light contrast
figures below are measured on `--surface`; see §11 for the tints.

| Token | Utility pair | Light fg | Light bg | Dark fg | Dark bg | Meaning |
|---|---|---|---|---|---|---|
| `--up` / `--up-bg` | none; use `pass` | `#346538` | `#e8efe2` | `#3dd6a8` | `rgba(61,214,168,.16)` | Healthy / passing (source values) |
| `--down` / `--down-bg` | none; use `fail` | `#9f2f2d` | `#f9e7e3` | `#ff815e` | `rgba(255,122,85,.18)` | Trouble (source values) |
| `--pass` / `--pass-bg` | `text-pass` / `bg-pass-bg` | alias of `--up` | alias | alias | alias | Passing, ready to ship, done |
| `--fail` / `--fail-bg` | `text-fail` / `bg-fail-bg` | alias of `--down` | alias | alias | alias | Exceptions only: blocked, stalled, errors |
| `--warn` / `--warn-bg` | `text-warn` / `bg-warn-bg` | `#886812` | `#f6efdc` | `#f2c14e` | `rgba(242,193,78,.16)` | Attention (5.03:1 light) |
| `--prio` / `--prio-bg` | `text-prio` / `bg-prio-bg` | `#94500f` | `#f8ecdc` | `#f59a3f` | `rgba(245,154,63,.16)` | High priority: burnt ochre (5.95:1 light, 7.13:1 dark) |
| `--block` / `--block-bg` | `text-block` / `bg-block-bg` | `#4A4D52` | `#ece7db` | `#9ba6b8` | `rgba(155,166,184,.14)` | Neutral slate: the `PLANNING` stripe and column accent (8.20:1 light) |
| `--live` / `--live-bg` | `text-live` / `bg-live-bg` | `#1F5673` | `#e4ecf0` | `#6aa8ff` | `rgba(106,168,255,.12)` | Running now (7.69:1 light) |
| `--test` / `--test-bg` | `text-test` / `bg-test-bg` | `#6B4E9B` | `#ece5f5` | `#b793ff` | `rgba(179,140,255,.16)` | Verification stage — violet (6.4:1 light) |

Notes:

- `--pass`/`--pass-bg` and `--fail`/`--fail-bg` are **aliases**: `--pass: var(--up)`,
  `--fail: var(--down)`. Change the up/down pair and pass/fail follow. `@theme`
  maps only the aliases, so `text-up` or `bg-down-bg` would generate no CSS.
- **Strong red means trouble, never importance** (v3.28.0). `--fail` is reserved
  for exceptions, and `BLOCKED` is one of them. High priority is importance, so
  it has its own warm token, `--prio`. `designHybrid.test.mjs` pins the split.
- Despite its name, `--block` does not style the `BLOCKED` status. It is a
  neutral slate, also offered as the "Slate" column colour (§7.2).
- `--test` (violet) exists specifically to separate "in verification" from "in
  progress" (`--live`, blue).

### 2.4 Theme declaration

- Each theme sets `color-scheme` (`light` on `:root`, `dark` on `.dark`) so
  native controls — notably the `<select>` option popup — match the page.
- There is deliberately **no `prefers-color-scheme` media block**. Such a block
  would re-apply dark tokens under `:root` regardless of the `.dark` class,
  making a user's explicit "light" choice invisible. The OS preference is read
  only in JS (`lib/theme.ts`, mirrored by the pre-paint script in
  `client/index.html`), then folded into one class.
- The dark palette is a midnight-navy blueprint adopted from the Stack Field
  Guide (https://stack-field-guide.riazrahaman.com/#map): deep navy canvas,
  elevated navy card surface, crisp slate-blue borders, ice-white text, and
  status tokens mapped to the Field Guide's category colors. Three of them
  (`--live`, `--down`, `--test`) are a step lighter than the Guide's values, so
  that their text clears 4.5:1 on its own tint.

---

## 3. Typography

Three stacks, declared as `--font-sans`, `--font-serif` and `--font-mono` in the
`@theme` block of `client/src/index.css` and repeated in that file's `body`,
`.font-serif` and `.font-mono` rules.

| Role | Utility | Stack |
|---|---|---|
| Body / UI | `font-sans` (default on `body`) | `system-ui, -apple-system, Segoe UI, Helvetica, Arial, sans-serif` |
| Display / titles | `font-serif` | `Instrument Serif, Georgia, Times New Roman, serif` |
| Identifiers / data | `font-mono` | `ui-monospace, SF Mono, JetBrains Mono, Menlo, Consolas, monospace` |

Rules:

- **Serif is rare.** On the board it appears in three places: the page title
  (`whitespace-nowrap font-serif text-base font-normal tracking-tight sm:text-lg`),
  the italic "i" of the header help button (`HeaderHelp.tsx`), and the heading of
  the bug-report sheet (`BugReportDialog.tsx`, `font-serif text-lg`). About uses
  it too, as described below.
- **Mono is for structure**: task ids, stage names, counts, metrics, timestamps,
  labels and buttons. Digits add `tabular-nums`, defined in `index.css`
  (`font-variant-numeric: tabular-nums`).
- **Sentence-case sans is for description** (v3.26.0): agent names, project,
  milestone, estimate, harness, and the stall, wait and reclaim chips on cards,
  in the task sheet and in the rail. The recipe is
  `font-sans text-[11px] leading-4`, with no uppercase and no tracking. The
  filter search box and selects are `font-sans text-[11px]` too.
- **Micro-scale** is monospaced and uppercase with wide tracking. The canonical
  pattern is `font-mono text-[10px] uppercase tracking-[0.12em]` (badges) and
  `tracking-[0.14em]` (section headers). Sub-labels use `text-[9px]`; mono
  buttons and controls `text-[11px]`.
- `Inter` and `Roboto` are banned outright (§12).
- **One scoped exception (v3.5.0): the About / Field Guide view.** `.about-view`
  in `index.css` sets `IBM Plex Sans` at a 16.5px base on a 1.6 rhythm. The hero
  and the chapter headings are **bold sans, with `font-serif` for the hero's
  italic accent words**; the back matter (Reference & plates, the orchestrator
  skill, the closing call) sets its headings in regular, non-italic `font-serif`.
  That page is a long-form editorial document benchmarked
  against the field guides it is modelled on, and it needs a 700 display weight
  the system stack has no dependable access to — Instrument Serif ships no bold
  face, so headings set in it read light rather than authoritative. The
  exception is scoped to that one class: the board, the portfolio, every dialog
  and the header keep the system stack above. Nothing else on the page escapes
  the rest of this document — the guide's cards, rules and controls are the
  same square-cornered hairline surfaces as everywhere else, deliberately
  unlike the rounded cards of the pages it is benchmarked against.

---

## 4. Geometry & Spacing

| Concern | Rule |
|---|---|
| Hairline | `border border-line` (1px) is the default for every surface |
| Column accent | `border-t-2 border-t-<token>` — the one 2px top rule (§7.2) |
| Severity stripe | `border-l-[3px]` on cards and status badges (§6.2) |
| High-priority edge | `border-r-2 border-r-prio` on the card's right edge only |
| Card padding | `p-3` |
| Column width | `w-[85vw]` on phones, `md:w-72` (18rem) from `md` up |
| Column gap | `gap-4` (1rem); board padding `p-2 sm:p-4` |
| Corners | Square, with the exceptions below |
| Board pitch | `COLUMN_STEP = 304` px (288px column + 16px gap) for programmatic paging |

Rounded exceptions: the ownership dot and the severity filter bubbles are
circles (`rounded-[50%]`), the dot's tooltip box is `rounded`, and three inline
SVGs round some of their rects with `rx` (the brand mark, the architecture
diagram and one icon in the Ask figure). Do not add more.

Stacked surfaces use a low-alpha fill (`bg-surface/40` on columns, the rail and
the inline filter bar) rather than a border to nest, keeping the hairline budget
low.

---

## 5. Layout Shell

```
<div class="app-shell flex h-screen flex-col bg-bg text-ink">   ← 100dvh (phone: grows, document scrolls)
  <header class="app-header …border-b border-line bg-surface…">  ← chrome, mono controls (phone: sticky)
  <main class="flex flex-1 overflow-hidden">
    <Board/>            ← horizontal snap-scroll columns
    <SignalRail/>       ← w-80, border-l; slides over below md
  </main>
</div>
```

- Two layouts (v3.2.4), switched only by one media block in `index.css`:
  - **Desktop / tablet / mouse / landscape** (everything that is not a
    touch phone below `md`): the shell is `h-screen`, overridden to `100dvh`
    under `@supports (height:100dvh)`, a flex column whose columns and views
    scroll internally; html/body are `overflow: hidden; overscroll-behavior:
    none`. Never `position: fixed` or a forced `100lvh` on the shell — that
    clips content behind a visible URL bar.
  - **Phone layout** — `(max-width: 47.99rem) and (pointer: coarse)`, the
    same condition as `max-md:pointer-coarse:`: the DOCUMENT is the vertical
    scroller, like a normal website, because only document scrolling lets
    iOS Safari draw the page behind its translucent floating toolbar (every
    internal-scroller shell stopped at the toolbar's top edge on a real
    iPhone). html scrolls; body/#root/shell grow and are never scroll
    containers; `.app-header` is `position: sticky; top: 0` (non-sticky
    while the `⋯` controls are open, so that panel scrolls away); each
    column grows to its full height inside the horizontal snap strip, so
    the document is as tall as the tallest column; Portfolio and About flow
    in the document. The hooks are semantic classes (`app-main`,
    `board-pane`, `board-frame`, `board-root`, `board-viewport`,
    `kanban-column`, `column-list`, `portfolio-view`, `about-view`).
    Because every column shares the document's one vertical scroll
    position: the strip aligns columns to the top (short columns stay
    short); phones render 25 cards per column plus a 44px "Show N more"
    (counts stay full totals); a sticky current-column bar sits under the
    page header (`top: var(--app-header-h)`) — the columns' own headers
    can't be sticky against the document because they live inside the
    horizontal scroll container; and when the snapped column changes the
    page re-aligns to that column's top if it is hidden under the sticky
    chrome (never while the user is scrolling vertically).
    Full-height overlays (TaskSheet, BugReportDialog, the rail drawer) lock
    the document scroll (`lib/scrollLock.ts`) and restore its position.
- With `viewport-fit=cover` the header adds `env(safe-area-inset-top)` to
  its top padding (0 on desktop, so header height is unchanged there), and
  the coarse+narrow `5rem + safe-area` bottom padding on Column/Portfolio/
  About lets the last content scroll clear of the floating toolbar.
  `h-screen` stays `100dvh` for `fixed` panels (TaskSheet's drawer) so their
  pinned footers stay in the visible area; top-0 sheets pad
  `env(safe-area-inset-top)`.
- Header buttons are mono, uppercase, `text-[11px]`, and hairline-bordered
  (`border border-line bg-surface px-2.5 py-1.5 … hover:bg-muted-bg`). The
  project picker and the agent-id and token fields are mono but not uppercase,
  because they show values. The board filters are sans (§7.9).
- The live-connection signal is the brand mark (`components/BrandMark.tsx`,
  v3.17.0): an inline SVG of the favicon in theme tokens, `h-7 w-7`,
  `role="img"`, `aria-label="Live connection"`. Its blue centre card pulses
  (`animate-pulse motion-reduce:animate-none`). Keep its geometry in step with
  `client/public/favicon.svg`.
- There is no app-wide footer. A v2.16.3 slim footer link (`AppFooter.tsx`)
  that existed as a third Report-a-bug entry point was removed in v2.17.0
  once the feature got a direct header icon (§7.7) — see that section for
  the current set of entry points.

---

## 6. Status & Priority Encoding

### 6.1 Canonical statuses

Nine canonical values — the v3 8-state lifecycle plus `BLOCKED` (ADR-004,
`server/state-machine.js`, mirrored in `client/src/lib/status.ts`):

`BACKLOG · READY · PLANNING · IN_PROGRESS · IN_REVIEW · VALIDATION · READY_TO_SHIP · DONE · BLOCKED`

`normalizeStatus` (`client/src/status.js`) maps legacy v2 input:

| Input | Normalized |
|---|---|
| `TODO` | `BACKLOG` |
| `BUILDING` | `IN_PROGRESS` |
| `IN_TEST` | `VALIDATION` |
| unknown / empty / non-string | `UNKNOWN` |

### 6.2 Status stripe + badge

Every status maps to a **left stripe** and a **badge tint** (`STATUS_STYLES`):

| Status | Stripe | Badge | Accent token |
|---|---|---|---|
| `DONE`, `READY_TO_SHIP` | `border-l-pass` | `bg-pass-bg text-pass` | green |
| `VALIDATION` | `border-l-test` | `bg-test-bg text-test` | violet |
| `IN_REVIEW` | `border-l-warn` | `bg-warn-bg text-warn` | amber |
| `IN_PROGRESS` | `border-l-live` | `bg-live-bg text-live` | blue |
| `PLANNING` | `border-l-block` | `bg-muted-bg text-muted` | slate stripe |
| `BLOCKED` | `border-l-fail` | `bg-fail-bg text-fail` | red |
| `BACKLOG`, `READY` | `border-l-line` | `bg-muted-bg text-muted` | hairline |
| `UNKNOWN` | `border-l-line` | `bg-muted-bg text-muted` | hairline |

`StatusBadge` renders it as
`inline-flex items-center gap-1 border-l-[3px] px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-[0.12em]`,
with an `aria-label="Status: <NORMALIZED>"`.

**Glyphs** (form encoding, so colour is never the only signal):

| Glyph | Appears on | Meaning |
|---|---|---|
| `▲ ` | `IN_REVIEW` badge | awaiting review |
| `• ` | `PLANNING`, `IN_PROGRESS`, `VALIDATION` badge | actively running |
| stop octagon | `BLOCKED` badge and column header | halted |
| check | `DONE` badge and column header | finished |

The last two are `components/StageIcon.tsx` (v3.28.0): a 10px stroke-only inline
SVG in `currentColor`, `aria-hidden`, always beside the text label. No other
stage gets an icon; `designHybrid.test.mjs` pins that.

### 6.3 Priority

`normalizePriority` (`client/src/priority.ts`) folds the backend's triage scheme
onto three keys: `high` (incl. `P0-critical`, `P0`, `P1-high`, `P1`), `medium`
(incl. `P2-medium`, `P2`, and the fallback), `low` (incl. `P3-low`, `P3`). An
unmapped priority falls back to `medium` so a render can never throw.

| Priority | Badge class | Card edge |
|---|---|---|
| `high` | `bg-prio-bg text-prio border-prio/50 font-semibold` | `border-r-2 border-r-prio` |
| `medium` | `bg-muted-bg text-ink border-line` | — |
| `low` | `bg-muted-bg text-muted border-line` | — |

High is the only warm priority. The card and the task sheet read the same
`PRIORITY_BADGE` map.

### 6.4 Card metadata glyphs

| Glyph | Field | Class |
|---|---|---|
| `◇` | milestone | `border-live bg-live-bg text-live` |
| `⚡` | estimate / points / size | `border-line bg-muted-bg text-muted` |

### 6.5 Ownership dot (`components/SeverityDot.tsx`, `lib/ownership.ts`)

An 11px circle, last in the card's header row, that shows whether different
agents covered the card's active stages (`PLANNING` to `DONE`). It is derived
from `stage_owners`:

| Mark | Fill | Rule |
|---|---|---|
| green | `#3fa46a` | two or more agents across the recorded stages |
| amber | `#e8a13a` | one agent held 2-3 stages |
| red | `#d4554f` | one agent held 4 or more stages |
| hollow | `border-muted`, no fill | a `DONE` card with at most one recorded stage |
| no mark | — | any other card with at most one recorded stage |

The dot is focusable, and its `aria-label` and tooltip give the full reason.
The matching board filter is in §7.9.

---

## 7. Component Vocabulary

### 7.1 Task card (`components/TaskCard.tsx`)

`group border border-line bg-surface p-3 transition-colors focus-visible:-outline-offset-2 cursor-pointer hover:bg-muted-bg/50 border-l-[3px] <stripe>`
(plus `border-r-2 border-r-prio` when high priority). The card is a
`role="button"`: focusable, and Enter or Space opens it.

- Header row: id (`min-w-[4ch] flex-1 truncate font-mono text-xs tabular-nums tracking-wider`,
  full value in `title`), then the priority and status badges in one
  `flex shrink-0` group, then the ownership dot (§6.5). The row is inline at
  every width. Nothing else goes here: long chips used to squeeze the id away.
- Title: `text-sm font-medium leading-snug text-ink break-words`; display-only (no
  inline editing). On a real iPhone this rendered visibly larger than the
  `text-[10px]`/`text-[11px]` mono badges beside it despite both being fixed
  sizes — iOS Safari's WebKit text autosizer inflates multi-line prose in
  narrow columns independently of any explicit `text-*` class. Fixed
  globally (v3.2.3) via `text-size-adjust: 100%` in `index.css`, not by
  resizing the title itself.
- Footer: `border-t border-line/60 pt-2`, one wrapping row. It starts with the
  assigned agent in `font-sans text-ink` (`unassigned` is full-strength
  `text-muted italic`; a `/60` tint failed AA), followed by these chips, each
  shown only when it applies:

| Chip | Shows | Class |
|---|---|---|
| Stall countdown (v3.25.0) | `stalls in 12m`, then `stalled`, on `IN_PROGRESS` / `PLANNING` | `border-line bg-surface text-muted`; `warn` in the last 20% of the window; `fail` once passed |
| Wait (v3.29.0) | `waiting: CI · until 14:05` while a declared wait is in the future | `border-line bg-surface text-muted` |
| Reclaim badge (v3.25.0) | `reclaimed ×N` | `border-warn bg-warn-bg text-warn` |
| Project | project name, on the all-projects board only | `border-line bg-muted-bg text-muted` |
| Harness (v3.22.0) | `codex · builder`, from `last_actor` | `border-line bg-surface text-ink` |
| Milestone, estimate | see §6.4 | see §6.4 |
| Issues | `2 issues` | `border-line bg-warn-bg text-warn` |

- Text that can run long (project, harness, milestone, wait) is
  `max-w-full min-w-0 truncate`, so it ellipsises inside the card.
- The stall and wait chips read one shared 30-second clock (`lib/useNow.ts`), so
  the countdown never re-renders the whole card. Labels and thresholds are pure
  functions in `lib/stall.ts`; the harness label is in `lib/harness.ts`.
- Below the footer, stage owners sit on one truncated line,
  `font-mono text-[10px] text-muted`.
- **Locked card** (v3.18.0, `lib/detailLock.ts`): when the server withholds
  details (`details_locked: true`), the card does not open. It uses
  `cursor-default`, `aria-disabled`, and the tooltip and `aria-description`
  "Enter the master password to view details". It stays focusable so that state
  is announced.
- Memoised by `id + version` (a version bump is a content change), plus
  `details_locked`, `showProject` and the `onOpen` handler.

### 7.2 Column (`components/Column.tsx`, `components/Board.tsx`)

`kanban-column flex h-full w-[85vw] shrink-0 snap-start flex-col border border-line bg-surface/40 md:w-72 <topAccent>`

- Top accent: `border-t-2 border-t-<token>`. The stock map (`COLUMN_ACCENTS`) is
  `BACKLOG muted/40 · READY line · PLANNING block · IN_PROGRESS live · IN_REVIEW warn ·
  VALIDATION test · READY_TO_SHIP pass · DONE pass · BLOCKED fail · UNKNOWN line ·
  ISSUES warn` (legacy `BUILDING`/`IN_TEST` keys alias `IN_PROGRESS`/`VALIDATION`).
- Per-project overrides (`lib/columnColors.ts`) replace the accent only; the
  eight selectable tokens are `muted · live · warn · test · fail · pass · block ·
  line`, each with a **literal** Tailwind class (the JIT scanner requires literal
  strings — never interpolate a border class).
- Header: optional step chip (`01`…`08`, mono `text-[10px]`), the stage icon on
  Blocked and Done (§6.2), title
  (`font-mono text-xs font-semibold uppercase tracking-wider`), and a count chip
  that turns `bg-fail-bg text-fail border-fail/40 font-bold` when a BLOCKED
  column is non-empty.
- `DONE` columns render at `opacity-70`.
- The columns, from `COLUMNS` in `board-model.js`, are ordered: Backlog, Ready,
  Planning, In Progress, In Review, Validation, Ready to Ship, Done, Blocked,
  Unknown, Issues. The first eight carry step chips. Unknown shows only when it
  has cards. Issues repeats every card that has open issues.

### 7.3 Board scroll (`components/Board.tsx`)

`board-scroll flex h-full w-full snap-x snap-proximity scroll-pl-4 gap-4 overflow-x-auto p-2 sm:p-4 overscroll-x-contain`.

- `.board-scroll` gives it a visible 12px scrollbar plus a `‹`/`›` button pair
  (`hidden … md:flex pointer-coarse:hidden`) because a trackpad-less mouse can't
  drag it. The buttons sit outside the scroller, so they never cover a card, and
  they are not shown on touch.
- There are no edge fades. Two gradient overlays used to hint at off-screen
  columns, but they covered the peeking column's count (removed in v3.26.0);
  `designHybrid.test.mjs` keeps them out.

### 7.4 Signal Rail (`components/SignalRail.tsx`)

`<aside class="flex w-80 shrink-0 flex-col border-l border-line bg-surface/40">`

- "Signal Overview" rollup: three `border border-line bg-surface p-2.5 text-center`
  cells (Active / Blocked / Done); Blocked flips to `border-fail bg-fail-bg`.
- "Activity" feed: most recent 20 log entries, `divide-y divide-line/40`; each row
  is a button with an agent chip (`max-w-[7rem] truncate font-sans text-[11px]`),
  the message, and a mono relative timestamp. A locked task's row shows the card
  title instead of the log text and does not open.
- Below `md` it becomes a right-anchored slide-over drawer (`role="dialog"`),
  closed by its own Close button, Escape or the backdrop.

### 7.5 Metrics dashboard (`components/MetricsDashboard.tsx`)

**Not currently shown.** The owner had the toggle hidden:
`METRICS_TOGGLE_HIDDEN` in `lib/uiSettings.ts` is `true`, and the button is
commented out in `BoardFilters.tsx`. The Portfolio tab is hidden the same way
(`HIDDEN_VIEWS`). The code is kept, so its recipe still applies:

`border-b border-line bg-surface/70 px-3 py-2.5 backdrop-blur-sm animate-fadeIn`;
cards in a `grid-cols-2 sm:grid-cols-4 md:grid-cols-7` grid, each
`border border-line bg-surface p-2 text-center` with a `text-lg tabular-nums`
value over a `text-[9px] uppercase tracking-wider` label. Blocked / Overdue cards
escalate to `border-fail bg-fail-bg` / `border-warn bg-warn-bg` when non-zero.

### 7.6 About (`components/About.tsx`, `about/*.tsx`)

Data-driven from `lib/aboutContent.ts` (`CHAPTERS`, `TRUST_METRICS`, `TOUR_SHOTS`,
`ARCH_LAYERS`, `CLAIM_FLOW`, `SAFETY_LAYERS`, `RECLAIM_FLOW`, `STACK_ROWS`,
`CAPABILITIES`, `LIFECYCLE_STEPS`, `FAQ`, `CURL_SNIPPET` and others). Step lists
use `FlowRow` from `about/primitives.tsx`: hairline dividers
(`border-b border-line py-3 last:border-0`) and a square marker
(`h-8 w-8 … border border-line bg-surface font-mono text-xs font-semibold`). Counts
(`TRUST_METRICS`) must be refreshed when the test suites change size.

### 7.7 Report a Bug/Request a feature sheet (`components/BugReportDialog.tsx`)

Same slide-in shell as TaskSheet (§7.8, right-anchored `aside`, `fixed inset-0`
scrim, `translate-x-full` ↔ `translate-x-0`) and, like it, closed by Escape —
the one other sheet on the board that is not a task.
Two conventions it introduces that a future form should reuse:

- **Char counter.** A right-aligned `font-mono text-[10px] tabular-nums
  text-muted` count next to the field label, driven by a pure
  `remainingChars(value, max)` helper (`lib/bugReport.ts`) — never computed
  inline in the component.
- **Honeypot field.** Moved off-screen with `absolute -left-[9999px] ...
  h-px w-px overflow-hidden` plus `aria-hidden="true"` and `tabIndex={-1}` —
  **never** `className="hidden"` / `display:none`, which some bots
  special-case and skip "filling" (defeating the trap). Still a real
  `<label>` + `<input>` pair, just unreachable by a human.

The Turnstile widget container (`<div ref={widgetContainerRef} />`) is an
unstyled mount point — Cloudflare's own script renders into it — so it
carries no DESIGN.md tokens itself (beyond a defensive `max-w-full
overflow-hidden` cap, v2.17.0); the surrounding form does. It is rendered
with Turnstile's `size: 'flexible'` option so it fills the sheet's width
instead of forcing a fixed ~300px box.

**Entry point (v2.17.0): a small icon button in the header, immediately
beside the theme toggle.** `App.tsx` renders an inline-SVG bug glyph
(stroke-only line icon, matching the rest of the UI's no-emoji/no-icon-font
convention) in a square button styled with the same `border-line`/
`bg-surface` tokens as the theme toggle, `pointer-coarse:min-h-11
pointer-coarse:min-w-11` for the touch target and a compact ~28px box on a
mouse. It and the theme toggle sit together in one `shrink-0` flex group so
they are always adjacent and wrap (or don't) as a single unit. Rendered only
once `GET /api/bug-reports/config` confirms the feature, and renders nothing
at all (not a disabled/hidden button) when it is off — same
zero-layout-change-by-default contract every earlier entry point used. The
icon's own footprint still has to come from somewhere in the row when it IS
on: the token field (`sm:w-36`, short placeholder, lots of slack) takes
a `bugReportEnabled`-only width cut sized to the icon's exact footprint
(27px mouse / 44px coarse pointer). It applies at every `md`+ width with no
reset at `xl`, because the docked filters (§7.9) make the header compete for
width at every desktop size — see the comment above the
`tokenInputBugIconClawback` const in `App.tsx` for the full mechanism (a
`min-width` floor alone does not move a flex-wrap line-break decision; only
an actual width reduction does).
`About.tsx` keeps its own CTA (§7.6) — that page isn't width-constrained the
way the header toolbar is.

This replaces TWO earlier entry points, both removed in v2.17.0: a row
inside `HeaderHelp.tsx`'s "i" popover (v2.16.0 — a standalone labelled
header button had cost just enough width to wrap the toolbar at several mid
viewports, so the entry was hidden behind the popover instead), and a slim
global footer link (`AppFooter.tsx`, v2.16.3, added because the popover was
still a 3-tap discovery path on a phone). An unlabelled icon-only button
sidesteps the ORIGINAL width problem the popover was built to avoid, so a
single direct entry point now covers the same ground the popover + footer
combination did (below `md` it sits behind the header's `⋯` disclosure).
`HeaderHelp.tsx` reverts to explaining only the agent-id and token fields, plus
the card-details lock state (v3.18.0); its own `max-lg:fixed` viewport
containment fix (below) is unrelated to what the popover contains and
stays. Guarded by `scripts/check-header-layout.mjs`. It checks the header's
height with the feature flag ON at 14 widths (320-2048px) without touch and at
six with a touch pointer. In CI it then compares ON against OFF in 8px steps
around the wrap points, for both pointer types and all three theme modes. The hard
requirement is that ON and OFF measure IDENTICALLY; a width that would wrap only
when the icon is present must be fixed by tightening the icon/theme group's
layout, not accepted as a taller ON-state header.

**The "i" popover itself must stay viewport-anchored below `lg`, not
button-anchored** (unrelated to what it contains — this is about the
popover's own position). `right:0` positions a popover relative to its own
trigger button, not the viewport — tolerable for a narrow popover near a
predictable edge, but a wide one (this `w-80`) clipped off the
LEFT edge whenever the "i" button sat less than 320px from it: measured at
320-390px AND again at 768-820px, where the full header-controls row is
already inline and crowds the button rightward. No width/max-width tweak
fixes an anchor-relative overflow — the fix is a different ANCHOR, not a
smaller box. Below `lg` (1024px) this popover is `fixed` + `inset-x-3`
(viewport margins, bottom-pinned), the same strategy `ColumnColorsControl`
already uses below `sm` — just at a wider cutover, because this popover is
wider and sits further right in a busier row. (The project picker, and
`ColumnColorsControl` from `sm` up, are `fixed` and placed from the trigger's
measured position by `lib/useMenuPlacement.ts`.) From `lg` up it reverts to the
original `absolute right-0` anchored dropdown. `max-w-[calc(100vw-1.5rem)]`
is an unconditional safety net at every breakpoint. Guarded by
`scripts/check-header-layout.mjs`'s popover-containment check (real
headless Chrome, 320-1440px) and a `bugReportContract.test.mjs` assertion
that it can never regress to an unconditional `absolute right-0`.

**iOS/WebKit sheet fixes (v2.17.0).** A real-device report showed the sheet
panning horizontally, its content zoomed, and the Turnstile widget/Submit
button pinned under Safari's floating bottom toolbar. Defenses applied:
`overflow-x-hidden` + `max-w-[100vw]` on the `<aside>` itself (a
`position:fixed` panel translated off-screen via `translate-x-full`, or an
absolutely-positioned descendant like the honeypot's `-left-[9999px]` offset,
can still widen WebKit's document scroll area even though nothing is
visually overflowing) plus horizontal clipping at the document root as
a second line of defense (`index.css`: `overflow: hidden` on html/body,
`overflow-x: hidden` / `clip` in the phone layout); `inert` on the closed sheet so it
exits the a11y tree and tab order immediately; `height: 100dvh` so mobile
chrome cannot clip it; and a submit button pinned in its own `shrink-0`
footer OUTSIDE the scrollable body (`form="bug-report-form"` associates it
with the `<form>` by id) with `padding-bottom:
calc(1rem + env(safe-area-inset-bottom))`, so it stays reachable above a
floating toolbar regardless of scroll position. The horizontal-overflow and
bottom-clearance mechanisms are verifiable in real WebKit (Playwright); the
OS-level pinch-zoom-on-focus chrome itself is not reproducible outside a
physical iPhone — see `bugReportContract.test.mjs` for the source-level
guards and the card's test notes for what was actually measured.

### 7.8 Task sheet (`components/TaskSheet.tsx`)

The read-only detail panel a card opens:
`fixed right-0 top-0 z-50 flex h-screen w-full max-w-md flex-col border-l border-line bg-surface transition-transform duration-200`,
over a `bg-black/40 dark:bg-black/60` scrim.

- Header: mono id, title (`text-base font-semibold`, sans), then the priority and
  status badges and the project, milestone and agent chips. The chips are the
  card's sans recipe with a fixed cap (`max-w-[12rem]`, agent `max-w-[14rem]`).
- Body: Description, Stage Owners, Metadata, Comments and Agent Log, each under a
  `font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-muted`
  heading. Comments and log entries read oldest first, in hairline boxes with a
  sans agent chip and a mono timestamp.
- It closes from ✕ or the scrim. The scrim ignores clicks for the first 400ms
  (`BACKDROP_GUARD_MS`) and the tail of a double-click, so double-clicking a card
  does not close what it just opened.
- **It is a modal dialog** (`lib/useModalDialog.ts`): `role="dialog"`,
  `aria-modal="true"`, named by the card id and title through `aria-labelledby`.
  - Escape closes it, unless something else already used the key press, an IME
    composition is active, or another dialog is open on top. Over the phone rail
    drawer, one Escape closes the sheet only.
  - Focus moves to ✕ on open and back to the element that opened the sheet on
    close, or to the card itself if that element is gone (a live update can move
    a card to another column).
  - While it is open, `App.tsx` makes the header and `<main>` `inert`, so focus
    and pointer input stay in the sheet. The closed sheet is itself `inert`.
- The comment, log and assignment forms are hidden at the owner's request
  (v3.18.2) and commented out, not deleted: agents write through the API.

### 7.9 Board filters (`components/BoardFilters.tsx`)

Search, priority, assignee, harness (only when a card names one), sort, the
ownership bubbles, Reset (only while a filter is active) and Columns.

- Inputs and selects are
  `border border-line bg-surface font-sans text-[11px] text-ink`, sentence case.
  Buttons stay uppercase mono.
- **Ownership bubbles**: 16px circles in the §6.5 fills, each with a letter
  (G / A / R) in `#14130f` so the filter does not rely on colour, plus a neutral
  "show all" bubble. Selected ones take `ring-2 ring-offset-1 ring-ink`. Several
  can be selected at once.
- **One instance, two places** (v3.17.2). On desktop (`DESKTOP_HEADER_QUERY`: `md`
  up with a fine pointer, or `lg` up with any pointer) the row is portalled into
  the header. Everywhere else it sits above the board as its own strip.

| Width | Filter row |
|---|---|
| undocked, `< sm` | Search and count stay visible; the rest is behind a Filters button |
| undocked, `sm` up | All controls inline, wrapping |
| docked, `< 56.25rem` (900px) | The harness select is hidden |
| docked, `< 117.5rem` (1880px) | A full-width second header row |
| docked, `117.5rem` up | Inline in the first header row; shrinks and never wraps |

- Docked selects are capped (`max-w-[10rem]`, sort `12rem`), so a long agent id
  cannot widen the header. The tabs and the project picker come before the
  filters, so they do not move when the filters appear. Both rules are measured
  by `scripts/check-header-layout.mjs`.

---

## 8. Theming

- Class-based: `@custom-variant dark (&:where(.dark, .dark *))` in `index.css`
  makes `dark:` follow the class, and `.dark` on the root swaps every token.
- Three stored modes (v2.17.0): `'auto'` (follows OS `prefers-color-scheme`,
  the default with no stored choice), `'light'`, `'dark'` (explicit, always
  win). Resolution is pure and lives in `client/src/lib/theme.ts`:
  `parseStoredMode(stored)` turns a raw `localStorage` read into a mode (only
  the exact literals `'light'`/`'dark'` are explicit; anything else,
  including an explicit `'auto'`, a missing key or garbage, is auto);
  `resolveMode(mode, prefersDark)` resolves a mode to the applied
  `'light' | 'dark'` theme. Storage key: `theme` — `'auto'` is written
  explicitly rather than by removing the key, so every mode round-trips
  through one read path with no special-cased "no key" branch.
- The single compact toggle button cycles `nextMode(current)`: Auto → Light →
  Dark → Auto, labelled `AUTO`/`LIGHT`/`DARK` via `modeLabel`. The button is a
  fixed `w-16` width, not merely "similar-width" labels (v2.17.0 round 3): a
  WebKit-only repro showed LIGHT rendering a few px wider than AUTO/DARK,
  which was enough to tip the header-controls row into an extra wrapped
  line in a narrow viewport band — a fixed width removes the mode as a
  variable entirely. It carries a dynamic `title` from `themeToggleTitle`
  (e.g. "Theme: auto (follows system). Click for light"). Auto mode live-updates: a `matchMedia('(prefers-color-scheme:
  dark)')` `change` listener in `App.tsx` re-resolves the theme the instant
  the OS setting flips, no reload needed. `theme.test.mjs` locks the
  precedence, cycling and persistence rules; `client/index.html`'s pre-paint
  inline script mirrors the same stored-value handling so there is no flash
  of the wrong theme in any of the three modes on first load.
- Because `color-scheme` follows the class, native form controls switch with it.

---

## 9. Motion

Deliberately minimal. The brand mark's live card uses Tailwind's
`animate-pulse`. Interaction
feedback is `transition-colors` on hover and `active:scale-[0.98]` on buttons
(`0.95` on the board scroll buttons, `0.92` on the filter bubbles). Sheets slide
in over 200ms.

The only tokenised animation is `animate-fadeIn` (`fadeIn 180ms ease-out`,
opacity + a 2px rise), declared in `@theme`; its one user is the metrics
dashboard, which is currently hidden (§7.5). It is the only `@keyframes` rule in
the client. The Ask figure in About also loops SVG `<animate>` dots along its
route lines (`about/Ask.tsx`). Add animation sparingly.

**Reduced motion** (`prefers-reduced-motion: reduce`) is honoured everywhere:

- One media block in `index.css` turns off every CSS animation and makes every
  transition instant, sheets included.
- CSS cannot stop SVG `<animate>`, so the Ask figure does not render those
  elements, and each dot rests at the start of its line. It reads the preference
  through `useMediaQuery(REDUCED_MOTION_QUERY)`, so a change applies live.
- Scripted smooth scrolling (the board's `‹`/`›` buttons, About's chapter jumps)
  jumps instead. New scripted motion must check the preference itself.

---

## 10. Responsive

| Breakpoint | Behaviour |
|---|---|
| `< sm` | Header wraps; board columns are `85vw` snap-scroll; board padding `p-2`; secondary filters sit behind a Filters button |
| `sm` (≥640px) | Board padding `p-4`; undocked filters go inline |
| `md` (≥768px) | Columns become `w-72`; the docked Signal Rail appears (`w-80`), as do the `‹`/`›` scroll buttons on fine pointers; the `⋯` disclosure and Signal toggle hide; the filters dock into the header on fine pointers |
| `lg` (≥1024px) | The filters dock with any pointer; the agent-binding labels (`claim: …`) reveal |
| `117.5rem` (1880px) | The docked filters join the first header row (§7.9) |

Card badges stay inline at every width. The hidden metrics dashboard would step
2-up, 4-up at `sm`, 7-up at `md`.

Guarded by `client/src/lib/mobileToolbar.test.mjs` and `responsive.test.mjs`,
which also assert the `100dvh` `.h-screen` override, the plain `h-screen`
`.app-shell` (no `100lvh`, no fixed/inset shell), the phone-layout block
(document scroll, sticky header, full-height columns, overlay scroll lock —
see §5), the universal `*` `touch-action:
pan-x pan-y` (blocks iOS pinch zoom without narrowing which axis any nested
scroller can use; it must be on every element because WebKit resets
touch-action at each scroll container, and `manipulation` — which re-grants
pinch — is banned; JS layer in `pinchZoomGuard.ts`), and the `text-size-adjust: 100%` override (stops
WebKit's text autosizer from inflating prose independently of the
`any-pointer: coarse` input-zoom rule) all exist.

---

## 11. Accessibility

- Text contrast on `--bg`: light is 14.73:1 (`--ink`) / 4.97:1 (`--muted`); dark
  is 15.30:1 / 8.85:1. Operational foregrounds on `--surface` range
  5.03:1–8.20:1 in light.
- On its own tint a foreground is lower, but at full opacity every pair in §2
  clears 4.5:1 in both themes, on a card at rest and on a hovered one. The
  tightest are light `--warn` (4.53:1) and `--muted` (4.59:1), and on a hovered
  dark card `--test` (4.58:1) and `--fail` (4.55:1). `designHybrid.test.mjs`
  computes every pair from `index.css` and fails below 4.5:1. The Done column's
  `opacity-70` lowers the contrast of everything in it.
- **One focus ring.** `:focus-visible` in `index.css` draws a solid 2px `--ink`
  outline at a 2px offset on every focusable element (v3.26.0). A component may
  change the offset, never remove the ring: cards and activity rows draw it
  inset (`focus-visible:-outline-offset-2`) because their scrollers would clip
  it. `outline-none` is banned (§12).
- Status is encoded three ways — stripe, label, glyph — so it survives greyscale.
  The filter bubbles carry letters for the same reason.
- Interactive icons carry `aria-label` (`Scroll columns left/right`,
  `Toggle signal rail`, `Close`); so do status marks (`Status: IN_PROGRESS`,
  `Live connection`).
- `color-scheme` keeps native controls legible in both themes.
- Decorative icons are `aria-hidden`; the text beside them carries the meaning.

---

## 12. Anti-Patterns (enforced)

| Banned | Why | Checked in |
|---|---|---|
| `shadow-*` utilities | Depth is hairlines only | all of `client/src` |
| `rounded-full` | The system is rectilinear | all of `client/src` |
| any other radius, beyond the §4 exceptions | The system is rectilinear | `BugReportDialog.tsx` only |
| `Inter` | Not the chosen voice | all of `client/src` |
| `Roboto` | Not the chosen voice | all of `client/src` |
| `outline-none`, `outline-hidden`, `outline-0` | They remove the focus ring (§11) | all of `client/src` |
| the person glyph `U+1F464` | Replaced by the agent-id chip | the About sources, `App`, `Board`, `Column`, `TaskCard`, `TaskSheet`, `SignalRail`, `Portfolio`, `types.ts`, `api.ts` |
| the `fail` / `down` token on a priority, or on a status other than `BLOCKED` | Red means trouble (§2.3) | `priority.ts`, `status.js` |

"All of `client/src`" means every `.ts` and `.tsx` file, scanned by
`responsive.test.mjs` (`designHybrid.test.mjs` for the outline ban). The narrower
checks live in `bugReportContract.test.mjs`, `about.test.mjs`,
`optFeatures211.test.mjs`, `designHybrid.test.mjs` and the contract test in
`server/test/kanban.test.js`.

Never interpolate a Tailwind class inside a template string: the JIT scanner
cannot see it. `columnColors.test.mjs` checks this for the border classes in
`columnColors.ts`.

---

## 13. Where the Tokens Live / How to Change Them

1. **Add or change a colour** → edit the custom property in **both** `:root` and
   `.dark` in `client/src/index.css`, then confirm the `@theme` block at the top
   of that file maps it (`--color-<name>: var(--<name>)`; add it if new).
2. **Use it** → reference the Tailwind utility (`bg-surface`, `text-fail`), never
   a raw hex, and never interpolate a class name.
3. **A new column accent** → extend `ColumnColorToken`, `COLUMN_COLOR_TOKENS`,
   `COLUMN_COLOR_LABELS`, `ACCENT_CLASS`, `SWATCH_CLASS`, and (if it becomes
   stock) `DEFAULT_COLUMN_COLORS` in `client/src/lib/columnColors.ts`, keeping
   every class **literal**.
4. **A new status** → add it to `STATUS_STYLES` in `client/src/status.js`,
   `CANONICAL_STATUSES` in `lib/status.ts`, the server's `STATUSES` in
   `server/state-machine.js`, the `COLUMNS` list and the `groupTasks` buckets in
   `client/src/board-model.js`, `COLUMN_ACCENTS` in `Column.tsx`, and
   `DEFAULT_COLUMN_COLORS` in `lib/columnColors.ts`.
5. **A font change** → update the `--font-*` stack in `@theme` *and* the matching
   `.font-*` (or `body`) rule, all in `index.css`.

**Guards to keep green:** `client/src/lib/designHybrid.test.mjs`,
`theme.test.mjs`, `columnColors.test.mjs`, `about.test.mjs`,
`responsive.test.mjs`, `mobileToolbar.test.mjs`, `headerFilterDock.test.mjs`, and
the `DESIGN.md visual contract` test in `server/test/kanban.test.js`.
