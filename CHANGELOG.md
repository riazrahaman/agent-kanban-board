# Changelog

All notable changes to the Agent Kanban Board are documented here. This project
follows [Semantic Versioning](https://semver.org/). The displayed version in the
UI header is read live from `server/package.json` via `GET /api/health`, so a
version bump here is what the running board reports.

Release boundaries are also tagged in git (`v0.1.0`, `v1.0.0`, `v2.0.0`,
`v2.1.0`, `v2.1.1`, `v2.1.2`, `v2.2.0`, `v2.3.0`, `v2.3.1`, `v2.3.2`, `v2.3.3`, `v2.3.4`, `v2.3.5`, `v2.3.6`, `v2.3.7`, `v2.3.8`, `v2.3.9`, `v2.3.10`, `v2.3.11`, `v2.3.12`, `v2.3.13`, `v2.4.0`, `v2.5.0`, `v2.5.1`, `v2.5.2`, `v2.5.3`, `v2.5.4`, `v2.5.5`, `v2.5.6`, `v2.5.7`, `v2.5.8`, `v2.5.9`, `v2.5.10`, `v2.6.0`, `v2.7.0`, `v2.8.0`, `v2.9.0`, `v2.9.1`, `v2.10.0`, `v2.11.0`, `v2.12.0`, `v2.13.0`, `v2.14.0`, `v2.14.1`, `v2.14.2`, `v2.14.3`, `v2.14.4`, `v2.14.5`, `v2.15.0`, `v2.15.1`, `v2.15.2`, `v2.15.3`, `v2.15.4`, `v2.15.5`, `v2.15.6`, `v2.15.7`, `v2.15.8`, `v2.15.9`, `v2.15.10`, `v2.15.11`, `v2.16.0`, `v2.16.1`, `v2.16.2`, `v2.16.3`, `v2.17.0`, `v3.0.0`, `v3.1.0`, `v3.1.1`, `v3.2.0`, `v3.2.1`, `v3.2.2`, `v3.2.3`, `v3.2.4`, `v3.2.5`, `v3.3.0`, `v3.4.0`, `v3.5.0`, `v3.5.1`, `v3.5.2`, `v3.6.0`, `v3.6.1`, `v3.6.2`, `v3.6.3`, `v3.6.4`, `v3.7.0`, `v3.7.1`, `v3.7.2`, `v3.8.0`, `v3.8.3`, `v3.9.0`, `v3.9.1`, `v3.9.2`, `v3.9.3`, `v3.9.4`, `v3.9.5`, `v3.9.6`, `v3.10.0`, `v3.10.1`, `v3.10.2`, `v3.10.3`, `v3.10.4`, `v3.10.5`, `v3.11.0`, `v3.11.1`, `v3.11.2`, `v3.12.0`, `v3.12.1`, `v3.12.2`, `v3.12.3`, `v3.12.4`, `v3.12.5`, `v3.12.6`, `v3.12.7`, `v3.12.8`, `v3.12.9`, `v3.12.10`, `v3.13.0`, `v3.14.0`, `v3.14.1`, `v3.15.0`, `v3.16.0`, `v3.16.1`, `v3.16.2`, `v3.16.3`, `v3.16.4`, `v3.17.0`, `v3.17.1`, `v3.17.2`, `v3.18.0`, `v3.18.1`, `v3.18.2`, `v3.19.0`, `v3.19.1`, `v3.20.0`, `v3.21.0`, `v3.21.1`, `v3.22.0`, `v3.22.1`, `v3.23.0`, `v3.23.1`, `v3.23.2`, `v3.23.3`, `v3.24.0`, `v3.25.0`, `v3.25.1`, `v3.26.0`, `v3.27.0`, `v3.28.0`, `v3.29.0`, `v3.29.1`, `v3.29.2`, `v3.29.3`, `v3.29.4`, `v3.29.5`, `v3.29.6`, `v3.30.0`, `v3.31.0`, `v3.31.1`, `v3.32.0`, `v3.32.1`, `v3.32.2`, `v3.32.3`, `v3.32.4`, `v3.32.5`, `v3.32.6`, `v3.32.7`) — see `git tag -n`.

**Versioning policy.** Every user-visible change bumps `server/package.json`
(the UI reads it live), with the same number mirrored into the root
`package.json`. Additive features bump the **minor** version; backwards-
compatible fixes and polish bump the **patch** version; breaking changes bump
the **major** version. Each release gets a `## [x.y.z] — YYYY-MM-DD` section
here **and** an annotated git tag. Do not let work accumulate under
`## [Unreleased]` across a shipped change.

## [3.32.7] - 2026-12-27

### Changed
- **Mobile board:** hide the sticky `.column-indicator` bar until the active column's own header (`data-column-header`) scrolls past the sticky page header, with a zero-flow-height negative margin so column headers are never duplicated at the top and scrolling produces no layout shift.
- **Ask-the-Board retrieval:** `excerptWindow()` now returns small files in full when they fit inside `maxChars` (so top-of-file defaults like `KANBAN_ARCHIVE_AFTER_DAYS` in `server/store/archive.js` are never clipped), and `gatherSourceContext()` carries forward the top file from the prior user turn and cited paths from the last assistant turn on weaker follow-up questions.
- **Ask-the-Board lexical improvements (from `cce`):** added light stemming (`stemWord()`, preserving exact symbols/env vars), `extractCitedPaths()`, and `docs/CONFIGURATION.md` in `FILE_MAP`.

## [3.32.6] - 2026-12-23

### Fixed
- The Ask popover's **Status** and **Blocked** quick-action buttons now get the instant deterministic answer instead of a model call. `server/askFastPath.js` accepts the buttons' exact wording (`What is the status of the board?`, `What is the status of project X?`, `Which cards are blocked in project X?`): a trailing `of|in|for project <name>` is peeled off and answered scoped to that project. An unknown project, or one outside `KANBAN_ASK_SNAPSHOT_PROJECTS`, still falls through to the model and never widens the allow-list. `kanban.askchat.test.js` reads the button text from `client/src/components/AskDrawer.tsx` so the two cannot drift apart again.

## [3.32.5] - 2026-12-23

### Changed
- Refreshed About page screenshots (`board.png`, `picker.png`, `task-sheet.png`, `dark.png`, `mobile.png`) from an isolated `v3.32.4` board with fictional sample tasks (showing `block_kind`, `Unblock -> Ready`, and the `Ask` dock button).
- Updated `AskArchitectureFigure` (`client/src/about/Ask.tsx`) for the compact floating popover, `qwen4:35b-a3b`, `askFastPath.js`, `askGuard.js`, `KANBAN_ASK_VERIFY_PASS`, and multi-turn `history[]`/`mode`; hid redundant `"Open live demo"` / `"Open the live board"` links when already viewing the live site (`client/src/components/About.tsx`); updated `TOUR_SHOTS` captions and `ORCHESTRATOR_SKILL.notes` in `client/src/lib/aboutContent.ts`.

## [3.32.4] - 2026-12-23

### Improved
- Updated `PROTOCOL_KNOWLEDGE` in `server/askKnowledge.js` with `v3.30.0–v3.31.0` mechanics (circuit breaker, `BLOCKED` exit guard, Telegram remote unblock, PR completion contract, run ledger, handoff evidence guard, `scheduled_until`) and clarified `stall_warning`/`lease_warning` as non-mutating.
- Broadened deterministic fast-path patterns in `server/askFastPath.js` (4/4 `live_fastpath` matches, ~2ms). Isolated `qwen4:35b-a3b` eval improved from `27/36` (75.0%) to `33/36` (91.7%) with `0/28` wrong refusals, `100%` valid citations, and `100%` off-topic/injection decline before the final 1-line fast-path trim fix.

## [3.32.3] - 2026-12-23

### Changed
- Updated the About / Field Guide page (`client/src/lib/aboutContent.ts`) to cover the `v3.32.0–v3.32.2` Ask chatbot features (`AskDrawer` floating popover, `SafeMarkdown`, `askFastPath.js`, `askGuard.js`, `KANBAN_ASK_VERIFY_PASS`, and `scripts/eval-ask.mjs`).

## [3.32.2] - 2026-12-23

### Changed
- Restyled `AskDrawer` as a compact bottom-right floating popover on desktop (no dimmed backdrop) with a single-row header, quick-action toolbar (`Project` selector, `Status`, `Blocked`), inline follow-up chips (`Simpler`, `Go deeper`, `Example`), wrapped `Sources` chips, and a single-row `<input>` + `Send` composer (full-width bottom sheet on mobile, `DESIGN.md` compliant).

## [3.32.1] - 2026-12-23

### Fixed
- **Telegram `/ask` answers render as formatted text.** The reply used to HTML-escape the model's Markdown and send it unchanged, so the chat showed literal `**` markers, backticks and pipe-table rows. A new converter (`server/telegramMarkdown.js`) rewrites the answer into Telegram's HTML subset before sending: bold, italic, strikethrough, inline code, fenced code (`<pre>`), `http(s)` links, headings (bold lines), bullet / numbered / task lists and blockquotes. Telegram has no tables, so each body row of a pipe table becomes one bullet line (`• <b>first cell</b> · second · third`) and the header and separator rows are dropped. All input is HTML-escaped before any tag is added, inline spans cannot cross, and an answer whose converted form is not well formed falls back to the plain escaped text. Covered by `server/test/kanban.telegrammarkdown.test.js`.

## [3.32.0] - 2026-12-23

Ask-the-Board chatbot upgrade: multi-turn conversation history, short/deep response modes, deterministic zero-LLM fast-path, rule-first topic guard with optional fact-check pass and citation validation, AskDrawer UI with safe markdown rendering, and offline evaluation harness.

### Added

- **Multi-turn chat, modes & fast-path (`server/routes/ask.js`, `server/askFastPath.js`):**
  - `POST /api/ask` now accepts validated, capped `history[]` (`MAX_HISTORY_TURNS = 6`, `MAX_HISTORY_ENTRY_CHARS = 1500`, `MAX_HISTORY_TOTAL_CHARS = 6000`) and `mode: 'short' | 'deep'` (defaults to `short`).
  - Deterministic zero-LLM fast-path (`tryAskFastPath`) answers exact board status/column-count, blocked-list, and health/version/deploy-drift queries directly from the in-process store without calling the LLM or spending rate-limit quota.
  - Specific safe error codes (`ollama_offline`, `model_not_found`, `upstream_auth_error`, `upstream_rate_limit`, `empty_answer`, `timeout`, `gateway_error`) alongside backwards-compatible `error` field.
  - Structured metadata-only request logging (`[kanban ask] request {...}`) recording provider, model, mode, history_turns, prompt_tokens_est, latency_ms, fast_path, and status — never question, answer, password, or API key.
- **Topic guard, citation validator & verify pass (`server/askGuard.js`, wired into `server/routes/ask.js`):**
  - Rule-first `checkAskTopic(question)` declines prompt-override/jailbreak, secret-extraction, and obvious off-task requests before fast-path or LLM invocation (zero billable charge, returns `{ provider: 'guard', model: 'rule', declined: true, verified: true, sources: [] }`).
  - Optional second-pass fact-check via `KANBAN_ASK_VERIFY_PASS=1` runs `verifyDraftAnswer()` at `temperature: 0` with `max_tokens + 400` against the same source context and degrades safely to the draft with `verified: false` on error/empty output.
  - Code-checked `validateAndExtractCitations()` strips unknown `[file:...]` and `[card:...]` citations, reports `dropped_citations`, and returns deduplicated `sources[]` built strictly from valid IDs.
- **AskDrawer UI & SafeMarkdown (`client/src/components/AskDrawer.tsx`, `client/src/components/SafeMarkdown.tsx`, `client/src/lib/ask.ts`):**
  - Slide-over chat drawer supporting multi-turn conversation, Short/Deep mode toggle, deterministic/guard/verified badges, source citation chips, and keyboard focus management.
  - Zero-`dangerouslySetInnerHTML` markdown renderer (`SafeMarkdown.tsx`) for headings, lists, inline code, fenced code blocks, bold/italic, and safe links.
- **Evaluation harness (`scripts/eval-ask.mjs`, `scripts/eval/ask-questions.json`):**
  - Frozen question dataset with SHA-256 hash verification, refusal detection, citation validation, fast-path scoring, and aggregate metrics reporting.

### Configuration

- New env var (documented in `.env.example` and `docs/CONFIGURATION.md`): `KANBAN_ASK_VERIFY_PASS`.

### Tests

- Added `server/test/kanban.askchat.test.js`, `server/test/kanban.askguard.test.js`, `server/test/kanban.askeval.test.js`, and `client/src/lib/askDrawer.test.mjs`.
- Updated `TRUST_METRICS` in `client/src/lib/aboutContent.ts` to `1683` server / `495` client tests.

## [3.31.1] - 2026-12-23

### Changed
- Updated the About / Field Guide page (`client/src/lib/aboutContent.ts`) to document all shipped v3.30.0 and v3.31.0 features: `BLOCKED` exit guard, reclaim circuit breaker (`KANBAN_MAX_RECLAIMS`, `block_kind`, `POST /api/tasks/:id/unblock`), TaskSheet Unblock UI, two-way Telegram control bot, PR completion contract, claim run history ledger, handoff evidence & `created_cards` guard, and lease-free `scheduled_until` wake (plus 7 new env vars and 2 FAQ entries).

## [3.31.0] - 2026-12-23

Hermes adoption release: PR completion contract gate, additive per-claim run history ledger, optional handoff evidence & `created_cards` check, and lease-free scheduled wake-up parking.

### Added

- **`pr-completion-contract` (`server/prCompletionContract.js`):** optional `completion_contract` (`'local-only'`, `'OWNER/REPO'`, or exact GitHub PR URL) and `published_pr` fields validated in `server/task-fields.js`. When transitioning `READY_TO_SHIP -> DONE` on a card with a non-local contract, `store.patchTask` verifies exact-head GitHub CI outside `withMutationLock`, fails closed (`409 pr_contract_failed` with `code` and `receipt`) on missing/pending/failing/cancelled/stale checks or network/auth errors, uses optional `KANBAN_GITHUB_TOKEN` with ASCII-only outbound headers, and never logs or returns tokens or raw upstream bodies.
- **`claim-run-history-ledger` (`server/runLedger.js`):** additive per-claim `task.runs[]` ledger recording compact summary rows whenever an active `claim_id` closes (`handed_off`, `reclaimed`, `released`, `done`), bounded inline (`RUNS_INLINE_CAP = 50`) with overflow spilled to `<datadir>/spill/<project>/<taskId>.runs.jsonl`. `getMetrics()` adds `runs_by_harness` (counts by outcome + `median_duration_ms`). `masterUnlock.js` redacts free-text `error` from run rows.
- **`handoff-evidence-and-card-check` (`server/handoffGuard.js`):** optional handoff evidence guard on `IN_PROGRESS -> IN_REVIEW` and `READY_TO_SHIP -> DONE` (enabled globally via `KANBAN_REQUIRE_HANDOFF_EVIDENCE` or per transition via `require_handoff_evidence: true`), requiring non-empty `handoff_summary`/`summary`/`evidence` in the PATCH body or a non-empty post-claim `agent_logs` entry. Also verifies declared `created_cards` IDs exist in the same project, rejecting phantom follow-up card references.
- **`scheduled-wakeup-park` (`server/scheduledWake.js`):** lease-free `scheduled_until` ISO-8601 future timestamp for parking unowned cards in `BACKLOG` (preferred) or `BLOCKED` with `block_kind: 'scheduled'` without holding a claim slot or triggering the reaper. When `scheduled_until` passes and all same-project `depends_on` entries are `DONE`, the reaper auto-wakes the card to `READY` without disturbing human-only `BLOCKED` cards.

### Configuration

- New env vars (documented in `.env.example` and `docs/CONFIGURATION.md`): `KANBAN_GITHUB_TOKEN`, `KANBAN_REQUIRE_HANDOFF_EVIDENCE`.

### Documentation & Tests

- Added 4 server test suites (`kanban.prcontract.test.js`, `kanban.runledger.test.js`, `kanban.handoffguard.test.js`, `kanban.scheduledwake.test.js`) and updated `kanban.aggregates.test.js` for `runs_by_harness`.
- Bumped version pins across `package.json`, `server/package.json`, `server/package-lock.json`, `docs/SYSTEM_DESIGN_AND_ARCHITECTURE.md`, `docs/USER_AND_OPERATOR_MANUAL.md`, `docs/PRESENTER_RUNBOOK.md`, `docs/presentation/index.html`, `docs/presentation/deck/slides/cover.html`, `skills/kanban/SKILL.md`, `skills/kanban/README.md`, `docs/FILE_BY_FILE_EXPLANATION.md`, `docs/HANDOVER.md`, and `README.md`.

## [3.30.0] - 2026-12-22

Reclaim circuit breaker, `BLOCKED` exit hardening, two-way Telegram control bot, and `block_kind` / Unblock UI.

### Added

- **`blocked-exit-and-autounlock-guard`:** `canRoleTransition` in `server/state-machine.js` denies `BLOCKED` exit for regular agent roles (privileged-only entry and exit). Dependency auto-unlock fires only for `block_kind === 'dependency'` or untyped (`null`) blocks.
- **`reclaim-circuit-breaker-block-kind`:** typed `block_kind` (`dependency`, `needs_input`, `capability`, `transient`, `scheduled`), server-owned `consecutive_reclaims`, `block_recurrences`, `block_escalated`, optional per-card `max_retries`, `KANBAN_MAX_RECLAIMS` (default `3`, `0` disables), `circuit_breaker_tripped` signal/log, and privileged `POST /api/tasks/:id/unblock` (`expected_version` / `If-Match`).
- **`telegram-webhook-foundation`:** fail-closed `POST /api/telegram/webhook` (`server/routes/telegramWebhook.js`) mounted before auth/rate-limit middleware; requires `KANBAN_TELEGRAM_BOT_TOKEN`, `KANBAN_TELEGRAM_CHAT_ID`, `KANBAN_TELEGRAM_WEBHOOK_SECRET`, and `KANBAN_TELEGRAM_ALLOWED_USER_IDS`; constant-time secret check; enforces both `chat.id` and `from.id`; refuses destructive commands; audits `actor: "tg:<user_id>"` with `adminCredential: false`.
- **`telegram-query-commands`:** in-process read-only Telegram commands (`server/routes/telegramCommands.js`): `/status`, `/blocked`, `/stalled`, `/card`, `/logs`, `/metrics`, `/health`.
- **`telegram-inline-unblock-and-actions`:** safe Telegram actions (`server/routes/telegramActions.js`): `/unblock`, `/block`, `/comment`, `/assign`, `/priority`, `/backup`, inline callbacks (`unblock:*`, `logs:*`), and reply-to-alert comment routing.
- **`telegram-ask-and-daily-digest`:** `/ask <question>` reusing `server/askKnowledge.js` in-process (`server/routes/telegramAsk.js`) with ASCII-only header hygiene, plus optional periodic Telegram digest (`server/telegramDigest.js`, `KANBAN_TELEGRAM_DIGEST_INTERVAL_MS`, default `0` = disabled).
- **`tasksheet-unblock-button-ui`:** `block_kind` badge and escalated indicator on `TaskCard.tsx`, plus breaker summary and token-gated `Unblock → Ready` button in `TaskSheet.tsx` backed by `unblockTask()` in `client/src/api.ts`.

### Configuration

- New env vars (documented in `.env.example` and `docs/CONFIGURATION.md`): `KANBAN_MAX_RECLAIMS`, `KANBAN_TELEGRAM_WEBHOOK_SECRET`, `KANBAN_TELEGRAM_ALLOWED_USER_IDS`, `KANBAN_TELEGRAM_API_URL`, `KANBAN_TELEGRAM_DIGEST_INTERVAL_MS`.

### Documentation & CI

- Bumped version pins across `package.json`, `server/package.json`, `server/package-lock.json`, `docs/SYSTEM_DESIGN_AND_ARCHITECTURE.md`, `docs/USER_AND_OPERATOR_MANUAL.md`, `docs/PRESENTER_RUNBOOK.md`, `docs/presentation/index.html`, `docs/presentation/deck/slides/cover.html`, `skills/kanban/SKILL.md`, `docs/FILE_BY_FILE_EXPLANATION.md`, and `README.md`.
- `.github/workflows/ci.yml`: added `KANBAN_TELEGRAM_API_URL`, `KANBAN_TELEGRAM_DIGEST_INTERVAL_MS=0`, `KANBAN_MAX_RECLAIMS=3` to the layout guard env, unset webhook vars on the feature-OFF server, and seeded a `BLOCKED` card with `block_kind: 'needs_input'`.

## [3.29.6] - 2026-12-22

Fixes in `scripts/restore-backup.mjs`. The server is unchanged.

### Fixed

- **Snapshots without a base file are accepted.** The script refused (exit code 2) any snapshot with neither the default project's `tasks.json` nor a non-empty `tasks/` directory. A small default-project board that has not been compacted yet has only `tasks.json.journal.jsonl`, so its valid snapshots were refused. Now any non-empty board file is enough: a base file, a journal, `tasks/`, `archive/`, `trash/`, settings, `spill/`, or git cards next to a manifest. An empty snapshot, or a directory with no board data, is still refused.
- **An in-place restore gives the snapshot's data.** The script copied over the live files. If a project had been compacted after the snapshot, its newer base file made the server ignore the restored journal and keep the newer data; a leftover live journal could also replay newer changes over a restored base file. The script now first moves live board data to `<data-dir>/backups/.pre-restore-<timestamp>/` and prints that path. This covers the default project, named projects, archive, trash, settings, spill files, `--default-into` and `--git-into`. It also covers a custom `KANBAN_DATA_FILE` name in a snapshot without a manifest.
- **Unknown arguments are refused.** The script ignored options it did not know, so `--dryrun` performed a real restore. Unknown, repeated, incomplete or surplus arguments now give a usage error before anything is touched.

### Changed

- After an in-place restore, projects and cards created after the snapshot are no longer on the board. They are kept in the `.pre-restore-<timestamp>/` folder. Nothing is deleted, and backup rotation never removes that folder: delete it yourself once the restore is verified.
- `.secrets/`, the data directory's own `backups/`, the `.git` of a separate `--git-into` target and files that are not board data stay in place. A git project named `backups` is kept aside like any other. With the git root at or inside the data directory, the snapshot holds its own `.git`, so the live one is moved aside. Any other live file that the snapshot also holds, such as `audit.jsonl`, is moved aside instead of being overwritten.
- `archive/` and `trash/` are moved whole, except in a `--default-into` directory, which may be shared: there only project files are moved.
- If a file cannot be moved, the files already moved are put back and nothing is restored. A copy that fails halfway is not rolled back; the script names the folder with the previous files.
- The script refuses a target that is the snapshot directory or lies inside it (also when the path is spelled in another letter case on a case-insensitive filesystem), a target inside `<data-dir>/backups/`, `--default-into` for a snapshot without a manifest, a snapshot that lies inside a folder it would have to move, and an unsafe `live_file` path in the manifest.
- `--dry-run` also lists what would be moved aside. It still writes nothing.

### Documentation

- `docs/RESTORE.md`: the manual workarounds for both problems are removed and the new behaviour is described, with its limits: nothing detects a running server, some git cards can remain, and later snapshots can include `.pre-restore-*` folders when `KANBAN_DATA_DIR` is unset. The health check now comes before stopping the service.

### Tests

- A `.git` file held by a snapshot (linked worktree) is no longer copied over the target's own.
- New `kanban.restorebackup.test.js` (26 tests), including one that starts the server on a data directory restored in place. Server suite 1542 -> 1567; client unchanged at 485.

## [3.29.5] - 2026-12-22

Accessibility fixes in the board UI, and two documentation rules stated exactly.

### Fixed

- **Warning text contrast, light theme.** `--warn` goes from `#8A6A12` to `#886812`. On its own tint (the `IN_REVIEW` badge and the warning chips) that is 4.41:1 -> 4.53:1, above the WCAG AA minimum of 4.5:1; on the card surface 4.89:1 -> 5.03:1.
- **Two accent texts, dark theme.** On a hovered card, text on its own tint fell below 4.5:1. `--down` (used by `--fail`) goes from `#ff7a55` to `#ff815e` (4.35:1 -> 4.55:1) and `--test` from `#b38cff` to `#b793ff` (4.31:1 -> 4.58:1).
- **The task sheet is a modal dialog.** It has `role="dialog"`, `aria-modal` and a name (the card id and title). Escape closes it. Focus moves to the close button on open and returns to the element that opened the sheet, or to the card if that element is gone. The header and the page behind an open sheet are `inert`, and so is the closed sheet. With the phone rail drawer open underneath, one Escape closes the sheet only. New `client/src/lib/useModalDialog.ts`.
- **`prefers-reduced-motion` is honoured.** CSS animations stop and transitions are instant, the moving dots in the About page's Ask figure stand still, and the board's column scroll buttons jump instead of scrolling smoothly.

### Documentation

- **Lapsed leases.** The rule from v3.29.1 is now stated exactly: the former holder cannot renew a lapsed lease on a card in an active stage. On a `BLOCKED` card a single-card heartbeat or a `PATCH` by the holder still renews it, and a `PATCH` to an active stage re-arms the owner's lease; a log, a declared wait and the bulk heartbeat do not.
- **`KANBAN_AUTH_RATE_LIMIT_PER_MIN=0`** disables the board's failed-auth limiter only. The master-password unlock and Ask-the-Board keep their own counters and go back to their default limit of 10.
- `DESIGN.md`, the operator manual, the file guide, the presentation page and the deck follow the new colours and behaviour.

### Tests

- Nine new client tests: `useModalDialog.test.mjs` (5), `reducedMotion.test.mjs` (3), and one in `designHybrid.test.mjs` that computes the contrast of every colour token on its tint, the surface, the page and a hovered card in both themes. Client suite 476 -> 485; server unchanged at 1542.

## [3.29.4] - 2026-12-22

Documentation only: every document was audited and brought in line with the shipped code. No behaviour change.

### Fixed

- **Examples that failed as written.** Write calls in the presenter runbook (section 8 demo), the presentation page, the deck's claim slide, `ONBOARDING.md` and the operator manual were missing `X-Agent-Id`. With a credential that binds no `agent_id`, a claim or log without it gets `400 agent_id is required`. The header is added. The token check in `skills/kanban/README.md` was missing `X-Agent-Role` and got `403` with an unbound token; that is added too.
- **`DESIGN.md`** rewritten to match the shipped UI: colour tokens, typography, status and priority encoding, component recipes, and which test enforces which ban.
- **`docs/HANDOVER.md`, `docs/SYSTEM_DESIGN_AND_ARCHITECTURE.md`, `docs/FILE_BY_FILE_EXPLANATION.md`** updated to the current modules and releases. The system design has a new section 5.3 on leases, stall deadlines, warnings and declared waits.
- **`docs/USER_AND_OPERATOR_MANUAL.md`** now covers holding a lease, declared waits and `agent-watch`.
- **`skills/kanban/`** (`SKILL.md` and `README.md`), `README.md`, `AGENTS.md` and `ONBOARDING.md` corrected; ADR-001, ADR-004 and ADR-006 carry dated notes where the code differs from the text.
- **`docs/CONFIGURATION.md`** (generated): only the exact value `false` turns `KANBAN_GIT_COMMIT` off. `KANBAN_AUDIT_LOG` and `KANBAN_ROLE_CROSSING_AUDIT` are off only when unset, empty, `0` or `false`, so `off` turns them on. The same exact values are now given for `KANBAN_AUTH_LOG` and `KANBAN_HOLDER_WRITE_RENEWS_ALL`.
- Test counts in the README, the handover, the file guide, the presentation page and the deck set to the real numbers.

### Documentation

- `docs/RESTORE.md`: the restore drill was run again on 2026-12-22 and recorded. Known limit: `scripts/restore-backup.mjs` refuses a snapshot with neither the default project's `tasks.json` nor a non-empty `tasks/` directory, such as one that holds only the default project's journal; the manual copy is documented. An in-place restore must move the live files aside first, because a newer `<project>.json` makes the server ignore the restored journal; the procedure now says so. Both are tracked on board card `restore-journal-only-snapshot`.

### Removed

- Redundant files: `DESIGN_SYSTEM.md`, `docs/with-images/`, `docs/skillport/SKILLPORT_DOCS.md`, `docs/figures/tunnel-fix/`, `docs/images/` and `scripts/generate-diagram-images.js`. The diagrams stay as mermaid blocks in the documents.
- The expired picomatch entry (GHSA-fc5q-39xc-vjpf) in `scripts/audit-allowlist.json`. The audit gate passes without it.

### Tests

- `kanban.version.test.js` no longer pins the removed `docs/with-images/` copies. Test counts unchanged: 1542 server, 476 client.

## [3.29.3] - 2026-12-20

Board search also matches the project name.

### Fixed

- The "Filter tasks" box now matches a card's `project` as well as its id, title, description, branch and assigned agent (`client/src/lib/filterTasks.ts`). Before, typing a project name on the "all projects" view found only the few cards that happened to mention it elsewhere, although every card carries the project chip.

### Tests

- `filterTasks.test.mjs`: new case for project-name search (case-insensitive match, no match for another project, a card without a project neither throws nor matches). Client suite 476 tests (About page count updated).

## [3.29.2] - 2026-12-19

Codex review follow-up on `agent-watch` reconnect keep-alive stop persistence.

### Tests

- `kanban.agentwatch.test.js`: replaced the broken two-card reconnect test (where card B received `200` and never stopped) with two three-card reconnect re-prime tests (`A`, `B`, `C` active so `B` exhausting wait budget with `409 wait_budget_exhausted` does not trigger exit `14`):
  - **Unchanged `claim_id`:** `B` keeps its keep-alive stop across the reconnect with zero further keep-alive writes while `A` and `C` keep getting keep-alives.
  - **Changed `claim_id` (same-agent reassign):** `B`'s stop is cleared on re-prime and `B` receives keep-alives again under the new `expected_claim_id` while `A` and `C` stay active.
- Server tests 1541 -> 1542, client tests unchanged at 475 (About page `TRUST_METRICS`, counted by regex over declarations: 1481 -> 1482 server).

## [3.29.1] - 2026-12-19

Two follow-ups from the Codex review of v3.29.0, plus both review rounds on this release.

### Fixed

- **A holder write could still bring back a lapsed lease.** v3.29.0 stopped a log from an expired holder renewing its lease. A `PATCH`, a single-card heartbeat or a re-claim could still do it between `claim_expires_at` and the next reaper sweep. Every holder write path now checks the lease against the lease clock under the mutation lock (the new `leaseLapsedAt` helper in `store/leases.js`). Once `claim_expires_at <= now`, nothing the former holder does renews it:
  - **PATCH, field edit:** accepted (version bumps, progress recorded). Neither the lease nor the holder's sibling leases are renewed.
  - **PATCH, status transition that leaves custody with the lapsed holder** (`IN_PROGRESS -> IN_REVIEW` stays with the builder): accepted, and the expired `claim_expires_at` stays. The reaper still reclaims the card as `lease_expired`. A transition that hands the card to a **different** worker still gives that worker a fresh lease, because that is a new grant and not a revival.
  - **Single-card heartbeat** (`POST /tasks/:id/heartbeat`): `409` with the existing `reason: "not_lease_holder"`, and nothing is written. This includes privileged callers.
  - **Re-claim of an active card the agent still holds** (`POST /tasks/:id/claim`): `409 not_lease_holder`. Re-claiming with a live lease still works. The lapse is checked before the per-agent claim cap, so a lapsed holder at `KANBAN_MAX_CLAIMS_PER_AGENT` gets `not_lease_holder`, not `claim_limit`.
  - **Recovery advice:** both 409s carry a `hint` (also appended to `error`). The hint depends on whether the card will be reaped. When it will, the reaper returns it to `READY` and the agent claims it again there. When it won't (a `READY_TO_SHIP` card, which is never reclaimed, or `KANBAN_REAP_ENABLED=false`), an operator hands it back with `POST /api/tasks/:id/assign` (admin credential; `agent_id: null` releases it).
  - **Bulk heartbeat** (`POST /agents/:id/heartbeat`): unchanged. It already skipped lapsed leases and still answers `200`.
  - **Exempt:** `BLOCKED` cards. They are never swept, and leaving `BLOCKED` re-arms the lease (COR-13), as before.
### Added

- **`expected_claim_id` guard on `POST /api/tasks/:id/logs`.** Accepts an optional `expected_claim_id`; under the mutation lock, if present and different from `task.claim_id`, the server rejects `409` with `reason: "claim_id_mismatch"` and writes nothing (absent leaves existing behaviour unchanged). `agent-watch --keepalive` sends `expected_claim_id` on every keep-alive when known and reconciles `claim_id_mismatch` like a stale generation without stopping the new claim.

### Fixed (agent-watch)

- **`agent-watch --keepalive` stopped set is per claim generation.** A `400` or `409 wait_budget_exhausted` stop is now keyed by `(card id, claim generation)` (`isStopped` + `isSameClaim`, plus clearing stops for cards without a `claim_id` on reconnect re-prime). If card A exhausts its wait budget while card B is still held and a later same-agent `/assign` (or re-prime) gives A a fresh `claim_id`, A's old stop is forgotten and keep-alives resume for the new claim; exit `14` still triggers when every card's current claim is stopped.

### Tests

- New `server/test/kanban.leaselapse.test.js` (15): `leaseLapsedAt`, a live-PATCH control, a lapsed field edit, a lapsed self-custody transition, custody handed to a new worker, no sibling renewal from a lapsed write, a single-card heartbeat (409), a re-claim (409, live re-claim still 200) and the bulk heartbeat (lapsed card skipped). Review round 1 added: a lapsed holder at a claim cap of 1 gets `not_lease_holder` (a new claim still gets `claim_limit`); the recovery `hint` for reaping disabled, reaping enabled and `READY_TO_SHIP`; the `claim_id` lifecycle (claim, heartbeat, edit, self-custody, same-agent assign, hand-off, release, reclaim, re-claim); and `claim_id` through a JSON reload and a git-yaml round-trip. Review round 2 added `expected_claim_id` on `POST /:id/logs` (mismatch refused 409 `claim_id_mismatch` with nothing written, match accepted, absent/`null` unchanged, released card refused). All run on the injectable clock.
- `kanban.lease.test.js`: test 9 relied on a heartbeat reviving an expired-but-unswept lease. It now races a heartbeat on a still-live lease against the sweep. New 9b: a lapsed lease is refused for the holder, an admin caller and over HTTP, and the reaper still reclaims it.
- `kanban.agentwatch.test.js` (13): generation carry and replacement rules, and two fake-board races in which a delayed `409 wait_budget_exhausted` and a delayed `200` with stale deadlines arrive after the claim was replaced. Both fail on v3.29.0. Review round 1 added six, all failing on the first v3.29.1 cut: `claim_id`-driven generations; a delayed 409 after a same-agent assign; release + re-claim during an outage; a reconnect alone invalidating an in-flight 400; a delayed reconcile `GET` after a newer claim (no exit 12); and a `GET` showing a newer claim of ours. Review round 2 added four: two-card stopped-per-generation across same-agent `/assign` (plus exit 14 once remaining claims stop), two-card reconnect re-prime with a new `claim_id`, sending/omitting `expected_claim_id`, and `409 claim_id_mismatch` reconciliation without stopping the new claim. The fake board's `onLog` and `onGet` may now return a promise.
- Server tests 1513 -> 1541, client tests unchanged at 475 (About page `TRUST_METRICS`, counted by regex over declarations: 1453 -> 1481 server).

## [3.29.0] - 2026-12-19

Origin: on 2026-12-19 the same two `IN_PROGRESS` cards were reclaimed twice as `progress_stalled`. The server behaved as specified; the protection chain had no redundancy. The warning fires once per window, its only path to the agent was one host wake, `agent-watch` exited when the board's own redeploy closed the stream, and the skill relied on that wake.

### Added

- **Holder-declared bounded wait.** `POST /api/tasks/:id/logs` accepts an optional `wait: {reason, for_ms}`. Only the current lease holder with a live lease may declare one: anyone else, an unclaimed card, or a holder whose lease has already expired gets `409` with `reason: "not_lease_holder"` (the same answer a non-holder heartbeat gets) and the log is not written. A malformed wait is a `400`. Consecutive waits by the same holder share ONE budget, the new `KANBAN_MAX_WAIT_MS` (default 7200000 = 2 h; `0` disables declared waits), counted from the first wait (internal `waiting_chain_since`). Each wait is clamped to that end, and once it is reached further waits get `409` with `reason: "wait_budget_exhausted"` and are not written (no progress, no lease renewal), so the reaper reclaims the card by budget end + stall window at the latest. A plain log, a PATCH or a custody change starts a fresh chain. The card stores `waiting_until` (ISO-8601) and `waiting_reason` (HTML-escaped), and `stallDeadlineMsFor` returns the later of the normal deadline and `waiting_until`. So `stall_deadline_at`, the `stall_warning` sweep (re-armed for the new deadline) and the `progress_stalled` reaper share one predicate. The lease is never extended by a wait: `lease_expired` still applies. The wait ends at the holder's next write that is not itself a wait (a plain log, a PATCH, a status change), and at a claim, assignment, release, reclaim or trash restore. Every task body carries `waiting_until` / `waiting_reason` (`null` when no wait is active). Summary readers under `KANBAN_MASTER_PASSWORD` get `waiting_until` only. Task bodies also carry `lease_window_ms`, the effective lease window behind `claim_expires_at` (pinned or default TTL). The fields are persisted in the JSON store, its journal and git-yaml cards.
- **Wait chip.** A card with a wait in the future shows a quiet `waiting: <reason> · until HH:MM` chip in its meta row.
- **`agent-watch --keepalive`.** With `--wait-reason <text>` (required) and `KANBAN_TOKEN`, the helper keeps held cards alive instead of waking the agent. A keep-alive fires when a held card comes within `--stall-margin` (default 8 min) of `stall_deadline_at`, or within `--lease-margin` of its lease, or when a `stall_warning` / `lease_warning` arrives (including one missed during a reconnect gap, judged from the local deadlines). It posts the holder's own `waiting: <reason> (agent-watch keep-alive #n)` log with a declared wait, sending the holder's `X-Agent-Id` / role / harness headers, for every eligible card each tick. It never posts a plain log. A refused wait (`400`, or `409 wait_budget_exhausted`) stops keep-alive for that card. A `409 not_lease_holder` is reconciled by reading the card: a higher `reclaim_count` (even if this agent has re-claimed it) or a card no longer ours exits `12`, and an expired lease exits `11`. Each keep-alive gets a unique sequence number. After `--max-wait` (default 120 min), or as soon as every card still held has refused its wait (re-checked after every change to the held set), it stops writing and exits with the new code `14`, so a wedged agent is still reaped. A reclaim still exits `12`. The token is read only from `KANBAN_TOKEN` and never printed.

### Changed

- **`agent-watch` reconnects instead of exiting on stream loss.** A connect failure, a closed stream (a board redeploy) or a silent one is retried with jittered backoff from 1 s to 30 s, with a fresh stream ticket each time and a re-primed held map. On the re-prime it reports what the gap hid: a card whose `reclaim_count` rose exits `12` (even if this agent re-claimed it during the gap), and a warning point that fell inside the gap exits `10` / `11` (or triggers a keep-alive). The lease warning point now uses the effective lease window, so unpinned leases are covered. Exit `13` now means only: 401/403, never connected within 2 minutes, or an outage that lasts until within max(`--lease-margin`, 1 min) of the nearest held deadline. Without `--keepalive`, exit codes 10/11/12 are unchanged.
- **Skill: "Keep-alive before you yield (MANDATORY)" replaces "Wake on Warning".** Never end a turn holding a `PLANNING` / `IN_PROGRESS` card unless an independent process that itself writes to the board is running (`agent-watch --keepalive`, or a waiter that logs). Declare bounded waits with the wait field. Host wakes are best-effort, for acting on results. Merged work waiting on gates, CI or a deploy sits in `READY_TO_SHIP`; work waiting on the owner goes to `IN_REVIEW`. The Reclaim Alerts "do not poll" sentence no longer reads as forbidding a keep-alive.

### Fixed

- **Reclaim alert said a live lease "ended 0s ago".** A `progress_stalled` reclaim fires while the lease is still live, but the Telegram alert printed `Lease ended: <a future time> (0s ago)`, because the relative-time helper clamped future times to zero. Relative times are now correct both ways (`7m ago` / `in 7m`). A lease still live at reclaim time reads `Lease would have ended: <time> (in Nm)`, while `lease_expired` keeps `Lease ended` with the real age. A new `Reclaimed at: <event time UTC> (<ago>)` row, on the sweep's clock, makes delayed delivery obvious. `Last activity` uses `last_progress_at` (the stall clock), falling back to `updated`. The BUG-10 truncation guarantees are unchanged.
- **Log timestamps use the lease clock.** A log's `updated` / `last_progress_at` now come from the same injectable clock as the holder check, the wait budget and the lease renewal, so the stall and wait deadlines cannot disagree by clock skew.
- **An expired holder could resurrect its lease.** A plain holder log arriving after `claim_expires_at` but before the next reaper sweep renewed the dead lease (and its siblings). The holder is now judged against the lease clock under the mutation lock: the log is still recorded but renews nothing.
- **Reclaim events carry the sweep's decision time.** The reaper's reclaim event `ts` is now the sweep clock rather than the moment the diff was dispatched, so the alert's `Reclaimed at` and its lease classification use the decision time.
- **Skill: `lease_warning` ships from v3.27.0**, not v3.28.0 as the skill said.

### Tests

- New `server/test/kanban.wait.test.js` (23): a wait extends the deadline and reschedules the warning; a short wait never shortens it; the reaper waits for it; a non-holder is refused; invalid input gets 400; the clamp holds; progress and PATCH clear it; a stale copy is ignored; `lease_expired` still fires during a wait; release clears it. Review round 1 added: repeated waits cannot exceed the chain budget and a spent budget writes nothing; the reaper reclaims after budget + stall window; a plain log resets the chain; an expired holder cannot wait or resurrect its lease; the reclaim event carries the sweep time; `lease_window_ms`; masked REST and SSE-prime bodies (no reason); trash restore; journal replay; and JSON and git-yaml reloads.
- `kanban.agentwatch.test.js` gains keep-alive, gap, outage, backoff and flag decisions, plus fake-board end-to-end runs: a stream close and reopen keeps the watcher up and re-primes; the keep-alive POST carries the holder headers and a wait and never prints the token; a stream `stall_warning` becomes a keep-alive; `--max-wait` stops writes and exits 14; a 401 stream or 403 ticket mint exits 13 without retrying; without `--keepalive` the codes are 10/11/12 with no writes. The black-hole tests now expect a retry, then 13 after the startup grace. Review round 1 added: every eligible card per tick and per gap; an unpinned lease via `lease_window_ms`; a `400` stops the card with no plain-log retry (exit 14 when nothing is left); `wait_budget_exhausted` stops only that card; a `409 not_lease_holder` is reconciled to exit 12 (reclaimed, or now someone else's) or 11 (lease expired); and the backoff listener is removed. Review round 2 added: a reclaim followed by a same-agent re-claim exits 12, both after a gap and on a 409 reconcile; when card A is refused and card B then leaves custody, the watcher exits 14; and keep-alive sequence numbers are unique.
- `kanban.notify.test.js` gains three cases: `progress_stalled` on a live lease, `lease_expired`, and truncation with the new rows. New `kanban.skillkeepalive.test.js` (3) is a doc guard on the skill. `client/src/lib/stall.test.mjs` gains two wait-chip tests.
- Server tests 1455 -> 1513, client tests 473 -> 475 (About page `TRUST_METRICS`, which counts declarations by regex: 1396 -> 1453 server, 473 -> 475 client).

## [3.28.0] - 2026-12-19

### Changed

- **Strong red is reserved for exceptions.** A high-priority card used the same strong red as a BLOCKED card, so importance and trouble looked alike. High priority now has its own burnt-ochre accent (`--prio`: `#94500f` on `#f8ecdc` in the cream theme, 5.28:1; `#f59a3f` on a 16% tint in the navy theme, 5.40:1) on the priority chip and the card's right-edge mark, in both the card and the task detail sheet (the sheet's own copy of the priority colours, which also used red, is gone; both read one map). The strong red now means trouble only: the BLOCKED status chip and card stripe move from grey to red, matching the BLOCKED column accent, alongside the stalled chip and error messages.
- **Medium priority is a neutral chip.** It used the amber that also marks In Review; it is now plain ink on the muted chip, so high is the only warm priority. Low is unchanged (muted).

### Added

- **Blocked and Done stage icons.** A small monochrome inline-SVG mark (a stop octagon for BLOCKED, a check for DONE) sits beside the status label on the status chip (card and detail sheet) and the column header. No other stage gets one. The icons are decorative (`aria-hidden`, not focusable) because the text label stays, and they take the label's colour. No new dependency.

### Tests

- `client/src/lib/designHybrid.test.mjs` gains four guards: no priority level uses the danger (fail/down) token; the `--prio` accent clears 4.5:1 text and 3:1 non-text contrast in both themes; BLOCKED uses the danger token and no other stage does; only BLOCKED and DONE get a stage icon, and it is `aria-hidden`. Client tests 469 -> 473; server tests unchanged at 1455.

## [3.27.0] - 2026-12-19

### Added

- **`lease_warning` event.** The reaper sweep now warns once per lease window when a held card reaches 80% of its lease (`claim_lease_ms`, or the `KANBAN_CLAIM_TTL_MS` default), on the same channels as `stall_warning`: SSE `task.lease_warning`, a "Lease expiring" Telegram message, outbound webhooks and the audit stream. It covers exactly the cards a `lease_expired` reclaim can hit (active stages except `READY_TO_SHIP`, with an owner and a lease, `IN_REVIEW` included), does not touch the card, and is re-armed only by a lease renewal (heartbeat, claim, or a write by the holder). A log written under another agent id counts as progress but does not renew the lease or re-arm the warning. `lease_warning` is in the notifier's default event list; operators who set `KANBAN_NOTIFY_EVENTS` themselves must add it.
- **`scripts/agent-watch.mjs` watch helper.** A zero-dependency script an agent runs while it holds cards. It follows the board's SSE stream for one project and agent id (stream ticket, bearer fallback) and exits on the first stall warning (10), lease warning or lease within `--lease-margin` (11), reclaim (12), or lost stream (13), printing one line. Run under a harness that wakes the agent when a process exits (AgentGrid `spawn_terminal` with `notifyOnExit`), the warning becomes a turn for the agent instead of only a Telegram message for the owner. The token is read only from `KANBAN_TOKEN` and never printed.

### Changed

- **Skill: Wake on Warning (MANDATORY).** When holding a card across any wait (the owner, CI, a worker), start the watch helper with exit notification; claim under the same agent id you log with; move a card that waits on the owner to `IN_REVIEW` or close it rather than leaving it `IN_PROGRESS`. Origin: two cards reaped on 2026-12-19, one stalled while its holder waited on the owner, one whose lease (held under one id while another id logged progress) expired in `IN_REVIEW`.

## [3.26.0] - 2026-12-19

### Changed

- **Quieter metadata type (design council hybrid).** A three-model design council (Fable, Opus, Codex) compared the board with a Linear-style reskin and unanimously chose a hybrid: keep the cream light and navy dark themes, the status colours, the serif wordmark, square corners and the uppercase mono voice for structure (column heads, section labels, nav, stage and priority chips, card ids, timers), and switch descriptive metadata to sentence-case, untracked sans. Harness/role, project, milestone, stall, reclaim and estimate chips, the assignee line, the filter search and selects ("All priorities"), and actor badges in the activity feed and the card detail sheet now read in full ("orchestrator" instead of "ORCHESTRA…"). Linear's near-black canvas, lavender accent, rounded corners and a white light theme were rejected.
- **Board edge fades removed.** The gradient overlays at the board's left and right edges hid the In Progress column count and the first column's step number. The scroll buttons and the scrollbar remain as the "more columns" cue.

### Fixed

- **"unassigned" label contrast.** It used 60% muted ink (2.44:1 light, 3.68:1 dark) and now uses full muted ink (5.37:1 light, 7.69:1 dark on the card surface), meeting WCAG AA.
- **One visible keyboard focus ring everywhere.** Several inputs and selects (the filter bar, project picker, About "Ask" box and its access-password field) suppressed focus entirely, and the severity dot used an undefined colour. A single 2px solid ink `:focus-visible` ring now applies across the app (about 13:1 or better in both themes), drawn inside the edge where a scrolling or clipping container would hide it (cards, activity rows, About chapter links, the video play button). A test fails if any component reintroduces `outline-none`.
- **Severity filter dots no longer rely on colour alone.** Each dot shows G, A or R and has an accessible name; the group is labelled "Filter by solo-run severity".

### Notes

- Revert point: the annotated tag `pre-design-hybrid` marks the previous type treatment. Since v3.27.0 it points at the v3.27.0 release commit on its feature branch (the previous design plus the `lease_warning` work), so reverting to it keeps the stall and lease fixes.

## [3.25.1] - 2026-12-17

### Documentation

- **README environment variable table is readable again.** Very long descriptions and an unwrappable default value pushed the description column off the right edge on GitHub and left rows hundreds of pixels tall. The table now has its own full-width section with one short sentence for each long entry, and the full text of those entries moved into notes directly below it.

## [3.25.0] - 2026-12-17

### Added

- **Stall deadline in the API.** Every task the API returns (reads, create/PATCH/claim/heartbeat/log/assign responses, SSE task frames) now carries `stall_deadline_at` (ISO-8601 = last progress + the stall window) and `stall_window_ms`, both `null` when the card is not in a stall-checked stage. `IN_PROGRESS`/`PLANNING` use `KANBAN_PROGRESS_STALL_MS` (30 min default); `IN_REVIEW`/`VALIDATION` use `KANBAN_STAGE_STALL_MS` (24 h). The value is computed on read, never stored, and uses the same predicate as the reaper, so the deadline cannot disagree with when a card is reclaimed (a test pins reclaim at exactly the deadline). A heartbeat does not move it; a claim, PATCH or log does.
- **`stall_warning` event.** The reaper sweep emits one warning per card per window at 80% of the window, through the same channels as a reclaim (SSE `task.stall_warning`, Telegram, webhooks, audit log). It does not touch the card (version, `updated` and `last_progress_at` are unchanged), is not progress, does not repeat on later sweeps, and re-arms when progress is made. The warned set is in memory, so after a restart a card already past 80% can get one extra warning. `stall_warning` is in the notifier's default event list; operators who set `KANBAN_NOTIFY_EVENTS` themselves must add it.
- **Stall countdown and reclaim badge on board cards.** Cards in `IN_PROGRESS`/`PLANNING` show "stalls in Nm" from `stall_deadline_at` (warning style in the last 20% of the window, "stalled" once past), re-rendered by one shared 30-second timer. Cards with `reclaim_count > 0` show a "reclaimed ×N" badge (title: reclaimed by progress_stalled). Both degrade to nothing against an older server.

### Changed

- **Skill: progress clock and board re-check are mandatory.** `skills/kanban/SKILL.md` and its README now say that a heartbeat is not progress, that a card with no claim, PATCH or log for the stall window is reclaimed even on a live lease, that the holder must log at least every 10 minutes while working or waiting, and that the orchestrator re-reads the board at the start of every turn and after every wait. "do not poll" is clarified to mean waiting on CI/PR events. Origin: an orchestrator let its own card be reaped during a long gate and only noticed when asked.

### Known limitations

- The `IN_REVIEW`/`VALIDATION` deadline is returned by the API but the board card countdown covers `IN_PROGRESS`/`PLANNING` only.

### Tests

- New `kanban.stalldeadline.test.js` (13), `kanban.stallwarning.test.js` (10) and client `stall.test.mjs` (9). Server suite 1418 tests, client 461.

## [3.24.0] - 2026-12-17

### Changed

- **A card demoted into `READY` always releases its owner and lease.** `READY` is the claimable pool, so any move into it (an admin or a caller with no agent id moving a card out of `PLANNING` or `BLOCKED`, as well as the reaper, `/assign` with a null agent and a planner release) now clears `assigned_agent`, `claim_expires_at` and `claim_lease_ms`. Before, an admin or roleless demotion kept the old owner, which blocked every other agent's claim with a contention `409` until the lease lapsed. `DONE` is deliberately unchanged: the owner stays on a finished card for attribution, and `DONE` cards never count toward `KANBAN_MAX_CLAIMS_PER_AGENT`.
- **A `READY` card cannot be kept alive by a stale owner.** A heartbeat on a `READY` card is refused with `409 not_claimed` (admins included), and a field edit by a stale owner no longer extends its lease. Cards left in that state by older versions are still reclaimed by the lease reaper.

### Documentation

- AGENTS.md, README, the handover and operator manuals, the Ask assistant's protocol text and the skill now state the demotion rule.

### Tests

- New `server/test/kanban.releaseonready.test.js` (10 tests): each path into `READY` clears owner and lease and a second agent can then claim; `DONE` keeps owner and lease; `DONE` to `READY` is still refused; heartbeats and owner edits on a stale `READY` card do not extend the lease. Server suite 1395 tests.

## [3.23.3] - 2026-12-17

### Fixed

- **Browser claim coordinator: finished cards stop holding the agent.** A card the bound agent still owns but that a privileged caller moved to `DONE` or back to `READY` (those moves keep `assigned_agent` and `claim_expires_at`, and the server's `renewLease` has no status check) is no longer heartbeated and no longer blocks auto-claim. Only the server's active stages count as a held lease (`PLANNING`, `IN_PROGRESS`, `IN_REVIEW`, `VALIDATION`, `READY_TO_SHIP`, legacy `BUILDING`/`IN_TEST` normalised); a `READY` card that re-enters an active stage is held again. Client only: releasing the lease server-side on `DONE` is left as an owner decision.
- **The bound agent id is the id the server sees.** The id is cleaned once when it is committed (and when a stored id is loaded), so it equals the `X-Agent-Id` header: `builder-1-` binds as `builder-1`, non-ASCII runs are dropped, and an id with no printable ASCII is refused rather than bound as the shared `agent` stand-in. A short note next to the field says when the typed id was changed or refused; editing the field clears it. Before this, an unbound credential's server identity differed from the bound id, every claim read as someone else's, and one card leaked per reload. The identity-mismatch pause now also clears when the board token or the project changes (a token may be agent-bound in one project and unbound in another); the latch itself stays, so a mismatch never claims on every tick.
- **Claim backoff and heartbeat auth pause.** A `409 claim_limit` or a `429` from next-claim no longer retries on every tick: the coordinator retries on the next tick, then after 2, 4, 8... intervals, capped at about 60 s, and waits longer when the server sends `Retry-After` (or `retry_after_ms`). The backoff resets on any successful answer, on a binding, project or token change, and while the agent holds an active card. A heartbeat rejected with `401`/`403` pauses heartbeats until the token changes instead of failing on every tick.
- **Lost leases stay lost.** After a heartbeat says the lease is gone (`not_lease_holder`, `not_claimed`, `progress_stalled`, `404`), the card is tombstoned at the version held, so the stream's stale copy is not re-absorbed and heartbeated again on the next tick; the tombstone lifts when the stream shows a newer version or the card stops being this agent's active claim. A heartbeat answered with the card already in `DONE`/`READY` releases the lease the same way, including while the stream is down.
- **Rebinding aborts in-flight work.** Changing the bound agent aborts the previous binding's in-flight claim and heartbeat requests (one `AbortController` per binding); their late results were already discarded and still are.
- **Header and render polish.** A stream outage shows `stream reconnecting` in the header's `claim:` summary instead of a bare dash, and an idle polling tick no longer re-renders the app (the coordinator keeps its previous result object when nothing changed). The stall comments now say what the server does: the reaper clears stalled ownership to `READY`, so the next heartbeat gets `not_claimed`.

### Documentation

- Operator manual (and its `docs/with-images/` copy) section 5.9 documents that the browser's held leases live in memory only, so a reload while viewing another project can claim a second card, with the mitigation `KANBAN_MAX_CLAIMS_PER_AGENT=1`; the configuration table entry for that variable says the same.
- The About page client test count and the deck cover count are updated (1385 server / 452 client).

### Tests

- Client tests grow from 408 to 452: held-nonactive filtering, id cleaning (trailing dash, non-ASCII, remount, token change), tick-counted backoff and `Retry-After`, heartbeat `401`/`403` pause, lost-lease tombstones, per-binding abort, a deterministic fake-clock and StrictMode remount harness, App stream wiring helpers, a contract test tying the client's lost-lease pattern to every `409` reason the server's `renewLease` emits, and cross-cutting tests (backoff plus stream reconnect in the header, tombstone plus rebind abort, a `DONE` answer while the stream is down).

### Known limitations

- An identity mismatch caused by a token bound to a different agent id still claims one card after a page reload, because the pause lives in memory.
- Clearing the identity pause on a project switch allows one claim attempt per switch before it latches again.

### Quality gates

- Built by two agents in parallel, integrated, reviewed and tested by different agents on the board. `npm test`, `make sec`, `scripts/check-version-bump.sh` and `node scripts/check-header-layout.mjs --self-test` green.

## [3.23.2] - 2026-12-17

### Fixed

- The deploy-drift workflow's safety-net run (the daily 05:17 UTC schedule and manual dispatch) no longer goes red on a health payload it cannot use. An unrecognised or hostile `deploy_drift.status`, a `200` whose body is not JSON or not a JSON object (an edge/proxy HTML page, an empty or truncated body), and multi-line or non-scalar field values each now produce an `::error::` annotation plus a run-summary line, file and close nothing, and exit 0. That run's check suite sits on `main`'s tip, and Railway (`checkSuites: true`) could skip a deploy waiting on a red one. This supersedes the 3.23.1 note that an unknown status still exits 1.
- Every value read from the health payload (`status`, `reason`, `running`, `latest_tag`, `checked_at`, `drift_since`), and the CI-success step's `.version`, now goes through one sanitiser: a non-string becomes its JSON text, anything outside `[A-Za-z0-9_.:+-]` becomes `_`, and the value is capped at 64 characters. Before, a multi-line value made `jq -r` print several lines into `$GITHUB_OUTPUT`, which the runner rejects ("Invalid format") and fails the step after the script had exited 0. No payload value can now carry a newline, `%0A`, a `::` command, a backtick or markdown into an annotation, the run summary or an issue title. The body is never echoed.

### Tests

- The close-step fixture now has the lookalike titles `Fix deploy drift: docs` and `Deploy drift` (no colon), and asserts neither is commented on or closed. A case-insensitive match and a `startswith("Deploy drift")` without the colon both now fail tests. This closes the second known limitation recorded in 3.23.1.
- The workflow test harness (`server/test/support/workflowStep.js`) now parses `$GITHUB_OUTPUT` and `$GITHUB_ENV` strictly, as the runner does (`key=value` or heredoc lines), and throws on anything else instead of dropping it.
- New tests in `server/test/kanban.deploydriftworkflow.test.js`: harness strictness, hostile and empty `status` values (exit 0, the annotation, the run-summary line, no `DRIFT_ACTION`, no drift files, no `gh` call), hostile `running`/`latest_tag`/`drift_since` values, non-JSON `200` bodies, and a hostile CI-success `.version`. The server suite is 1385 tests (was 1379); the client suite is unchanged at 408.

### Documentation

- The workflow header comments and the operator manual (and its `docs/with-images/` copy) now say only what is true: no decision the workflow makes fails a safety-net run, and only runner failures can. The About page server test count is updated.

### Known limitations

- The sanitiser runs `jq -j` over the whole body, so a body of two JSON objects back to back has each field's values glued into one token. It gains no extra power: the result is still one safe token.
- `expected` and `main_version`, read from `main`'s `package.json` rather than from the health payload, are not sanitised.
- A live `v3.23.2-rc.1` against a package `3.23.2-rc.1` reads as `running_ahead`.
- A `deploy_drift` that is not an object reads as `unknown`, which is a quiet notice rather than an `::error::`.
- The workflow has never run on a real GitHub failure path; the failure paths are exercised only by the test harness.
- Only runner failures (a missing tool, a file the runner cannot write, the job timeout) can still turn a safety-net run red.

### Quality gates

- Built, reviewed and tested by three different agents on the board. `npm test`, `make sec` and `scripts/check-version-bump.sh` green.

## [3.23.1] - 2026-12-17

### Fixed

- The deploy-drift workflow's safety-net run (the daily 05:17 UTC schedule and manual dispatch) no longer goes red when it cannot open or update the drift issue. That run attaches a check suite to `main`'s tip, and Railway (`checkSuites: true`) holds a waiting deploy until every check suite on the commit has finished, so a red safety-net run could make Railway skip a deploy. The open/update step now does its filing under `set -e` in a subshell that is not a condition (so a failed lookup still cannot fall through to filing a duplicate issue). If the filing fails, a `safety_net` run prints a `::warning::` and exits 0. A `ci_failure` run stays fatal and prints an `::error::`, because that deploy is already skipped and a red run is the only signal left. This closes the known limitation recorded in 3.23.0.
- The close step now closes EVERY open `Deploy drift:` issue, with a comment on each, instead of only the first. A duplicate left by overlapping runs (each event type has its own concurrency queue) is closed too. Each `gh` call stays capped and non-fatal, a non-numeric issue number is skipped with a warning, and the step always exits 0.

### Tests

- The workflow test harness (`server/test/support/workflowStep.js`) now runs each step under `bash -e`, as the Actions runner does for a `run:` step with no `shell:` (`bash --noprofile --norc -e {0}`). Before, a mutant that deleted the open step's `set +e` stayed green while the real runner would exit 1; it now fails 2 tests. The harness also gains `FAKE_ISSUES` (the `gh issue list` output, with `--jq` applied by real `jq`), `FAKE_GH_FAIL_ON` (fail matching `gh` calls) and seed files for `$RUNNER_TEMP`.
- 7 new tests in `server/test/kanban.deploydriftworkflow.test.js`: the open step reads the trigger mode from `env` (no `${{ }}` in its script); it opens a new issue or comments on and retitles the existing one in both modes; on `safety_net` any `gh` failure while filing is a warning with exit 0 and files no issue; on `ci_failure` it stays fatal with `::error::`; an unknown or missing mode is fatal; the close step closes every open `Deploy drift:` issue (commenting on each) and nothing else; and it exits 0 when `gh` fails, with one failed close not stopping the next.

### Documentation

- The operator manual, system design, file-by-file reference (and their `docs/with-images/` copies), `docs/HANDOVER.md` and the workflow header describe the non-fatal safety-net open step and the close-every-issue close step. The About page server test count is updated.

### Known limitations

- Unchanged: an unexpected `deploy_drift.status` (an unparseable verdict) still exits 1, on the safety-net run too. That is a broken payload rather than a filing failure, and it stays loud.
- The close-step test fixture has no lookalike titles (for example `Deploy drift` without the colon, or the prefix mid-title), so the `startswith("Deploy drift:")` filter is exercised only against exact-prefix and clearly unrelated titles.

### Quality gates

- Built, reviewed and tested by three different agents on the board. `npm test`, `make sec` and `scripts/check-version-bump.sh` green.

## [3.23.0] - 2026-12-16

### Changed

- The deploy-drift workflow (`.github/workflows/deploy-drift.yml`) is now event-driven. It runs when CI on `main` completes (`workflow_run`), instead of polling a cached verdict on a `*/30` cron. A failed CI run means the deploy for that commit is certainly skipped, so the workflow opens (or updates) the drift issue immediately, with no grace window. A successful CI run gets ONE immediate, non-blocking, close-only check: if the live `/api/health` `.version` is at least the `server/package.json` version of the commit, an open drift issue is closed; anything else (behind, unreachable, unreadable) does nothing. That branch never polls for the deploy: Railway (`checkSuites: true`) holds a deployment until every check suite on the commit has finished, and this run's own check suite sits on that commit, so waiting here would wait on a deploy that is waiting on it. The job finishes in seconds and never fails because of deploy state. A run whose commit is no longer the tip of `main` stops, because the newer push has its own CI run.
- The `*/30` schedule is replaced by a daily safety net at 05:17 UTC (48 scheduled runs a day down to 1), plus manual dispatch. The safety net reads the board's own `deploy_drift` verdict and closes an open drift issue only when all three hold: the reason is `match` or `running_ahead`, the live version is at least `server/package.json` at the tip of `main`, and the latest push CI run on `main` is for that tip commit and concluded `success`. Unreadable state leaves the issue open. Workflow permissions are `contents: read`, `issues: write` and `actions: read` (read-only, for `gh run list`).
- Each event type has its own concurrency group, so a queued CI-failure verdict can no longer be replaced by a scheduled or manual run. Every `gh` call is capped with `timeout` and every `curl` with `--connect-timeout` / `--max-time`; `timeout-minutes` drops from 30 to 10.
- The in-app deploy-drift check (`server/deployDrift.js`) now runs every 2 h by default instead of every 30 min (`KANBAN_DEPLOY_DRIFT_INTERVAL_MS` default `1800000` -> `7200000`), because the workflow is now the primary detector. So that the longer interval does not delay a verdict, a check that finds a pending mismatch (the build is behind a release but still inside the grace window, reason `behind_within_grace`) schedules one extra check 60 s after the grace boundary. No recheck is scheduled when the next regular tick comes first. `stopDeployDrift()` clears it.

### Fixed

- The drift issue could be closed during the grace window. While the live build is still behind the newest release, the in-app verdict reads `status: in_sync` with `reason: behind_within_grace`, and the workflow closed on `status == in_sync` alone, so a restarted grace timer could close the issue for a drift that never ended. The close is now gated on reason `match` or `running_ahead`; any other `in_sync` reason is a notice. The `/api/health` `deploy_drift` shape is unchanged.

### Tests

- New `server/test/kanban.deploydriftworkflow.test.js` runs the workflow's real step scripts against a fake `gh` and `curl` (`server/test/support/workflowStep.js`, which also evaluates the subset of the Actions expression language the workflow's `if:` conditions use). It pins the `workflow_run` trigger to CI's display name, the permissions, the per-event concurrency, the capped calls, the no-poll success branch and every close gate. `kanban.deploydrift.test.js` adds the grace-window close regression and the grace-boundary recheck scheduling (with mock timers).

### Documentation

- The operator manual, system design, file-by-file reference (and their `docs/with-images/` copies), `docs/HANDOVER.md`, `docs/CONFIGURATION.md`, `.env.example` and the About page describe the event-driven workflow and the 2 h in-app check. The README's release step now says that `/api/health` reads `in_sync` with reason `behind_within_grace` during the grace window, not `drift`.

### Upgrade notes

- Operators on Railway need no environment change: the default moved. To keep the old 30-minute in-app cadence, set `KANBAN_DEPLOY_DRIFT_INTERVAL_MS=1800000`.

### Known limitations

- The scheduled and manually dispatched runs also attach a check suite to `main`'s tip, and their open/update-issue step is still fatal (`set -e`) on an unexpected status or a `gh` failure. If such a run failed while a Railway deploy was waiting on check suites, Railway would skip that deploy. The window is narrow (one daily run at 05:17 UTC). Making that step non-fatal, mirroring the CI-run close step, is tracked as a follow-up card.

### Quality gates

- Reviewed by Opus, Fable and Codex. `npm test`, `make sec` and `scripts/check-version-bump.sh` green.

## [3.22.1] - 2026-12-11

### Fixed

- An `X-Agent-Harness` header sent twice (some clients and proxies repeat it, and Node folds the lines into `codex, codex`) no longer makes every write a `400`. The value is accepted when every comma-separated part normalises to the same allowed name. Differing parts (`codex, claude`), an empty part or an off-allowlist part are still a plain `400`. Credential binding is unchanged: the normalised single name is what a bound harness is compared with and what `harness_binding_mismatch` audits.
- Comments now record the commenter's `role` and validated `harness` on the comment entry, as log entries do since 3.22.0. The route already passed the caller to the store, which dropped it. The fields are server-owned (a comment body, create or PATCH cannot set them), round-trip in both storage backends, and stay withheld from locked summary readers, which get no comments at all. A comment still does not move `last_actor`: it is discussion, not a write to the card's work state.

## [3.22.0] - 2026-12-10

### Added

- Harness attribution, recorded separately from role. Agents declare their harness with an `X-Agent-Harness` header. The value is lowercased, trimmed and checked against an allowlist: `claude`, `codex`, `agy` (Antigravity), `hermes`, `devin`, `pi`, `opencode`. The new `KANBAN_AGENT_HARNESSES` variable replaces the list.
- A mutation that declares a harness outside the allowlist gets a plain `400` listing the allowed values (`allowed_harnesses` in the body), and nothing is written. It is not an auth failure: no failed-auth strike is recorded. Reads ignore the header. An absent header records `null`.
- Cards record `stage_harnesses` (the harness that entered each stage, written in step with `stage_owners`) and `last_actor: {agent_id, role, harness}`. Every `agent_logs` entry a caller writes now carries `role` and `harness` next to `agent_id`. A transition by a caller with no harness clears that stage's harness, so an earlier actor's harness never stays next to a new owner. The fields are server-owned: create and PATCH bodies cannot set them.
- `GET /api/tasks?harness=<name>` lists the cards that involve a harness (any stage or the last actor). An unknown value matches nothing; it never returns a `400`.
- `KANBAN_PROJECT_TOKENS` credentials may bind a harness (`{"token":"...","role":"builder","harness":"codex"}`). The bound value wins over the header, and a conflicting header is audited as `harness_binding_mismatch`. Sessions minted from a harness-bound credential carry the binding. The parser checks only the format of a bound harness, so editing `KANBAN_AGENT_HARNESSES` can never make the token map malformed; a bound harness that is not on the allowlist gets the same plain `400`, for that credential only. One token bound to different harnesses across projects is rejected, as for `agent_id`.
- Board cards show a chip such as `codex · builder` for the last actor. Cards that predate 3.22.0, and cards whose last actor declared no harness, show no chip. A harness filter appears in the board filters when any card names a harness. In the docked desktop header it is hidden below 900px, where it would add a header row.
- Summary readers (master password locked) keep `stage_harnesses`, `last_actor`, and the role and harness of each activity entry. Log text stays withheld.

### Notes

- Boards older than 3.22.0 ignore `X-Agent-Harness`, so agents can send it unconditionally.
- No browser CORS change is needed: the CORS middleware reflects the requested headers, so a browser client may send `X-Agent-Harness`.

## [3.21.1] - 2026-12-09

### Fixed

- Auto-claim waits for the first task snapshot before checking whether the bound agent is idle.
- Coordinator cleanup cancels in-flight claim and heartbeat requests. Late claim responses for an old agent binding are discarded.
- Auto-claim pauses with an error when the server assigns a claim to a different agent. Updating the bound agent ID lets the coordinator resume.
- HTTP 400, 401, and 403 pause auto-claim retries until the agent, project, or credentials change.
- Heartbeat failures stay visible in the coordinator status after the polling tick finishes.
- Held leases survive project switches and are renewed in each card's own project.
- A stream outage pauses new claims until the current subscription delivers a fresh snapshot. Heartbeats continue for known held leases.
- Stall detection follows the server's stage-specific rules. The browser keeps sending heartbeats without applying a separate 30-minute cutoff.
- An assigned card in the stream without a usable `claim_expires_at` does not block auto-claim. Successful claim and heartbeat responses without an expiry use the card's lease window, the observed window, or a 10-minute default.

## [3.21.0] — 2026-11-25

Lease custody now follows the stage: `assigned_agent` is whoever currently holds the card, not forever the original claimer.

- **Custody transfer on legal transitions** (defect doc option 6.2, #131). Lease renewal is holder-only, so in multi-role pipelines the builder's lease could lapse while reviewer/tester worked the card unleased — a `lease_expired` reclaim mid-review — and `assigned_agent` never reflected who was actually working. On a committed status transition by a functional-role caller, custody moves with the stage: the expected worker for the target stage inherits `assigned_agent` and a fresh `claim_expires_at` (the card's pinned `claim_lease_ms` carries over) — PLANNING→planner, IN_PROGRESS/IN_REVIEW→builder, VALIDATION→reviewer, READY_TO_SHIP→tester, DONE→releaser (`validator` counts as `tester`). The new holder's own writes and heartbeats then renew the lease, and a dead stage holder is still bounded by the reaper. `stage_owners` keeps recording per-stage provenance independently.
- **Rejection and demotion edges release ownership.** Any other transition — `VALIDATION → IN_PROGRESS`-style rejections, returns to `READY`/`BACKLOG` — clears `assigned_agent`/`claim_expires_at`/`claim_lease_ms` so the card returns to the claimable pool. A rejector never holds the card they rejected (that would 409-block the rightful worker until lease death), and the previous holder-of-record can re-claim an ownerless active card without contention. Privileged (`admin`/`runner`/`system`/`human`), roleless and `agent_id`-less callers never move the lease — lifecycle repair keeps the old keep-the-owner semantics.
- **Residual gap, documented:** `IN_REVIEW` keeps the builder as holder until the reviewer acts (the builder is the actor submitting for review); a builder lease dying inside that window can still be reclaimed, bounded by the lease TTL — strictly better than before, and the reviewer's `VALIDATION` transition now rescues custody when it happens.

## [3.20.0] — 2026-11-25

The reaper no longer resets live-lease cards sitting in review stages.

- **Stage-scoped stall window.** `reapExpiredClaims` applied `KANBAN_PROGRESS_STALL_MS` (30 min) to every active status, so a card quietly waiting in `IN_REVIEW` or `VALIDATION` — committed work awaiting a decision, the same category as the already-exempt `READY_TO_SHIP` — was reclaimed to `READY` while its lease was still live. Lease renewal is holder-only, so in multi-role pipelines the builder's lease outlives the stage hand-offs while reviewer/tester writes only refresh `last_progress_at` sporadically; review and validation of anything non-trivial routinely exceed 30 quiet minutes. `IN_REVIEW` and `VALIDATION` now use `KANBAN_STAGE_STALL_MS` (default 86400000 = 24 h; `0` disables the stall reclaim for those stages); `IN_PROGRESS` and `PLANNING` keep the 30-minute activity window, preserving alive-but-wedged detection where silence is anomalous. Analysis and reproduction: `docs/BOARD-LEASE-STALL-DEFECT.md` (#130). Lease transfer on transition (option 6.2) is deferred to a follow-up.
- **Reclaim log records lease state.** The system reclaim entry now carries `claim_expires_at` and `last_progress_at` as they were at reclaim time, so a reclaim that fired while the lease was live is visible after the fact instead of looking like an ordinary expiry.

## [3.19.1] — 2026-11-23

Follow-ups to 3.18.1 and 3.19.0. No new features.

- **Stream tickets for admin sessions and multi-project tokens.** A live-stream ticket now reads exactly what its credential reads as a bearer. An admin session mints an unscoped ticket (every project), where it used to be pinned to the project its session was stamped with; a token listed under several projects that names none mints a ticket for exactly that set (`projects` claim in the signed ticket), so the "All projects" view streams live for it instead of falling back to the redacted anonymous stream (it used to get a 403 unless `default` was in its set). A named project outside the credential's scope is still refused with 403, a non-admin session with no project is refused with 403, and the v3.18.1 guarantees are unchanged (a project-token ticket sees only its project, anonymous streams are redacted, the master-unlock ticket sees everything with details). Tickets were compared with the same credential used as a bearer across prime, snapshot and diff modes and six credential types with no difference.
- **Blank-looking bug reports are rejected.** A title or description that is blank after cleaning (only invisible, zero-width, filler or Braille-blank characters, runs of variation selectors, tag characters, lone UTF-16 surrogates, U+FFF9-FFFB, U+13430-1343F, or the musical null notehead U+1D159) now gets 400 `invalid_title` / `invalid_description` instead of arriving as a blank line in Telegram. The cleaning is one pass that judges each invisible character by the last kept character, so selector runs collapse and cleaning is idempotent; emoji sequences (VS16, keycaps, ZWJ families, subdivision flags), CJK with variation selectors, Mongolian, Hangul and Braille text are untouched. The report form shows "Title is empty or only invisible characters." / "Description is empty or only invisible characters." before sending.
- **Known limits.** Some Egyptian hieroglyph blanks, a title made only of combining marks, the form's length check counting invisible characters, and Mongolian marks can still produce a blank-looking line in the owner's chat; zero-width joiners and non-joiners outside emoji are stripped (words stay readable, rendering of Persian and some Indic words can change).

## [3.19.0] — 2026-11-23

Bug reports go to Telegram instead of GitHub.

- **Reports are delivered to Telegram.** The public report dialog no longer files a GitHub issue. A valid report is sent as one Telegram message through the board's existing bot (`KANBAN_TELEGRAM_BOT_TOKEN`) to the existing chat (`KANBAN_TELEGRAM_CHAT_ID`), the same chat that receives reclaim alerts and the daily backup; the optional `KANBAN_REPORT_TELEGRAM_CHAT_ID` sends reports to a different chat or channel instead (the bot must be a member, and an admin allowed to post for a channel). The feature is on when both Turnstile keys are set and a bot token and chat id resolve; otherwise the header bug icon is hidden. A report still creates no board card.
- **Message format.** A bold title, the description in a quoted block, and a footer with the board version, browser and viewport. Only `& < >` are escaped, `@` and `://` in the title and user agent are defused so they cannot mention or link, control, bidi, zero-width and other invisible characters are stripped (emoji sequences stay intact), and the message is shortened below Telegram's 4096-character limit without cutting a tag (descriptions beyond about 3,850 characters are shortened with a visible note). The visitor's IP address, tokens and cookies are never included. Bare domains in the title may still be clickable (previews are off).
- **Dialog.** Retitled "Report a Bug/Request a feature", with the notice "Sent privately to the board owner on Telegram", wording for both bugs and feature requests, a "Send" button, and no GitHub or issue-link text. The header icon tooltip matches.
- **Unchanged protections.** Cloudflare Turnstile with the hostname allow-list, honeypot, per-IP hourly and daily caps (rolling windows), size limits, no authentication, no card. If Telegram is unreachable the visitor sees "Could not send right now. Please try again later." and the failure does not use up their allowance. After a Telegram 429 reports pause for up to 60 seconds without calling Telegram, so report traffic cannot delay the reclaim alerts or the daily backup that share the bot.
- **Removed.** `KANBAN_REPORT_GITHUB_TOKEN`, `KANBAN_REPORT_REPO` and `KANBAN_REPORT_GITHUB_API_URL` are no longer read (safe to delete from the deployment; revoke the GitHub token), together with the `user-report` issue filing, the `issue_url` response field and `scripts/stub-github-issues.mjs`.
- **Local-only test settings.** `KANBAN_REPORT_TELEGRAM_API_URL` and `TURNSTILE_SITEVERIFY_URL` point the route at local stubs (`scripts/stub-telegram.mjs`). They are ignored with a startup warning when `NODE_ENV=production` or on Railway. A dummy bot token also enables the reclaim and deploy-drift alerts, so local runs should set `KANBAN_REAP_ENABLED=false` and `KANBAN_DEPLOY_DRIFT_INTERVAL_MS=0`.
- **Known limits.** A title or description made only of some blank-looking characters (for example U+3164 or U+2800) still passes validation and arrives as a blank-looking line; simultaneous requests can slightly overshoot the per-IP limit (documented).

## [3.18.2] — 2026-11-23

Task sheet simplification. No server or API changes.

- **Human write forms hidden in the task sheet (code kept, commented out).** The "Add a comment" box with Post comment, the Agent ID field with the log message box and Add log entry, and the Assign / Release block are no longer rendered. Agents write comments, logs and assignments through the API, which is unchanged; for a browser unlocked with only the master password these forms could only produce 401 errors. The sheet keeps the description, metadata, the Comments list ("No comments yet." and existing comments) and the Agent Log list with its entry count, and the content area now fills the sheet to the bottom (with the iOS safe-area padding) instead of leaving a footer bar.
- **Docs.** The manual, system design, file-by-file guide and README describe the forms as currently hidden and point to the API endpoints.
- **Known leftovers.** The About page's task-sheet screenshot and the screenshots in `docs/with-images/` still show the forms. The header token tooltip still mentions "log writes" (still true for agents).

## [3.18.1] — 2026-11-23

Security follow-ups to 3.18.0. Upgrade recommended for any board with project tokens.

- **Stream tickets never read more than their credential (fix).** A live-stream ticket minted with a project token was written with its project scope onto a request object that was then replaced, so the stream had no scope: it carried every project's cards, and on a board with `KANBAN_MASTER_PASSWORD` set it carried full card details, bypassing the redaction. The scope is now applied to the caller that serves the stream (`server/middleware/auth.js`). An alpha-token ticket now streams alpha only in prime, snapshot and diff modes, and `?project=beta` answers 403 as the bearer does. This bug predates 3.18.0 and affected every board that mints tickets with project tokens. Admin and shared-token tickets minted without a project now stream every project, matching their bearer scope.
- **Stream ticket signing key.** Tickets are signed with `KANBAN_AUTH_SECRET`, else a random per-process key; the fallback to `KANBAN_AUTH_TOKEN` is removed, so a project-token holder can no longer use a ticket to test guesses of the shared token offline. Tickets now mint on boards with no signing secret (they used to answer 503).
- **Backups exclude the unlock secret.** Local snapshots and the daily Telegram backup no longer contain `<data dir>/.secrets/` (matched by name at any depth, symlinks included), and `scripts/restore-backup.mjs` never copies a `.secrets/` back, so restoring a 3.18.0 archive cannot overwrite a live secret. A board restored onto a fresh volume generates a new secret: everyone enters the master password again.
- **Unlock secret file handling.** A missing secret file is created (info log); a corrupt or empty one is replaced with a warning naming the path only; an unreadable one is left untouched and the run uses a per-process key, reported at startup; a symlinked `.secrets/` directory or secret file is refused. A group- or world-writable `.secrets/` is tightened to 0700. No secret value is ever logged.
- **Token checks count as failed logins under read-auth.** With `KANBAN_READ_AUTH=token`, an invalid token sent to `GET /api/auth/details` or `GET /api/health` counts a failed-auth strike and is throttled like any read. Tokenless health probes are never charged; boards with read-auth off are unchanged.
- **Docs.** The manual's colour-save refusal wording matches the three client messages; health is documented as answering 200 to a probe that sends no token.

## [3.18.0] — 2026-11-22

Card details behind a master password, column colours saved on the server, and two card-interaction fixes.

- **Master password for card details (`KANBAN_MASTER_PASSWORD`, optional).** The board stays publicly viewable, but when the variable is set, card details (description, agent log, comments, branch and free-form metadata) are only served to a browser that has typed the master password into the header token box, or to a caller with a valid board credential. Enforcement is server-side on every read surface: task list and item reads, archive and trash, `/tasks/:id/logs` (403 `details_locked`), and the live event stream (prime, snapshot and diff frames). Anonymous callers receive the summary the cards render (id, project, title, status, priority, assignee, stage owners, milestone, dependencies, linked issues, timestamps, a short estimate) plus `details_locked: true` and a text-free `activity` list. Agents and orchestrators that send their token see full data exactly as before. With the variable unset nothing is redacted.
- **How the unlock works.** `POST /api/auth/unlock` exchanges the password for a 12-hour signed unlock (sent as `X-Kanban-Unlock`; the live stream uses a single-use stream ticket). The browser stores only the unlock token and its expiry, never the password. The unlock is read-only, with one exception: saving column colours. It cannot move, edit, claim, comment on or delete cards. Signing uses a random server secret kept in `<data dir>/.secrets/` (0600) bound to a salted scrypt fingerprint of the password, so nothing a client holds can be used to guess the password offline, and changing the password revokes every unlock. Ten wrong attempts per address per minute lock the endpoint until the window ends; behind a reverse proxy set `KANBAN_TRUST_PROXY`. Startup refuses a password shorter than 12 characters, whitespace-only, or equal to the admin token, shared token, a project credential or `KANBAN_AUTH_SECRET`. Task reads carry `Cache-Control: private, no-store` while the feature is on.
- **Token box.** The header box accepts the master password or an API token. A value the server does not recognise is no longer stored or sent ("Not recognised: not saved", amber); a previously stored unrecognised value is removed on load. A lock mark in the box shows the state, and the help popover can lock the browser again.
- **Card clicks open details again.** A v3.10.0 regression stored the project name as the open card id, so clicking a card or a signal-rail row opened nothing. Fixed. Cards are now keyboard-focusable buttons (Enter/Space open them).
- **Double-click no longer edits a card title.** The inline title editor is removed. A double-click on a card or rail row leaves the details sheet open instead of opening and immediately closing it.
- **Column colours saved on the server.** Colours picked in the "all projects" view are saved as the board-wide palette and those picked in a project as that project's palette; both come back on reload, in other browsers and live over the event stream. Saving needs a token allowed for that project, or the master password (board-wide palette and existing projects only). A refused save reverts and says why, instead of failing silently. Palettes that previously existed only in one browser's local storage are not migrated: pick them again once after unlocking.
- **Signal rail when locked** shows agent, card title and time, without log text.
- **Known caveats.** Card titles, milestone names, linked issue references and short estimates remain public by design. Ask-the-board (`KANBAN_ASK_PASSWORD`) can still return card text to holders of the Ask password. Under `KANBAN_READ_AUTH=token` the unlock also counts as a read credential (tasks, metrics, audit).

## [3.17.2] — 2026-11-22

Header layout release: one row of chrome instead of two on wide desktops. No server or API changes.

- **Filters live in the header on desktop.** The board's search box, priority/assignee/sort selects, severity dots, Reset and Columns now render inside the top header instead of a separate strip above the board. From 1880px wide the whole header is a single row; below that the filters take a second header row. Phones and small touch tablets are unchanged: the filters stay in the board pane behind the `Filters` disclosure.
- **Header regrouped.** Left: brand, Board/About tabs, project picker. Middle: the filters. Right: task count, agent id, token, help, bug report and theme. The tabs and the rest of the first row keep the same position on every view and while a project loads. The task count is now filter-aware ("12 of 329 tasks") and shown once.
- **Controls hidden (code kept, commented out).** The Portfolio tab, the `read-only` chip, the Export button and the Metrics toggle are no longer rendered. A browser that last had Portfolio open lands on the Board, and a browser that had the metrics dashboard open shows it closed. Hiding Export is a UI change only: the read API is unchanged, so it is not an access control.
- **Stable widths.** Docked selects are capped (a long assignee id no longer widens the header), the agent-id field is a fixed 144px on desktop, and the claim chip truncates. The sort option reads "Sort: Updated" (was "Sort: Recently Updated").
- **Guards.** `scripts/check-header-layout.mjs` is re-baselined for the docked header and now checks that the first row is identical on Board and About, that docked selects stay capped with a long assignee in the fixture, and the bug-report on/off sweep from 768px; CI seeds both guard servers with the same fixture, including a long assignee. New `client/src/lib/headerFilterDock.test.mjs`.
- **Known limits.** Between 768 and 824px an active filter wraps the filter row onto an extra line; resizing a window across the phone/desktop boundary while typing in the search box drops focus; below 1880px keyboard Tab order visits the filters before the agent-id and token fields.

## [3.17.1] — 2026-11-21

Documentation, About page and skill release for the v3.17.0 daily Telegram backup. No server behaviour changes.

- **About page.** The feature list gains "Daily full backup to Telegram (v3.17.0)" (`telegramBackup.js`), and the "Reporting & Alerts" chapter now covers four optional channels (bug report, reclaim alert, daily backup, signed webhooks): the under-the-hood text, the config snippet (`KANBAN_TELEGRAM_BACKUP_ENABLED` / `_HOUR` / `_TZ`), the gotcha (private chat only, the archive holds every task's text) and the file list.
- **Docs.** New `docs/USER_AND_OPERATOR_MANUAL.md` section 3.1.1.1 (variables, what is sent, privacy, reliability, restore) and a pointer from the backup bullet in section 8.1; a "Daily Backup" row in the stack table of `docs/SYSTEM_DESIGN_AND_ARCHITECTURE.md`; the backups paragraph in `docs/HANDOVER.md`; and a paragraph in `ONBOARDING.md`. The `docs/with-images/` copies are kept in step.
- **Orchestration skill (`skills/kanban`).** New optional "Daily Backup to Telegram" note in `SKILL.md` and `README.md`: server-side and operator-owned, no HTTP surface, agents never call or poll it. Skill version is now 3.17.1. The standalone skill repository (`kanban-orchestrator`) is re-synced from this source, which also catches it up from 3.9.7 (credential-bound identity, v3.12.8+, and the v3.13-v3.16 behaviour changes).

## [3.17.0] — 2026-11-21

- **Daily full backup to Telegram.** New `server/telegramBackup.js` (§2.12). When `KANBAN_TELEGRAM_BACKUP_ENABLED` is truthy and the reclaim-alert bot is configured (`KANBAN_TELEGRAM_BOT_TOKEN` + `KANBAN_TELEGRAM_CHAT_ID`), the server takes a consistent snapshot under the mutation lock (the same snapshot the periodic backup writes: every project, archive, trash, settings, journal, spill and audit file, plus `backup-manifest.json`; nothing is stripped), packs it into `kanban-backup-YYYY-MM-DD-HHMM.tar.gz` with `tar`, and sends it with `sendDocument` once a day at `KANBAN_TELEGRAM_BACKUP_HOUR` (default `3`) in `KANBAN_TELEGRAM_BACKUP_TZ` (default `Asia/Dubai`, which is Abu Dhabi time, UTC+4 with no DST; any IANA zone is accepted and an invalid value falls back to the default). The schedule is DST-safe. A failed send retries twice, then posts a short text alert and logs (the bot token is scrubbed from every error); an archive over Telegram's 50 MB bot limit is refused with an alert instead of failing silently. A marker file (`<backup root>/.telegram-last-sent`) stops a restart or deploy from re-sending within 24 h, and a missed run (process down at the scheduled time, or first boot) is caught up about a minute after the next boot. Off by default, started only in `startServer` (never `createApp`), unref'd, and it can never affect a request. The archive holds every task's text and Telegram bot chats are not end-to-end encrypted, so point it at a private chat. `runBackupNow()` now resolves to the snapshot directory and `backupRootDir()` is exported. Restore from a downloaded archive is the existing `docs/RESTORE.md` flow (`tar -xzf`, then `scripts/restore-backup.mjs`).
- **Favicon logo in the header, with a pulsing live card.** The bare pulsing blue square is replaced by `components/BrandMark.tsx`, the "Three-Column Ledger" favicon drawn inline so it follows the app's light/dark theme. The blue live-agent card in the centre lane is what pulses (the same `animate-pulse` the square used, and still labelled "Live connection"), so the board keeps a heartbeat without a separate dot; it stops pulsing under `prefers-reduced-motion`. Favicon `?v=` cache-busters bump with the release.

## [3.16.4] — 2026-11-18

- **Favicon actually shows in Safari.** Safari 26+ renders SVG favicons, but Safari before 26 ignores SVG icon links and probes `/favicon.ico` at the site root — a file the board never shipped, and the target of Safari's probe even when `<link rel="icon">` tags are present. `client/public/favicon.ico` (32x32, PNG-encoded ICO built from the same render as the PNGs by `client/scripts/render-favicon-png.mjs`) is now declared first, with the PNG second and the adaptive SVG last so the browsers that support it still win. All four icon URLs (`favicon.ico`, `favicon.png`, `favicon.svg`, `apple-touch-icon.png`) carry a `?v=<version>` parameter: Safari keeps a per-host favicon cache that otherwise survives the icon files changing, so every client that visited during the no-icon era was stuck with the cached fallback until the URL itself changed. Verified against a controlled A/B test in real Safari (icon variants served over localhost with the full production header set, including CSP).

## [3.16.3] — 2026-11-18

- **Favicon visible in Safari.** Safari renders SVG favicons only from Safari 17, so on older macOS Safari versions (and in iOS home-screen / notification contexts) the board showed a blank or generic icon. `client/public/favicon.png` (32x32, rasterized from the "Three-Column Ledger" SVG with the light palette) is now first in the icon list and carries the icon everywhere, with the adaptive SVG still winning in browsers that support it, and `client/public/apple-touch-icon.png` (180x180) covers iOS "Add to Home Screen" and notification shells. Both PNGs are generated by `client/scripts/render-favicon-png.mjs` (playwright-core screenshot of the source SVG — re-render there rather than hand-editing); the static-cache policy already serves them with the same 1-hour lifetime as `/favicon.svg`, so no server change was needed.
- **CI audit step unblocked against the unpatched picomatch advisory (tooling).** The newly reviewed picomatch ReDoS advisory (GHSA-fc5q-39xc-vjpf / CVE-2026-112366) has no patched release (every published picomatch ≤ 4.0.7 is affected), so the bare `npm audit --audit-level=high` step failed every commit to main. The step now runs `scripts/npm-audit-gate.mjs`: the same fail-on-high bar, except for dated, reasoned entries in `scripts/audit-allowlist.json` (currently just that advisory — build-time toolchain only in this repo, not runtime code). Entries expire fail-closed; remove the entry when picomatch ships a fix.

## [3.16.2] — 2026-11-17

- **Adaptive "Three-Column Ledger" favicon.** `client/index.html` has linked `/favicon.svg` since the link was added, but the asset never existed, so browsers fell back to a generic icon. `client/public/favicon.svg` now ships the recommended concept from the Agent Kanban Favicon Studio: the 8-column board distilled to three high-contrast vertical lanes inside a crisp architectural frame, an active live-agent block in the center lane and a completed pass block on the right, drawn on a 32x32 grid so it stays sharp at 16x16. The SVG is adaptive — the warm parchment / ink palette applies by default and the deep obsidian / slate-blue palette applies under `prefers-color-scheme: dark` (the favicon cannot see the app's explicit theme toggle, so it follows the OS preference, matching the `auto` default). No `index.html` change was needed: the existing `<link rel="icon">` and both `theme-color` metas already carry the values this design targets.

## [3.16.1] — 2026-11-14

Documentation patch release. No code, API, configuration or data changes, so
`docs/CONFIGURATION.md` and `.env.example` are untouched and no operator action
is needed.

### Documentation

- README: the tests badge now shows the current server suite count (1133
  passing); it had still shown 1011.

## [3.16.0] — 2026-11-14

Performance and hardening release. The JSON storage journal is now on by
default, reads no longer wait behind writes, the event stream is compressed,
and there is one new optional environment variable,
`KANBAN_REQUIRE_BOUND_CREDENTIALS`. It changes a default, so it is a minor
release: read the upgrade notes before deploying. `docs/CONFIGURATION.md` and
`.env.example` describe both variables.

### Upgrade notes

- **The JSON storage journal is on by default.** With `KANBAN_STORAGE_JOURNAL`
  unset, heartbeats, logs and comments append a small line to
  `<partition>.journal.jsonl` instead of rewriting the whole project file; the
  journal is folded into the base file once it passes
  `KANBAN_JOURNAL_COMPACT_BYTES` (1 MB). Existing data loads unchanged and the
  journal file appears on the first write. Backups already include it; any
  external tooling that copies only `tasks.json` should copy the journal file
  too. Set `KANBAN_STORAGE_JOURNAL=0` (or `false`) to keep the previous layout;
  switching either way is safe.
- **Requests with conflicting project channels get `400`.** The query
  (`project`, `workspace`), `X-Kanban-Project`, the body (`project`,
  `workspace_id`) and a composite `project:id` card id must name the same
  project when more than one is given. A blank value still counts as absent.
- **New optional `KANBAN_REQUIRE_BOUND_CREDENTIALS`.** Set it to `1` to refuse
  writes (`403`) from credentials that have no `agent_id` binding. Off by
  default; the server logs at startup how many credentials are unbound (counts
  only).
- **The event stream is compressed** (gzip or deflate) when the client accepts
  it, and is sent with `Cache-Control: no-cache, no-transform`. Standard
  `EventSource` clients need no change.

### Security

- `Strict-Transport-Security` is sent on secure requests only (it follows
  `KANBAN_TRUST_PROXY`). The README documents keeping the board token in the
  browser's local storage as a known trade-off.
- Unbound credentials are counted at startup, and the opt-in strict mode
  above refuses their writes.
- A share of the global event-stream cap is reserved for credentialed callers,
  so anonymous streams cannot take every slot.
- Project scope is checked for consistency across every channel (see upgrade
  notes); composite ids are read only from card routes, so agent ids that
  contain `:` are unaffected.

### Fixed

- In the rare storage "outcome unknown" path, the recovery broadcast now
  carries the same event kind and actor as a normal success, and each change
  is broadcast exactly once.
- After an interrupted trash restore, the card's log history stays readable,
  is moved back on the next write, and is never lost when the trash entry is
  purged, hard-deleted or expires; a crash mid-merge cannot duplicate entries.

### Performance

- **Journal on by default:** at 2,000 tasks a heartbeat takes about 5.5 ms
  instead of 15 ms and writes 0.33 MB instead of 6.64 MB; 30 concurrent log
  writes finish in 158 ms instead of 596 ms.
- **Reads do not wait for writes:** list, archive, trash, projects and metrics
  reads are served from memory while a write is in flight; the lazy archive
  sweep runs once the write finishes.
- **Compressed event stream:** the full-board first frame is about 40× smaller
  (1.15 MB to 28 KB at 2,000 tasks), with stall and backlog protections intact
  and about 77 KB of memory per stream.

## [3.15.0] — 2026-11-14

Hardening and durability release for the request limiters, proxy handling,
session handshake, stream tickets, Ask-the-Board and the storage backends. It
changes the default of an existing variable, `KANBAN_TRUST_PROXY`, so it is a
minor release: read the upgrade notes before deploying. `docs/CONFIGURATION.md`
and `.env.example` describe the new default.

### Upgrade notes

- **`KANBAN_TRUST_PROXY` unset now means no proxy is trusted.** Forwarding
  headers (`X-Forwarded-For`) are ignored unless the variable is set.
  Deployments behind a reverse proxy, including hosted ones behind a
  platform edge such as Railway's, must set `KANBAN_TRUST_PROXY=1` (or the
  proxy's address/CIDR); otherwise every client is keyed on the proxy's address
  and shares the per-address limits. The server logs the trust mode at startup
  and warns once if forwarding headers arrive while the variable is unset.
- **Session challenges are stateless.** `POST /api/auth/challenge` returns a
  signed, self-verifying `server_nonce` (same string field, same flow), so
  issuing challenges no longer holds server state. A challenge issued by an
  earlier release is not accepted after the upgrade; clients simply request a
  new one. `KANBAN_SESSION_NONCE_MODE=legacy` is unchanged.
- **Stream tickets are capped per credential.** Each credential can hold up to
  50 outstanding stream tickets (10,000 in total); beyond that
  `POST /api/auth/stream-ticket` answers 429 with `Retry-After` instead of
  invalidating live tickets.
- **Storage "outcome unknown" response.** In the rare case where a journal
  write fails and cannot be rolled back or superseded, the request now returns
  503 asking the client to re-read the card before retrying, and memory is kept
  identical to what a restart would load.

### Security

- Proxy trust is opt-in (see upgrade notes); the startup log names the mode.
- The failed-auth limiter's shared overflow bucket only throttles failures and
  never refuses valid credentials.
- Stream tickets authorise only the event-stream read they were minted for.
- Session challenges are stateless and self-authenticating (HMAC with a derived
  key, TTL checked at `/session`); replay protection records a nonce only after
  a valid proof, and expired entries are pruned independently of order and of
  wall-clock changes.
- Stream tickets are bounded per credential and globally, and refuse new
  mints rather than evicting live tickets.
- The Ask wrong-password tracker is bounded, never drops a live lockout under
  load, applies its overflow counter only after a failed comparison (a correct
  password is never refused), and tracks IPv6 clients by `/64`.

### Fixed
- **JSON journal:** an unterminated last line left by a crash no longer
  swallows the next appended record.
- **JSON journal:** a write that returned an error is never replayed after a
  restart. A failed append is rolled back by truncation or atomic journal
  replacement; if neither works, the journal is superseded by a
  full-durability rewrite of the prior state. If that also fails, the records a
  restart would load are derived with the same replay rule used at load and
  applied to memory and broadcast, even if later work in the same operation
  fails (nothing is applied if the disk state cannot be read). Further journal
  appends are then refused and the caller gets `503` with
  `reason: "outcome_unknown"`. Deletes no longer journal before the base
  rewrite, compaction after a durable write is best effort, and the reaper no
  longer swallows an unknown outcome.
- **Git backend:** restoring from trash updates the in-memory trash, so a later
  restore no longer brings back a stale copy.
- **Git backend:** named projects with no live cards are discovered from their
  trash and archive folders at startup, so their trash and archive survive a
  restart.
- **Git backend:** a soft delete is committed (when auto-commit is on), so the
  card no longer remains in the repository head.
- **Backups** skip transient temp files, fail cleanly without leaving a partial
  snapshot, and copy the partition and journal under the mutation lock so each
  snapshot is consistent.

### Performance

- Stream-ticket minting and expiry are O(1) amortised.
- Pure lease renewals (heartbeats) skip only the directory fsync after the
  atomic rename, about 20–25% faster per heartbeat on the 2,000-task benchmark
  (19.5 to 15.3 ms). The temp file is still fsynced, real data changes keep the
  full fsync pair, and any write that retires an existing journal always uses
  full durability.

### Dependencies

- Client: `vite` 8.3.8 (supersedes Dependabot PR #129).

## [3.14.1] — 2026-11-14

Security patch release. No new environment variables, so `docs/CONFIGURATION.md`
and `.env.example` are untouched. No client or API changes are needed.

### Security

- **Project scope is resolved consistently.** A blank or whitespace-only project
  value in the query (`?project=`, `?workspace=`), the `X-Kanban-Project` header
  or the request body (`project`, `workspace_id`) is now treated as absent, and
  request routing uses the same channels as authorisation. Upgrading is
  recommended for every deployment that uses `KANBAN_PROJECT_TOKENS`.

### Dependencies

- Client build tools: `vite` 8.3.7, `tailwindcss` and `@tailwindcss/vite` 4.3.5,
  `@types/node` 26.6.6 (supersedes Dependabot PRs #124, #127, #128 and #129).
  The built stylesheet is visually unchanged.
- Server: `qs` 6.17.1 via `npm audit fix` (moderate advisory
  GHSA-6pq8-jhm2-2vcw); `npm audit` now reports no vulnerabilities in either
  package.

## [3.14.0] — 2026-11-13

Hardening and durability release for authentication, Ask-the-Board and the
storage backends. It adds one optional environment variable,
`KANBAN_ASK_GITHUB_TOKEN`, and changes behaviour that existing deployments may
rely on, so it is a minor release: read the upgrade notes before deploying.
`docs/CONFIGURATION.md` and `.env.example` gain the new variable and describe
the new session-handshake default and admin-token rules (`.env.example` now
uses distinct placeholders for the shared and admin tokens).

### Upgrade notes

- **Session handshakes need the challenge by default.** `POST /api/auth/session`
  requires a fresh `server_nonce` from `POST /api/auth/challenge`; challenge-less
  proofs are refused. Setting `KANBAN_SESSION_NONCE_MODE=legacy` (exactly that
  value) restores the old behaviour temporarily and logs a startup warning.
- **Destructive operations need the admin credential in every auth mode.**
  Deleting a card, purging (including `hard`), and restoring or hard-deleting a
  trashed card require `KANBAN_ADMIN_TOKEN` or a privileged session. In
  single-token deployments, `X-Agent-Role: admin` with the shared token no longer
  works for these and gets `403`; configure `KANBAN_ADMIN_TOKEN`, which
  single-token mode now accepts (on its own it also counts as configured auth).
  The server warns at startup when it is missing. Header roles still drive stage
  transitions and other non-destructive actions in single-token mode.
- **The server refuses to start when the admin token reuses another
  credential**, that is when `KANBAN_ADMIN_TOKEN` equals `KANBAN_AUTH_TOKEN` or
  any credential token in `KANBAN_PROJECT_TOKENS`. The error names the
  variables, never the values.
- **`GET /api/ask/config` returns only `{enabled, gated}` without the
  password.** Provider, model and snapshot scope are returned only with a valid
  `x-ask-pass`, and a wrong password on this endpoint counts toward the Ask
  lockout. Update any health check that read `provider` or `model` from it.
- **New optional `KANBAN_ASK_GITHUB_TOKEN`.** Ask's recent-commits lookup no
  longer uses the bug-report GitHub token. If this read-only token is set it is
  used; otherwise the public GitHub API is called unauthenticated (60 requests
  per hour per IP). On hosts that share an outbound IP, set a read-only token.

### Security

- **Session handshake** is challenge-bound by default (see upgrade notes). An
  address over the failed-login limit can still obtain a challenge and is
  refused only past the hard ceiling; guessing stays throttled at
  `/api/auth/session`.
- **Destructive operations** are authorised by credential, never by a declared
  role header, in every auth mode (see upgrade notes).
- **Admin token** must be distinct from every other credential; startup refuses
  otherwise.
- **Ask configuration** details are visible only to callers with the Ask
  password.
- **Ask** no longer sends the bug-report GitHub token to the commit-history
  lookup.

### Fixed

- **Git backend:** trash files are keyed by id and deletion time, so two deleted
  cards with the same id no longer overwrite each other; trash files from
  earlier releases still load.
- **JSON journal:** whether a journal is replayed is decided by a generation
  counter recorded in the base file instead of file timestamps (journals from
  earlier releases keep the previous rule). Journal lines that loading ignores
  are folded into a new base and set aside, so a later write cannot bring back a
  purged or superseded card. If that fold fails at boot, the server still
  refuses to start but now says the journal could not be folded or set aside,
  rather than reporting a corrupt data file.
- **JSON journal:** appends and truncations are synced to disk.
- **Backups** include a git card tree stored outside `KANBAN_DATA_DIR`
  (excluding `.git`), and `scripts/restore-backup.mjs` gains `--git-into`. The
  restore script refuses manifest paths that would leave the snapshot or target
  directory.
- **Ask UI:** a stored password the server rejects is cleared, and a password
  that received only the limited config view is not re-sent in the same
  session.
- **Ask:** a rate-limited or failed commit-history lookup is remembered for
  5 minutes instead of being retried on every request.

### Changed

- **Docs:** `docs/CONFIGURATION.md`, `.env.example`, README, `ONBOARDING.md`
  (session example rewritten for the challenge flow), the operator manual, the
  file-by-file explanation, the handover notes, `docs/RESTORE.md`, the presenter
  runbook, the presentation page and deck, and the kanban skill describe the
  handshake default, the destructive-operation credential, the admin-token rule,
  the limited Ask config view and `KANBAN_ASK_GITHUB_TOKEN`. The Ask config
  verification example now sends the `x-ask-pass` header.
- **Ask:** the snapshot scope default (all projects) is unchanged.
- **CI:** the layout-guard job now uses distinct shared and admin tokens, as the
  new startup check requires.

### Performance

- **Lease renewal:** a holder's heartbeat, log, claim or PATCH saves the card
  and its renewed sibling leases in a single write (locally about half the time
  per heartbeat); a failure saving a sibling never fails the holder's write.
- **JSON journal:** syncing appends to disk bounds journal throughput to a few
  hundred writes per second on slow disks.

### Post-release operator action

- Set a read-only `KANBAN_ASK_GITHUB_TOKEN` on the hosted deployment.

## [3.13.0] — 2026-11-13

Hardening and correctness release across the store, storage backends, event
stream, Ask-the-Board and authentication. It adds one environment variable,
`KANBAN_MAX_SSE_STREAMS_PER_IP`, and changes several defaults, so it is a minor
release: read the upgrade notes before deploying. `docs/CONFIGURATION.md` and
`.env.example` gain the new variable, and the `KANBAN_AUTH_RATE_LIMIT_PER_MIN`
description is rewritten to match the shipped behaviour.

### Upgrade notes

- **Cross-project `depends_on` is no longer honoured.** A dependency must name a
  card in the same project; a cross-project entry is rejected with `400`.
  Existing cross-project dependencies count as unsatisfied, so edit the affected
  cards' `depends_on`.
- **SSE diff frames no longer carry `prev`.** Wire frames are
  `{kind, task, project, actor, reason, ts}`; in-process listeners still receive
  the previous revision. Clients that read `prev` from `/api/events` must stop.
- **The Ollama tunnel gateway requires `Authorization: Bearer <token>`.** A bare
  token without the `Bearer ` prefix is rejected. The board itself always sends
  the prefix.
- **Failed-login throttling is on by default** at 60 failures per address per
  window, matching the documentation. Deployments with neither
  `KANBAN_AUTH_RATE_LIMIT_PER_MIN` nor `KANBAN_RATE_LIMIT_PER_MIN` set
  previously had no failed-login throttling;
  `KANBAN_AUTH_RATE_LIMIT_PER_MIN=0` turns it off.
- **Ask calls that were sent upstream now count against the caps** on every
  outcome (success, provider 5xx, timeout, client abort). Previously upstream
  failures did not count.
- **New `KANBAN_MAX_SSE_STREAMS_PER_IP`** (default `20`; a negative value
  disables it) caps concurrent `/api/events` streams per client IP below the
  global `KANBAN_MAX_SSE_STREAMS`. It keys on `req.ip`, so set
  `KANBAN_TRUST_PROXY` correctly behind a proxy.
- **Set `KANBAN_TRUST_PROXY=0`** when the board is exposed directly without a
  reverse proxy; otherwise `X-Forwarded-For` is trusted for per-address limits.
- **Node.js 20.3 or newer is required** (`engines` in both `package.json`
  files; Ask uses `AbortSignal.any`).

### Security

- **Failed-auth throttling applies only to failing requests.** Valid credentials
  are still served from an address over the limit, and throttled responses
  include `Retry-After`. An address past 10x the limit in one window is refused
  outright, even with valid credentials, until the window ends; the server logs a
  warning and records an `auth_hard_cap` audit entry.
- **Failed-login tracking memory is bounded:** at most 10,000 addresses are
  tracked individually; further addresses share one bucket throttled as a group.
- **Status-change permissions and the per-agent claim limit** follow privilege
  derived from the credential, not a self-declared role header.
- **Stream tickets** take their role from the request body or the
  `X-Agent-Role` header, so read-gated live updates work with credentials that
  have no bound role. A missing role is no longer counted as a failed login;
  privileged-role restrictions are unchanged.
- **Ollama tunnel gateway** is restricted to the chat-completions and model-list
  routes, compares the bearer in constant time, and caps request bodies at 1 MB.
- **Per-client-IP SSE stream cap** (`KANBAN_MAX_SSE_STREAMS_PER_IP`, see upgrade
  notes); over-cap requests get the same `503` as the global cap.
- **Git backend:** path arguments to git are always passed after `--`, and task
  ids can no longer start with a hyphen.
- **Input limits:** PATCH validates `round` and `issues`, and log/comment
  messages (10,000), branch (255), milestone (200), dependency entries (200) and
  issues (100 x 200) have length limits.
- **Ask log redaction** clips entries before redacting, bounds the
  URL-credential pattern, and redacts a private-key block clipped before its end
  marker.
- **Ask** no longer installs a process-wide DNS lookup override (a former
  Tailscale edge-node workaround).
- **Bug reports:** user-agent and viewport are rendered inside the code fence,
  and the viewport must be `WxH` digits.

### Fixed

- **Trash:** restoring or hard-deleting one trashed card no longer removes
  another trashed card with the same id, and hard-deleting a trashed card no
  longer sends a deletion event for a live card with the same id.
- **Restored cards** no longer keep their old completion, archive or progress
  timestamps, and finishing a card always records the new completion time.
- **Dependencies:** completing a card only unblocks dependents in its own
  project.
- **Spilled log history** moves with a card into trash or archive and is removed
  when the card is permanently deleted; the logs endpoint also accepts
  `project:id`.
- **Leases:** moving a card out of `BLOCKED` into active work re-arms its
  owner's lease instead of letting the next sweep reclaim it; one card that
  fails to save no longer stops the rest of a reclaim sweep.
- **`POST /api/tasks/:id/assign`** requires an `agent_id` field; only an
  explicit `null` releases the assignment.
- **Atomic writes** sync the file and its directory to disk and never leave a
  temp file behind after a failed write.
- **Git backend:** a failed commit restores the previous card (or removes a new
  one), so a failed request never reappears after a restart; trashed cards are
  saved with their deletion record; with auto-commit off, archiving removes the
  live card and archived cards no longer come back or duplicate after a restart.
- **Backups** include the default project's archive, trash, settings and
  journal, and the default project itself when `KANBAN_DATA_FILE` lies outside
  `KANBAN_DATA_DIR`. Snapshots record their layout in `backup-manifest.json`,
  and `scripts/restore-backup.mjs` gains `--default-into`.
- **Ask budget** is reserved before the model call and held until the request
  finishes. A provider `4xx` answer or a connection that never reached the
  provider is refunded. A client disconnect cancels the upstream call for the
  local Ollama provider only.
- **Deploy drift:** a failed Telegram send no longer marks the alert as
  delivered, so it is retried.
- **Browser claim coordinator** counts its own fresh claim as held (and keeps
  its lease alive) until the live stream shows it, so a slow or stalled stream no
  longer causes repeated claims.

### Changed

- **SSE keepalive:** every event stream gets a `: ping` comment every 20 s so
  idle proxies do not drop quiet connections.
- **SSE slow readers:** a stream is ended only when it has pending output and
  the reader has made no progress for 30 s (re-armed while bytes keep flushing),
  or when the backlog queued after the priming/snapshot frame exceeds 64 MB.
  Large priming frames and slow but steady readers are never cut off.
- **Client:** the `DiffEvent` type no longer declares `prev`.
- **Docs:** README, `docs/CONFIGURATION.md`, `.env.example`, the operator
  manual, the presenter runbook, the presentation page and deck, and the kanban
  skill describe the new defaults, the per-IP stream cap, the Node requirement
  and `KANBAN_TRUST_PROXY=0` for direct exposure.

### Performance

- **SSE diff frames** are serialised once per dispatch and shared across
  streams (about 98x less serialisation in the measured case).
- **JSON storage:** task partition, archive and trash files are written as
  compact JSON (about 35% smaller); existing pretty-printed files still load.
- **Git backend:** batch saves make at most one commit, and pure lease renewals
  no longer add commits to history.

### Known limitations

- On the git backend, trash files are named by id only; journal staleness is
  judged by file mtime; journal appends are not fsynced; and backups do not cover
  a separate `KANBAN_GIT_DIR`. These are tracked for a later release.

## [3.12.10] — 2026-11-13

Hardening release. No new environment variables, so `docs/CONFIGURATION.md` and
`.env.example` are untouched.

### Fixed

- **Stream tickets and session tokens are verified as distinct types.** Each
  verifier now rejects the other's credential, and a ticket carries the bound
  agent identity of the credential that minted it. When per-project credentials
  are configured, the legacy global token no longer mints privileged-role tickets.
- **Journal load path.** With `KANBAN_STORAGE_JOURNAL=1`, a named project that has
  only journaled writes is discovered on restart. An existing journal is
  replayed on load regardless of the flag when it is not older than the base; an
  older journal is moved aside (`*.stale-<epochms>`) instead of replayed, and an
  older version of a task never overwrites a newer one. Any full base save
  clears the journal.
- **Ask-the-Board lockout** is applied before the password is compared.
- **Session challenges** are bounded (10,000 pending); when full the oldest
  pending challenge is evicted, and expired entries are pruned in insertion
  order.
- **`/api/health`** includes `backup.backup_root` only for callers authorised
  for all projects (the admin token or the legacy global token).
- **`expected_version`** accepts only a non-negative integer or a digit string;
  anything else is a version conflict (409).

## [3.12.9] — 2026-11-12

Documentation and release housekeeping only: agent guidance is now tool-neutral
and lives in one canonical file. No server or client behaviour changes. No new
environment variables, so `docs/CONFIGURATION.md` and `.env.example` are
untouched.

### Changed

- **`AGENTS.md` is the canonical agent guide.** The substance of the old
  `CLAUDE.md` (commands, CI/quality gates, server and client architecture,
  release discipline, workflow notes) moved into a root `AGENTS.md` rewritten for
  any coding agent - Claude Code, Codex CLI, Gemini CLI, opencode, Cursor - not
  just Claude. It adds two sections: "Owner decisions (do not re-litigate)" and
  "Skill distribution" (`skills/kanban/` is the source of truth; installed
  harness copies are synced from this repo, never edited in place).
- **`CLAUDE.md` is now a short pointer.** It keeps only what is Claude-specific
  (`docs/presentation/index.html` as a claude.ai Artifact; the SkillPort listing)
  plus the repo identity and the `npm test` command, and sends readers to
  `AGENTS.md` first. Nothing was dropped - every fact removed from `CLAUDE.md`
  exists in `AGENTS.md`.
- **The skill README's deploy-drift wording matches v3.12.7.**
  `skills/kanban/README.md` described `deploy_drift` as "the running version
  versus the newest GitHub release", which read as string comparison. It now
  mirrors `SKILL.md`: drift is `running < latest` under semver and only after the
  grace window (SKIPPED, not failed); `in_sync` also covers `running_ahead`; the
  payload is `{status, reason, running, latest_tag, source, checked_at,
  drift_since}` and `source` names the feed (`release` | `tags`); `unknown` is a
  failed check, not a board outage.
- **A11 owner decision recorded.** "Ask-the-Board board snapshot scope" is now
  written down as an owner decision in `AGENTS.md` and in a comment above
  `gatherSnapshot()` in `server/askKnowledge.js`: the whole-board default is
  deliberate because the Ask password is an owner credential, and
  `KANBAN_ASK_SNAPSHOT_PROJECTS` remains the fail-closed opt-in narrowing.

## [3.12.8] - 2026-11-12

Agent identity becomes credential-bound (A7). Roles were already derived from
the credential since v3.8.0; the agent id was not — a caller could declare
`X-Agent-Id` (or, worse, a body `agent_id` that the middleware folded into
`req.caller`), so any valid project token could claim to be any agent and every
write was attributed to whoever it said it was. This release closes that path
for non-privileged callers while keeping the documented legacy header channel.

### Security

- **Credentials may bind `agent_id`.** `KANBAN_PROJECT_TOKENS` entries accept
  `{"token":"tok","agent_id":"agent-7"}` alongside the existing role binding
  (`{"token":"tok","role":"builder"}`); both may be present. The value must be a
  non-empty string after trimming, at most 64 characters, from
  `[A-Za-z0-9._@:/-]`. An invalid value is a malformed map (fail-closed `503`),
  never a silently ignored field.
- **Cross-project identity ambiguity is rejected.** One token bound to two
  different `agent_id` values under different projects would change identity
  with scope; it is rejected exactly like the existing cross-project role
  conflict. The same agent id across projects, and bound-vs-unbound mixing,
  remain legal.
- **Bound identity wins; declarations are audited.** The resolved
  credential identity outranks `X-Agent-Id` and body `agent_id`; a conflict is
  served with the bound identity and recorded as one redacted console line plus
  an `identity_binding_mismatch` audit entry (mirroring
  `role_binding_mismatch`). It is never an auth failure and never trips the
  failed-auth rate limiter. `req.caller.agentSource` records `credential`,
  `session`, `admin_token` or `header`.
- **The body-only identity path is closed for non-privileged callers.** A
  legacy unbound credential keeps `X-Agent-Id` semantics, but `req.body.agent_id`
  is no longer folded into `req.caller.agent_id` — claim/log/comment writes that
  send only a body value now return `400 agent_id is required`. The admin token,
  an UNBOUND privileged session, and the legacy global token with a privileged
  header role may still assert via header or body. A credential or session that
  BINDS an identity is authoritative for every caller, privileged sessions
  included: a body/header value can no longer re-attribute a bound session's
  claim/heartbeat/log/comment/next-claim (all five routes resolve identity
  through one helper).
- **Sessions carry the bound identity.** `POST /api/auth/session` mints
  `{cn,sn,jti,exp,role,project,agent_id?}` from the resolved handshake
  credential (both the legacy proof and challenge flows), never from
  `body.agent_id`. `verifySessionToken` returns `agent_id` when present; tokens
  without it still verify.
- **Declared identity cannot forge a log line.** Values echoed from
  `X-Agent-Id`/body `agent_id` into the mismatch console line and audit reason
  have control characters stripped and are capped at 64 characters, so a
  declared newline cannot fake a second audit entry.
- **Identity binding runs before the role-mismatch audit.** A
  `role_binding_mismatch` entry is now attributed to the credential-bound agent
  id that actually served the request, not to the caller's declaration.

### Fixed

- **Browser client sends `X-Agent-Id`.** `client/src/lib/authToken.ts` now emits
  the header (control characters stripped) and `client/src/api.ts` passes the
  same `agentId` on claim/heartbeat/log/comment/next-claim, keeping the body
  field for pre-v3.12.8 servers. Without it the round-1 server change 400'd every
  identity-bearing UI mutation. Assignment is excluded on purpose: its
  `agent_id` is the assignment TARGET, not the caller.
- **Credential-map coverage counts identity-only credentials as bound**, so
  `/api/health` and the boot report no longer call a fully identity-bound map
  "unbound".

### Changed

- **A11 decision record.** `server/askKnowledge.js` now carries the dated owner
  decision of 2026-11-11 (card `study-a11-a7`): the Ask snapshot is deliberately
  whole-board because the Ask password is an owner credential (v3.9.2, #114
  closed as documentation); `KANBAN_ASK_SNAPSHOT_PROJECTS` is the opt-in
  narrowing for shared-password deployments. No behavior change. Reviewers must
  not re-file this as a privacy defect without an explicit owner decision.
- **Docs and operator surface.** README, `docs/CONFIGURATION.md`,
  `.env.example`, the operator manual, `skills/kanban/SKILL.md` and the system
  design record the new schema, the header-vs-body rule and the audit event.

### Tests

- `server/test/kanban.identitybound.test.js` (14 tests): bound-credential
  attribution across claim/heartbeat/logs/comments/next-claim with spoofed
  header and body identity; the built client's `X-Agent-Id` header shape working
  end to end on all five paths with a non-privileged credential; a privileged
  but identity-BOUND session unable to be re-attributed by body/header on any
  path (admin token still asserts); legacy header identity; body-only rejection;
  both session mint flows and backward-compatible verification; parser
  validation and cross-project conflicts.
- New `server/test/kanban.identitysource.test.js` (9 tests): the
  `agentSource` values (`credential` / `session` / `admin_token` / `header` /
  none), the privileged-session path, the role-mismatch actor ordering, and the
  forged-log-line sanitizer.
- `server/test/kanban.credentialmap.test.js` covers identity-only credentials as
  bound in both `/api/health` counts and the boot report.
- New `client/src/lib/apiAgentHeaders.test.mjs` (6 tests) asserts the header on
  claim/heartbeat/log/comment/next-claim (and its deliberate absence on assign).
- Existing role-bound suite claims now send `X-Agent-Id` for identity-unbound
  credentials, because a body `agent_id` alone is no longer identity (A7).
- Server suite: 859 tests. Client suite: 315 tests.

## [3.12.7] - 2026-11-11

A correctness fix for the deploy-drift monitor: it compared versions with string
equality and read only `releases/latest`, so a build that was AHEAD of the
newest release, or a release feed that lagged the git tags, was reported as a
skipped deploy after the grace window. Drift now means one thing only - the
running build is BEHIND - and the monitor falls back to the tag list when the
release feed is missing or stale.

### Fixed

- **Deploy drift is semver, not string equality.** `server/deployDrift.js` now
  compares `running` with `latest_tag` through the new `server/semver.js`
  (`parseSemver`, `compareSemver`, `pickHighestTag`). Numeric components order
  as numbers (`3.12.10 > 3.12.9`); a prerelease ranks below its release
  (`3.12.7-rc.1 < 3.12.7`). Drift is one-directional: only `running < latest`
  can become `drift`, and only after the grace window. `running > latest` is
  `in_sync` with `reason: "running_ahead"` - nothing is missing from the live
  build, so there is no deploy to recover. Unparsable input on either side is
  `unknown` (`unparseable_running` / `unparseable_latest`), never drift.
- **Tags-API fallback when the release feed is missing or stale.** Each check
  reads `releases/latest` and then the repository's tag list. The tag list is
  used when the release feed 404s/403s/throws/has no tag, or when the release
  tag is OLDER than the highest semver tag (`/repos/<owner>/<repo>/tags?per_page=100`,
  chosen by semver - not array order, not lexicographic). The endpoint defaults
  to the same repository as the release URL (`deriveTagsApiUrl` maps
  `/releases/latest` to `/tags?per_page=100`) and is overridable with the new
  `KANBAN_DEPLOY_DRIFT_TAGS_API_URL`. This is the historical false alarm: git
  tags were published without GitHub Releases, so `releases/latest` stayed at
  v3.10.5 while the board ran 3.12.x.
- **`deploy_drift` carries `reason` and `source`.** The public snapshot is now
  `{ status, reason, running, latest_tag, source, checked_at, drift_since }`.
  Both fields are additive and backward-compatible: `reason` names the verdict
  (`match`, `running_ahead`, `behind`, `behind_within_grace`, `check_failed`,
  `unparseable_*`, `not_checked`) and `source` says which feed produced
  `latest_tag` (`"release"` or `"tags"`). A failed check keeps the previous
  `latest_tag`, `source` and `drift_since`, so an outage cannot erase a drift
  that is already being timed.
- **Neutral alert copy.** `formatDeployDriftMessage` reserves "BEHIND" and
  "most likely SKIPPED (red CI)" for a real behind-drift. A running-ahead
  recovery gets its own "AHEAD ... not drift, no action needed" wording, and an
  `unknown` snapshot gets a distinct "check unavailable" message that makes no
  deploy claim at all. Only drift/in_sync transitions are sent, so a GitHub
  outage stays silent on Telegram.

### Changed

- **Protocol: every tag ships with a GitHub Release.** `skills/kanban/SKILL.md`
  Stage C now pairs `git tag` + push with
  `gh release create v<version> --notes-file ...`, and its deploy-drift section
  documents that `source` may be `release` or `tags` and that a build ahead of
  the newest release is `in_sync`, not drift. A bare tag leaves
  `releases/latest` stale, which is what the fallback now compensates for but
  should not have to.
- **Docs.** `docs/CONFIGURATION.md` (regenerated) and `.env.example` document
  `KANBAN_DEPLOY_DRIFT_TAGS_API_URL`; the operator manual, system design,
  file-by-file guide and their `with-images/` copies describe the semver rule,
  the tags fallback and the new snapshot fields.
- **Tests.** `server/test/kanban.deploydrift.test.js` grows from 10 to 22 cases:
  numeric ordering (3.12.10 vs 3.12.9), prerelease ordering, highest-tag
  selection from unordered input, running-ahead -> `in_sync` with no alert,
  equal -> `in_sync`, behind within/past grace, unparsable -> `unknown`, tags
  fallback on a 404 release, tags preferred for a stale release, tags failure
  tolerated, fetch failure preserving `drift_since` + `source`, the `source`
  field on both feeds, and alert copy that never says "skipped"/"deploy was"
  for a running-ahead snapshot. All driven by an injected fetch - no network.

## [3.12.6] - 2026-11-11

Four quick wins for retry safety and operational honesty, all fail-open for the
board: a timed-out create no longer turns a committed card into a 409, a
webhook subscriber that blips is retried instead of silently losing the event,
production refuses the localhost CORS default, and `/api/health` stops calling a
board with no reaper `ok`.

### Added

- **D3 - `Idempotency-Key` on `POST /api/tasks`.** A retried create that timed
  out after commit used to hit the composite-id uniqueness check and get a
  permanent 409 for work that had actually succeeded. The route now accepts an
  `Idempotency-Key` header (case-insensitive, as all HTTP headers are) and
  returns the ORIGINAL 201 body plus `Idempotency-Replayed: true` on replay.
  Keys are held in memory for `KANBAN_IDEMPOTENCY_TTL_MS` (default 10 min) in a
  map capped at `KANBAN_IDEMPOTENCY_MAX_ENTRIES` (default 1000, oldest evicted).
  The key is namespaced by project and the RESOLVED credential: a SHA-256
  fingerprint of the token the auth middleware accepted. It uses the canonical
  `extractToken`, so the same token sent as `Authorization: Bearer` or
  `x-api-token` is one caller, and distinct project credentials get distinct
  namespaces; caller-declared agent/role headers are deliberately ignored (they
  are spoofable and only split one caller's own retries). The raw token is never
  stored. A hash of the create payload is stored with the key: the same key and
  credential with a DIFFERENT body is 409 `{ error: 'idempotency_key_reuse' }`,
  never a silent replay of a card the caller did not ask for. Only successful
  creations are recorded; a duplicate that arrives while the first is still
  committing gets 409 `{ error: 'idempotency_key_in_progress' }`, and a failed
  create releases the key. No header is exactly the previous behaviour (the
  caller-supplied `id` remains the natural, durable handle); the only validation
  is a 200-character cap -> 400. Pinned by `kanban.idempotency.test.js` (replay,
  different key, credential isolation, Bearer/x-api-token equivalence, body-hash
  reuse, failed-create release, TTL expiry, concurrent duplicate, oversized key,
  no header).
- **D6 - webhook retries, per-URL dead-letter ring and queue cap.** A non-2xx
  or a thrown delivery used to drop the event with a log line. Each event is now
  attempted up to `KANBAN_WEBHOOK_MAX_ATTEMPTS` times (default 3) with
  exponential backoff (`KANBAN_WEBHOOK_BACKOFF_MS`, default 250 -> 250ms, 1s,
  4s; a 429/503 `Retry-After` is honoured up to 30s). Only transient outcomes
  retry - network throw/timeout, 408, 425, 429, 5xx; a 2xx/3xx or any other 4xx
  is terminal after one attempt. Terminal failures land in a per-URL in-memory
  dead-letter ring (`KANBAN_WEBHOOK_DEAD_LETTER_MAX`, default 50) holding
  `{ at, event_kind, status?, error?, attempts }`. Each URL's queue is capped
  (`KANBAN_WEBHOOK_MAX_QUEUE`, default 100); beyond it the OLDEST waiting event
  is dropped with one warn line. Board writes still never await or observe a
  delivery failure. Test seams: `resetWebhookState()`, `getWebhookStats()`,
  `awaitWebhookIdle()`; pinned by `kanban.webhooks.test.js`.

### Fixed

- **D8 - production no longer boots with the permissive dev CORS default.**
  `configureCors()` (`server/middleware/cors.js`) used `http://localhost:5173`
  whenever `KANBAN_ALLOWED_ORIGIN` was unset, so a production deployment either
  rejected its real browser origin or was "fixed" by widening the allowlist.
  With `NODE_ENV=production` and no allowlist it now throws an actionable error
  at `createApp()`/`startServer()` unless `KANBAN_ALLOW_DEV_CORS=1` explicitly
  accepts the dev default. An explicit allowlist and non-production behaviour
  are unchanged; an explicitly blank value is still rejected as before. Pinned
  in `kanban.cors.test.js`.
- **D9 - `/api/health` reports `degraded` when the reaper is disabled.**
  `KANBAN_REAP_INTERVAL_MS <= 0` is documented as "no sweep", but the interval
  reader substituted 30000 and `isReaperEnabled()` only looked at
  `KANBAN_REAP_ENABLED`, so a deliberately disabled reaper kept reporting `ok`
  while stale leases were never reclaimed. A non-positive interval now reads as
  disabled for both the health probe and `startServer()` (no timer is
  scheduled), and the existing `loaded && reaperEnabled` status path reports
  `degraded` with every other field unchanged. Pinned in
  `kanban.health.test.js`.

Review hardening in the same release: the webhook queue-cap test now proves the
OLDEST event is dropped by asserting on delivered payload ids, the backoff sleep
timers are `unref()`'d so a pending retry cannot hold the process open, and
`startReaper()` independently refuses a non-positive interval (defence in depth
on top of the boot gate). `.env.example` comments out the localhost CORS value so
a copied sample cannot defeat the D8 guard, and the config generator no longer
describes the dead `KANBAN_ARCHIVING_DISABLED` variable. The operator manual
documents the idempotency/webhook switches, the `Idempotency-Key` contract and
`KANBAN_REAP_INTERVAL_MS <= 0` meaning degraded/disabled; the file-by-file guide
describes the retrying webhook queue and lists `server/idempotency.js`.

`KANBAN_ALLOW_DEV_CORS`, `KANBAN_IDEMPOTENCY_TTL_MS`,
`KANBAN_IDEMPOTENCY_MAX_ENTRIES`, `KANBAN_WEBHOOK_MAX_ATTEMPTS`,
`KANBAN_WEBHOOK_BACKOFF_MS`, `KANBAN_WEBHOOK_MAX_QUEUE` and
`KANBAN_WEBHOOK_DEAD_LETTER_MAX` are documented in `docs/CONFIGURATION.md` and
`.env.example`. Suite: 822 server tests (was 799), 303 client tests.

## [3.12.5] — 2026-11-11

Tidy-up release: six small hardening/maintenance items (C1, C4, C5, C6, C8 and a
test-file rename) with **no behaviour change outside the C5 parser fix (quoted/
weak validators now 200; empty validator still 409)**. The mutation, lease,
archive and SSE contracts are byte-identical; the suite grew by the new
regression cases only.

### Fixed

- **C5 — `If-Match` was passed to the CAS check raw.** `resolveExpectedVersion`
  (`server/routes/tasks.js`) forwarded the header verbatim, so a spec-conformant
  client that sent an RFC 7232 entity-tag — `"5"`, weak `W/"5"`, or an ETag
  echoed back by a proxy — produced `Number('"5"') === NaN` and a permanent 409
  from a *correct* version. The route now strips the weak prefix and surrounding
  quotes, takes the first tag of a list, and treats `*` as "any current
  representation" (no version precondition). A body `expected_version` still
  wins, a stale quoted validator still 409s with `details.expected/provided`, and
  a non-numeric validator is still a 409 — never a silent write. Only the
  version number is interpreted; the ETag payload is ignored. `versionConflict`
  (`server/store/core.js`) now treats only an absent (`undefined`/`null`) guard as
  "no precondition": `""` and `W/""` are valid empty entity-tags that match no
  representation and must 409 with the validator echoed, never silently disable
  the CAS guard. Pinned by ten cases in `kanban.concurrency.test.js`.
  - Deviation from RFC 7232, deliberate: a comma list is answered by its
    **first** tag only. Later entries are ignored and never fall back, so
    `"2", "9"` matches version 2 while `"9", "2"` is a 409 echoing `9`.
  - Deviation from RFC 7232, deliberate: `W/"5"` is accepted on a strong
    comparison. The board serves one representation per task, so weak revision
    semantics would only add a second 409 path without protecting anything.

### Changed

- **C1 — `store.js` (3.6k lines) split into focused modules behind re-exports.**
  The store is now a facade over `server/store/`:
  - `core.js` is the **single home of state** — live `tasks`, the composite
    index, archive/trash/settings sinks, the mutation queue and lock, storage
    factory, mutation serials, aggregate-invalidation flag, read accessors and
    `nextVersionFor`/`versionConflict`;
  - `listeners.js` — snapshot/diff/audit/settings buses behind `notify()`;
  - `aggregates.js` — project summaries, metrics caches, claim-contention;
  - `leases.js` — clock, lease windows, claim caps, reclaim path, reaper;
  - `archive.js`, `trash.js`, `backups.js` — the sweeps and periodic snapshots.
  `store.js` re-exports every moved symbol with its original identity
  (`kanban.modulesplit.test.js` now pins all of them, including the
  `store.writeAtomic === task-identity.writeAtomic` identity), so the 44 test
  files that import `../store.js` (of 58 in `server/test/`; 48 mention it) and
  every route that imports `../store.js` are untouched. State is
  imported, never copied: extracted modules share the one live binding, and a
  module that must reassign goes through a named setter in `core.js` (ESM live
  bindings, no circular import). The claim/patch state-machine walk and the
  dependency gate deliberately stay in `store.js` — they share the same
  transition/role rules, and moving them would re-couple the two halves.
  `callerIsPrivileged`/`destructivePrivilege` moved to the pure
  `task-fields.js` so `store/trash.js` can gate destructive ops without
  importing the facade back.
- **C1 (client) — the About page is split by chapter.** `components/About.tsx`
  keeps the shell (masthead, hero, rail, chapter bar, scroll-spy); the article
  body and its figures live in `client/src/about/`: `ChapterBody.tsx`,
  `ArchitectureDiagram.tsx`, `Ask.tsx` (hero `AskCard` + chapter-11 figure),
  `VideoShowcase.tsx` and `primitives.tsx`. The JSX was moved verbatim, so the
  rendered markup is unchanged. The five source-contract suites now read the
  page's full source through `lib/aboutSources.mjs` — they describe the page,
  not one filename.
- **C4 — one version helper.** `server/version.js` reads `server/package.json`
  once (module-relative, `unknown` on a missing manifest). `routes/health.js`,
  `deployDrift.js`, `askKnowledge.js` and `routes/bugReports.js` all import
  `APP_VERSION` instead of re-reading the manifest themselves; the bug-report
  copy previously resolved from `process.cwd()` and could disagree with
  `/api/health` when the server was started from another directory.
- **C6 — structured logger + one dedupe helper.** `server/logger.js` emits one
  `[kanban <scope>] <msg> key=value …` line per record (values serialised,
  Errors reduced to their message) and exposes `warnOnce(key, ttlMs, msg,
  fields)` as the single dedupe implementation. Migrated hot paths: task-route
  rejection/version-conflict warnings, webhook delivery/status warnings (its
  private 60s map is gone), reaper/reclaim and backup lifecycle messages, store
  load/spill/hook errors, and server boot/shutdown/error warnings. The
  `[kanban …]` prefixes are preserved, so log greps and the spawn test that
  waits for "listening on" are unaffected. The audit-record line stays exactly
  as it was (it is a machine-parsed record, not a diagnostic).
  `registerShutdownHandlers` now routes every line — info, warn and error —
  through its injectable `log` sink (the dead module-level
  `createLogger('server')` binding that shadowed it is gone), so an injected
  logger sees the error diagnostics instead of them bypassing it and landing in
  stderr.
- **Renamed `server/test/kanban.deepeview.test.js` → `kanban.deepreview.test.js`**
  (the v3.10.0 deep-review suite was misspelled). No importers referenced the
  filename; the CHANGELOG's historical mention is left as written.

### Removed

- **C8 — dead client SSE exports.** `subscribeToEvents` and
  `subscribeToSettings` (and their now-unused `streamUrl` helper) were replaced
  by `subscribeToBoard` in v2.13.0 and had no runtime consumer left. Their
  `EventSource` error paths were the only reason stale messages referred to a
  separate settings stream. Deleted; `kanban`-side behaviour is unchanged.

### Docs

- `CLAUDE.md`, `docs/` architecture notes and the Ask knowledge map describe the
  new `server/store/*` layout, `server/version.js`, `server/logger.js` and the
  About page's `client/src/about/*` split. Release-version housekeeping (docs ×5,
  presentation page + deck cover, skill frontmatter) bumped in lockstep.

## [3.12.4] — 2026-11-11

### Security

- **A6 — the server sent no security headers at all.** Every response (API JSON,
  the SPA shell, hashed assets, the `/api/events` stream and error pages) now
  carries `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`,
  `Referrer-Policy: no-referrer`, `Cross-Origin-Opener-Policy: same-origin`, a
  minimal `Permissions-Policy`, and a strict `Content-Security-Policy`
  (`server/middleware/securityHeaders.js`, mounted first in `createApp`).
  The CSP is derived from the client's real asset graph rather than a template:
  `'self'` everywhere, plus Google Fonts (`style-src`/`font-src`), Turnstile
  (`script-src`/`frame-src`/`connect-src`, for the bug-report sheet) and the
  public visit counter (`connect-src`). `script-src` does **not** contain
  `'unsafe-inline'`: the single inline script — the pre-paint theme bootstrap in
  `client/index.html` — is admitted by its SHA-256 hash, and a test re-hashes the
  file so the policy cannot silently drift. `object-src`, `base-uri`,
  `form-action` and `frame-ancestors` are `'none'`/`'self'`.

### Performance

- **B6 — no compression and no cache policy on the built SPA.** Responses are
  now gzipped (`compression`, threshold 0 so the small JSON payloads agents poll
  benefit too), with `/api/events` explicitly excluded from the filter — an SSE
  stream must stay uncompressed so frames flush one event at a time. Static
  serving of `client/dist` gained a `Cache-Control` policy expressed as the pure
  helper `staticCacheControl()`: content-hashed `/assets/*` are
  `public, max-age=31536000, immutable`, `index.html` and the SPA fallback are
  `no-cache` (so a client always revalidates the shell that points into the
  hashed bundle), and unhashed files such as `/media/*` and `/favicon.svg` get an
  hour. SPA fallback routing is unchanged; `createApp({ clientDist })` now lets
  tests serve a temp directory because CI runs the server suite before the
  client build.

### Fixed

- **Round-2/round-3 review hardening.** The SSE compression exclusion compared
  the raw request path, so Express 5's routing variants slipped past it and were
  gzipped: headers flushed, then every frame sat in the compression buffer — a
  silent hung stream. Express routes the same handler for trailing-slash
  (`/api/events/`) and any casing (`/API/EVENTS`), because its default routing is
  both non-strict and case-insensitive. The filter now normalises trailing
  slashes and lowercases the path, and a regression test loops all four
  spellings (`/api/events`, `/api/events/`, `/API/EVENTS`, `/API/EVENTS/`),
  asserting both no `Content-Encoding` and a first frame on the wire for each.
  `staticCacheControl()` now decides `.html`
  before the `assets` segment test, so an ANCESTOR directory named `assets`
  (e.g. `/opt/assets/kanban/client/dist/index.html`) can never mark the shell
  immutable. The CSP no longer admits `data:` in `img-src`/`font-src`: nothing
  in the client or the built bundle uses one (the single `data:` URI is a JSON
  download link, which no fetch directive governs), and the header tests now
  reject a scheme-wide `https:` (or any bare scheme) or `*` source and pin the
  exact token sets for `script-src`/`connect-src`, so an injected origin fails
  too. The inline-theme hash guard also re-hashes `client/dist/index.html` when the
  client has been built, so a stale build is caught rather than silently losing
  theme bootstrapping in the browser.

Tests: a new `kanban.headers.test.js` pins the headers on API and SPA responses,
the exact CSP (including the live hash of the inline theme script and each remote
origin the client loads), gzip on `/api/health`, the uncompressed SSE path (all
four slash/case spellings), and the cache policy at both the helper and HTTP
levels (784 total, up from 769).

_Credit: Board Health Check code review — security finding A6 and performance
finding B6 — release v3.12.4._

## [3.12.3] — 2026-11-11

### Performance

- **B1 — write amplification on the sibling lease-renewal path.** When an agent
  held N cards, every renewal pass (browser heartbeat, holder PATCH/log, bulk
  `POST /api/agents/lease-renew`) persisted each sibling with its own
  `saveTask` call — and on the JSON backend (journal OFF, the default) each of
  those is a full-partition rewrite: N held cards meant N whole-partition
  JSON stringify + write passes inside the mutation lock, every 5 seconds per
  agent. All renewal candidates are now computed first, applied to memory, and
  each affected project is persisted ONCE per pass via a new batched
  `storage.saveTasks(changed, bucket)` on both backends: the JSON backend
  writes the partition file once (journal mode still appends — N journal lines
  in a single write with one compaction check), and the git backend keeps its
  per-card writes (it loops `saveTask` over the changed cards only, since a
  full-bucket `save()` would rewrite every card in the project). Renewed-keys
  lists, event kinds, lease-window math and the per-project failure isolation
  (I-6) are unchanged.

Tests: a new writestorm suite pins one save per affected project per renewal
pass (bulk multi-project sweep, holder-log path, journal mode, lapsed-lease and
failure-isolation regressions), with final on-disk state verified (769 total,
up from 764).

_Credit: Board Health Check perf finding B1 — release v3.12.3._

## [3.12.2] — 2026-11-11

### Security

- The archive and trash sinks are now scoped like every other read: GET
  `/api/tasks/archive` and GET `/api/tasks/trash` clamp a project-scoped
  credential to its authorized projects (an unauthorized explicit `?project=`
  returns `[]`, never a widening), and POST `/api/tasks/archive/sweep` accepts
  an authorized-projects narrowing — a scoped sweep moves and reports only the
  caller's own projects; unscoped (admin/global) callers sweep everything as
  before.
- Session-handshake proofs are no longer replayable: POST `/api/auth/challenge`
  issues a server-side, short-TTL, single-use challenge (default 120s,
  `KANBAN_SESSION_CHALLENGE_TTL_MS`), and a proof presented with
  `server_nonce` is bound to it and consumed on first successful verification —
  a replayed proof fails. Grace flag `KANBAN_SESSION_NONCE_MODE` defaults to
  `legacy` this release so existing clients keep the challenge-less proof;
  `required` rejects proofs without a live unconsumed challenge and becomes the
  default next release.

### Performance

- The lazy archive sweep's no-op check runs before the mutation lock instead of
  inside it, so list reads no longer queue behind in-flight mutations when the
  sweep is about to skip itself (the serial race is safe: a missed serial just
  means the sweep runs again on a later read).
- `GET /api/health` reports task counts via a new O(1) `getTaskCount()` instead
  of sorting a full copy of the live set per probe.
- `parseProjectTokens` memoizes its JSON parse keyed on the raw
  `KANBAN_PROJECT_TOKENS` string (malformed sentinel included), so per-request
  re-parsing and re-validation of the credential map is gone; a changed env
  string invalidates the cache automatically.

Tests: archive/trash scoping + scoped-sweep regressions in the project-isolation
suite, a new session-challenge suite (required and legacy modes, expiry, replay),
a sweep lock-reorder case in the archive suite, a health-count case, and token-
map memoization cases in the credential-map suite (764 total, up from 741).

_Credit: Board Health Check review — release v3.12.2._

## [3.12.1] — 2026-11-11

### Security

- Progress-log, comment and next-claim routes no longer trust a client-supplied
  `agent_id`: a non-privileged bearer now logs, comments and claims only as the
  identity on their own credential, and `?agent_id=` on next-claim no longer
  participates as identity at all (the query string is scope/params only).
- `restoreFromTrash` is now admin-only like its `hardDeleteFromTrash` sibling —
  a non-privileged caller gets a 403 — and it honors the `expected_version`
  guard the route already forwards, returning a 409 "Version mismatch" with
  expected/provided details on a stale expectation.
- The SSE permission check now runs before the concurrent-stream cap, so a 403
  rejection no longer permanently leaks one of the capped stream slots; the
  close cleanup is registered immediately after a stream is counted, so any
  connection that makes it past the cap always decrements.

Tests: agent-identity spoof regressions in the deep-review suite, restore
privilege/CAS cases in the trash suite, and a slot-leak case in the SEC-05
stream-cap suite.

_Credit: Board Health Check review._

## [3.12.0] — 2026-11-11

### Added

- Ask the Board retrieves source from a **dynamic index** of `server/`,
  `client/src/` and `scripts/` instead of only the curated file map. The index
  is cached for 60 s; every module is scored by exported symbol, route path,
  path segment and content keyword density, so a module that was never in the
  curated map (e.g. `server/deployDrift.js`) is reachable by name or by one of
  its symbols.
- Tests, fixtures and generated data (`*.test.js`, `*.spec.*`, `test/`,
  `tests/`, `__tests__/`, `data/`, `spill/`, `dist/`, `node_modules/`) are
  excluded from the index, so the assistant cannot quote a fixture as if it
  were live code.
- Off-topic questions still retrieve nothing: an entry needs a strong signal
  (path segment, symbol, route or curated note) or at least two content hits.

### Changed

- The curated `FILE_MAP` is now a hint layer, not the retrieval boundary: its
  notes score higher (so `server/store.js` outranks prose about the reaper) and
  it still supplies head-anchoring for files such as `CHANGELOG.md`, but
  ranking covers the whole indexed tree.
- Documentation outside the indexed trees ranks at half weight, so questions
  about behaviour prefer code over prose describing it.

### Tests

- Seven new retrieval tests (734 server tests total): unmapped module by
  symbol, route module by path segment, changelog reachability, test/fixture
  exclusion, index cache reset, excerpt content, and `maxFiles`.

## [3.11.2] — 2026-11-11

### Fixed

- About page, Figure 02: the Ask-the-Board diagram no longer claims the request
  carries a snapshot (it never did — `POST /api/ask` takes `{ question }`).
  It now names the context assembly step: live snapshot, the named card's record
  and log tail, milestones/archive/backup/audit, ranked source excerpts, and
  redaction before egress.
- The provider panels state the real budgets: 24k prompt budget on a hosted
  provider, none at all for a local Ollama.

## [3.11.1] — 2026-11-11

### Fixed

- The About page's trust metrics now report the real server suite size (727),
  which grew by 19 tests in v3.11.0. The client test that compares the page
  against the declarations in `server/test/` was failing on `main`.
- `docs/figures/tunnel-fix/HANDOVER.md` no longer quotes the stale 708 count.

## [3.11.0] — 2026-11-11

### Added
- **Ask the Board answers questions about a specific card.** A new retrieval stage
  (`resolveMentionedTasks` + `gatherTaskDetails` in `server/askKnowledge.js`)
  matches a card named by id, exact title, or significant title words, then
  renders its status, ownership, branch, milestone, dependencies, version,
  reclaim counters, description, newest agent-log entries (merging the inline
  array with the spilled JSONL sidecar) and comments into a `<task_details>`
  prompt block. Up to three cards per question, 40 log entries per card,
  newest first, with a `showing N of M` disclosure.
- **Ask the Board sees board-wide metadata.** `gatherBoardFacts` adds project
  summaries, milestones with progress, archive and trash counts, backup status,
  and the most recent audit entries (when `KANBAN_AUDIT_LOG` is on) as a
  `<board_facts>` block. `backup_root` is deliberately never included.
- **Credential-shaped values in card text are redacted by default**
  (`redactSecrets`): `sk-`/`pk-`/`rk-`, `ghp_`/`gho_`/`ghu_`/`ghs_`/`ghr_`,
  Slack, AWS `AKIA`, JWTs, `Bearer` headers, PEM private keys,
  `*TOKEN|SECRET|PASSWORD|APIKEY|ACCESS_KEY=value`, and URLs carrying
  userinfo. New `KANBAN_ASK_INCLUDE_LOGS=raw` opts out.

### Changed
- **Prompt budget raised from 6000 to 24000 tokens** for hosted providers
  (`DEFAULT_MAX_PROMPT_TOKENS`), because the prompt now carries card history and
  board metadata. A **local Ollama is no longer budgeted at all**:
  `KANBAN_ASK_MAX_PROMPT_TOKENS` is ignored when the host is loopback and the
  model is not `:cloud`, so nothing is trimmed. Card details are the last block
  to be trimmed, after commits and before the source excerpt.
- The guardrail now ranks evidence explicitly — `<task_details>` for one card's
  history, the live snapshot for board-wide counts, `<board_facts>` for
  milestones/archive/backup/audit, then the protocol summary — and requires the
  model to say it could not match a named card rather than substituting another.
- About page, README and operator manual no longer claim the assistant "never
  sees a token"; they describe the in-process card reads and the redaction
  default instead.

### Tests
- 19 new Ask-the-Board tests: card resolution by id/title/words, redaction
  units, spill merge and de-duplication, `<task_details>` and `<board_facts>`
  formatting, no trimming at an infinite budget, the local-Ollama budget
  bypass, and an end-to-end regression that a named card's log message reaches
  the upstream system prompt.

## [3.10.5] — 2026-11-01

### Added
- **Dual-provider architecture visualization in About Chapter 12 ("Ask the Board").**
  Added an interactive, accessible system diagram (Figure 02) illustrating the
  two inference facilities:
  1. **OpenRouter Cloud Route (Managed API)**: Direct cloud egress from Railway
     to `openrouter.ai` with Bearer API key for managed frontier models (`openai/gpt-oss-20b`,
     Claude, Llama, DeepSeek) with zero local infrastructure needed.
  2. **Local Ollama Route (Hybrid Cloudflare Tunnel)**: Railway egress proxying
     through Cloudflare's Anycast edge (`ollama.riazrahaman.com`) and an outbound
     QUIC tunnel to `cloudflared` (launchd KeepAlive), Token Gateway (`:11435`),
     and Ollama engine (`:11434`, `qwen3.6:latest`), featuring unmetered reasoning
     chains (omitted `max_tokens`).
- Interactive controls allow toggling between *Both Providers*, *OpenRouter (Cloud)*,
  and *Ollama (Tunnel)* with dynamic narrative readouts and animated SVG packet tracks.
- Preserved historical contrast detailing why the previous Tailscale Funnel DERP
  relay was retired (502 ECONNRESET TLS handshake drops).

### Changed
- Refactored `docs/figures/tunnel-fix/` Option 1 to use full container measure
  (`1040px`), eliminating corner collisions and text wrapping on mobile and desktop.

## [3.10.4] — 2026-10-26

### Added
- **Commit-level history in the assistant's context ("RECENT CODE CHANGES").**
  The deployed container has no `.git`, so the assistant could not answer
  questions about recent changes at commit granularity. The new
  `gatherRecentCommits()` fetches the PUBLIC repo's commit list (12 commits:
  sha + date + subject) before each answer — via the optional
  `KANBAN_REPORT_GITHUB_TOKEN` env (only to lift the anonymous 60 req/h ceiling;
  no new secret) — cached in-process for 15 minutes and fail-silent (the section
  is omitted when GitHub is unreachable; the route stays 200).
- The section has its own prioritized budget slot right after the guardrail, so
  it can never be trimmed away by the (bigger, ranked) source excerpts.
- Verified end to end: the prompt carries the section + shas at ~5.9k of the
  6k-token budget; a broken commits fetch never breaks a question.

## [3.10.3] — 2026-10-26

### Fixed
- **Release-history excerpts anchor at the TOP of the changelog.** `CHANGELOG.md`
  is a newest-first artifact: the density-window retriever landed on an old
  `Changed` section instead of the newest release, and — combined with the
  v3.10.2 budget order that trims the source excerpts LAST — a history question
  reached the model with no release excerpt at all ("I don't have a changelog
  excerpt in the current context"). Two fixes:
  - `FILE_MAP` marks `CHANGELOG.md` as `head: true` (its excerpt is the head of
    the file, where the newest releases live);
  - `buildSystemPrompt` allocates the budget to the ranked excerpts FIRST (then
    the snapshot, then the protocol pack, then the file map), so the most
    question-relevant material is the last thing trimmed.
  Verified: the prompt stays within budget (~5.9k of 6k) and now carries the
  newest `## [x.y.z]` section.

## [3.10.2] — 2026-10-26

### Changed
- **Ask-the-Board routes history questions to the release notes.** The guardrail
  now distinguishes work (board cards) from code history (releases): a question
  about what changed / what shipped / past releases is answered from the
  release-history excerpts (CHANGELOG) rather than from the board's activity
  list. Verified live: the release excerpt reaches the model, and the answer
  quotes the shipped changes verbatim.

## [3.10.1] — 2026-10-26

### Changed
- **Ask-the-Board can now answer "what changed recently" from the release
  history.** Its retrieval corpus previously contained only the current source
  files, so a history question matched engine keywords and cited nothing
  relevant. `FILE_MAP` now includes `CHANGELOG.md` (release notes, newest first),
  `docs/HANDOVER.md` (current state + arc) and the architecture record — the
  ranked retrieval returns those for change/recent/version questions, with real
  excerpt windows into the newest `## [x.y.z]` sections.
- The assistant still reads the source **shipped inside the deployed build**
  (never the live GitHub repo and never git history — the container ships the
  working tree, not `.git`); release-granularity history now comes from the
  CHANGELOG.

### Added
- `scripts/start-ollama-cloudflare-tunnel.sh` — the permanent Cloudflare
  named-tunnel setup for the Ask/local-Ollama path (connector as a launchd agent
  with RunAtLoad + KeepAlive, in front of the token-verifying gateway on :11435).
  Deployed: `ollama.riazrahaman.com` → gateway → local Ollama; the Tailscale-
  funnel DERP reset class is gone. Ask currently runs provider=ollama
  (qwen3.6:latest) through it; the verified OpenRouter key stays configured as
  the switchable fallback.

## [3.10.0] — 2026-10-26

**Deep-review hardening release.** A five-reviewer audit on kimi-k3 (server core, auth & security, subsystems + AI, client, and feature research) verified the good discipline and surfaced one data-loss P0 plus three P1 clusters. Everything that follows was **verified live against scratch instances** and is pinned by `server/test/kanban.deepeview.test.js` (11 new cases; 706 server + 303 client tests).

### Fixed (P0 — data loss)
- **`restoreFromTrash` no longer silently drops the restored card.** On the JSON backend it persisted the partition *without* the restored row (every other call site uses the merging `projectBucket`, this one didn't), so the card existed only in memory until the next restart.

### Fixed (P1 — isolation)
- **Per-token read isolation now applies to every endpoint, not just list routes.** `GET /api/tasks/:id`, `/:id/logs`, `/:id/issues`, `GET /api/metrics`, `GET /api/milestones`, `GET /api/audit` and the SSE diff/snapshot streams now clamp against the caller's authorized projects (`req.caller.authorizedProjects`); a scoped token reading another project's card gets **404** (no existence oracle). Reads remain open for anonymous/admin/global/unscoped credentials.
- **`POST /api/tasks/next-claim`** can no longer rob another project's queue: a scoped credential must name its project (mirroring the I-3 heartbeat rule); unscoped (global/admin) credentials keep the historical whole-board sweep.
- **Stream-ticket minting is bound to the credential's project scope** — a ticket for project B minted with an A-only credential is 403; sessions are bound to their session project.
- **`/claim` and `/heartbeat` ignore `body.agent_id` for non-privileged callers** — a bearer renews and claims only as the identity its credential proves (single-task `not_lease_holder` is enforced again).

### Fixed (P1 — reaper & leases)
- The archive sweep no longer **reclaims `READY_TO_SHIP` cards** mid-release (the stage-owner accounting set had fed the reaper).
- A `READY` card left with an owner and a lapsed lease **is** reclaimed (the sweep only considered active statuses, so those cards were permanently unclaimable).
- `/assign` now refreshes `last_progress_at` (a re-assigned stalled card was re-reclaimed instantly).
- **`READY_TO_SHIP`-stage test owners** are recorded (v3.9.4 carried the engine change; the stageowners test now expects it).
- A targeted `heartbeat` no longer bumps the CAS `version` (the sibling bulk renewal obeyed I-1; the per-card route didn't). Claims/renewals no longer invalidate another writer's `expected_version` PATCH on the held card.
- DONE card is **never archived while a live dependency still references it** (an archived blocker made its dependents' gate dangle forever).

### Fixed (P2 — durability, ops, Ask, client streams)
- **JSON delete/purge/archive write the safety sink before the partition** (a crash between them lost rows previously; Git did it right).
- `GitYamlStorage`: boot order sorted by `created_at`; `deleted_at`/`deleted_by`/`restored_at` survive serialization.
- **Audit**: `audit.jsonl` rotates at 4 MiB (keep 3); `updateSettings` now emits a `settings_updated` audit entry.
- **Client SSE**: re-mints a fresh single-use ticket on every reconnect with backoff (a blip on a read-gated deployment no longer silently kills the stream), reconnects re-prime via `?prime=1` (initial state and diffs share one ordered channel), the `deleted` kind is subscribed, task identity is `project/id` composite end-to-end (wrong-project opens/writes fixed), and a non-lost-lease heartbeat error no longer aborts the whole tick. The lease-window estimate no longer folds a custom `claim_lease_ms` into the shared TTL.
- **deployDrift**: transitions are evaluated against the last decision state, so a GitHub outage can no longer duplicate a drift alert or swallow its recovery.
- **Ask-the-Board**: the prompt budget is enforced on every section (snapshot → protocol → excerpts → file map, in that priority), env-derived auth headers are validated for non-Latin-1 characters at boot, and the Ollama provider retries 5xx and cold-start timeouts within its attempt budget.
- **Webhooks**: deliveries are serialized per URL and non-2xx answers now log (a dead endpoint produced zero signal before).
- **Bug reports**: honoured `Retry-After` delays are clamped to 10 s.
- `/api/tasks/:id/logs` caps `limit` at 200 and `include_spilled=1` now honours offset/limit instead of ignoring them.
- `updateSettings`/`maybeUnlockDependents` no longer fire empty-broadcast notifies; `getProjectSummaries` returns a defensive copy; a lazy archive sweep runs only when something has mutated (forced calls and boot always sweep).
- The notifier's default event set now includes **`progress_stalled`** (the loudest "wedged worker" signal was silently swallowed).
- `isValidProjectId` rejects plain-object reserved keys (`constructor`, `__proto__`, …) — a delete against such a project crashed mid-mutation.

Trust metrics: **706 server + 303 client**.
## [3.9.6] — 2026-10-24

### Added
- **A hollow severity mark for cards filed straight into DONE.** The solo-run dot is
  derived from `stage_owners`, so a card created directly in DONE has no stage history:
  `severity` was `none` and the header rendered nothing — indistinguishable at a glance
  from "separation held" (green). It now renders a hollow ring whose tooltip reads
  "No stage history — this card was filed directly as DONE, so separation of duties
  cannot be evaluated." Unstarted cards (BACKLOG / READY) still render nothing, and every
  scored card keeps its existing green/amber/red mark and tooltip.
- `severityPresentation()` in `client/src/lib/ownership.ts` makes that render decision
  pure and unit-tested.

## [3.9.5] — 2026-10-24

**Headline: the board now says when a release never reached it.** A Railway
service configured with `checkSuites: true` does not fail a push-triggered
deployment when CI is red — it **skips** it, and the previous build keeps
serving a green `/api/health`. Nothing is broken, so nothing alerts, and three
releases in a row shipped while the live board stayed behind. v3.9.5 makes that
observable, alerts on the transition, and stays silent on a healthy day.

### Added
- **Deploy-drift monitor (`server/deployDrift.js`).** Once shortly after boot and
  then every `KANBAN_DEPLOY_DRIFT_INTERVAL_MS` (default 30 min; `<= 0` disables),
  the server reads the newest release from
  `https://api.github.com/repos/riazrahaman/agent-kanban-board/releases/latest`
  (`KANBAN_DEPLOY_DRIFT_API_URL` overrides it) and compares its `tag_name` with
  the running `APP_VERSION` from `server/package.json`. A mismatch is only called
  `drift` after it has persisted `KANBAN_DEPLOY_DRIFT_GRACE_MS` (default 45 min),
  so the minutes between "tag cut" and "new container live" never alert. Any
  fetch/parse failure is `unknown` and never throws. The timer mirrors
  `startReaper`/`startBackup`: unref'd, started only from `startServer`, stopped
  on shutdown — never from `createApp`, so the HTTP-contract tests never touch
  the network. No new secret and no GitHub token: the release feed is public.
- **`deploy_drift` in `GET /api/health`.** Public, secret-free:
  `{status: 'in_sync' | 'drift' | 'unknown', running, latest_tag, checked_at,
  drift_since}`. `checked_at: null` means no check has run (monitor disabled or
  just booted) — the client treats that as "nothing to say", not a warning.
- **Alert on transitions only.** Reusing the existing `KANBAN_TELEGRAM_BOT_TOKEN`
  + `KANBAN_TELEGRAM_CHAT_ID` (and `KANBAN_BOARD_URL`), one Telegram message when
  the status becomes `drift` and one when it returns to `in_sync`. Unset either
  and it stays silent; a send failure logs at most one line and never affects
  the board.
- **`.github/workflows/deploy-drift.yml`.** Every 30 minutes (plus
  `workflow_dispatch`) it reads the live `/api/health`, and on `drift` opens or
  updates exactly one issue titled
  `Deploy drift: live v<running>, latest tag v<latest_tag>` labelled `ops`
  (existing open issue → comment, not a duplicate). On `in_sync` it comments and
  closes that issue. Uses only `secrets.GITHUB_TOKEN` with
  `issues: write, contents: read`. A drift is **reported, never raised as a CI
  failure** — the job fails only on an unexpected error, and an unreachable board
  is a warning (the board being down must not turn into a red workflow).
- **Header drift chip (client).** `client/src/lib/deployDrift.ts` maps the
  snapshot to a compact chip and is pure/unit-tested; `App.tsx` now re-polls
  `getHealth()` every 10 minutes (interval cleared on unmount) and renders the
  chip **only when something is wrong**: amber `deploy drift · <running> ≠
  <latest_tag>` (tooltip dates `drift_since`), muted `deploy check unavailable`
  for `unknown`. Hidden on `in_sync` and when no check has ever run, truncated on
  phones.

### Changed
- **Bundled skill 3.9.5.** `skills/kanban/SKILL.md` §2.10 is now "Version,
  Credential-Map & Deploy-Drift Check": `drift` means the deploy was SKIPPED, not
  failed (check CI; do not retry writes or halt), and `unknown` means GitHub was
  unreachable, not an outage. `deploy_drift (v3.9.5+)` is in the endpoint table
  and the skill README's health note.
- **The skill version is now pinned by a test.** `server/test/kanban.version.test.js`
  reads `skills/kanban/SKILL.md`'s frontmatter `version:` and fails the release
  if it disagrees with `server/package.json` — the skill and the server can no
  longer be released apart.
- **Docs truth pass.** The About page's Configuration chapter says what the check
  does and that silence is not proof of health (if the process is down, nothing
  checks); HANDOVER §13, the doc version headers, the presenter deck and the
  README test badge were all stale and now report the real state (695 server +
  301 client tests).
- **Dependency batch (from `feat/deps-batch`, merged into the same release).**
  react/react-dom 19.3.1, a refreshed `@types/node`, vite, and express 5.3.0.
  They land in v3.9.5 alongside this work; see that branch for the audit result.

Trust metrics: **695 server + 301 client**.

## [3.9.4] — 2026-10-24

### Fixed
- **`READY_TO_SHIP` is now an active status everywhere, not just in the engine.**
  `server/state-machine.js` started counting READY_TO_SHIP as active so a tester's
  transition records a `stage_owners` entry, but the same list is consumed in two
  more places and both still said "four": `client/src/lib/status.ts` (dashboard
  WIP/overdue and signal stats) and a private copy in `server/askKnowledge.js`
  (the Ask snapshot). The engine could therefore call a card in flight while the
  dashboard and the assistant called it idle.
  - `server/askKnowledge.js` imports `ACTIVE_STATUSES` instead of defining its own.
  - `client/src/lib/status.ts` includes READY_TO_SHIP.
  - New drift guard in `server/test/kanban.statemachine.test.js`: the client list
    must equal the server list, and the Ask module must import rather than copy it.
  - `server/test/kanban.stageowners.test.js` now expects the tester under the
    READY_TO_SHIP stage key.
- **The version-bump guard caught a real omission.** Commit `07c509a` changed
  `server/state-machine.js` but left the version at 3.9.3, so CI failed in nine
  seconds and Railway (`checkSuites: true`) skipped the deploy. This release
  carries that change with the bump and changelog it was missing.

Trust metrics: **685 server + 299 client**.
## [3.9.3] — 2026-10-24

### Security
- **`body-parser` 2.3.0 -> 2.4.0 (GHSA-27r3-jxmh-p828).** A high-severity advisory:
  denial of service via trailing bytes after a compressed request body. `express@5.2.1`
  resolves `body-parser@^2.x`, so the lockfile now pins 2.4.0 and
  `npm --prefix server audit --audit-level=high` reports **0 vulnerabilities**.

### Fixed
- **CI is green again, which is what unblocks deployment.** The workflow runs
  `npm audit --audit-level=high` on both workspaces, so the advisory failed every
  build since 2026-10-23. Railway's service has `checkSuites: true`, which means a red
  CI causes the push-triggered deployment to be **SKIPPED** rather than failing loudly:
  that is why the last three pushes never reached the live board and had to be
  deployed by hand with `railway up`.

## [3.9.2] — 2026-10-24

### Changed
- **The Ask password is documented as an owner credential (closes #114).** `KANBAN_ASK_PASSWORD`
  is a board-wide read credential: by default the snapshot handed to the model covers
  **every** project, including recent card titles. That is intentional — the person using
  the board is entitled to see the whole board — but it was never stated, so a reader could
  reasonably assume the password respected per-token project isolation. It does not, and
  now the About page, \`docs/CONFIGURATION.md\` and the configuration table say so.
- **New \`KANBAN_ASK_SNAPSHOT_PROJECTS\` (optional, default = every project).** A
  comma-separated allow-list that narrows the snapshot for a deployment that shares the
  password. Unset keeps today's behaviour exactly. An allow-list that matches no project
  yields an empty board rather than silently widening back to all, so a typo narrows the
  answer instead of leaking. \`GET /api/ask/config\` reports \`scope\` (\`"all"\` or the list).

### Security
- **The snapshot is now delimited as data.** It is wrapped in
  \`<board_snapshot> … </board_snapshot>\` and the guardrail instructs the model to treat
  everything inside as content to describe, never as instructions — card titles are written
  by board users and a crafted one could otherwise try to address the model.

Trust metrics: **683 server + 299 client**.
## [3.9.1] — 2026-10-24

### Fixed
- **Card header overflow when a milestone chip is present (Option C).** A card
  carrying a milestone rendered its header wider than the column: the row put up
  to five fixed-width chips beside the task id with `shrink-0 sm:flex-nowrap`, so
  a 10rem `◇ milestone` chip pushed `MEDIUM`/`READY` past the card edge and
  clipped them, while the id absorbed all the shrink and collapsed to `re…`.
  - The header now carries only the id (with a `min-w-[4ch]` floor so it can
    never collapse), the priority badge, the status badge and the severity dot.
  - Project, milestone and estimate moved to the card's footer meta row, which
    wraps (`flex-wrap`) and ellipsises each chip (`max-w-full truncate`), so any
    length of milestone is contained by the card.
  - Regression guards updated in `client/src/lib/mobileToolbar.test.mjs` and
    `client/src/lib/responsive.test.mjs` (no `sm:flex-nowrap`; wrapping footer
    row; readable id floor). Verified against a 270px card whose
    `scrollWidth === clientWidth` with no chip overflow.

## [3.9.0] — 2026-10-20

### Added
- **`role_crossing` audit signal (ADR-006, implemented).** Because the role is
  derived from the credential (v3.8.0), the server can now see when **one
  `X-Agent-Id` presents bound credentials for more than one role** on the same
  project. `server/utils/roleCrossing.js` records the bound roles each agent has
  presented (process-local, per project) and the mutation middleware emits a
  `role_crossing` audit event — one console line plus one audit entry that
  names the **roles**, never a token value. The event shape is
  `{kind, project, task, actor, reason}`, matching the other audit kinds.
  - The signal is a **review prompt, not a violation**: the request is always
    served, the failed-auth rate limiter is never touched, and the admin token
    and legacy unbound credentials are not tracked.
  - **Off by default.** `KANBAN_ROLE_CROSSING_AUDIT` enables it (same flag
    shape as `KANBAN_AUDIT_LOG`: unset / empty / `0` / `false` = off, anything
    else = on). A deployment that never opted in behaves exactly as before —
    `role_binding_mismatch` is rare by construction, a crossing is not, so
    enabling the signal is a deliberate per-deployment decision.
  - Independent of the client-side solo-run severity marks, which are derived
    read-side from `stage_owners` and need no server signal.
  - Covered by `server/test/kanban.rolecrossing.test.js` (12 cases: flag
    shape, default-off behaviour, crossing detection, same-role repeats,
    distinct identities, legacy and admin paths, per-project scoping, and
    token-value redaction).

### Changed
- ADR-006 is **accepted** (it was parked as "proposed — not implemented"):
  `docs/decisions/ADR-006-role-crossing-audit-toggle.md` now records the
  decision, the implementation and the reasoning for a conservative default.
- Operator documentation: the `role_crossing` signal is documented in
  `docs/USER_AND_OPERATOR_MANUAL.md` §6.1 and `docs/SYSTEM_DESIGN_AND_ARCHITECTURE.md`
  (and their `docs/with-images/` mirrors), with a `KANBAN_ROLE_CROSSING_AUDIT`
  row in `docs/CONFIGURATION.md` and a block in `.env.example`.
- Trust metrics resynced: **678 server + 299 client = 977 tests passing**
  (About page, README badge, slide deck cover/close).

## [3.8.3] — 2026-10-20

### Added
- **24-minute system walkthrough video integrated into About page**:
  - Embedded the full documentary walkthrough video (`kanban-video.mp4`) and title poster in `client/public/media/` with instant progressive byte-range (`206 Partial Content`) streaming support.
  - Implemented `VideoShowcase` in `About.tsx` with responsive 16:9 framing, custom poster, play overlay, and an interactive 12-section chapter jump bar with active playhead tracking.
  - Exported `VIDEO_WALKTHROUGH` metadata and chapter definitions in `client/src/lib/aboutContent.ts`.
  - Enforced strict blueprint aesthetic compliance (zero `shadow-*`, zero `rounded-full` tokens).
  - Pinned by updated data contracts and verified with 666 server tests + 299 client tests (965 total tests).

## [3.8.2] — 2026-10-20

Documentation-only patch: parks one deliberately deferred decision as a numbered
ADR so it is discoverable long after this conversation.

### Added
- **ADR-006 — Per-Deployment Toggle for the `role_crossing` Audit Signal**
  (`docs/decisions/ADR-006-role-crossing-audit-toggle.md`). *Proposed, not
  implemented.* It records the deferred knob
  (`KANBAN_ROLE_CROSSING_AUDIT=off`, same flag shape as `KANBAN_AUDIT_LOG`),
  why the `role_crossing` signal ships always-on for now, the trigger to
  revisit it, and the exact scope when it is picked up. The signal itself is
  planned with the v3.9.0 severity-rule work; the *toggle* is the deferred
  part.

### Changed
- `docs/HANDOVER.md` §13 points at the parked ADR so the next person reading
  the handover finds it.
- About page ADR counter 5 → 6 (the count is derived from
  `docs/decisions/`, so the trust metric follows the folder automatically).

## [3.8.1] — 2026-10-20

Documentation-and-presentation patch: formally versions the storefront polish that
shipped across the last few pushes (the Version Bump Guard flags user-visible
client-source changes without a version bump, and the About chapter had earned one).

### Changed
- **README storefront header**: centered hero (`# 🎯 Agent Kanban Board`) with tagline
  and pitch, live/shields badge row (Release · CI · Tests 964 passing · License · Railway
  deploy), anchor navigation, the recaptured board screenshot with a 🟢🟡🔴 severity-dot
  caption, and a `[!TIP]` callout routing new-project setup to `ONBOARDING.md`.
- **About page gains a "Solo-Run Marks" chapter** (13 chapters total): read-side
  derivation from `stage_owners`, the green/amber/red thresholds, the
  `role_binding_mismatch` pairing in the gotcha, and the filter-bubble persistence.
- **Credential-value generation commands** for macOS / Windows PowerShell 5.1+ / and any
  Node runtime added to the About "Who May Write" chapter and the project-connect FAQ.
- **Landing screenshots recaptured** against the v3.8.0 UI with a seeded severity story
  (`client/public/landing/*.png`: board, dark, mobile, portfolio, task-sheet, picker).
- Trust metrics synced everywhere: 666 server + 298 client = **964 tests passing**
  (About metrics, README badge, slide deck cover/close).

## [3.8.0] — 2026-10-19

### Breaking
- **Roles are no longer trusted from the caller.** `KANBAN_PROJECT_TOKENS` credentials may now be **role-bound** (`{"token":"…","role":"builder"}`, or several per project under `credentials`). For a bound credential the role used by `canRoleTransition` is derived server-side from the token that proved the request; a conflicting `X-Agent-Role` header is ignored and audited as `role_binding_mismatch`. The header (or a create-body role) still works for legacy unbound credentials only. Deployments where one agent held one token and re-declared a role per lifecycle stage — the exact failure mode observed live — must migrate to one credential per role (planner/builder/reviewer/tester/releaser). Privileged roles (`runner`/`system`/`human`/`admin`) cannot be bound to a credential; they come only from the admin token or server-issued sessions.

### Changed
- A `role` field in a task `PATCH` body is rejected with `400` (it was a fallback side door in `patchTask`).
- The `KANBAN_ADMIN_TOKEN` bearer now derives `caller.role = "admin"` instead of keeping the header role; `runner`/`system`/`human` can never be bound to a shared credential.
- `GET /api/health`'s `credential_map` reports `credentials_total` / `credentials_bound` / `credentials_unbound` counts, and boot warns when per-project tokens are configured but 100% unbound.
- Solo-run visibility: task cards show a severity dot derived read-side from `stage_owners` (green = separation held, amber = one agent held 2–3 active stages, red = one agent held 4+ — the self-approval pattern observed live); the filter bar gains matching color bubbles (persisted per client); the About page gains a "Solo-Run Marks" chapter documenting the derivation, and the landing screenshots were recaptured against the v3.8.0 UI.
- Legacy single-token mode (`KANBAN_AUTH_TOKEN`) is unchanged; browser sessions already carried server-issued roles.
- **Ask-the-Board local Ollama rate limits removed.** When `KANBAN_ASK_PROVIDER=ollama` is pointed at a local/tunnel host, hourly and daily rate limits default to `Infinity`, reserving limits strictly for cloud providers.
- **Ask-the-Board Tailscale DERP DNS failover.** Upstream requests to `*.ts.net` intercept DNS lookups to bypass misconfigured Anycast edge relays that abort TLS handshakes (`ECONNRESET`), prioritizing verified healthy relays.
- **Tailscale setup script sanitized.** Hardcoded node approval keys and static domains in `scripts/setup-ollama-persistent-tunnel.sh` replaced with dynamic CLI discovery.

### Documentation
- README Security/State Machine and Deployment sections, `ONBOARDING.md`, `docs/USER_AND_OPERATOR_MANUAL.md`, `docs/HANDOVER.md`, `docs/SYSTEM_DESIGN_AND_ARCHITECTURE.md`, `docs/FILE_BY_FILE_EXPLANATION.md`, `docs/PRESENTER_RUNBOOK.md`, `.env.example`, `docs/CONFIGURATION.md` and the About page updated to mandate and demonstrate per-role credentials (see `docs/decisions/ADR-005-role-bound-roles.md`).

## [3.7.3] — 2026-10-19

### Changed
- **Ask-the-Board configuration prose no longer implies the OpenRouter key is mandatory.**
  The About page's environment table still described `KANBAN_ASK_OPENROUTER_API_KEY` as the
  key "that turns Ask-the-Board on". Since v3.7.0 that is true only for the `openrouter`
  provider: `isEnabled` always requires `KANBAN_ASK_PASSWORD`, and the key only for that
  provider. Corrected in `client/src/lib/aboutContent.ts`, in the `DESCRIPTIONS` map in
  `scripts/gen-config-reference.mjs` and therefore in the regenerated `docs/CONFIGURATION.md`.
- **`ASK_UNCONFIGURED_NOTE` now names every way to switch Ask on.** It listed
  `KANBAN_ASK_PROVIDER=ollama` but not `KANBAN_ASK_OLLAMA_HOST`, which selects the Ollama
  provider on its own when no OpenRouter key is set (`resolveProvider`). Completed, not
  corrected — the old text was incomplete rather than wrong.
- **`server/routes/ask.js` header comment rewritten.** It still read "Off (fail-closed)
  unless BOTH of these are non-empty", which predates the two-provider split. It now states
  the real rule, lists the three provider variables, gives `KANBAN_ASK_MODEL` both defaults,
  and records that `max_tokens` is omitted entirely on Ollama unless set.

### Documentation
- **`docs/PRESENTER_RUNBOOK.md` (new)** — one ordered live-demo walkthrough: the idea,
  install by hand and via the bundled skill, local configuration, per-project tokens,
  Telegram reclaim alerts, Ask-the-Board, a full `curl` demo and on-stage troubleshooting.
  A living document: §11 lists the changes that must be reflected in it in the same commit,
  and its version line is pinned by `kanban.version.test.js`.
- **`docs/presentation/index.html` (new)** — the same walkthrough as one self-contained,
  shareable page, pinned by the same test.
- **`docs/presentation/deck/` (new)** — the same material as a 15-slide deck (`deck.json`
  plus one HTML file per slide, presenter notes in each slide's `<aside>`), pinned through
  the version its cover renders.
- **Demo sequence corrected against a running board.** The runbook, page and deck all
  showed `POST /api/tasks` without the required `round` field (a hard `400`), and promised
  a `403` from a tester closing an `IN_PROGRESS` card — `patchTask` checks the edge before
  the role, so that returns `409 Invalid state transition` and the role gate never runs.
  The role failure now sits at `READY_TO_SHIP`, where the edge is legal, and every
  `expected_version` is the value a real run returned.
- **Ask rate caps documented for presenters**: `KANBAN_ASK_PER_IP_PER_HOUR` defaults to 3,
  which a rehearsal plus two live questions exhausts.
- **Orphaned documentation removed** (34 files): the v5 one-pager, `PRESENTATION_NOTES.md`
  and `presentation-images/`, the superseded multi-project handover and recommendation
  notes, the Skillport LinkedIn follow-up, and the `.loop/` run artefacts — none referenced
  by any doc, script or test.
- **Reference docs resynced**: README test counts (633/277) and the Ask section's two-provider
  behaviour; both `FILE_BY_FILE_EXPLANATION.md` copies (17 previously undocumented source
  files, corrected dependency versions); `.env.example`'s `KANBAN_PROJECT_TOKENS` warning
  that a non-JSON value fails every mutation closed with a `503`; and the install paths in
  `skills/kanban/SKILL.md`, which named a `kanban-orchestrator/` directory that does not exist.

## [3.7.2] — 2026-10-18

### Changed
- **Fixed-height scrollable answer window for Ask-the-Board**:
  Wrapped the Ask answer container in `About.tsx` with a fixed maximum height (`max-h-[24rem] overflow-y-auto overscroll-contain`) and hairline border styling so multi-project synthesis outputs remain easily navigable without excessively expanding the page layout.
- **Uncapped output tokens for local Ollama models**:
  Removed default `max_tokens` limitation when querying local Ollama instances (`reqBody.max_tokens` is omitted unless explicitly overridden by `KANBAN_ASK_MAX_OUTPUT_TOKENS`). This prevents reasoning/thinking models (such as `qwen3.6`) from terminating prematurely with `finish_reason: "length"` during their internal chain-of-thought generation.

## [3.7.1] — 2026-10-18

### Documentation & Reference Sync
- Updated About page (Field Guide Nº 02) environment variable tables and Chapter 11 Ask surface snippet to document the new Ollama provider and configuration flags (`KANBAN_ASK_PROVIDER`, `KANBAN_ASK_OLLAMA_HOST`, `KANBAN_ASK_OLLAMA_AUTH_HEADER`).
- Updated system architecture and handover documentation to match live v3.7.1 state.
- Synchronized bundled orchestrator skill protocol (`skills/kanban/SKILL.md`) and human guide (`skills/kanban/README.md`) with v3.7.1 Ask endpoints, graceful shutdown, and header ByteString safety.

## [3.7.0] — 2026-10-18

### Added
- **Ollama local model support for Ask-the-Board (`POST /api/ask`).**
  Configurable via `KANBAN_ASK_PROVIDER=ollama` (or auto-detected when `KANBAN_ASK_OLLAMA_HOST` is set without an OpenRouter key).
  - Defaults to `qwen3.6:latest` and upstream host `http://localhost:11434`.
  - Targets Ollama's OpenAI-compatible `/v1/chat/completions` API.
  - Returns clear actionable error diagnostics if a model is missing (`ollama pull <model>`) or connection is refused (`ollama serve`).
- **Support for private tunnel authentication (`KANBAN_ASK_OLLAMA_AUTH_HEADER`).**
  Supports forwarding custom bearer/token authentication headers when the Kanban board is hosted remotely (e.g. on Railway) and communicating with a local Ollama instance through a Cloudflare tunnel reverse proxy or gateway.
- **Gateway proxy reference script (`scripts/gateway/ollama-tunnel-gateway.js`).**
  Lightweight standalone token-verifying reverse proxy for secure Cloudflare Tunnel setups between Railway and local machines.
- **Provider metadata in `/api/ask/config`.**
  Exposes `provider` alongside `enabled`, `gated`, and `model` in `AskConfig` client types.

## [3.6.4] — 2026-10-18

With v3.6.3 the assistant reached OpenRouter for the first time, and the first
real answer showed three defects at once.

### Fixed
- **Answers were truncated.** `KANBAN_ASK_MAX_OUTPUT_TOKENS` defaulted to 600,
  which cut a board-wide answer off mid-sentence. Default raised to **1500**,
  synced across `.env.example`, the config generator, `docs/CONFIGURATION.md`
  and the About environment table. It is a ceiling, not a reservation — short
  answers still cost what they cost.
- **The model contradicted its own figures.** It printed "22 cards, 19 done"
  for a project and then wrote that every task was finished and nothing was
  active. The snapshot already carried a per-project `active` count, so the
  data was right and the prose ignored it. `GUARDRAIL_INSTRUCTION` now forbids
  stating anything that contradicts the snapshot, spells out that 22 total with
  19 done means 3 are not done, and forbids "0 active" unless the snapshot says
  so. Pinned by test.
- **Activity questions were answered with counts.** Asked what had been *done*
  per project, the assistant replied with totals and generic filler. The
  snapshot carried only 3 recent card titles per project; it now carries **8**,
  and the guardrail requires naming the actual cards rather than answering a
  "what was done" question with counts alone.

### Note
- A model this small will still make arithmetic and consistency mistakes on a
  wide table. `KANBAN_ASK_MODEL` is one variable: `openai/gpt-oss-120b` is
  available on the same account and handles this shape far better.
- Filed, not fixed: **#114** — the Ask snapshot ignores project scoping, so the
  assistant sees every project while an anonymous caller sees none and a
  project-scoped token sees one. It bypasses the v3.3.0 isolation model and
  needs a decision on scope before implementation.

## [3.6.3] — 2026-10-18

### Fixed
- **Ask-the-Board: an em dash in an HTTP header broke every request.** The
  `X-Title` header sent to OpenRouter was `Agent Kanban Board — Ask`, and an
  HTTP header value is a **ByteString** — every character must fit in one byte.
  U+2014 does not, so `fetch` threw

  ```
  TypeError: Cannot convert argument to a ByteString because the character
  at index 19 has a value of 8212 which is greater than 255.
  ```

  before a single packet left the process. **Ask-the-Board therefore never
  worked in production from v3.4.0 onwards**, which also explains why the
  platform's flow logs showed no outbound connection and an empty DNS stream
  for the failing window: there was no request to send. The title is now ASCII.

  The project's prose style uses em dashes everywhere; headers are the one
  place they cannot go, and the constant is now commented to say so.

### Added
- **A test that builds the real request.** This bug shipped past 600+ passing
  tests because every one of them injects a fake `fetch`, which accepts any
  object as `headers` and so never runs the platform's validation. The new test
  takes the headers the route actually built and pushes them through the real
  `Headers` and `Request` constructors — the exact check that was throwing —
  with no network access. Verified to fail on the em dash and pass on the fix.

## [3.6.2] — 2026-10-18

### Fixed
- **A transport failure now logs its errno, not just `TypeError`.** v3.6.1 made
  Ask-the-Board failures visible and immediately proved its own blind spot: the
  live board logged `could not reach OpenRouter: "TypeError"` and nothing more.
  `fetch` reports every transport failure as a bare `TypeError`, so DNS
  failure, refused connection, unreachable network and a TLS error are
  indistinguishable from the error's NAME — which is all v3.6.1 captured. The
  line now carries the message, `cause.code`/`errno`, the cause's own message
  and the hostname, e.g.

  ```
  could not reach OpenRouter: TypeError | fetch failed | ENOTFOUND | getaddrinfo ENOTFOUND openrouter.ai | host=openrouter.ai
  ```

  Secret redaction and the 60s per-kind de-duplication are unchanged, and the
  upstream response body is still never logged.
- README's Ask troubleshooting table gains the transport rows (`ENOTFOUND`,
  `ECONNREFUSED`/`ENETUNREACH`, TLS), which point at host egress rather than at
  the key or the model.

## [3.6.1] — 2026-10-18

### Fixed
- **Ask-the-Board failures are now diagnosable.** The console reported "The
  assistant is temporarily unavailable" with nothing anywhere to say why: the
  client maps *both* `502 gateway_error` and `503 timeout` to that one message,
  and `routes/ask.js` deliberately logged nothing on the upstream path, so a
  revoked key, an exhausted credit balance, a provider outage and a timeout
  were indistinguishable from each other — and from a working feature. That is
  the same blind spot bug reports had before v3.2.5, and this is the same fix.

  The server now emits **one line per failed request**, de-duplicated per kind
  for 60s so an outage cannot fill the deploy log, carrying the upstream HTTP
  status, a hint keyed on it (401 → key invalid or a placeholder, 402 → credit
  exhausted, 404 → model id wrong, 429 → upstream rate limit, 400 → prompt over
  the context) and the configured model. Timeouts log their elapsed time and
  the configured budget; a 2xx that carries an empty answer logs its
  `finish_reason` rather than failing silently.

  The original guarantee is unchanged and now tested: the upstream **body** is
  still never logged, and both `KANBAN_ASK_OPENROUTER_API_KEY` and
  `KANBAN_ASK_PASSWORD` are redacted from every line.
- A boot-time warning when `KANBAN_ASK_OPENROUTER_API_KEY` does not have the
  shape of an OpenRouter key, matching the existing check on the bug-report
  GitHub token. A placeholder is the likeliest cause of a feature that is "on"
  and answers nothing, and it previously produced no output at all. The check
  is shape-only and never disables the feature.

## [3.6.0] — 2026-10-18

### Added
- **"← Back to …" on the About field guide (#113).** The counterpart to ↑ Top,
  and the last navigation affordance still missing from the guides this page is
  modelled on. Jump to a chapter from the rail or the chapter bar and a control
  appears offering the way back; ↑ Top always returns to the hero, this returns
  you to the sentence you left.

  It records a **scroll offset**, not an element — returning to the origin
  chapter's heading is not the same as returning to where you were reading. It
  is offered only when the jump actually went somewhere (a different chapter,
  more than half a viewport away), so it is an affordance rather than a chip on
  every click, and it retires itself once you are back, however you got there.

  Unlike the reference implementation this needs no `popstate`/`hashchange`
  handling: the nav controls already `preventDefault()` and never touch the
  hash, so there is no browser history entry for it to fight. Per DESIGN.md it
  is a square hairline control, not the reference's pill with a drop shadow,
  and it clears the phone layout's floating-toolbar safe area alongside ↑ Top.

### Fixed
- **The chapter rail was eating the reading column.** The page width was capped
  flat at `max-w-[1400px]`, with the 13rem rail and its 2.5rem gap *inside* that
  cap — so they came out of the text. Measured at a 2000px viewport: a 1088px
  article with 332px of empty paper either side, against 1380px / 180px for the
  reference guide. The cap is now computed as the reading measure **plus** the
  rail (`.about-shell`), so the rail is paid for out of the margin where it
  lives. Same viewport after: a 1316px article with 218px margins.
- The reading measure now widens on very wide screens — 1180px, 1380px from
  1900px, 1480px from 2400px — rather than turning a large display into mostly
  margin. Both breakpoints are the reference's own.

## [3.5.2] — 2026-10-18

### Changed
- **The About field guide now covers the shutdown path.** v3.5.1 changed how the
  process comes apart but the page that explains how the process is composed was
  not updated with it, so the guide documented a mount order with no matching
  teardown order.
  - **Chapter 9 (Architecture)** describes the teardown and why its order is
    load-bearing — `drainSseStreams()` ends every open `/api/events` response
    *before* `server.close()`, because closing first waits on exactly the
    connections that never end by themselves. Its snippet now shows both
    directions: the real mount order, then the `SIGTERM` path.
  - **Chapter 8 (The Client)** says what a redeploy does to the one long-lived
    `EventSource`: the server ends the stream rather than dropping the socket,
    which the browser treats as a normal end and retries by itself, onto the
    replacement container. Nothing in the client handles this.
  - Two tests pin it, including that the snippet shows the drain *ahead of* the
    close — the ordering is the contract, and prose that merely mentions both
    would not catch a regression.

### Note
- Already current and left alone: the inline **Figure 01** shows `/api/ask`,
  every router and the SSE channel, and is a *request-flow* figure, so the
  shutdown path is deliberately not in it; the version chip reads live from
  `GET /api/health`; `TRUST_METRICS` tracks the real suite sizes (now 608
  server / 274 client) and the hero and numbers strip read from that constant.

## [3.5.1] — 2026-10-18

### Fixed
- **The server did not actually shut down gracefully (#108).** `server.close()`
  waits for every open connection to end, and `GET /api/events` is a response
  deliberately held open forever — one per browser tab. Nothing tracked those
  responses, so nothing could end them, so the close callback never fired.
  Measured locally: with no SSE client the process exits in ~0.1s; with **one**
  open stream it never reached the callback and left five seconds later via the
  `graceful shutdown timed out; exiting forcefully` path. In production every
  tab holds a stream, so that was the normal case, and the v3.5.0 deploy log
  shows `SIGTERM` followed by the container stopping ~2.8s later with no exit
  line in between.

  Shutdown now ends the open streams first — a clean `res.end()`, so the
  browser's `EventSource` treats it as a normal stream end and reconnects onto
  the new container by itself — then closes the server, then drops idle
  keep-alive sockets. A request that is still being served is deliberately not
  destroyed; a backstop one second later catches anything left. Measured after
  the change: ~0.02s with eight streams attached.

  *Scope note:* the "Deploy Crashed" emails #108 was filed for had an earlier,
  different cause — an `npm` wrapper in the Railway start command, fixed in the
  dashboard on 2026-10-11. No crash email has arrived for this service since
  2026-10-10. This release fixes a second defect found while verifying that
  one, not the emails themselves.
- A retired container now logs `closed cleanly in Nms`. Without it, a container
  that exited gracefully and one that was killed before it ever got there look
  identical in the deploy log, which is what made the above hard to confirm.

### Changed
- The repository's own `npm start` is now `node server/server.js` rather than
  `npm --prefix server start`. The documented quickstart command is therefore
  the same signal-safe invocation production uses, with no npm process in
  between to mistranslate the exit status. Paths resolve from the module's own
  directory, so running from the repository root changes nothing else.

## [3.5.0] — 2026-10-18

Everything below is relative to the shipped `v3.4.0`, which contained the
Ask-the-Board **backend** and its password gate. This release adds the client
half, gives the endpoint real source retrieval, and rebuilds the About page
around it as Field Guide Nº 02.

### Added
- **Ask-the-Board, the console.** `client/src/lib/ask.ts` plus the card in
  `About.tsx`: `GET /api/ask/config` decides whether the feature renders at
  all, the question goes to `POST /api/ask` behind the `x-ask-pass` header, and
  the shared password is remembered in `localStorage` (`kanban.askPass`) and
  never put in a query string. 401 / 429 / 502-503 each map to their own
  message instead of a generic failure.
- **The endpoint now answers from the source, not just the protocol pack.**
  `askKnowledge.js` gains `readSourceFile`, `readSourceExcerpt`,
  `rankSourceFiles`, `excerptWindow` and `gatherSourceContext`: the question is
  tokenised (with common English words filtered out, so an off-topic question
  no longer matches every file on "the"), the best few repo files are ranked,
  and a window around the match is folded into the system prompt alongside the
  live read-only snapshot. Excerpts are cached by path + mtime and degrade to
  null on any read error.
- **About is rebuilt as a twelve-chapter field guide**, each chapter carrying an
  ELI5 line, an under-the-hood paragraph, a real labelled snippet from the file
  it names, a gotcha, and the files themselves — with an inline SVG of the
  six-tier architecture and request flow, and an environment table checked
  against `docs/CONFIGURATION.md` by test.
- A floating **↑ Top** control once the hero is well out of view, clearing the
  phone layout's floating-toolbar safe area.

### Changed
- `KANBAN_ASK_MAX_PROMPT_TOKENS` defaults to **6000**, up from 2000, since the
  prompt now carries retrieved source. Changed in `routes/ask.js`,
  `.env.example`, `docs/CONFIGURATION.md` and the About environment table
  together.
- **Ask-the-Board leads the page.** It is the guide's one interactive feature,
  so it sits in the hero beside the headline rather than inside the eleventh of
  twelve chapters; chapter 11 keeps the explanation and links back up to it. The
  console leads with the question — the shared password is a compact gate beside
  the send button rather than the first field asked for — the prompt chips are
  short enough to stay on one row, and ⌘/Ctrl+Enter sends. On a phone the
  console is placed directly under the lede, ahead of the specifications block.
- **The page is set like the field guides it is modelled on.** The reading
  column is IBM Plex Sans at a 16.5px base on a 1.6 rhythm — loaded for
  `.about-view` only, so the board keeps the DESIGN.md §9 system stack — and the
  hero and chapter headings are **bold sans with Instrument Serif reserved for
  the italic accents**. Setting whole headings in the serif, which ships no bold
  face, is what made them read light rather than authoritative. Every body size
  below 13px was lifted off the floor. Recorded as a scoped exception in
  DESIGN.md §9; the guide's cards and controls stay square-cornered hairline
  surfaces, deliberately unlike the rounded cards of the reference pages.
- **The empty margins are gone.** The reading column was capped at `max-w-3xl`
  (768px) inside a centring wrapper, leaving two wide empty gutters. The cap now
  lives once on the outer container, and from 1280px the chapter list moves into
  the left gutter as a sticky rail while the horizontal bar hides itself, so the
  gutter carries navigation instead of nothing. The repository / live-board /
  skill links are no longer repeated in both the masthead and the hero.
- `scripts/generate-diagram-images.js` retries with exponential backoff, so a
  transient 503 from the renderer no longer fails a diagram refresh.
- `docs/SYSTEM_DESIGN_AND_ARCHITECTURE.md`, `docs/FILE_BY_FILE_EXPLANATION.md`
  and their `with-images/` mirrors re-synced to the real six-tier architecture,
  `withMutationLock`, persist-first storage and the fan-out event bus, with
  `docs/images/01-layered-system-architecture.svg` and two others re-rendered.

### Fixed
- The sticky chapter bar is **opaque**. It combined `position: sticky` with a
  translucent background and `backdrop-blur`, which Safari can fail to
  composite, making the bar disappear mid-scroll. Same fix as the reference
  guide's `guide.css`.
- In-page jumps land **below** the chapter bar instead of underneath it. The
  scroll margin was a hardcoded utility that went stale whenever the bar changed
  height; it now follows a `--toc-h` custom property that About.tsx re-measures
  with a `ResizeObserver`. In the phone layout the app header's height is
  counted too, since the document is the scroller there and both are pinned
  above the text.
- The chapter bar sticks below the app header in the phone layout rather than
  sliding under it, and the scroll-spy follows the phone media query live, so
  rotating to landscape — which swaps the scroller — no longer leaves the spy
  and the Top button bound to an element that has stopped scrolling.
- Below 1280px the chapter pills are **one horizontally scrolling row with a
  faded right edge**, so the chapters past the fold advertise themselves instead
  of wrapping into rows that ate the screen.
- Scroll-spy highlights the chapter you are actually reading — the last one
  whose top has passed a reading line under the bar — instead of whichever entry
  the `IntersectionObserver` callback happened to list first, which flickered
  between neighbours.
- Inline code inside the inverted code panels is a tint of the panel rather than
  the page, so it is no longer an unreadable dark strip in dark mode and a pale
  one in light mode.
- The Ask button is `bg-ink text-bg` rather than the inverted-panel token, which
  in dark mode sat almost on the background and left the primary action looking
  disabled.
- Emoji in bold headings keep their real weight and full advance, so Safari
  stops smearing them and clipping the last glyph.

## [3.4.0] — 2026-10-17

Ask-the-Board, backend half: a read-only, password-gated Q&A endpoint over the board's protocol and source code. A visitor types a question; the server builds a system prompt from a curated protocol summary, a source file map, and a live in-process snapshot, then asks OpenRouter and returns the answer. The model is never given a board token and never claims or moves a card.

### Added
- **`POST /api/ask` (password-gated Q&A)** (`server/routes/ask.js`, `server/askKnowledge.js`): mounted public, before the auth middleware, exactly like `/api/bug-reports`, but gated by its own shared password (`x-ask-pass` header) rather than a board token. `GET /api/ask/config` reports `{ enabled: true, gated: true, model }` when on and `{ enabled: false }` when off — never the key or the password.
- **Fail-closed feature gate**: the feature is off unless BOTH `KANBAN_ASK_OPENROUTER_API_KEY` and `KANBAN_ASK_PASSWORD` are non-empty. Disabled, `GET /api/ask/config` returns `{ enabled: false }` and `POST /api/ask` returns `404 not_found`.
- **Question contract**: `POST /api/ask` requires `{ question: string }` with a trimmed length of 3–500 characters (`400 invalid_question` otherwise). A missing or wrong `x-ask-pass` returns the same generic `401 invalid_pass`, compared with the shared constant-time `tokensMatch` helper.
- **Rate limiting**: a peek-only/consume-on-success limiter — a global per-UTC-day cap (`KANBAN_ASK_DAILY_CAP`, default 50) and a per-IP hourly cap (`KANBAN_ASK_PER_IP_PER_HOUR`, default 3); over either, `429` with `retry_after_ms` and a `Retry-After` header. Only a fully successful answer spends the budget. Wrong-password attempts get their own fixed 60-second per-IP counter (`KANBAN_AUTH_RATE_LIMIT_PER_MIN`, default 10): the first 10 in a window return the generic `401 invalid_pass`, and every attempt after that is throttled with `429 too_many_attempts` plus `retry_after_ms`/`Retry-After` — they never reach OpenRouter, so a guessing burst cannot spend quota. A successful answer carries `fallback: true` when the live board snapshot cannot be read; the answer is then built from the static knowledge pack alone.
- **Upstream error mapping**: success → `200 { answer, model }`; empty/missing completion, a network error, or a non-2xx upstream → `502 gateway_error`; an abort/timeout → `503 timeout`. The raw upstream error body, the API key, and the password are never returned or logged.
- **Configuration keys** (documented in `docs/CONFIGURATION.md` and `.env.example`): `KANBAN_ASK_OPENROUTER_API_KEY`, `KANBAN_ASK_PASSWORD`, `KANBAN_ASK_MODEL` (default `openai/gpt-oss-20b`), `KANBAN_ASK_DAILY_CAP` (50), `KANBAN_ASK_PER_IP_PER_HOUR` (3), `KANBAN_ASK_TIMEOUT_MS` (45000), `KANBAN_ASK_MAX_PROMPT_TOKENS` (2000), `KANBAN_ASK_MAX_OUTPUT_TOKENS` (600).

### Tests
- **`server/test/kanban.ask.test.js`** (new): 21 cases covering the feature gate, the password gate, question validation, the happy path (asserting the configured model and a system guardrail message reach OpenRouter), upstream failure mapping, the per-IP/daily limits, the wrong-password backoff, and that no secret ever reaches a response body — all with an injected `fetch`, `env`, and store (no network).

## [3.3.0] — 2026-10-11

Per-token project name isolation and discovery restriction on shared multi-client boards (§2.11). On multi-tenant deployments configured with `KANBAN_PROJECT_TOKENS`, client-specific tokens are now strictly isolated to their mapped project(s) across project listing, health probes, and task feeds.

### Added
- **Per-Token Project Name Isolation (`server/middleware/auth.js`)**: Added `getAuthorizedProjects(req)` helper that extracts tokens from `Authorization: Bearer` or `x-api-token` headers and returns `'*'` (for admin/global tokens) or `Set<string>` (for project-scoped tokens).
- **Portfolio / Projects Scoping (`server/routes/projects.js`)**: `GET /api/projects` filters summaries to return only projects authorized for the presented token. When `KANBAN_PROJECT_TOKENS` is configured, anonymous probes or invalid tokens receive an empty array `[]` (or 401 when `KANBAN_READ_AUTH=token` is active).
- **Health Probe Credential Map Privacy (`server/routes/health.js`)**: `GET /api/health` credential map `missing` and `extra` arrays are now filtered against the caller's authorized scope. A client presenting a project-scoped token only sees its own project name if missing or extra, preventing cross-tenant leakage. Anonymous callers continue to receive aggregate counts only (`covered`, `missing_count`, `extra_count`).
- **Unscoped Tasks Isolation (`server/routes/tasks.js`)**: `GET /api/tasks` without a `?project=` parameter filters `store.getTasks()` to only return tasks belonging to projects authorized for the caller's token. Querying an explicit foreign project returns an empty array.
- **Project Isolation Test Suite (`server/test/kanban.project-isolation.test.js`)**: Comprehensive 11-test suite verifying admin oversight, project token restriction, anonymous suppression, and cross-project leak prevention across all three endpoints.

### Changed
- **Breaking Change for Unauthenticated Discovery Calls**: Anonymous callers calling `GET /api/projects` on multi-tenant boards with `KANBAN_PROJECT_TOKENS` now receive an empty list `[]` instead of all hosted project summaries. Orchestrators and external tools must provide their `x-api-token` on read and discovery endpoints.
- **Skill Protocol Synchronized (`skills/kanban/SKILL.md`)**: Bumped skill version to `v3.3.0`. Mandated passing `x-api-token` on `GET /api/projects` in Section 1 preflight checks.

## [3.2.5] — 2026-10-11

Diagnosability fix for the live Report-a-bug 502s. Production diagnosis: GitHub was answering `401 Bad credentials` on every filing attempt because Railway's `KANBAN_REPORT_GITHUB_TOKEN` was a 19-character placeholder, not a real token — and the server logged nothing on that path, so the deploy logs gave no clue at all. (Separately, Railway's start command was fixed from `npm --prefix server start` to `node server/server.js`: npm exits non-zero on `SIGTERM`, so Railway was emailing "Deploy Crashed" on every clean redeploy even though nothing had crashed — this is now documented, not a code change.)

### Fixed
- **Silent `could_not_file` failures now log a diagnosis** (`server/routes/bugReports.js`): one `[kanban bug-report]` console line per failed request that could not be filed (not one per retry attempt), rate-limited to at most one identical line per 60 seconds per status and repo — not every failed attempt — so a flood or a real outage can't fill the log. The line carries GitHub's HTTP status, its `message` field, the `x-accepted-github-permissions` and `x-ratelimit-remaining` headers, the number of attempts made, the configured repo, and a short human hint keyed on status: 401 → token invalid/expired/placeholder, 403 → missing Issues:write or secondary rate limit, 404 → wrong repo/no access, 410 → issues disabled, 422 → validation, 429 → GitHub rate limit (retry later), 5xx → GitHub outage, network error → network/DNS error or a wrong `KANBAN_REPORT_GITHUB_API_URL`, and a 201 whose body couldn't be read → the issue may have been filed (check the repo) — the existing 502-to-the-caller behaviour is unchanged in that last case. A successful filing logs the issue number only, at info level. Turnstile verification failures log the same way, with Cloudflare's `error-codes` array and which specific check failed (success:false / action mismatch / hostname mismatch, with the hostname). Removed the final `return` after the retry loop that fabricated a `status: null` outcome — every loop exit already returns, so that branch was dead code; it is now an explicit internal-error throw instead of a fake GitHub status, in case a future change to the loop ever breaks that invariant.
- **Every remote/untrusted value logged goes through one shared sanitizer** (`safeLogValue`): GitHub's `message`, the two diagnostic headers, and Cloudflare's `error-codes`/`action`/`hostname` are all stripped of C0/C1 control characters and the Unicode line separator/paragraph separator (U+2028/U+2029), whitespace-collapsed, length-capped, and JSON-quoted before they reach a console line — so an upstream response can never inject a raw control byte or fake a second physical log line. For the GitHub message specifically, the configured secrets (and their JSON-escaped form) are redacted from the **raw, untruncated** value first, and only then handed to `safeLogValue` — redacting after truncation would let a token that straddles the length cut leak its surviving prefix. A final redaction pass over the whole assembled line remains as defense in depth.
- **Startup warning for a placeholder-shaped credential**: when the feature is enabled but `KANBAN_REPORT_GITHUB_TOKEN` doesn't start with a real GitHub token prefix (`github_pat_`/`ghp_`/`gho_`/`ghu_`/`ghs_`/`ghr_`) and isn't at least 36 characters, or `KANBAN_REPORT_REPO` isn't shaped like `owner/name`, or `TURNSTILE_SITE_KEY` doesn't look like an opaque Turnstile key, the server logs one `[kanban bug-report] WARNING: ... does not look like ...` line at boot — without ever printing the value or its length. The feature stays on; this is a nudge, not a gate. The unrelated `TURNSTILE_HOSTNAMES`-unset startup warning is unified onto the same singular `[kanban bug-report]` prefix as every other line this feature logs (it had drifted to the plural `[kanban bug-reports]`).

### Docs
- README and both `docs/USER_AND_OPERATOR_MANUAL.md` copies gain a "Troubleshooting: Could Not File The Report" section (the log-line format, the status→hint→fix table including the new `201`/`429`/network-error rows, and how to generate a fine-grained PAT scoped to one repo with Issues: Read and write) and a Railway deployment note: the start command must be `node server/server.js`, never `npm start`/`npm --prefix server start`, and a Railway dashboard override of the custom start command takes precedence over `railway.json` silently.

## [3.2.4] — 2026-10-11

Second and third real-iPhone follow-ups (GH #103). A screen recording of the live 3.2.3 on iOS 26 Safari showed pinch-zoom still working and the board stopping above the floating bottom toolbar. Zoom is now confirmed fixed on the device. The phone layout now scrolls the document like a normal website, so content runs behind Safari's translucent toolbar. A project-picker overflow seen on the device is also fixed.

### Fixed
- **Pinch-zoom still worked on the board (confirmed fixed on a real iPhone)**: `touch-action` is not inherited, and WebKit (per the Pointer Events "determining supported touch behavior" rule) intersects an element's touch-action with its ancestors' only up to the nearest scroll container, where the effective value resets to `auto`. v3.2.3 set `pan-x pan-y` on `html, body, #root` only. Every card sits inside two scroll containers (`.board-scroll`, the column list), and body was one too, so pinch stayed allowed everywhere on the board. Buttons, inputs and links also carried `touch-action: manipulation`, which explicitly includes pinch-zoom. `client/src/index.css` now applies `touch-action: pan-x pan-y` to every element (`*, *::before, *::after`) and drops the `manipulation` rule. `pan-x pan-y` only removes the zoom keyword, so no scroll axis is narrowed (GH #87's swipe fix is unaffected).
- **JS pinch guard hardened** (`client/src/lib/pinchZoomGuard.ts`): besides cancelling WebKit `gesturestart`/`gesturechange`/`gestureend`, it now `preventDefault()`s `touchmove` only when two or more fingers are down (or WebKit reports a `scale` other than 1). Every listener is `{ passive: false, capture: true }` on both `document` and `window`. One-finger moves are never cancelled, and there is still no `touchend` double-tap guard. There is deliberately no `wheel` listener. An interim ctrl+wheel cancel was removed in review because it killed desktop browser zoom and forced every wheel scroll onto the main thread.
- **Content now runs behind Safari's floating bottom toolbar (phone layout)**: on a real iPhone, every app-style shell with internal scrollers stopped at the toolbar's top edge and left a dark strip. That covers v3.2.3's `100lvh` shell (body clipped it at the small viewport) and an interim 3.2.4 `position: fixed; inset: 0` shell. Only *document* scrolling slides content under the toolbar. On touch phones below `md` (`(max-width: 47.99rem) and (pointer: coarse)`, the same condition as Tailwind's `max-md:pointer-coarse:`), the document is now the vertical scroller:
  - **Page structure:** `html` scrolls. body, `#root` and the shell grow with their content and are never scroll containers.
  - **Header:** it is `position: sticky; top: 0` (title row, `⋯` toggle and view tabs, 113px). It pads `env(safe-area-inset-top)` so it can sit under the status bar. While the `⋯` controls are open it is non-sticky, so the 217px panel scrolls away instead of covering the screen. The filter and count rows scroll away with the page.
  - **Board:** every column grows to its own content height with no internal vertical scroller. The horizontal snap strip stays. Its height is auto, so a vertical drag on it scrolls the document with no scroll-chaining trap. All columns share the document's single vertical scroll position, so long and short columns needed extra handling:
    - **Short columns stay short:** the strip uses `align-items: flex-start`, so a 3-card column is no longer drawn as a box as tall as the tallest column.
    - **Long columns are capped:** phones render the first 25 cards per column, then a 44px "Show N more" button. It is per column and persists while mounted. The live board's ~300 DONE cards would otherwise make a ~40,000px page. Column header counts, filter counts and the new column bar always show full totals.
    - **Current-column bar:** a phone-only bar under the sticky page header shows the snapped column's number, title, card count and position (for example `02 Ready · 3 2/10`). It is sticky at `top: var(--app-header-h)`, which App publishes as the header's height, or 0 while `⋯` is open. The columns' own headers can't be sticky against the document because they sit inside the horizontal scroll container, which is what sticky binds to.
    - **Re-aligning after a swipe:** when the snapped column changes, the page scrolls so that column's top sits just under the sticky chrome, if its top was hidden above it. Previously, swiping from deep in DONE to READY landed on empty space. The check is debounced 150ms after the strip settles. It is skipped while the user is scrolling vertically (any non-programmatic window scroll in the last 250ms), so it never fights a drag or momentum scroll. Helpers are in `client/src/lib/phoneBoard.ts`.
  - **Bottom clearance:** the existing `calc(5rem + env(safe-area-inset-bottom))` bottom padding lets the last card scroll clear of the toolbar.
  - **Portfolio and About:** both flow in the document. The Portfolio table stays swipeable sideways.
  - **Implementation:** this is all one unlayered media block in `index.css`, keyed on semantic class hooks (`app-header`, `app-main`, `board-pane`, `board-frame`, `board-root`, `board-viewport`, `kanban-column`, `column-list`, `portfolio-view`, `about-view`). Desktop classes are untouched.
  - **Overlay scroll lock:** while TaskSheet, BugReportDialog or the phone Signal Rail drawer is open, the new `client/src/lib/scrollLock.ts` freezes the page behind it. It pins `<body>` at `top: -scrollY` because iOS ignores `overflow: hidden` for touch scrolling in some versions. Locks are reference-counted for stacked overlays, and the exact scroll position is restored on close. It only applies in the phone layout and follows the phone query live:
    - Rotating across 768px with an overlay open releases the lock. Release always restores the position, so `<body>` is never left fixed at a negative top in the desktop layout.
    - An overlay opened in landscape gets locked once rotated to portrait.
    - The sticky header is shifted back by `--scroll-lock-y` while locked, so it stays visible behind the backdrop instead of vanishing.
- **Desktop, tablet and landscape layout**: unchanged from 3.2.3's behaviour, except for the removal of `100lvh`. It is a plain `h-screen` (`100dvh`) flex shell with internal column scrolling and html/body `overflow: hidden`. There is no `position: fixed` shell and no forced `100lvh`, so a visible URL bar on a tablet or landscape phone never clips content (review finding). The header adds `env(safe-area-inset-top)` to its top padding. That is 0 on desktop, so the header height is unchanged and `scripts/check-header-layout.mjs` still passes. TaskSheet, BugReportDialog and the phone Signal Rail drawer pad the top safe-area inset. The HeaderHelp and column-colours bottom sheets clear `safe-area-inset-bottom`.
- **Project picker opened off-screen to the left on iPhone**: the listbox was `absolute right-0 w-48`, right-aligned to its trigger. Below `md` the trigger is the first item of the wrapped header disclosure row, at the screen's left edge, so the 12rem menu ran ~7rem past x=0. Project names were cut off ("ects", "vestment-advisor") and the menu covered the token, theme and bug-report controls. The menu is now `position: fixed` and placed from the trigger's measured rect by a new pure `client/src/lib/menuPlacement.ts`, via the `useMenuPlacement` hook: right-aligned with the trigger when that fits (so desktop is unchanged, 192px wide), otherwise left-aligned, and always clamped 12px inside the viewport. It is re-measured on resize. Its max height is the visible viewport minus the bottom safe area, with internal scrolling. On touch, options are 44px tall at 14px text in a 256px menu. Long names truncate with a tooltip, and the selected project is scrolled into view and is the only highlighted row. Outside taps now close it via `pointerdown`, because iOS fires no `mousedown` for a tap on a non-clickable area. Escape and selection close it too.
- **Column-colours popover had the same edge bug** (found while auditing the other header/toolbar popovers): from `sm` up it was `absolute right-0`, opening at x=-95 (fine pointer) or x=-127 (touch) at 820px. On touch layouts it also ran ~200px off the bottom at 768–1440px. From `sm` up it now uses the same measured, clamped, height-capped placement; desktop placement is pixel-identical. Its phone bottom sheet (`max-sm:`) is unchanged and was already contained. HeaderHelp's popover was already contained at every width (also checked by `check-header-layout.mjs`). The Filters control is an inline disclosure, not a popover.
- **Phone polish (review round 3)**:
  - The current-column bar announces only the column name (`aria-live` wraps the title, not the count or the `n/N` position).
  - While the `⋯` controls are open, the bar's top is `max(--app-header-h, env(safe-area-inset-top))`, so it never sits under the status bar.
  - The board is keyed by project, so "Show N more" expansion resets when you switch projects.
  - Rotating portrait → landscape → portrait with an overlay open no longer loses the saved scroll position. Crossing the breakpoint unpins `<body>` without scrolling and carries the position; re-entering portrait re-pins at it; only the real close restores it.
- **Phone Signal Rail drawer trapped itself** (tester finding, reproduced in Chromium and WebKit): the drawer's only toggle lives in the `⋯` header controls, which the open drawer covers. The drawer (z-40, over its z-30 backdrop, both above the z-20 header in every state) had no close control and ignored Escape, so the only exit was a ~70px backdrop sliver. It is now a modal dialog with its own CLOSE button (44px on touch, focused on open). Escape, the button and the backdrop all close it, focus returns to the toggle without scrolling the page, and it pads both safe-area insets.
- **HeaderHelp did not close on an outside tap on iOS**: it listened for `mousedown`, which iOS does not fire for a tap on a non-clickable area. It now uses `pointerdown`, like the project picker.
- **Docs, skill and comments said reclaim/normalize/restore goes to BACKLOG**: the code returns a card to `READY` in all three cases.
  - **Bundled skill:** `skills/kanban/SKILL.md` now says the reaper resets to `READY`, so the error is "Invalid state transition from READY to <X>" and recovery is re-claiming from `READY`. It also no longer suggests `VALIDATION → READY` after a failed validation; that isn't a legal transition, and `IN_PROGRESS` is the only way back. `skills/kanban/README.md` is updated to match.
  - **Other docs:** README (trash restore, `KANBAN_ORPHAN_GRACE_MS`) and the manual (orphan grace, Telegram note), in both `docs/` and `docs/with-images/`. The file-by-file server count is 532 → 534.
  - **`ONBOARDING.md`:** it still taught the v2 flow; its example now runs verbatim on 3.2.4.
  - **`docs/skillport/SKILLPORT_DOCS.md`:** moved to v3.
  - **`DESIGN.md` §6/§7.2:** the status palette and column accents now cover the nine v3 statuses, and the alias table is the right way round.
  - **Server comments:** `store.js` (`reclaimTaskInner`, `applyClaim`, bulk heartbeat, trash restore, orphan grace, `assignTask`), the `notifier.js` header and the `routes/tasks.js` next-claim comment. Comment lines only; no behaviour change.
- **About page was stale against v3** (audited against the code):
  - **Lifecycle walk:** it showed the pre-v3 five states (`BUILDING`/`IN_TEST`). It now walks the v3 8-state machine plus `BLOCKED`, with the role that moves a card into each state; `READY` is the only claimable state.
  - **Reclaim target:** the reaper, notifier, FAQ and reclaim-flow copy said cards return to `BACKLOG`. In v3 they return to `READY`, and progress-stalled claims are reclaimed too.
  - **Claim flow:** it said next-claim picks `BACKLOG` and lifts `BACKLOG → BUILDING`. It picks `READY` and lifts it to `IN_PROGRESS` (`PLANNING` for a planner).
  - **Stack table:** it said React 18 / Express 4. It now says React 19, Tailwind v4 and Express 5 on Node 20/22.
  - **Lease TTL:** "Protocol invariants" said 5 minutes; the default has been 10 minutes since v2.3.11.
  - **ADR count:** 3 → 4.
  - **Capability code locations:** moved to `state-machine.js`, `storage.js`, `task-identity.js` and `task-fields.js`, plus new rows (progress-stall reclaim, bulk heartbeat, credential-map health, rate limiting, trust proxy, theme modes, phone layout).
  - **Curl snippets:** they carry `?project=` and `expected_version`, and the sidebar quick-copy shares the main snippet.
  - **Tour screenshots:** all six showed the v2.5.9 board with `BUILDING`/`IN TEST` columns. They were recaptured from a server seeded through the real v3 flow.
- **Docs still described the five-state machine**:
  - **System design:** the state-machine/RBAC diagram is redrawn for the 8 states. The transition table is now generated from `state-machine.js` (27 rows), and the sequence diagrams, operator-assignment and Telegram rows are corrected.
  - **User and operator manual:** the swarm lifecycle flowchart, column schematic, card colours, Active/In-Flight definitions and role list are updated. The step-by-step curl walkthrough was rewritten and run against a 3.2.4 server, which corrected its `expected_version` numbers because a log entry bumps the version. The Python example now sends `?project=` and `expected_version`.
  - **File-by-file guide:** status lists and the component diagram are updated.
  - **`docs/with-images`:** regenerated with `scripts/generate-diagram-images.js`.
  - **`scripts/test-agents.js`:** it claimed `BACKLOG` cards (409 on v3) and had a tester set `DONE` (403). It now runs the v3 flow end to end, and the README describes it accordingly.

### Verification
- **Phone layout** (playwright-core, `isMobile` + `hasTouch`, Chromium 360/390/430 and WebKit 360/390/430, each in dark and light, with a 17-card demo project):
  - The phone media query matches. The document scrolls (1863px of content in an 844px viewport), and `scrollWidth` equals `innerWidth`.
  - Every column list has `overflow-y: visible` and no internal vertical scroll. The board strip can't scroll vertically.
  - `scrollTo(0, 400)` moves the cards exactly 400px while the sticky header stays at `top: 0`.
  - At maximum scroll, the tallest column's last card ends 90px above the viewport bottom, clear of the 80px (5rem) padding line.
  - With the `⋯` controls open, the header (217px, 26% of the screen) turns non-sticky and scrolls away.
  - Portfolio and About have no internal vertical scroll. About scrolls the document (about 9.6k–10.5k px).
  - TaskSheet, BugReportDialog and the Signal Rail drawer each lock the page. The `scroll-locked` class is on `<html>`, the body is fixed at `top: -Npx`, and the exact scroll position (300, 0 and 60px in the runs) comes back on close.
  - Tapping a card opens it.
  - **Chromium only, using real CDP touch input:**
    - A vertical swipe that starts on a card scrolls the document (`scrollY` ≈ 690–720) and leaves the strip's `scrollTop` at 0.
    - A horizontal swipe changes column and snaps to whole column pitches (for example 687px = 2 × 347.5px at 390px).
    - A background swipe while a sheet is open doesn't move the page.
  - Computed `touch-action` is still `pan-x pan-y` on every element, and a synthetic two-finger `touchmove` is still prevented while a one-finger one is not.
- **Long/short columns** (same matrix, a project with 60 DONE, 8 BACKLOG, 3 READY and 2 IN_PROGRESS cards):
  - **Cap:** DONE renders 25 cards with a 44px "Show 35 more" button, and its header count reads 60. Tapping the button reveals all 60.
  - **Short columns:** READY is 588px tall (530px at 430) against DONE's 4050px. The page is 4273px; it would be 9646px uncapped.
  - **Column bar:** while deep in DONE (scrollY ≈ 3429) the bar reads DONE and is pinned exactly at the header's bottom edge (113px).
  - **After switching to READY:** the bar reads "02 Ready · 3 2/10". The page has scrolled (scrollY 69) so READY's top sits exactly under the bar (147px), with its header and all three cards on screen. In Chromium the switch is a real CDP touch swipe; in WebKit it's done by setting `scrollLeft` directly.
  - **No fighting the user:** switching column during a continuous vertical scroll does not snap back (scrollY keeps increasing).
  - **Lock while scrolled:** opening a card at scrollY 400 locks with body at `top: -400px` and the sticky header still at `top: 0`.
  - **Rotation:** rotating to 844 wide with the sheet open releases the lock (body static, no top) and rotating back re-locks it. Opening in landscape and then rotating to portrait applies the lock.
  - **Desktop/tablet unchanged:** 1280/1440 mouse, 820 touch and 1024 mouse show all 60 DONE cards, with no bar, no button and internal column scroll.
  - **Snap:** in Chromium a fast real-touch fling can rest between snap points at 430px (for example 547px with a 381.5px pitch). That is the existing `snap-proximity` behaviour and also happens with the alignment disabled; the nearest column still counts as the current one.
- **Unchanged layouts:** at 1280×800 and 1440×900 (mouse), 820×1180 and 1024×768 (touch and mouse) and 844×390 landscape touch (Chromium), the phone query does not match. The document does not scroll, the shell is static and exactly the viewport height, columns scroll internally, and the header is static. Header heights are 49/49/155/120/101/81.5/155px, the same as before this change.
- `check-header-layout.mjs` (live ON-vs-OFF diff, fresh browser profile), `check-card-layout.mjs` and `check-browser-smoke.mjs` pass.
  - Project picker, opened from the open phone disclosure row with 12 projects including `agent-kanban-board`, `investment-advisor` and a 61-character name: tested at 360/390/430 × 844/568 height and 768/820/1024/1280/1440, each with touch and fine pointer. The listbox rect is always within `[0, innerWidth]` × `[0, innerHeight]`, it scrolls internally on 568px-tall screens, the selected row is visible, the listbox is topmost, touch rows are ≥44px at 14px text, and outside tap, Escape and selection all close it. The column-colours popover and HeaderHelp were contained in all of the same cases.
- **Round-3 polish** (Chromium and WebKit, 390×844 touch):
  - **Rotation:** a sheet opened at scrollY 450, rotated to 844×390 and back, keeps `top: -450px` (unpinned in landscape) and closes back to exactly 450.
  - **Column bar:** has exactly one live region, containing only the column name; its top is 0px with `⋯` open (no safe-area inset in emulation).
  - **Show more:** expanded DONE resets to 25 cards after switching demo → live.
  - **Regression:** the round-2 suite still passes.
- **Rail drawer** (Chromium and WebKit, 360/390/430, opened from the `⋯` row at scrollY 60):
  - While open, the header toggle is covered as expected and the CLOSE button is on top (44px, 6px from the top).
  - Each of the three close paths (button, Escape, backdrop tap) closes the drawer, releases the lock (no `scroll-locked` class, body unpinned), restores scrollY to exactly 60, returns focus to the toggle, and leaves the toggle clickable again.
- **Other overlays reachable from the `⋯` row:**
  - **HeaderHelp:** on top, closes on Escape and on an outside tap.
  - **Project picker:** on top, closes on Escape.
  - **Bug dialog:** its Close button is on top, Escape closes it, and the scroll lock is released.
  - **Theme toggle:** cycles.
  - None of them traps.
- **Not verifiable without an iPhone**:
  - Whether the scrolling document actually renders behind iOS 26 Safari's translucent floating toolbar.
  - Whether the address bar collapses or expands on scroll as on other sites.
  - How the sticky header looks under the status bar with real `env(safe-area-inset-*)` values.
  - Whether the body-pinning scroll lock behaves on a real touch screen.
  - Why: Chromium emulation has no translucent toolbar and Playwright WebKit is a desktop engine, which also means WebKit can't do touch swipes or build synthetic `Touch` objects. Zoom blocking is the one item the user has confirmed on a device.

### Tests
- `pinchZoomGuard.test.mjs`: 7 → 10 cases. Covers listeners on document and window (non-passive + capture), 2-finger touchmove prevented, 1-finger not, `scale` handling, and that no `wheel` listener is ever registered.
- `scrollLock.test.mjs` (8 cases, new): lock pins body at `-scrollY` (and publishes `--scroll-lock-y`) and release restores the position; stacked locks release only on the last close and keep the first saved offset; release is idempotent; the phone query string; and `bindScrollLockToQuery` for rotation in both directions, including end to end with the real lock.
- `phoneBoard.test.mjs` (6 cases, new): the 25-card cap, `snappedColumnIndex` (including a proximity fling resting between points), `columnAlignTarget`, and source contracts for the Column and Board wiring (cap only via `cardLimit` from Board in the phone layout, 44px button, full header count, phone-only bar and alignment, the debounce and the vertical-scroll guard).
- `responsive.test.mjs`, `mobileToolbar.test.mjs` and `bugReportContract.test.mjs`. Cover the universal touch-action rule and the ban on `manipulation`/`auto`/`pinch-zoom` touch-action. Cover the plain `h-screen` shell (no `100lvh`, no fixed/inset shell) and html/body `overflow: hidden` outside the phone layout. Cover the phone-layout block: the query string, `html` as scroller, non-scrolling body, the sticky header and its non-sticky open state, full-height columns, Portfolio/About flow, and the class hooks in the components. Also the overlay-lock CSS and App wiring, and header/TaskSheet safe-area-top padding.
- `menuPlacement.test.mjs` (7 cases): placement maths (desktop right-alignment preserved, the left-edge iPhone case, a sweep of trigger positions across 320–1280px viewports, shrink-to-fit) plus source contracts for ProjectPicker and ColumnColorsControl. These cover fixed + measured placement with no `right-0` anchoring, capped `100dvh`/safe-area max-height, internal scroll, 44px/14px touch options, truncation with tooltip, and `pointerdown` outside-tap close.
- `scrollLock.test.mjs` +2 for the round-3 rotation round trip and `release(false)`; `phoneBoard.test.mjs` +3 for the column bar's live region, its safe-area top and the project-keyed reset.
- `about.test.mjs`: pins the v3 lifecycle (order and roles) and adds guards against legacy status names, reclaim-to-BACKLOG wording, a stale stack, the 5-minute lease and an unscoped claim curl. The ADR count is checked against `docs/decisions`.
- `responsive.test.mjs` +2: the rail drawer contract (dialog semantics, 44px CLOSE, Escape + backdrop + button close, focus moves in and returns with `preventScroll`, safe-area padding, stacking above the header) and HeaderHelp's `pointerdown` outside-tap close.
- Client: 255 (was 213; `aboutContent.ts` updated). Server: unchanged at 534.

## [3.2.3] — 2026-10-10

Real-iPhone follow-up to v3.2.2's mobile pass (GH #103): the fixes shipped there did not hold up on a physical iPhone (iOS 26, Safari) — pinch-zoom still worked, the header disclosure's agent-id field was crushed to ~2 characters, a dead strip of background sat between the last card and Safari's floating bottom toolbar, and card titles read far larger than their status badges. All four are addressed here with methods iOS actually honours, verified where Playwright WebKit (a desktop engine) can reach and called out honestly where it can't.

### Fixed
- **Pinch-zoom is now actually blocked (GH #103 follow-up)**: iOS Safari has ignored `user-scalable=no`/`maximum-scale=1` in the viewport meta tag since ~iOS 10 — v3.2.2's meta-tag-only fix did nothing on real hardware. Added `touch-action: pan-x pan-y` to `html, body, #root` in `client/src/index.css` (omitting the `pinch-zoom` keyword blocks pinch/double-tap-zoom; `pan-x pan-y` keeps every descendant's own scrolling intact via the GH #87 touch-action intersection rule) plus a new `client/src/lib/pinchZoomGuard.ts`, installed once from `main.tsx`, that cancels WebKit's non-standard `gesturestart`/`gesturechange`/`gestureend` events, `{ passive: false }` so `preventDefault()` isn't a silent no-op. Verified: the listener wiring (source-contract + unit tests in `pinchZoomGuard.test.mjs`) and that it builds into the shipped JS. **Not verifiable here**: the actual on-device zoom-blocking behaviour — Playwright WebKit has no iOS touch/gesture pipeline.
- **Crushed agent-id field in the header disclosure (IMG_4228)**: below `sm`, the field carried `flex-1` (a ZERO flex-basis) alongside `ProjectPicker` and the token input, which both keep their own non-zero basis — in a `flex-wrap` row, a shrink deficit is distributed proportionally to basis, so a 0-basis item gets 0 share and was squeezed to ~76px ("ag") on a real 390px phone. Changed to `flex-initial` (`client/src/App.tsx`) so it carries the same real basis (`w-36`) as its siblings. Verified with Playwright WebKit (390/360/430px, touch and mouse) via computed `getBoundingClientRect` (144px, not 76px); `check-header-layout.mjs` baselines unaffected (its primary probe measures the header's default-*closed* disclosure state) — re-ran the guard to confirm. `responsive.test.mjs` source-contract-guards the `flex-initial`/`w-36` combination directly.
- **Bottom dead strip above Safari's floating toolbar (IMG_4226)**: `100dvh` (the shell height since v3.1.1) shrinks the instant the floating toolbar appears, stopping the shell exactly at its top edge with nothing occupying the strip below. v3.2.1 paired that `dvh` shell with 5rem of column padding — pure empty scroll space, since the shell was already clipped tight — so v3.2.2 deleted the padding, reintroducing the dead strip instead. The missing piece both times was the shell height: a dedicated `.app-shell` class, applied only to `App.tsx`'s root div, is overridden to `100lvh` (the large viewport — stays as tall as the screen ever gets, doesn't shrink for the toolbar) under `@supports (height: 100lvh)` (`client/src/index.css`). `.h-screen` itself stays `100dvh` everywhere — `.app-shell` is scoped deliberately: TaskSheet's `fixed` drawer uses `h-screen` but must stay within the actually-visible area, or its pinned log-entry footer ends up behind the floating toolbar with no way to scroll to it; TaskSheet's footer also gets the same `pb-[calc(1rem_+_env(safe-area-inset-bottom))]` safe-area padding BugReportDialog's pinned footer already carries. With the shell genuinely taller, `pb-[calc(5rem+env(safe-area-inset-bottom,0px))]` on each column's card list (`Column.tsx`), keyed on `pointer-coarse:` + `max-md:` (CLAUDE.md's touch-ergonomics convention, so a mouse window resized under 768px — no floating toolbar — keeps the dense default padding instead of 80px of dead scroll space), gives the last card real room to scroll behind the toolbar. Portfolio's and About's scroll containers, which sit in the same `.app-shell`, get the same coarse+narrow bottom clearance. Verified: computed padding values (80px only under coarse+narrow, 8px everywhere else), the `.app-shell`/`.h-screen` scoping (TaskSheet's `<aside>` does not carry `app-shell`), and that `document.scrollingElement.scrollHeight` stays equal to `window.innerHeight` at 390px in Playwright WebKit (no document-level overflow) — **but this check is not conclusive**: Playwright WebKit does not model iOS's dynamic toolbar at all, so `dvh`/`lvh`/`vh` all resolve identically (844px in a 390x844 viewport) in this harness; a real device, where they genuinely differ, is unverified-by-repro for this specific risk (the document becoming scrollable) as well as for the toolbar's actual show/hide behaviour.
- **Card titles reading oversized vs status badges (IMG_4226)**: iOS Safari's WebKit "Text Autosizer" independently inflates multi-line text in narrow columns (a task card's title) but not short single-line text (the mono badges beside it). Added `-webkit-text-size-adjust: 100%` / `text-size-adjust: 100%` to `html` in `client/src/index.css`. Verified the property survives the Tailwind/Vite build. **Not verifiable here**: WebKit's text autosizer has no desktop-engine equivalent to measure against.

### Tests
- `client/src/lib/pinchZoomGuard.ts` + `pinchZoomGuard.test.mjs` (7 cases): DOM-wiring checks against a minimal fake `EventTarget` (right event names — `gesturestart`/`gesturechange`/`gestureend` only — `{ passive: false }`, cleanup, no `touchend` registered), a source-contract check that `pinchZoomGuard.ts` never adds a `touchend` listener, and that `main.tsx` installs the guard.
- `client/src/lib/responsive.test.mjs`: coverage for the `.app-shell`-scoped `100lvh` override (and that `.h-screen` itself is never targeted), that TaskSheet's `<aside>` doesn't carry `app-shell`, the TaskSheet log composer's safe-area padding, the Portfolio/About bottom-clearance padding, the `agentDraft` `flex-initial`/`w-36` contract, the `touch-action: pan-x pan-y` rule, and `text-size-adjust: 100%`.
- `client/src/lib/aboutContent.ts`: client test count `200` -> `213` (the dynamically-counted total `about.test.mjs` cross-checks against the suite itself).
- Client: 213 (was 200). Server: unchanged at 534.

## [3.2.2] — 2026-10-10

Mobile viewport full-bleed background, bottom clearance reclamation, zoom restriction, and header controls persistence.

### Fixed
- **Mobile zoom restriction (GH #103)**:
  - Added `maximum-scale=1.0, user-scalable=no` to `<meta name="viewport">` in `client/index.html`.
  - Added `touch-action: manipulation;` in `client/src/index.css` across interactive controls to prevent unwanted double-tap zoom and pin view scale.
- **Full-bleed Safari background & title bar integration (GH #103)**:
  - Extended theme background colors to `html, body` elements in `client/src/index.css` (`background-color: var(--bg); min-height: 100%`).
  - Added dynamic `<meta name="theme-color">` tags for light (`#f6f2e8`) and dark (`#0c1017`) modes in `client/index.html` with synchronous theme bootstrap script to paint Safari's floating status/title bar seamlessly in the page background color.
- **Reclaimed bottom column clearance (GH #103)**:
  - Replaced excessive `pb-[calc(5rem+env(safe-area-inset-bottom,0px))]` in `client/src/components/Column.tsx` and `pb-[calc(1rem+...)]` in `client/src/components/Board.tsx` with tight `pb-2 sm:pb-2`, removing empty voids on mobile screens while keeping dynamic `100dvh` container bounds above floating browser chrome.
- **Header controls accessibility & state persistence (GH #103)**:
  - Header controls disclosure state (`⋯`) on narrow viewports (<768px) is now persisted to `localStorage` under `kanban.headerOpen`. Once expanded, theme switches and bug report controls remain open across page reloads and tab navigations.

## [3.2.1] — 2026-10-10

Mobile typography & Safari floating bottom bar clearance, auth rate-limiter trust-proxy hardening, and body-parser error handling.

### Fixed
- **Mobile typography & input ergonomics (GH #101)**:
  - Form controls under `@media (any-pointer: coarse)` now apply `font-family: var(--font-sans) !important`, overriding Tailwind's `.font-mono` specificity so text fields render in clean proportional font without clipping.
  - Native `<select>` elements now use `font-size: 13px !important` on coarse pointers instead of bloated 16px text (since iOS selects open native wheel pickers and never trigger focus-zoom).
  - Shortened filter search placeholder to `"Filter tasks…"` (from `"Filter by title, desc, id…"`) and agent input placeholder to `"agent id"` (from `"agent id (auto-claim)"`), permanently preventing character truncation on 390px viewports.
  - Reduced `ProjectPicker` mobile trigger max-width to `max-w-[8.5rem] sm:max-w-[10rem]`, granting breathing room for adjacent inputs.
- **Safari floating bottom bar clearance (GH #101)**:
  - Added `viewport-fit=cover` to `<meta name="viewport">` in `client/index.html` so iOS WebKit exposes `safe-area-inset-bottom`.
  - Added `pb-[calc(5rem+env(safe-area-inset-bottom,0px))] sm:pb-2` to the `Column` card scroll container and updated `Board.tsx` scroll padding. When scrolled, cards now clear Safari's floating bottom navigation bar with ample margin (matching reference floating bar patterns).
- **Auth rate limiter trust-proxy fix (GH #90)**:
  - Updated `clientIp(req)` in `server/middleware/rateLimit.js` to derive the client IP from Express's `req.ip` (honouring `KANBAN_TRUST_PROXY` / `app.set('trust proxy')`) with raw socket fallback, rather than trusting the raw leftmost `X-Forwarded-For` entry. Rotating spoofed leftmost headers can no longer bypass the auth-failure rate limiter.
- **Body-parser error translation & test docs (GH #91)**:
  - Added `BODY_PARSER_ERROR_MAP` and status check in `server/server.js` global error handler translating rarer body-parser errors (`encoding.unsupported` -> 415, `request.size.invalid` -> 400, `request.aborted` -> 400) instead of falling through to 500.
  - Updated `scripts/check-header-layout.mjs` candidate log path resolution to read from the discovered directory rather than hardcoding tmp, and added in-script notes documenting touch emulation vs physical hardware and why feature-off on the primary server fails in CI.

## [3.2.0] — 2026-10-10

Credential-map project names are no longer disclosed to unauthenticated callers.

### Changed
- **`GET /api/health` credential_map (§2.10)**: the response now always carries
  `credential_map: {status, covered, missing_count, extra_count}`. The `missing` and `extra`
  arrays of **project names** are included only when the request presents a credential the
  board accepts (project token, admin token, board token, or stream ticket). An anonymous
  caller still gets the counts, so a monitoring probe can alert on `missing_count > 0`
  without learning a single project name.
- **New export `hasReadCredential(req)`** in `server/middleware/auth.js`. `/api/health` is
  exempt from read auth (`isProbePath`) so the platform healthcheck and the client version
  chip can reach it; that same exemption let an anonymous visitor reach it too, even with
  `KANBAN_READ_AUTH=token` enabled. The route now distinguishes an identified caller from an
  anonymous one itself. It identifies only — it never rejects, and it records no auth
  failure, so it cannot trip the auth-failure rate limiter.

### Why
- `GET /api/health` is public by design, and `credential_map.extra` could name a project
  with **no store file** — so it appeared in no other public response. `missing` was
  lower-risk (those projects are already published by `GET /api/projects`), but the two were
  exposed together.
- Project names are often client names on a hosted board. No token *value* was exposed
  before or after this change.
- Counts preserve every legitimate monitoring use: the signal an operator needs is "is
  anything uncovered", not "which names".

### Compatibility
- Unauthenticated consumers reading `credential_map.missing` or `.extra` must now send a
  token, or switch to `missing_count` / `extra_count`. Authenticated consumers are
  unaffected. This is why the release is a **minor** bump rather than a patch.

## [3.1.1] — 2026-10-10

Mobile layout density optimization and bottom viewport clearance (GH #99).

### Fixed
- **Mobile Header Density & Input Typography**: Switched touch form controls (`input, select, textarea` under `any-pointer: coarse`) to proportional system font (`var(--font-sans)`), eliminating placeholder clipping ("Filter by title, desc, id…", "agent id (auto-claim)") on narrow mobile viewports while preserving the 16px iOS auto-zoom defense.
- **Mobile Filter Toolbar Spacing**: Changed task count wrapper in `BoardFilters` to `shrink-0 text-right`, allowing the task count to sit inline on phones instead of forcing an empty extra line.
- **Header Controls Responsiveness**: Added `flex-1 min-w-0 sm:flex-initial` to `agentDraft` so it expands into available mobile width alongside `ProjectPicker` without clipping.
- **Bottom Dead Space Elimination**: Changed Board outer container from `items-center` to `items-stretch`, added `h-full` to `Column`, wrapped `Board` in `flex h-full flex-col`, and tightened mobile padding on `.board-scroll` to `p-2 pb-1 sm:p-4`. This eliminates ~53px of dead background space above the mobile Safari navigation bar, ensuring cards extend to the bottom edge.
- **Layout Guards & Tests**: Added regression tests in `responsive.test.mjs` guarding vertical stretching, mobile padding, and proportional typography. Updated `check-header-layout.mjs` wrap-threshold fallback table for coarse pointers.

## [3.1.0] — 2026-10-10

Boot-time credential-map coverage check and bundled orchestrator skill sync.

### Added
- **Credential-map coverage check (§2.10)**: at boot the server compares the projects named
  in `KANBAN_PROJECT_TOKENS` against the projects that have a store file, and reports any
  disparity. `GET /api/health` exposes it as `credential_map: {status, covered, missing,
  extra}` so a monitoring probe can detect a truncated map without reading logs.
- **Bundled Orchestrator Skill (v3.1.0)**: updated `skills/kanban/` to v3.1.0 to include
  boot-time credential-map inspection and warning/halting on missing project coverage.
- **Documentation**: added design system handover reference and AgentOS 8-state migration instructions.

### Why
- On 2026-10-08 a deployment typo overwrote `KANBAN_PROJECT_TOKENS` on the kanbann service,
  replacing a 10-entry token map with a single entry. Eight projects lost API access. The
  server booted cleanly and served traffic; the only signal was 403s at the clients, hours
  later.
- A *valid but under-covered* map is the dangerous shape: `JSON.parse` succeeds, so the
  existing `malformed` guard never fires, and the board looks healthy while most projects
  are locked out.
- The check is deliberately non-fatal — a coverage gap is an operator signal, not a reason
  to take the board down, so the covered projects keep serving. It logs project *names* and
  counts only, never a token value.

## [3.0.0] — 2026-10-09

Major release: AgentOS 8-State Kanban Workflow Migration (ADR-004).

Upgrades the canonical task lifecycle from the 5-state model to the AgentOS 8-state workflow:
`BACKLOG → READY → PLANNING → IN_PROGRESS → IN_REVIEW → VALIDATION → READY_TO_SHIP → DONE` (+ `BLOCKED`).

### Added
- **Canonical States**: `READY`, `PLANNING`, `IN_PROGRESS`, `VALIDATION`, `READY_TO_SHIP`.
- **Role Permissions**:
  - `planner`: `BACKLOG → READY`, `READY → PLANNING`, `PLANNING → IN_PROGRESS`, and return to `READY`.
  - `builder`: `→ IN_PROGRESS`, `→ IN_REVIEW`.
  - `reviewer`: `→ VALIDATION`, or return to `IN_PROGRESS`.
  - `tester` / `validator`: `→ READY_TO_SHIP`, or return to `IN_PROGRESS` (cannot finalize to `DONE`).
  - `releaser`: `READY_TO_SHIP → DONE`.
  - `runner` / privileged roles: administers `BLOCKED` transitions.
- **Claim Contract on READY**:
  - Only `READY` tasks can be claimed (claiming `BACKLOG` returns `409 not_ready`).
  - Claiming a `READY` task as builder lifts to `IN_PROGRESS` and stamps `stage_owners.IN_PROGRESS`.
  - Claiming a `READY` task as planner lifts to `PLANNING`.
  - Expired active leases are reaped back to `READY`.
- **Transparent Backwards-Compatibility**:
  - Legacy statuses `BUILDING`, `IN_TEST`, and `TODO` continue to be accepted on API inputs and normalized transparently (`BUILDING → IN_PROGRESS`, `IN_TEST → VALIDATION`, `TODO → BACKLOG`).
  - Stored records in JSON and Git backends have their status and `stage_owners` keys migrated idempotently on `loadStore()`.
- **UI Enhancements**:
  - 8 ordered columns (`01` through `08`), plus `Blocked`, `Unknown`, and `Issues`.
  - Updated color accents and status badges adhering strictly to `DESIGN.md`.

## [2.17.0] — 2026-10-08

Feature: Auto theme. Fix: iOS Safari overflow/zoom/bottom-clearance bugs in
the Report-a-bug sheet. Changed: the Report-a-bug entry point moves from the
header popover + footer link to a single header icon beside the theme
toggle; the footer link is removed entirely.

### Added
- **Auto theme**: the theme control is now three states — Auto (follows the
  OS `prefers-color-scheme`, live-updating via a `matchMedia` `change`
  listener with no reload needed), Light, Dark — cycled by the same compact
  header button (Auto → Light → Dark → Auto), labelled `AUTO`/`LIGHT`/`DARK`.
  The button has a fixed `w-16` width (not just "similar-width" labels): an
  independent tester found that LIGHT renders a few px wider than AUTO/DARK
  in real WebKit, which was enough to tip the header-controls row into an
  extra wrapped line in a narrow width band a plain visual check never
  landed on — a fixed width removes the mode itself as a variable. Auto is
  the default for a visitor with no stored choice; existing stored `'light'`/
  `'dark'` values are honoured unchanged. `'auto'` is now stored explicitly
  in `localStorage` rather than by removing the key, so every mode
  round-trips through one read path. `client/src/lib/theme.ts` gained
  `parseStoredMode`, `resolveMode`, `nextMode`, `modeLabel` and
  `themeToggleTitle` (replacing `resolveTheme`/`nextTheme`); the pre-paint
  inline script in `client/index.html` mirrors the same stored-value
  handling so there is no flash of the wrong theme in any of the three
  modes on first load.
- **Report-a-bug header icon**: a small inline-SVG bug icon button now sits
  directly in the header, immediately beside the theme toggle, sharing its
  border/surface tokens and a single shared border with it (no gap) so the
  pair's combined footprint stays small enough to clear
  `scripts/check-header-layout.mjs`'s header-height guard at every width —
  the guard requires the header to measure IDENTICALLY with the feature ON
  vs OFF, instead of relying on the entry point costing zero width by being
  tucked inside a popover. `aria-label`/`title="Report a bug"`, native
  `<button>`, `pointer-coarse:min-h-11 pointer-coarse:min-w-11` touch
  target, ~28px square on a mouse. Rendered only once
  `GET /api/bug-reports/config` confirms the feature.

### Changed
- **Report-a-bug entry points**: now exactly two — the new header icon
  (above) and the existing About page CTA. Both the header "i" popover row
  (v2.16.0) and the footer link (v2.16.3,
  `client/src/components/AppFooter.tsx`) are removed; `HeaderHelp.tsx`
  reverts to explaining only the agent-id/api-token fields (its `max-lg:fixed`
  viewport-containment fix for the popover's own positioning is unrelated
  and stays).

### Fixed
- **Header-controls row wrapped one line earlier with the bug icon ON than
  OFF (WebKit, round 3)**: an independent tester's deterministic Playwright
  WebKit repro (`devices['iPhone 15']`, theme LIGHT, 1100px viewport: 155px
  header ON vs 101px OFF) showed the icon-plus-theme-toggle pair's width
  wasn't fully absorbed — the earlier round-2 `-ml-2` claw-back only
  covered part of the icon's own footprint (27px on a mouse, 44px on
  `pointer-coarse:min-w-11`), and the LIGHT label's few extra px (see the
  Auto theme entry above) widened the bad band further. Fixed on two axes:
  the theme toggle is now a fixed `w-16` width (mode no longer affects row
  width at all), and the api-token input absorbs the icon's exact remaining
  footprint via a `bugReportEnabled`-only width reduction, scoped to the
  one breakpoint band where the row is actually tight and reset at `xl`
  where it has slack again (`client/src/App.tsx`). Verified with a live
  Chromium + Playwright WebKit fine sweep (every 8px from 320-1920, both
  pointer types, all three theme modes): ON and OFF now measure byte-for-
  byte identical at every point checked.
  `scripts/check-header-layout.mjs` gained a third pass that forces each
  theme mode and sweeps 8px steps across the known wrap thresholds,
  diffing a feature-ON server against a feature-OFF one live when CI
  supplies both (`ci.yml` now starts a second, flag-off server for this)
  rather than trusting a hand-verified table.
- **api-token placeholder clipped on coarse pointers (round 4)**: fixing the
  above left one cosmetic gap — a tester caught the round-3 width cut
  (100px wide on a coarse pointer, 768-1100px, feature ON, vs 144px off)
  clipping the "api token" placeholder by 2-5px (16px mono needs ~86-89px;
  the shrunk input's inner width is ~84px). Shortened the placeholder to
  "token" for BOTH feature states — not gated on `bugReportEnabled` — so
  the placeholder's own width is never a second, feature-dependent
  variable on top of the input's own width cut; the accessible name
  (`aria-label="API token for mutating requests"`) is unchanged. No width
  or class changed, so the ON==OFF header-height invariant above is
  untouched.
- **Report-a-bug sheet on iOS Safari**: a real-device recording showed the
  sheet panning horizontally with zoomed, clipped content, and the
  Turnstile widget/Submit button pinned under Safari's floating bottom
  toolbar. Applied defensively (Playwright WebKit does not reproduce iOS's
  OS-level chrome behaviour — the horizontal-overflow and OS-zoom causes
  could not be repro'd outside a physical iPhone; see the card notes for
  exactly what was and wasn't verified): `overflow-x-hidden` +
  `max-w-[100vw]` on the sheet itself, plus the same `overflow-x: hidden` on
  `html, body` as a second line of defense, against a `position:fixed`
  panel (or an absolutely-positioned descendant like the honeypot's
  `-left-[9999px]` offset) potentially widening WebKit's document scroll
  area; `inert` on the closed sheet; `height: 100dvh` so mobile chrome
  cannot clip it; the Turnstile widget now renders with `size: 'flexible'`
  plus a capped mount point so it cannot force the sheet wider than the
  viewport; and the submit button moved into its own pinned footer OUTSIDE
  the scrollable body (`form="bug-report-form"`) with
  `padding-bottom: calc(1rem + env(safe-area-inset-bottom))`, so it stays
  reachable above a floating toolbar regardless of scroll position.

## [2.16.3] — 2026-10-08

Fix: discoverability of Report-a-bug on phones via a footer link.

### Fixed
- **Footer "Report a bug" link**: Report-a-bug (v2.16.0+) had exactly two
  entry points — the header's "i" help popover (behind the mobile `⋯`
  disclosure, so 3 taps on a phone) and a CTA on the About page. A phone
  user who never opened either could not find it at all. Added a third,
  always-reachable entry: a slim, low-key "Report a bug" text link in a new
  `<footer>` landmark at the very end of the page content, below the main
  board/portfolio/about area (`client/src/components/AppFooter.tsx`), gated
  on the same `bugReportEnabled` flag and opening the same dialog. It is
  deliberately `shrink-0` inside the app shell's `flex h-screen flex-col`
  column (never `fixed`/`sticky`), so it cannot cover the board, the Signal
  rail or a card, and costs no second scrollbar — the shell's `h-screen`
  (upgraded to `100dvh` where supported, see `index.css`) already sizes to
  the visible viewport on both phone and desktop, so the footer just takes a
  thin, fixed slice out of `<main>`'s `flex-1` share. Renders nothing at all
  (no `<footer>` element) when the feature flag is off, so sites that never
  enable Report-a-bug see zero layout change. Meets the 44px
  `pointer-coarse:` touch target via `min-height`, not extra padding. The
  header's own height is unchanged at every width (still guarded by
  `scripts/check-header-layout.mjs`), and the popover/About entries are
  unchanged.

## [2.16.2] — 2026-10-07

Fix: reaper progress stall timeout to prevent immortal zombie claims (#92).

### Fixed
- **Server Reaper Progress Stall Timeout**: Tasks in active stages (`BUILDING`,
  `IN_REVIEW`, `IN_TEST`) whose `last_progress_at` has stalled past
  `KANBAN_PROGRESS_STALL_MS` (default `1800000` ms / 30 minutes) are now reaped
  back to `BACKLOG` with reason `progress_stalled`. Previously, the reaper only
  checked `claim_expires_at <= nowMs`; if an agent crashed or hit quota limits
  while an open browser tab was bound to its agent ID, the browser's heartbeat
  loop renewed the lease indefinitely without any real work progressing.
- **Client Heartbeat Suppression**: `needsHeartbeat` in `claimCoordinator.ts`
  now suppresses futile heartbeats when a task has stalled past the progress
  timeout, and matches `progress_stalled` in `LOST_LEASE_PATTERN` so lost leases
  are dropped immediately. Setting `progressStallMs: 0` safely disables the
  check without suppressing active heartbeats.
- **Config & Telemetry**: Added `KANBAN_PROGRESS_STALL_MS` documentation and env
  template; updated trust metrics to reflect 508 passing server tests.

## [2.16.1] — 2026-10-07

Security: patch two transitive advisories (`proxy-addr`, `source-map-js`)
that were failing CI's dependency audit; both lockfile/manifest-only (#89).

### Security
- **`proxy-addr` 1.1.0-2.0.7, transitive via `express@5.2.1`** — CRITICAL:
  IP spoofing via an IPv4-mapped IPv6 trust-subnet bypass
  ([GHSA-jqcg-44mw-7w3h](https://github.com/advisories/GHSA-jqcg-44mw-7w3h)).
  This was failing CI's "Audit Dependencies" step
  (`npm --prefix server audit --audit-level=high`), which in turn skipped
  Railway's deploy of 2.16.0. `proxy-addr` backs Express's `trust proxy` /
  `req.ip`, which the Report-a-bug per-IP rate limiter
  (`server/routes/bugReports.js`) relies on directly — this is the same
  mechanism, not an unrelated bump. Fixed with `npm audit fix` (no
  `--force`, no major bumps): `proxy-addr` 2.0.7 → 2.0.8 only.
  `server/package.json` is unchanged; `server/package-lock.json`'s only
  dependency change is `proxy-addr` itself. `npm --prefix server audit
  --audit-level=high` now reports 0 vulnerabilities. Full suite (503 server
  / 184 client tests) re-run against 2.0.8, including the Report-a-bug
  X-Forwarded-For spoofing test specifically — unaffected.
- **`source-map-js` 1.0.0-1.2.1, transitive via `vite@7.3.6` → `postcss` and
  `@tailwindcss/vite@4.3.3` → `@tailwindcss/node`** — HIGH: an event-loop
  denial of service through indexed source-map section offsets
  ([GHSA-68fv-2mgg-jv7q](https://github.com/advisories/GHSA-68fv-2mgg-jv7q)).
  `npm --prefix client audit --audit-level=high` was failing CI on this
  (hidden behind the server audit's failure above, in the same `bash -e`
  CI step, until that one was fixed and this one surfaced on its own).
  Both dependents are build-time-only (the Vite dev server / production
  build pipeline, not anything shipped to the browser bundle), so the DoS
  itself has no runtime blast radius on this project — fixed anyway, since
  it still fails the audit gate every build.
  `npm audit fix`'s own suggested fix cascaded into ~70 added optional
  platform binaries for esbuild/rollup/tailwindcss-oxide/lightningcss (it
  wanted to resolve through a newer `vite`/`@tailwindcss/vite`, not just
  patch `source-map-js` in place) — rejected as not a minimal, reviewable
  change. Pinned instead via `client/package.json`'s existing `overrides`
  block: `"source-map-js": "^1.2.2"` (both `postcss` and `@tailwindcss/node`
  declare `^1.2.1`, which `1.2.2` satisfies — confirmed before pinning).
  `client/package-lock.json`'s only change is the `source-map-js` entry
  itself (version/resolved/integrity); no other package moved. Verified
  with a clean `rm -rf client/node_modules && npm ci`: `npm --prefix client
  audit --audit-level=high` now reports 0 vulnerabilities. Drop the
  override once `postcss`/`@tailwindcss/node` themselves bump their declared
  `source-map-js` range past `1.2.2`.

### Known issues / follow-ups
- **#90** — the auth-failure rate limiter (`middleware/rateLimit.js`) trusts
  the leftmost `X-Forwarded-For` entry rather than the hop count configured
  via `trust proxy`, unlike the Report-a-bug limiter's spoof-resistant
  `req.ip` approach; pre-existing, open.
- **#91** — a small batch of Report-a-bug follow-ups (minor polish, not yet
  triaged in detail); open.

## [2.16.0] — 2026-10-06

Add: in-app "Report a bug" → GitHub issue, captcha-protected, off by default (#88).

### Added
- **Public, anonymous bug reporting.** A visitor can click "Report a bug"
  (header + About page), fill a title and description, pass a Cloudflare
  Turnstile challenge, and the server files a labelled (`user-report`) GitHub
  issue on their behalf — no account, no attachments, no contact field (the
  repo is public; nothing that could be personal data is collected).
  `GET /api/bug-reports/config` → `POST /api/bug-reports`
  (`server/routes/bugReports.js`); UNAUTHENTICATED by design (no board token,
  no `?project=`) and mounted ahead of the auth/rate-limit middleware in
  `server.js` — the one human-facing write route on the board.
- **Off unless configured.** The feature is 404/disabled until
  `KANBAN_REPORT_GITHUB_TOKEN`, `KANBAN_REPORT_REPO`, `TURNSTILE_SECRET` and
  `TURNSTILE_SITE_KEY` are all set. Optional: `TURNSTILE_HOSTNAMES` (siteverify
  hostname allow-list; unset logs one startup warning and skips the check),
  `KANBAN_REPORT_DAILY_CAP` (default 50/UTC day, global), the per-IP cap
  `KANBAN_REPORT_PER_IP_PER_HOUR` (default 3/hour), and
  `KANBAN_REPORT_GITHUB_API_URL` (points the demo/test suite at a local stub
  instead of the real GitHub API). See README "Enabling Report-a-bug".
- **Defense in depth, in order:** a honeypot field (bots that fill it get a
  quiet fake 200, nothing is filed), strict validation (title 1-120 chars,
  description 10-5000, control characters stripped), the in-memory rate
  limits above (peek-then-consume-on-success, so a report that fails
  validation, captcha, or filing never spends the cap), Turnstile
  `action:'bug-report'` + hostname verification (fails closed, 502, on a
  Turnstile network error), and GitHub filing with up to 3 retry attempts
  (exponential backoff) on network errors/5xx/429/secondary-rate-limited 403,
  no retry on any other 4xx, and an uncounted one-shot fallback that drops the
  `user-report` label on a 422 (the label may not exist on a fresh repo yet).
- **Markdown-injection-safe issue bodies.** The user's description is wrapped
  in a fenced code block whose backtick run is always longer than any run
  already in the text, so mentions, `#refs`, images/tracking pixels and raw
  HTML in a report can never break out of the fence or notify anyone; the
  title additionally neutralizes `@mentions` and collapses embedded newlines
  to a single line before it is sent.
- **New demo stub** `scripts/stub-github-issues.mjs` — a dependency-free local
  stand-in for `POST /repos/:owner/:repo/issues` that prints exactly what the
  server would have sent to GitHub, for demoing the full flow without a real
  PAT (point `KANBAN_REPORT_GITHUB_API_URL` at it).
- 45 new server tests (`server/test/kanban.bugreports.test.js`) and 26 new
  client tests (`client/src/lib/bugReport.test.mjs`,
  `bugReportContract.test.mjs`) cover the feature gate, honeypot, validation
  limits, every Turnstile outcome (fail/wrong-action/wrong-hostname/network
  error/replay), the per-IP limit and an `X-Forwarded-For` spoof attempt, the
  daily cap (incl. that a failed filing never spends it), GitHub retry/label
  fallback, and issue-body sanitisation. Plus 7 more server tests for the
  body-parser fix below (`kanban.bodyparser.test.js`).
- `KANBAN_TRUST_PROXY` (default `1`) makes the Express `trust proxy` hop count
  explicit and configurable, so the per-IP bug-report limiter (and anything
  else keyed off `req.ip`) sees the real client address behind Railway's one
  reverse-proxy hop without trusting an attacker-forged
  `X-Forwarded-For` prefix beyond that hop.

### Fixed
- **Malformed JSON and oversized request bodies reported as a 500.**
  `express.json()` runs globally, on every route, before auth or routing; a
  parse failure or a body over the 100kb default limit threw a body-parser
  error that the global error handler in `server.js` did not recognize, so
  it fell through to the generic `500 {error:'Internal Server Error'}`
  branch — misreporting a client mistake as a server failure. The handler
  now translates `err.type === 'entity.parse.failed'` to
  `400 {error:'invalid_json'}` and `'entity.too.large'` to
  `413 {error:'payload_too_large'}`, with no stack trace or internal detail
  in either body; every other error is unaffected. Guarded by the new
  `server/test/kanban.bodyparser.test.js` against both the new
  `POST /api/bug-reports` and the existing `POST /api/tasks`, proving the
  translation is global (it runs ahead of auth entirely) and harmless to a
  normal request.
- **The header toolbar wrapped to an extra row with Report-a-bug on.**
  A standalone, always-visible "Report a bug" button added to the header's
  flex toolbar row cost just enough width to push it onto a second row at
  several mid viewports (measured 824-1100px in real Chrome; e.g. at 1100px
  the DARK/LIGHT theme toggle was orphaned onto its own row) — a regression
  the feature-off header never had. Moved the entry point inside
  `HeaderHelp.tsx`'s existing "i" popover instead (behind a hairline
  divider, closing the popover before opening the dialog so Escape/focus
  hand off cleanly); the popover is `absolute`-positioned, so anything
  inside it costs zero width in the toolbar's flex layout regardless of the
  feature flag. The About page keeps its own CTA. Guarded by a new
  `bugReportContract.test.mjs` regression test asserting the header toolbar
  carries no "Report a bug" button at all, AND by a new CI-only real-browser
  guard (`scripts/check-header-layout.mjs`, CDP-driven like the existing
  `check-card-layout.mjs`) that measures the actual rendered header height at
  320-1920px with the feature on, failing if it ever grows past baseline
  again. Verified in real headless Chrome: identical header height at all
  eleven widths, both themes, feature on vs off (320/360/390: 84px;
  768/824/900/1024: 120px; 1100: 82px; 1280/1440/1920: 49px) — a non-coarse
  pointer (desktop window resize); see the baseline reconciliation below for
  the separate, also-real coarse-pointer (real touch) numbers.
- **The fix above's own popover clipped off the viewport edge on phones and
  tablets.** Moving the entry into HeaderHelp's `absolute right-0 w-80`
  popover fixed the toolbar-width regression but introduced a second one:
  `right:0` anchors the popover to the "i" BUTTON, not the viewport, so a
  fixed 320px-wide popover overflowed the LEFT edge whenever the button sat
  less than 320px from it — measured at 320-390px (~44% of the popover and
  the "Report a bug" label itself off-screen) and again at 768-820px, where
  the header-controls row is already fully inline and crowds the button
  rightward past the point a 320px right-anchored popover can still fit. No
  width/max-width tweak alone can fix an anchor-relative overflow. Fixed by
  switching to a viewport-anchored `fixed` sheet (`inset-x-3`, bottom-pinned)
  below `lg` (1024px) — mirroring `ColumnColorsControl`'s own `max-sm:`
  convention, just at a wider cutover to cover the measured range — with the
  original `absolute right-0` dropdown kept from `lg` up, plus an
  unconditional `max-w-[calc(100vw-1.5rem)]` safety net at every width. Does
  not change header toolbar height (verified ON/OFF-identical, same as
  above). Guarded by a new `scripts/check-header-layout.mjs` check that opens
  the popover at eight widths (320-1440px) and asserts its bounding box
  stays within the viewport with an 8px margin, and a new
  `bugReportContract.test.mjs` assertion that the popover can never regress
  to an unconditional `absolute right-0`. Non-vacuity of both guards was
  proven by temporarily restoring the clipped positioning and confirming
  each one fails, then reverting.

  **Baseline reconciliation, corrected (header height at narrow widths).**
  An earlier version of this note claimed 84px was "the" correct height at
  320-390px and that a tester's real-Chrome reading of 113px was a
  measurement artifact. That was wrong, and is retracted. **Both numbers are
  real, for two different real pointer environments, and the feature is
  ON == OFF in both:**
  - **84/120/49px** — a desktop browser window resized narrow. `pointer:
    coarse` never matches here, so the `pointer-coarse:min-h-11` (44px
    touch target) Tailwind variants on several header controls never apply.
  - **113/155/101/67px** (at 320/768/1100/1280px respectively) — a REAL
    touch phone or tablet, where `pointer: coarse` DOES match, growing the
    `⋯` toggle (31px → 44px) and the header along with it.

  `Emulation.setDeviceMetricsOverride`'s own `mobile` flag does not reliably
  flip the `pointer: coarse` media query in headless Chrome either way,
  which is why an earlier pass toggling it for narrow widths produced a
  number that was consistent but matched neither pointer environment
  cleanly, and was mistaken for ground truth. `Emulation.setTouchEmulationEnabled`
  is what actually flips it (confirmed directly: `matchMedia('(pointer:
  coarse)').matches` flips from `false` to `true`); `check-header-layout.mjs`
  now runs BOTH passes — see `EXPECTATIONS` (non-coarse) and
  `COARSE_EXPECTATIONS` (coarse) in the script — so CI covers the pointer
  type it can actually drive headlessly. CI does not exercise real touch
  hardware; the coarse pass emulates `pointer: coarse` itself, which is the
  mechanism, not a hardware stand-in, so a genuinely novel coarse-only
  regression on real hardware is still a manual/tester catch, same as before
  this pass existed. Both passes are two-sided (a drop below baseline fails
  too, not just a rise above it).

  Separately, and unrelated to which number is correct: the ORIGINAL
  containment probe had a real bug, now fixed, that produced a bogus 163px
  reading while debugging this — it drove the phone disclosure-toggle click
  and the "i"-button click back-to-back in one synchronous CDP script with
  no render tick between them, which could leave React's `headerOpen` state
  stuck on into the NEXT width's measurement. The probe now drives each
  click as a separate CDP round-trip with a real settle delay.

**Deployment note.** `v2.16.0` is tagged but was never deployed: CI's
"Audit Dependencies" step failed on the `proxy-addr` advisory (see 2.16.1
below, #89), so Railway skipped the deploy. The tag was intentionally left
in place rather than moved. Report-a-bug first went live in **2.16.1**
(CI green, Railway deploy succeeded).

## [2.15.11] — 2026-10-05

Fix: restore mobile and tablet horizontal swiping, broken completely since
2.15.10 (GH #87).

### Fixed
- **Effective touch-action resolved to `none`, blocking all swiping.**
  2.15.10 added `touch-pan-y` to the Column card list container and
  `touch-pan-x` to `.board-scroll` (Board.tsx), intending the former to let
  horizontal swipes "propagate" from a column to the board and the latter to
  smooth horizontal momentum. Per the touch-action spec (Pointer Events
  Level 2/3 §5.2.4, "Effective touch action"), the touch-action that actually
  governs a gesture is the **intersection** of the touched element's
  touch-action and every ancestor's — and `pan-y` ∩ `pan-x` = `none`. Because
  every task card sits inside both the column (`pan-y`) and the board scroller
  (`pan-x`), and columns occupy `85vw` on phones/tablets, the effective
  touch-action over virtually the entire screen became `none`: Mobile Safari
  and mobile Chrome suppressed *all* touch panning — horizontal board swipes
  and vertical column scrolling alike — the opposite of 2.15.10's intent.
- **Fix: drop both single-axis `touch-pan-*` rules.** Neither was actually
  necessary — each scroll container already claims whichever axis it scrolls
  under the browser's default `touch-action: auto`, and removing both rules
  removes the conflicting intersection entirely. In their place:
  - Column.tsx's card list gets `overscroll-y-contain` (not a touch-action
    rule — an overscroll-behavior rule) so vertical column scrolling can't
    chain into a rubber-banding page scroll.
  - Board.tsx's `.board-scroll` gets `overscroll-x-contain` so horizontal
    column scrolling does not chain up to a parent scroller, which helps
    discourage it from being reinterpreted as iOS's edge-swipe back/forward
    navigation gesture (`overscroll-behavior` constrains scroll chaining, not
    the OS-level edge gesture itself, so this reduces rather than eliminates
    the risk). Neither rule constrains which axis an element may pan, so the
    two no longer intersect to `none`.
- `responsive.test.mjs`'s Column and Board tests now assert
  `overscroll-y-contain` / `overscroll-x-contain` respectively and explicitly
  `doesNotMatch` both `touch-pan-x` and `touch-pan-y` in each file, so this
  specific intersection-to-`none` regression cannot silently return.

## [2.15.10] — 2026-10-04

Fix: tablet/iPad horizontal swiping and input expansion, plus reposition scroll chevrons outside the scroller (GH #86).

### Fixed
- **Header inputs expansion preventing coarse-pointer truncation:** Under `@media (any-pointer: coarse)` (touchscreens/tablets), inputs compute to a 16px font-size to avoid iOS Safari focus-zoom. `agentDraft` expanded to `w-36 ... sm:w-64` (256px), fitting the 23-character `agent id (auto-claim)` placeholder without truncation. `tokenDraft` expanded to `w-28 ... sm:w-36` (144px).
- **Column horizontal touch swiping propagation:** Added `touch-pan-y` to the Column card list container (`<div data-status={status} className="flex min-h-[120px] flex-1 flex-col gap-2 overflow-y-auto p-2 touch-pan-y">`). This directs WebKit/Safari to allow horizontal swipe gestures to propagate cleanly to the parent board scroll container rather than capturing them in the column's vertical scroller.
- **Scroll chevrons repositioned outside scroller:** Flanked `.board-scroll` with `shrink-0` scroll chevron buttons (`ml-2` / `mr-2` with `disabled:pointer-events-none disabled:opacity-0`). Because the buttons sit completely outside the column track rather than floating absolutely over it, they never overlay card content in peeking columns at iPad widths or any other viewport.
- **Natural board momentum & initial scroll position:** Added `snap-proximity` and `touch-pan-x` to `.board-scroll` for fluid horizontal swiping, and reset `scrollLeft = 0` on mount so the board opens at the Backlog column.

## [2.15.9] — 2026-10-04

Fix: tablet/iPad Safari layout polish — hide empty UNKNOWN swimlane, suppress scroll-arrow card overlay on coarse pointers, and expand header input widths (GH #85).

### Fixed
- **Empty `UNKNOWN` swimlane suppressed.** Dynamically filter board columns via
  `getVisibleColumns(grouped)` so that the `UNKNOWN (0)` swimlane only renders
  when cards with an unrecognized status exist in the board model. This reclaims
  288px (18rem) of horizontal space across all viewports.
- **Scroll-arrow card overlay eliminated on touch tablets.** Added
  `pointer-coarse:hidden` to both horizontal scroll-arrow buttons (`‹` and `›`).
  On iPad Safari and touch-screen tablets (`pointer: coarse`), this completely
  prevents the navigation buttons from floating over task cards at vertical center
  and intercepting card click/touch events, letting touch users swipe naturally.
- **Header inputs expanded for tablets.** Monospace placeholder
  `agent id (auto-claim)` was truncated to `"agent id (auto-"` on tablets due to
  `sm:w-40`. Expanded `agentDraft` to `w-32 sm:w-48` and `tokenDraft` to
  `w-24 sm:w-32`, providing ample room across tablet and desktop viewports.
- **Unit and responsive test coverage.** Added unit tests in `boardModel.test.mjs`
  verifying dynamic column visibility, contract assertions in `mobileToolbar.test.mjs`
  for `pointer-coarse:hidden`, and responsive layout tests in `responsive.test.mjs`.

## [2.15.8] — 2026-10-04

Fix: resolve mobile layout horizontal overflow and left-clipping on About page (GH #84).

### Fixed
- **Left-clipping on mobile eliminated.** The multi-column flex container in
  `About.tsx` declared `flex justify-center`. On mobile viewports where both
  navigation and quick-links sidebars are hidden, flexbox centering caused any
  child exceeding the viewport width to overflow symmetrically left and right.
  Because mobile browsers cannot scroll to negative coordinates (`x < 0`), the
  leftmost ~150px of content was permanently clipped. The container now uses
  `justify-start lg:justify-center`, anchoring to the left edge on mobile and
  centering on wide viewports.
- **Strict engine capabilities made responsive.** Replaced the unconstrained
  2-column `<table>` in `#strict-engine` with a responsive stacked flex layout
  (`divide-y divide-line`, `flex-col sm:flex-row`, `sm:items-center sm:justify-between`).
  This eliminates the ~600px intrinsic table blowout caused by long code paths
  such as `store.js · getOrphanGraceMs (KANBAN_ORPHAN_GRACE_MS)`.
- **Orchestrator skill grid items clamped.** Added `min-w-0` to the install and
  enforce grid cards in `#orchestrator-skill`, preventing `<pre>` and unbroken
  file paths from widening grid tracks past the viewport.
- **Scroll containment & text wrap safety.** Added `overflow-x-hidden` on the
  About scroll container, `w-full min-w-0 max-w-3xl flex-1` on the center article,
  `break-all` on the skill path code block, and `[overflow-wrap:anywhere]` on
  card mechanisms.
- **Responsive regression test suite.** Added five automated assertions to
  `responsive.test.mjs` locking in mobile start-alignment, scroll containment,
  grid clamping, and capability row stacking.

## [2.15.7] — 2026-10-03

Feature: adopt the midnight-navy blueprint dark mode from the Stack Field
Guide (https://stack-field-guide.riazrahaman.com/#map) in place of the
green-tinted charcoal dark theme, and fix two modal backdrops that rendered
as a light milky overlay instead of dimming the board in dark mode (GH #83).

### Changed
- **Dark mode palette overhaul.** The `.dark` theme block in `index.css` is
  replaced wholesale with the Stack Field Guide's midnight-navy blueprint
  palette, closing out the olive/sage cast of the previous green-tinted
  charcoal (`#1b211d` / `#252d27` / `#445047` / `#e8ece4` / `#b4beaf`):
  - Page background `--bg: #0c1726` (Field Guide `--paper`), elevated
    card/sheet surface `--surface: #13243b` (`--card`), hairline borders
    `--line: #26405f` (`--rule`).
  - Primary text `--ink: #e7edf6` (15.3:1 AAA on bg, Field Guide `--ink`),
    secondary/muted text `--muted: #a9b7cb` (8.85:1 AAA on bg, `--ink-2`),
    chip backgrounds `--muted-bg: rgba(120, 170, 255, 0.08)`.
  - Scrollbars retuned to the navy surface: `--scroll-track`,
    `--scroll-thumb`, `--scroll-thumb-hover`.
  - The five workflow/status tokens remapped 1:1 to the Field Guide's
    category colors: `--up` mint emerald (pass/done, `--c-data`), `--down`
    coral orange (fail/down, `--accent`/`--c-ship`), `--warn` amber gold
    (caution, `--c-lang`), `--block` slate grey (stalled/backlog, `--c-cfg`),
    `--live` sky blue (active/running, `--c-run`), `--test` violet purple
    (review/test, `--c-app`). `--pass`/`--fail` continue to track
    `--up`/`--down` automatically via the existing `var()` indirection in
    `:root`, unchanged. `--live` is lightened to `#6aa8ff` (from the Field
    Guide's literal `#5ea0ff`) with `--live-bg` at `rgba(106, 168, 255,
    0.12)`, so `text-live` on `bg-live-bg` on `--surface` clears 4.5:1 AA
    (the literal Field Guide value measured 4.49:1, failing by a hair).
  - No background texture: a blueprint-grid `.dark body` rule was evaluated
    and dropped — it would sit entirely behind the app's own `bg-bg` surface
    and never render, and DESIGN.md §1.1 bans background gradients beyond
    the board's two edge-fade overlays.
- **Modal backdrops fixed in dark mode.** `TaskSheet.tsx`'s overlay was
  `bg-ink/30 dark:bg-ink/70` — in dark mode `--ink` is now a near-white
  ice tone, so the "dim the board" backdrop rendered as a light milky film
  instead of darkening anything behind the sheet. It is now
  `bg-black/40 dark:bg-black/60`, which actually dims in both themes. The
  phone-only header-controls backdrop in `App.tsx` had the same bug
  (`bg-ink/40` with no dark variant at all) and gets the same fix:
  `bg-black/40 dark:bg-black/60`.

## [2.15.6] — 2026-09-30

Fix: GH #78 follow-ups to the touch-ergonomics pass — an iPad-with-trackpad
gap in the 16px focus-zoom fix, and several 44px tap targets the #77 sweep
missed outside the header/filter row.

### Fixed
- **`pointer: coarse` missed iPads with an attached trackpad/mouse (GH #78).**
  Such a device's primary pointer reports `fine`, so the `index.css` rule that
  sets `input, select, textarea` to 16px never matched and the iOS focus-zoom
  regressed for that hardware combination. The media query is now
  `@media (any-pointer: coarse)`, which matches as long as *any* available
  pointer is coarse — the touchscreen still counts even when a trackpad is
  attached. The Tailwind `pointer-coarse:` variant used elsewhere for 44px
  sizing is unaffected; only this standalone CSS rule needed the change.
- **44px targets missed by the #77 sweep.** The TaskSheet close button and its
  Assign/Release buttons, the Metrics dashboard close button, the Portfolio
  project-link buttons and the SignalRail activity-feed items now all carry
  `pointer-coarse:min-h-11` (and `min-w-11` for the icon-only TaskSheet close
  button).
- **Columns popover swatches and popup placement.** The color swatches grow to
  `pointer-coarse:h-6 pointer-coarse:w-6` (24x24px) under a coarse pointer —
  large enough to satisfy the WCAG 2.2 SC 2.5.8 (Target Size Minimum) 24x24px
  floor. Below `sm` each swatch row now stacks its label above the swatches
  (`flex-col`, `sm:flex-row`) and wraps if needed, since 8 swatches at 24px
  plus gaps no longer fit beside the label on a narrow popup. Below `sm` the
  popup itself switches from an anchored `absolute` dropdown to a `fixed`
  sheet pinned to the viewport (`inset-x-2`, `bottom-4`) instead of hanging
  its left edge off the trigger button, so it can no longer overflow the
  right edge of a 320px screen; at `sm` and up it still anchors below the
  Columns button as before. The coarse-pointer width bump is scoped to
  `sm:pointer-coarse:w-72` (not a bare `pointer-coarse:w-72`), since an
  unscoped rule would win the cascade over `max-sm:w-auto` on a coarse-pointer
  phone and silently reintroduce a fixed 288px popup fighting the
  `max-sm:inset-x-2` viewport margins. The popup also caps its height below
  `sm` (`max-sm:max-h-[calc(100dvh-2rem)] max-sm:overflow-y-auto`) so on a
  short viewport (phone landscape, or a 320x480 screen) the top rows
  (BACKLOG, etc.) scroll into view instead of clipping off the top edge.
- **Stale skill install path.** `ORCHESTRATOR_SKILL.install` in
  `aboutContent.ts` referenced the singular `.opencode/skill/kanban`; opencode
  discovers skills under the plural `.opencode/skills/kanban`, so the About
  page's copy-paste install commands silently failed to register the skill.
  The same singular/plural typo is corrected everywhere else it appeared —
  `README.md`, `docs/USER_AND_OPERATOR_MANUAL.md`,
  `docs/with-images/USER_AND_OPERATOR_MANUAL.md`,
  `docs/FILE_BY_FILE_EXPLANATION.md`, `docs/with-images/FILE_BY_FILE_EXPLANATION.md`
  and `docs/skillport/SKILLPORT_DOCS.md`.
- `mobileToolbar.test.mjs` now asserts `@media (any-pointer: coarse)` (not
  `pointer: coarse`), tightens the project-picker option assertion to the
  option element's own class string, adds coverage for the TaskSheet, Metrics
  dashboard, Portfolio and SignalRail targets above, and guards the Columns
  popover's short-screen scroll cap and the `sm:`-scoped coarse-pointer width.

## [2.15.5] — 2026-09-30

Fix: on phones the board's form controls triggered iOS focus-zoom, and the
header and filter-row tap targets were well under the 44px touch minimum.

### Fixed
- **iOS Safari zoomed the page on focus (GH #76).** The filter input, the three
  filter `<select>`s and the header inputs rendered at 11px, and iOS zooms any
  focused control under 16px. `index.css` now sets `input, select, textarea` to
  16px under `@media (pointer: coarse)`. The rule is deliberately unlayered so it
  outranks Tailwind's `text-[11px]` utilities (emitted inside `@layer utilities`),
  and it also covers the task sheet's comment/log textareas and Agent ID input.
- **Tap targets below 44px (GH #77).** At 320–430px the Board/Portfolio/About
  tabs measured 29px tall, the `⋯` menu 29x31 and the filter input + Filters
  button 31px; at 768px the tabs were 25px and the header controls 26–27px.
  Under `pointer: coarse` these now carry `pointer-coarse:min-h-11` (44px):
  - the view tabs, the `⋯` menu (also `min-w-11`, since it is icon-only), the
    agent id and token inputs, and the Signal and theme buttons;
  - the filter input, the Filters disclosure, the three selects,
    Reset / Export / Metrics, and the Columns button plus its "Reset to
    defaults";
  - the header help `i` (44x44) and the project picker's trigger and options;
  - the clear-search `×`, now 44x44, with the filter input padded
    (`pointer-coarse:pr-11`) so typed text does not run under it.
  - Measured in touch emulation at 320/375/390/430/768: 0 header/filter controls
    under 44px (was 18 at 320–430 with both disclosures open, 16 at 768), 0 form controls under 16px
    (was 6), and `scrollWidth` equal to the viewport at every width.
- **Why `pointer: coarse` and not a width breakpoint.** A 768px tablet and a
  768px desktop window measured pixel-identical before this change, so a width
  breakpoint could not enlarge one without the other. The input-mechanism query
  can: mouse and trackpad users keep the dense 11px / 25–27px layout at every
  width (768 and 1280 measured identical before and after), and a landscape iPad
  gets the larger targets too. `min-h`/`min-w` leave the existing
  `py-1.5 sm:py-1` and `md:h-[26px]` density classes untouched.
- `mobileToolbar.test.mjs` gains four source-contract guards: the 16px rule
  exists, covers all three tags and sits at the top level; every header and
  filter-row control carries the 44px coarse-pointer target; icon-only buttons
  also get the 44px width; and no unprefixed `min-h-11`/`min-w-11` can leak the
  sizing to fine pointers.

### Known trade-offs
- The phone header is taller: 84px → 113px with the `⋯` menu closed (163px →
  217px open). That is the cost of 44px rows.
- Inputs keep their widths, so at 320px the 16px token placeholder truncates
  ("api tok"). Widening them risked re-wrapping the 320px header fixed in #57.
- The column scroll arrows stay 32px wide at `md`+ on touch: widening them would
  reintroduce the card overlap fixed in #57. The Columns popover's 16px colour
  swatches are also unchanged. Follow-ups are tracked in GH #78.

## [2.15.4] — 2026-09-30

Fix: the task detail sheet left the description almost no visible height on short
viewports, and none at all with the keyboard open.

### Fixed
- **Description region collapsed on short viewports (MOB-6).** The sheet is a flex
  column whose header and two composers were fixed, so the description region —
  the only child that could shrink — absorbed all compression. At 293x546 the
  fixed chrome reached 82% of the viewport and the region held 100px; with the
  keyboard open it collapsed to 32px and showed no description at all.
  - The region now carries `min-h-[160px]` (heading plus ~4 lines at the measured
    22.75px line-height, plus its own padding).
  - The sheet itself is now scrollable (`h-screen` + `overflow-y-auto`
    `overscroll-contain`). The floor alone is a regression: the `<aside>` is
    `fixed` with no overflow, so extra height pushed the log composer past its
    edge where nothing could scroll to it (measured: "Add log entry" at y=590
    against a 546px viewport, `elementFromPoint` null).
  - Header and both composers carry `shrink-0`, making the existing non-shrinking
    behaviour explicit so a future `min-h-0` cannot reintroduce the collapse.
  - The sheet resets its scroll offset when the open card changes
    (`useLayoutEffect` on `task?.id`), so a newly opened card does not render
    mid-panel now that the sheet can scroll.
  - No change on normal phones or desktop, where the sheet does not scroll.

## [2.15.3] — 2026-09-29

Docs: Align bundled orchestrator skill protocol with live server behavior.

### Fixed
- **Full Task Creation Schema in SKILL.md.**
  - Documented required `id` (caller-supplied slug), `status: "BACKLOG"`, and `round: 1` in `POST /tasks` registration payload.
  - Documented that active work stages (`BUILDING`, `IN_REVIEW`, `IN_TEST`, `DONE`) require privileged roles on creation and return `403`.
- **Dynamic Versioning & 409 Distinctions.**
  - Clarified that `claim`, `logs`, and `heartbeat` all increment `version`, requiring fresh reads before issuing `PATCH`.
  - Added clear distinctions and recovery guidance between `409 Version mismatch` and `409 Invalid state transition from A to B`.
- **Plural Install Path.**
  - Corrected `.opencode/skill/` to `.opencode/skills/` (plural) for proper automated discovery.

## [2.15.2] — 2026-09-29

Fix: Graceful SIGTERM/SIGINT shutdown and clean Railway container lifecycle.

### Fixed
- **Graceful Container Shutdown on SIGTERM/SIGINT.**
  - Added `registerShutdownHandlers` in `server/server.js` to intercept termination signals (`SIGTERM` and `SIGINT`), stop background sweeps, close active HTTP listeners, and exit with code `0`.
  - Updated `railway.json` `startCommand` to invoke `node server/server.js` directly, preventing `npm`'s signal wrapper from exiting with code `143` and causing Railway to falsely label healthy redeployments as `CRASHED`.
  - Added unit test suite `server/test/kanban.shutdown.test.js` validating signal handlers, clean exit codes, error handling, and listener teardown.

## [2.15.1] — 2026-09-28

Polish: Add Skills Hub download link and standalone repo CTA to the About page
orchestrator skill card, linking to the public distribution at
`https://skills.syed-hasan.com/skills/riazrahaman/agentkanban`.

### Added
- **Skills Hub Download Link in About Page.**
  - Added primary download CTA button and link to `https://skills.syed-hasan.com/skills/riazrahaman/agentkanban` in `About.tsx` under the dedicated "Bundled orchestrator skill" card.
  - Added standalone repo link to `https://github.com/riazrahaman/kanban-orchestrator`.
  - Added `SKILL_HUB_URL` and `SKILL_STANDALONE_REPO_URL` constants to `aboutContent.ts`.
  - Added assertion in `about.test.mjs` verifying the Skills Hub download URL contract.

## [2.15.0] — 2026-09-27

Feature: Full modern stack architecture migration — Express 5.2.1, Tailwind CSS v4.3.3, and React 19.3.0.

### Added
- **Express 5.2.1 Core Framework Migration (`server`).**
  - Modernized route matching engine to `path-to-regexp` v8 syntax (`app.get('{*splat}', ...)`), eliminating ReDoS risks and resolving wildcard syntax incompatibilities.
  - Preserved extended query parsing via `app.set('query parser', 'extended')` to maintain backwards-compatibility across all 19 `req.query` consumers.
  - Handled Express 5 bind-error dual-dispatch semantics in `startServer` listen callback.
- **Tailwind CSS v4 & `@tailwindcss/vite` Integration (`client`).**
  - Upgraded styling engine to Tailwind CSS v4 using the native `@tailwindcss/vite` plugin, reducing build times to ~340ms and eliminating legacy PostCSS and Autoprefixer dependencies.
  - Ported all 18 semantic palette color tokens and typography stacks from `tailwind.config.js` into standard CSS `@theme` variables in `client/src/index.css`.
  - Configured `@custom-variant dark (&:where(.dark, .dark *));` to maintain strict class-based dark mode without OS media-query drift.
- **React 19 & React-DOM 19 Ecosystem Upgrade (`client`).**
  - Upgraded `react`, `react-dom`, `@types/react`, and `@types/react-dom` in strict lockstep to `19.3.0`.
  - Verified TypeScript strict typechecking under `@types/react@19` with zero typing errors or deprecated API usage.

## [2.14.6] — 2026-09-27

Maintenance: merge routine dependency updates, bump CI actions, and mandate GitHub issue linking in agent orchestration skills.

### Changed
- **Dependency & Toolchain Upgrades.** Merged safe Dependabot dependency bumps:
  - `.github/workflows/ci.yml`: Bumped `actions/setup-node` from 4 to 7 and `actions/checkout` from 4 to 7.
  - `server`: Bumped `yaml` from 2.9.0 to 2.9.1.
  - `client`: Bumped `autoprefixer` from 10.5.4 to 10.6.1, `postcss` from 8.5.26 to 8.5.28, and `@types/node` from 26.4.1 to 26.6.2.
- **Agent Orchestration Skills.** Updated Riaz (`~/.gemini/config/skills/riaz/SKILL.md`) and Kanban (`skills/kanban/SKILL.md`) protocol specifications to mandate creating a GitHub issue during Stage A and linking it via `"issues": ["#<N>"]`, ensuring real-time mirroring into the ISSUES swimlane.

## [2.14.5] — 2026-09-27

Fix: improve visibility, contrast, and tactile affordance of the board's horizontal
column scroll-arrow buttons (`‹` and `›`).

### Fixed
- **Faint scroll-arrow buttons.** The `‹` and `›` column scroll buttons previously
  used narrow dimensions (`w-6 h-9`), a faint 40% hairline border (`border-ink/40`),
  and small glyphs, making horizontal navigation undiscoverable and blending into
  the Signal Rail boundary. They now render with a bold 2px solid ink border
  (`border-2 border-ink`), expanded tap target dimensions (`w-8 h-11`), a high-contrast
  inverted hover state (`hover:bg-ink hover:text-surface`), and prominent font glyphs
  (`text-lg font-bold`), strictly complying with the rectilinear hairline design system.

## [2.14.4] — 2026-09-27

Fix: persist custom column colors and main page display settings (search query,
priority filter, assignee filter, metrics panel toggle, view mode, signal rail,
and mobile filters disclosure) across browser page refreshes.

### Fixed
- **Column colors reset on refresh without auth token.** Custom column colors
  previously depended exclusively on `PUT /api/settings`, which failed silently
  when the browser did not hold an authenticated write token. `client/src/lib/columnColors.ts`
  now caches project palettes in `localStorage` (`kanban.columnColors.<project>`),
  ensuring color customizations persist immediately across reloads for any user,
  while seamlessly synchronizing with server settings when authenticated.
- **Main page filters lost on reload.** `searchQuery`, `priorityFilter`, and
  `assigneeFilter` were held only in ephemeral React component state. A dedicated
  `client/src/lib/uiSettings.ts` helper persists and restores active filters
  (`kanban.filters`), with clean reset back to defaults when clicking Reset.
- **View mode and dashboard visibility persistence.** Active view mode
  (`kanban.view`: board, portfolio, about), the Metrics dashboard toggle
  (`kanban.showMetrics`), the mobile signal-rail overlay state (`kanban.railOpen`),
  and mobile filter controls disclosure (`kanban.mobileFiltersOpen`) are now
  preserved across page reloads.

## [2.14.3] — 2026-09-27

Fix: tasks in the **DONE** swimlane are now always ordered with the most recently
completed task at the top and the oldest at the bottom, regardless of the active
board sort mode.

### Fixed
- **DONE lane was inheriting global board sort.** When the board was sorted by
  Priority (the default), older high-priority tasks completed days or weeks ago
  were positioned above medium- or low-priority tasks completed moments earlier.
  In Task ID mode, DONE cards were sorted alphabetically. `groupTasks()` in
  `client/src/board-model.js` now explicitly sorts `grouped.DONE` descending by
  completion timestamp (`completed_at`, falling back to `updated` / `created_at`
  for legacy cards), guaranteeing the newest completed tasks always surface first
  at the top of the lane.
- **Fixed newline escape in bundled skill.** Cleaned up literal newline in backtick
  code example in `skills/kanban/SKILL.md` (§5 Branch Normalization).

### Changed
- Client test suite expanded with a unit test in `boardModel.test.mjs` verifying
  completion recency ordering in the DONE column across various timestamp shapes
  and fallbacks; trust metrics in `aboutContent.ts` and `README.md` updated to 122
  client tests.

## [2.14.2] — 2026-09-26

Fix: the About footer's anonymous visit counter now counts **every site load**,
not just opens of the About tab, so the number matches the "Visit count so far"
label it has always carried.

### Fixed
- **The visit counter only counted About-tab opens.** `useVisitCount()` was
  mounted inside `About.tsx`, and `<About>` only mounts when `view === 'about'`,
  so a board-first visitor was never counted and the site-wide figure
  under-reported. The hook is now called once at the app shell (`App.tsx`) and
  its `{count, counted}` state is passed down to `About` as a `visit` prop.
  Behaviour is otherwise unchanged: one count per browser session
  (`sessionStorage` flag `kanban-visit-counted`), a single anonymous integer on
  the public counter under its own `agent-kanban.riazrahaman.com` namespace, and
  the line is omitted entirely when the counter is unreachable.

### Changed
- **About copy is no longer stale.** The "Does it phone home?" FAQ answer now
  describes a *site-wide* visit counter (shown on the About tab) rather than a
  counter scoped to "this page", and the capabilities row names `App.tsx` as the
  call site.
- `docs/FILE_BY_FILE_EXPLANATION.md` (and its `with-images/` mirror) record the
  hoist against `About.tsx` / `useVisitCount.ts`; `useVisitCount.test.mjs` now
  asserts the hook is called in `App.tsx` and is **not** called in `About.tsx`.

## [2.14.1] — 2026-09-26

Documentation patch: the bundled orchestrator skill now documents the reclaim
alerts that were already shipping in the app. Docs-only — no server or client
behaviour changed.

### Added
- **Reclaim alerts in `skills/kanban/SKILL.md` (§4, new "Reclaim Alerts"
  subsection).** The skill's lease-loss recovery path had referred to
  "re-claim alerts" without ever defining them. It now documents the optional
  Telegram alert the reaper fires on `lease_expired` / `orphan_normalized`
  (`KANBAN_TELEGRAM_BOT_TOKEN` + `KANBAN_TELEGRAM_CHAT_ID`, off by default;
  filters `KANBAN_NOTIFY_PROJECTS`, `KANBAN_NOTIFY_EVENTS`, `KANBAN_BOARD_URL`)
  and states that the notifier is a pure subscriber — never poll it, treat an
  alert as a prompt to inspect the card and re-claim. Skill version `1.1.0` →
  `1.2.0`.

### Changed
- The About view's orchestrator-skill entry, the README skill subsection, and
  the `skills/kanban/SKILL.md` entry in `docs/FILE_BY_FILE_EXPLANATION.md`
  (§4.1) and `docs/USER_AND_OPERATOR_MANUAL.md` (§6.4) now mention reclaim
  alerts. Both `docs/with-images/` mirrors updated in lockstep.

## [2.14.0] — 2026-09-26

The board now ships the orchestrator skill that drives it, and the design
contract that had only lived in code is written down. Docs-and-assets release;
no server behaviour changed.

### Added
- **`skills/kanban/SKILL.md`** — the opencode skill that turns a coding agent
  into a strict Kanban-first orchestrator is now bundled in the repo (it
  previously lived only outside it). It covers local deployment, mandatory
  `?project=` scoping, the claim-first lifecycle (claim to own, PATCH to move,
  `expected_version` on every write), role headers, lease/heartbeat rules,
  branch normalization and legacy-card cleanup. Copy it to `.opencode/skill/`
  or `~/.config/opencode/skill/` to install.
- **About page — "Bundled orchestrator skill" section.** The About view now
  documents the shipped skill: its path (`skills/kanban/SKILL.md`), the install
  commands, and the three rules it enforces. Backed by a new
  `ORCHESTRATOR_SKILL` export in `client/src/lib/aboutContent.ts` and asserted
  by a new data-contract test in `client/src/lib/about.test.mjs` that also
  reads the real file from disk.
- **`DESIGN.md`** — the visual contract now exists as a real document. It
  consolidates the design system that had only lived in code and prose:
  the full colour-token tables (`client/src/index.css`), typography stacks
  (`client/tailwind.config.js`), geometry, status/priority encoding
  (`client/src/status.js`, `client/src/priority.ts`), the component vocabulary,
  theming, motion, responsive rules, accessibility targets, the enforced
  anti-pattern bans, and instructions for changing any of it. The name was
  already referenced by `client/src/lib/responsive.test.mjs` and the
  `DESIGN.md visual contract` test in `server/test/kanban.test.js`; this makes
  that reference real.
- **`DESIGN_SYSTEM.md`** — a portable, project-agnostic edition of the same
  contract, intended to be handed to a build agent for a *different* project.
  It contains no references to this codebase: the kanban-specific status set is
  generalised into a state-role mapping method, file-path pointers become
  "your theme layer", and a new new-project quick-start checklist is added. All
  token values, contrast targets, font stacks, geometry rules, and the
  anti-pattern bans are preserved verbatim.

### Fixed
- **Corrected three factual errors in the bundled `SKILL.md`** (relative to the
  external copy it was ported from): the default server port is **4000**, not
  3000; the default claim TTL is **600,000 ms (10 min)**, not 300,000 ms/5 min,
  and the skill now documents the per-claim `lease_ms` override clamped to
  `KANBAN_MIN_LEASE_MS` (60,000) / `KANBAN_MAX_LEASE_MS` (7,200,000); and the
  auto-deploy steps now install per package (`npm --prefix server install`,
  `npm --prefix client install`, then `npm run build` + `npm start`), since
  there is no root `npm install` or root `npm run dev` script.

### Changed
- `README.md`, `docs/FILE_BY_FILE_EXPLANATION.md` (+ `with-images/` mirror) and
  `docs/USER_AND_OPERATOR_MANUAL.md` (+ mirror) now document the bundled skill
  (project-tree entry, a Quickstart step, a file-by-file entry, and a
  `6.4 Bundled Orchestrator Skill` section respectively).

## [2.13.0] — 2026-09-25

Post-release correctness pass on v2.12.0's lease-window work, from a deep-dive
code review (findings I-1 through I-8, cleanups C-1 through C-3) plus two of
the review's suggested enhancements. v2.12.0's core mechanism (a lease window
chosen at claim time, a bulk heartbeat, holder-write renewal) was sound; the
bugs were all in the *side effects* of renewal — version churn, cross-project
reach, event timing, and validation.

### Fixed
- **I-1 — a lease-only renewal no longer bumps `version`.** Renewing a sibling
  card's lease is not a content change; it was bumping `version` on every card
  a busy holder touched indirectly, which invalidated concurrent
  `expected_version`/CAS PATCHes on cards nobody was actually editing. Identity
  swap (already how the diff stream detects change) is enough of a signal.
- **I-2 — sibling renewal stays inside the writing project.** A write in
  project `alpha` could previously renew the same holder's lease in project
  `beta`, bypassing per-project token isolation. Every sibling-renewal call
  site now passes the writer's own project.
- **I-3 — the bulk heartbeat (`POST /api/agents/:agent_id/heartbeat`) now
  requires `?project=` for a non-privileged (self) caller.** Without a scope it
  previously swept every project on the board; only a privileged credential may
  omit it for the intentional all-projects sweep.
- **I-4 — bulk-heartbeat privilege is derived from the credential, not the
  self-asserted `X-Agent-Role` header.** A per-project worker token could send
  `X-Agent-Role: admin` and pass the old check; it now uses the same
  credential-derived `caller.privileged` flag destructive ops already use
  (exported as `store.callerIsPrivileged`).
- **I-5 — a holder PATCH's sibling renewals broadcast in the same tick.** They
  previously landed after `notify()` had already fired, so the sibling's new
  expiry only reached SSE clients on some later, unrelated mutation.
- **I-6 — a sibling-renewal failure can no longer fail (or half-commit) the
  caller's real write.** Each sibling is now renewed in its own try/catch
  inside `renewAllLeasesInner`; a failed save is logged and skipped, never
  thrown back through `appendLog`/`patchTask`/`applyClaim`.
- **I-7 — sibling renewals are tagged `renewed`, not a bare `updated`,** in the
  diff/audit/webhook stream (`lease_renewed_holder_write` / `lease_renewed_bulk`
  reasons), so they no longer masquerade as ordinary content edits.
- **I-8 — `lease_ms` validation rejects non-numeric-looking input** (a boolean,
  an array, a non-numeric string) with a 400 instead of silently coercing it —
  `lease_ms: true` previously coerced to `1` and clamped UP to the shortest
  possible lease, the opposite of what a malformed request should do. An empty
  `?lease_ms=` is now treated as absent rather than rejected.

### Added
- **`KANBAN_MAX_CLAIMS_PER_AGENT`** (E-2): caps how many active claims one
  agent may hold at once (0/unset = unlimited, unchanged default). A claim past
  the cap gets `409 { reason: 'claim_limit' }`. Privileged roles are exempt.
  `store.claimTask` now threads the authenticated `caller` through to
  `applyClaim` (previously silently dropped) so the cap-exemption check works
  the same way for `POST /:id/claim` as it already did for `next-claim`.
- **`last_progress_at`** (E-1): a new persisted field, set only by a write that
  targets that specific card (claim, log, PATCH) — never by a sibling-lease
  renewal. Answers "is this card actually moving" as a question distinct from
  "is the lease alive", which holder-write renewal otherwise conflates. Not
  yet surfaced in the UI or `/api/metrics` — see Follow-ups.

### Changed
- `renewAllLeases` (the bulk-heartbeat store function) now reuses
  `renewAllLeasesInner` instead of a duplicated copy of the same loop (C-2).
- `server/routes/agents.js` resolves its project scope through the shared
  `rawProjectScope` helper instead of re-implementing it inline (C-3).

### Follow-ups (reviewed, deliberately deferred)
- **E-3** — `assignTask` (operator assignment) does not yet accept `lease_ms`.
- **E-4** — the browser `useClaimCoordinator` hook still heartbeats one card at
  a time instead of adopting the bulk endpoint; its cancellation/lost-lease
  handling is delicate enough that this needs its own dedicated pass rather
  than folding into this fix.
- **E-5** — claim/next-claim responses don't yet report whether a requested
  `lease_ms` was clamped.
- `store.renewLease`'s non-holder check (`POST /:id/heartbeat`) still reads
  the self-asserted role header, the same pattern fixed in I-4 for the bulk
  endpoint — it predates v2.12.0 and is out of scope for this pass.
- `last_progress_at` has no UI treatment yet (a "no progress for Xm" hint).

### Quality gates
Server suite: 447 tests (67 suites) — 14 new tests in
`server/test/kanban.leasewindow2.test.js` covering I-1 through I-8 and E-1/E-2,
plus two `kanban.leasewindow.test.js` assertions updated for the new (correct)
unpinned-default and project-scope-required behavior. Client suite unchanged
(120 tests; no client logic changed beyond an additive `last_progress_at` type).

## [2.12.0] — 2026-09-25

Lease-window root-cause fix. Claimed tasks were being reclaimed to BACKLOG as
false alarms because (RC-1) every lease window was pinned to the one fixed global
TTL, and (RC-2) renewal was per-task, so an orchestrator holding N cards had to
make N heartbeat calls and any job longer than the TTL lost its lease.

### Added
- **Per-task lease windows.** `POST /api/tasks/:id/claim`, `/next-claim`, and
  `/:id/heartbeat` accept an optional `lease_ms`; the chosen window is persisted
  on the task as `claim_lease_ms` and every later renewal keeps it, so a 30-minute
  lease is no longer shrunk back to the 10-minute default by the next heartbeat.
  `KANBAN_MIN_LEASE_MS` (default 60000) and `KANBAN_MAX_LEASE_MS` (default
  7200000) clamp the request; a non-numeric/negative value is a 400.
- **Bulk lease renewal.** `POST /api/agents/:agent_id/heartbeat` renews EVERY
  active lease that agent holds in one call. A non-privileged caller may only
  heartbeat its own id (`403` otherwise); a privileged role may renew on another
  agent's behalf; `?project=` narrows the sweep. Lapsed leases are deliberately
  not revived.
- **Holder-write renews all.** A holder's `appendLog`, `patchTask`, or `applyClaim`
  also re-arms that holder's other leases (excluding the card just written), so
  ordinary progress keeps every held card alive. Disable with
  `KANBAN_HOLDER_WRITE_RENEWS_ALL` (default on).
- Notifier reclaim alerts gained a **Lease window** row.

### Changed
- `client/src/lib/claimCoordinator.ts` heartbeat scheduling now honours a task's
  own `claim_lease_ms`, falling back to the observed/configured window (stale
  300000 default corrected to 600000).

### Quality gates
Server suite: 433 tests (66 suites). Client suite: 120 tests. New coverage in
`server/test/kanban.leasewindow.test.js` (26 tests) plus `kanban.lease.test.js`
additions; the per-task window, bulk renewal, and holder-write gates were each
falsified (6/3/3 red) then restored byte-exact.

## [2.11.0] — 2026-09-25

### Added

- **Milestones / goals (opt-milestones).** Tasks carry an optional `milestone` grouping label.
  - `milestone` is a free-text label normalised by the shared `toMilestone()` helper in `server/task-identity.js` (a non-empty string is kept verbatim, everything else becomes `null`), settable at creation and via `PATCH` (so `{milestone: null}` clears it).
  - `GET /api/milestones` (project-scoped via `?project=`) rolls live cards up per goal as `{milestone, project, total, done, by_status, progress}` sorted by name. `client/src/components/Portfolio.tsx` renders a Milestones section and `TaskCard`/`TaskSheet` show a milestone chip.
- **Operator assignment (opt-operator-assignment).** A privileged caller can assign a task to a named agent, or release it, with `POST /api/tasks/:id/assign`.
  - Gate: `destructivePrivilege(caller)` → `403`; `404` for a missing task; the usual optimistic-concurrency guard.
  - Assign sets `assigned_agent` + a fresh lease and lifts a BACKLOG card to BUILDING (stamping `stage_owners.BUILDING`); `agent_id: null` releases the card back to BACKLOG; a non-string/blank id is a `400`. It appends an agent-log entry and persists before updating memory (KB-05). It deliberately bypasses the dependency gate and claim-contention check — an operator override is the point.
- **Outbound integration webhooks (opt-integration-hooks).** `server/webhooks.js` is a pure `store.onDiff` subscriber that POSTs a flat JSON envelope (`{event, kind, project, task_id, status, priority, milestone, actor, reason, timestamp}`) to every URL in `KANBAN_WEBHOOK_URLS`.
  - Optional HMAC-SHA256 signing (`KANBAN_WEBHOOK_SECRET`) sends `x-kanban-signature: sha256=<hex>`, `x-kanban-event` and `x-kanban-timestamp` headers. `KANBAN_WEBHOOK_EVENTS` filters by diff kind.
  - Delivery is fire-and-forget and fail-silent: a webhook outage is logged but never breaks a task mutation. No new dependency (global `fetch`).

### Changed

- `server/store.js` re-exports `toMilestone`; the `patchTask` allow-list and `serializeCard` carry `milestone`; `backfillLeaseFields` normalises it on read.

### Quality gates

- Server suite: **403 tests across 64 suites** (adds `kanban.optfeatures211.test.js`, 9 tests). Client suite: **120 tests** (adds the opt-features source-contract guard, 6 tests). Both new gates falsified and restored byte-exact.

## [2.10.0] — 2026-09-25

### Added

- **HMAC session tokens are now revocable (ENH-12).** Session tokens are stateless HMACs, so before this release a leaked or retired token stayed valid until its 24h expiry. Each token now carries a random `jti` (16 bytes hex) in its signed payload, and a new `POST /api/auth/revoke` endpoint lets the **holder** of a token revoke it immediately:
  - `server/sessionAuth.js` mints `jti` in `createSessionToken` (returned alongside `token`/`expiresAt`), checks a module-level `revoked` deny-list in `verifySessionToken` (an expired deny entry is pruned rather than rejected), and exposes `revokeSessionToken(token)`, `revokedSessionCount()`, `resetRevokedSessions()`.
  - `POST /api/auth/revoke` is auth-failure rate-limited, requires a valid session token (401 otherwise), and returns `{revoked: true, jti}` on success — or `400` for a legacy token that predates `jti` (those remain valid but irrevocable, preserving backwards compatibility).
  - Only the holder can revoke their own token; a static/project/admin token cannot be revoked this way (401).

### Changed

- **`server/store.js` split into focused modules (ENH-11).** The ~3.9k-line monolith is now a thin stateful core that re-exports from four new modules, so every existing importer keeps working unchanged:
  - `server/state-machine.js` — pure lifecycle: `STATUSES`, `VALID_STATUS_LIST`, `normalizeStatus`, `isValidStatus`, `VALID_TRANSITIONS`, `canTransition`, `canRoleTransition` (zero imports).
  - `server/task-identity.js` — `writeAtomic`, project/task id validation, `toBranch`, `defaultProjectName`, `normalizeProject`, `resolveProjectScope`, `gitRoot`, `jsonDataDir`, `backfillLeaseFields`.
  - `server/task-fields.js` — `PRIVILEGED_ROLE_SET`, `isPrivilegedRole`, `validatePriority`/`validateDependsOn`/`validateMetadata`, the length/byte caps, `priorityRank`.
  - `server/storage.js` — the `JsonStorage` and `GitYamlStorage` backends.
  - `store.js` re-exports every extracted symbol, so `store.X === module.X` identity holds (asserted by the new guard).

### Quality gates

- Server suite: **394 tests across 63 suites** (was 382/61; `kanban.revocation.test.js` +7, `kanban.modulesplit.test.js` +5).
- Client suite: **114 tests**. Both new server gates were falsified (revocation check neutralized → 2 red; a DONE→BUILDING transition added → 1 red) then restored byte-exact.

## [2.9.1] — 2026-09-25

### Fixed

- **Mobile layout: the board is usable on phone-width viewports.** An external review of the live board on iPhone/Safari found three rendering defects, all fixed:
  - **Header + filter chrome no longer crush the board (Issue 1, high).** Both the header (`App.tsx`) and the filter bar (`BoardFilters.tsx`) previously let every control free-wrap, producing ~10 chrome rows that left the board only ~150px tall. Below `md`/`sm` the secondary controls (agent id, token, help, Signal, theme, project picker, priority/assignee/sort, export, columns, metrics) now collapse behind a single `⋯` / `Filters` disclosure; only the title, the Board/Portfolio/About switch, the search box and the task count stay visible. Measured at 390px: chrome went **299px → 155px** and the board grew from 545px to **690px of an 844px viewport (~82%)**. Desktop is unchanged (controls inline, disclosure hidden from `md`).
  - **Column scroll-arrow buttons no longer overlap cards (Issue 2, medium).** The `‹ / ›` paging buttons were absolutely centred over the whole scroller and sat on top of card content in an `85vw` mobile column. They are now `hidden … md:flex`, so touch devices keep the native horizontal swipe + scroll-snap instead.
  - **Task-card IDs no longer collapse to 1–2 characters (Issue 3, medium).** The card header row now wraps and the badge group goes full-width on phones (`w-full … sm:w-auto`), so the id keeps a readable width (measured 285px for a real card id) instead of competing with the project/estimate/priority/status badges on one line.

### Added

- **Anonymous visit counter on the About page.** The hosted demo now shows a single visit count at the bottom of the About view (`client/src/lib/useVisitCount.ts`, counts the first page-view per browser session via the public `abacus.jasoncameron.dev` counter under its **own** namespace `agent-kanban.riazrahaman.com`). It is deliberately **not** per-visitor tracking: no cookies, no identifiers, no data beyond a counter. The About copy was updated to say so honestly — "local-first · headless-first · no accounts · no tracking · one anonymous counter" — replacing the previous absolute "zero telemetry" claim, and the FAQ answer was rewritten to match.

### Quality gates

- Server suite: **382 tests across 61 suites**, 0 fail. Client suite: **114 tests** (adds the mobile-disclosure / badge-stacking guards and the visit-counter guard). `npx tsc -b` clean; `vite build` clean; `make sec` clean; version lockstep (both manifests, both doc mirrors, this section) enforced by `kanban.version.test.js`.

## [2.9.0] — 2026-09-25

### Added

- **Persisted audit stream (ENH-04).** Set `KANBAN_AUDIT_LOG` truthy and every committed mutation appends one compact JSON line (`ts`, `kind`, `project`, `task_id`, `actor`, `reason` — never the whole task payload) to `<data-dir>/audit.jsonl`. New `GET /api/audit` reads it back newest-first with `limit` (capped 1000), `since`, `project` and `kind` filters, returning `{entries, count, enabled}`. Best-effort writes never break a mutation; reads are open like the other GETs.
- **Dependency auditing in CI (ENH-06).** The workflow now runs `npm audit --audit-level=high` for both server and client, and `.github/dependabot.yml` opens weekly npm + GitHub-Actions update PRs.
- **Browser smoke test (ENH-07).** `scripts/check-browser-smoke.mjs` seeds a worst-case fixture project (long unicode title, an unbreakable long id, many log entries) and drives a real headless Chrome over CDP to assert the board renders with cards, no page-level horizontal overflow and zero uncaught page errors. Runs on the 22.x CI leg beside the card-layout guard; a missing browser is a skip, not a failure.
- **Generated configuration reference (ENH-10).** `scripts/gen-config-reference.mjs` scans the source for `process.env.KANBAN_*` (plus `PORT`/`HOST`/`VITE_*`), fails if any var lacks a description, and writes `docs/CONFIGURATION.md`. A tracked root `.env.example` lists every variable. `server/test/kanban.config.test.js` guards the docs + example against drift.

### Changed

- **Vite 5 → 7 (SEC-06).** `client` now builds on Vite `^7.3.6` + `@vitejs/plugin-react` `^5.2.0`, resolving the dev-server advisories (both `npm audit` runs are now clean).

### Quality gates

- Server suite: 382 tests across 61 suites (adds `kanban.audit.test.js` and `kanban.config.test.js`). Client suite: 107 tests. `tsc -b`, `vite build`, `make sec`, the version test and the doc-mirror/table checks are green.

## [2.8.0] — 2026-09-25

### Changed

- **Diff events are now the default SSE mode (PERF-01).** `GET /api/events` previously re-sent the entire board on every mutation (a full snapshot per change — ~18 MB per event at 3000 tasks). It now streams per-task `task.<kind>` diff events by default; `?mode=snapshot` selects the legacy whole-board path and `?mode=diff` remains a no-op alias. A priming `event: tasks` snapshot is sent only when `?prime=1` (the client primes from its own `GET /api/tasks`). The `event: settings` stream now rides the same connection in **both** modes, so the client opens a single stream instead of two.
- **Client subscribes once, applies events locally.** `client/src/App.tsx` replaces `subscribeToEvents` + `subscribeToSettings` with a single `subscribeToBoard(applyDiff, applySettings)`: `applyDiff` upserts the local `tasks` array by `(project, id)` and drops a row on `removed`/`archived`, instead of replacing the whole array.

### Added

- **Optional append-only journal for JSON storage (PERF-02).** Set `KANBAN_STORAGE_JOURNAL=1` to append each mutation as a single line to `<partition>.journal.jsonl` instead of rewriting the whole project partition; the journal is replayed on load and compacted into the canonical file once it exceeds `KANBAN_JOURNAL_COMPACT_BYTES` (default 1 MB). Off by default — with the flag unset the on-disk layout is byte-identical to before.
- **Bounded inline logs/comments with sidecar spill (ENH-08).** `agent_logs` and `comments` now keep at most the newest `KANBAN_INLINE_LOG_CAP` / `KANBAN_INLINE_COMMENT_CAP` entries (default 50 each; `0` disables) inline, spilling older overflow to a per-task JSONL sidecar under `spill/<project>/`. A new `GET /api/tasks/:id/logs` returns `{inline, spilled_count, entries}` with `?offset=`/`?limit=`/`?include_spilled=1` paging.

### Quality gates

- Server suite: **371 tests** across **59 suites** (was 354/56; adds `kanban.performance280.test.js`, 17 tests).
- Client suite: **107 tests**; `tsc -b` and the production Vite build are clean.
- All three fixes falsified (neutralised → tests red → restored byte-exact).

## [2.7.0] — 2026-09-25

### Fixed

- **A project named `archive` is no longer invisible (BUG-06).** `listGitProjects` skipped any top-level directory literally named `archive`, which made a real git-backed project with that id vanish after a restart. The skip is removed; the archive sink never held a direct card file, so it is still excluded by the per-directory `.yml` check.
- **Dependency cycles and self-references are rejected (BUG-08).** `createTask` and `PATCH /api/tasks/:id` accepted a `depends_on` that referenced the task itself or closed a cycle, which could leave tasks permanently unclaimable. A depth-capped DFS now rejects self-references and transitive cycles with a 400 (dangling dependencies are still allowed — they simply never satisfy the gate).
- **A failed port bind no longer crashes the process (IMPL-01).** `startServer` attaches a `server.on('error')` handler, so `EADDRINUSE`/`EADDRNOTAVAIL` is logged and the boot promise rejects cleanly instead of surfacing as an unhandled `'error'` event and a restart loop.
- **Telegram alerts keep their critical rows under truncation (BUG-10).** A reclaim alert longer than Telegram's 4096-character limit previously had its tail chopped, dropping the reason, the holder, and the board deep link. The formatter now drops low-value rows first, protects the reason/holder rows, and always appends the board link last.

### Changed

- **Stale cross-repo storage fallback removed (IMPL-02).** `gitRoot()` and `jsonDataDir()` no longer default to a sibling `../../agent-based-investment/ops/kanban` path; unset `KANBAN_GIT_DIR`/`KANBAN_DATA_DIR` now resolve to an in-repo `server/data` with a one-time warning, so an unconfigured instance can never write into (or read from) another checkout.
- **Readiness endpoint added and wired into the deploy blueprint (ENH-05).** `GET /api/health/ready` returns 200 `{ready:true}` once the store is loaded and 503 otherwise; `render.yaml` now health-checks that path, so a platform won't route traffic to an instance that has not finished loading its store.
- **Deploy CORS origin now carries a scheme (BUG-11).** `render.yaml` references `RENDER_EXTERNAL_URL` rather than the bare `RENDER_EXTERNAL_HOSTNAME`, and `configureCors` normalises a scheme-less origin by prefixing `https://`; the `*`/empty rejections run against the raw value first.

### Quality gates

- Server suite: **354 tests across 56 suites** (adds `kanban.robustness270.test.js`, 25 tests; IPv6-less hosts skip the bind test instead of failing).
- Client suite: 107 tests. `tsc -b`, `vite build`, `make sec`, the version lockstep guard, and the doc-mirror parity check all pass.

## [2.6.0] — 2026-09-25

### Fixed

- **Empty or unrecognized purge filter no longer wipes the board (BUG-07).** `POST /api/tasks/purge` with `{filter:{}}` or a filter object containing only unrecognized keys previously matched every task in scope — an accidental "delete all". A filter must now include at least one recognized key (`status`, `project`, `assigned_agent`, `older_than_days`) or the request is a 400.
- **HMAC session proof is bound to role and project (SEC-03).** `POST /api/auth/session` previously verified the proof over the client nonce alone, so one captured proof could be replayed to mint a session for any role or project. The proof input is now `client_nonce:role:project`; role (403) and project are resolved before the proof check, so a proof minted for `(builder, alpha)` cannot be reused as `(admin, alpha)` or `(builder, beta)`.
- **Concurrent SSE streams are capped (SEC-05).** `/api/events` had no upper bound on long-lived streams. A module-level counter now caps concurrent connections via `KANBAN_MAX_SSE_STREAMS` (default 100; negative disables). Over-cap requests receive a 503 before any SSE headers are written.
- **Auth failures are rate-limited (ENH-09).** Failed authentication (401/403) on the mutation middleware and on the `/api/auth/session` + `/api/auth/stream-ticket` handshakes is now throttled per client IP via `KANBAN_AUTH_RATE_LIMIT_PER_MIN` (falls back to `KANBAN_RATE_LIMIT_PER_MIN`; inert when both are unset → existing deployments unaffected). Exceeding the budget returns 429 with `retry_after_ms`.
- **Log and comment inputs are validated.** `appendLog` and `addComment` now reject a non-string or whitespace-only `message` / `agent_id` with a 400 instead of silently storing an empty string.

### Changed

- **Constant-time token comparison consolidated (SEC-07).** The four per-module `tokensMatch` copies early-returned on length mismatch, leaking the secret's length. They are replaced by one shared `server/utils/constantTime.js` that folds the length difference into the accumulator and always iterates the longer input. `auth.js` re-exports it so existing importers are unchanged.

### Quality gates

- Server suite: **329 tests across 49 suites**, 0 failures (`node --test`).
- Client suite: **107 tests**, 0 failures; `tsc -b` + `vite build` clean.
- All four new guards falsified (each gate neutralized → its tests red → restored byte-exact).

## [2.5.10] — 2026-09-25

### Changed

- **About-page tour screenshots refreshed to the v2.5.9 board.** The six `client/public/landing/` shots dated from v2.5.0 (Sep 24) and no longer matched the product: the mobile shot still showed the pre-2.5.9 clipped toolbar (controls cut off after "All Assignees"), and none showed the reachable toolbar, the estimate chips, the custom column colours or the comment thread. All six were recaptured against a v2.5.9 build — board, project picker, task sheet (now with a two-entry comment thread), portfolio, dark theme, and a mobile shot that shows the fixed toolbar. No code changed.

### Quality gates

Server suite: 300 tests across 43 suites. Client suite: 107 tests. `tsc -b`, `vite build`, `make sec`, the version lockstep test and the doc-mirror parity check all pass.

## [2.5.9] — 2026-09-25

### Fixed

- **Mobile: the filter toolbar controls were unreachable on a phone.** At a 390px viewport the toolbar's inner control group (`Sort`, `Export`, column colours, `Metrics`) laid out 720px wide, did not wrap, and was clipped by the parent `overflow-hidden` board column. `elementFromPoint` at each control's centre returned `null`, so the controls could not be tapped at all — the board looked functional but those four controls were dead. Each of them was below the fold of a horizontally-scrolling row with nothing to scroll it, which is why the screenshot showed a toolbar that simply stopped after "All Assignees". The control group is now allowed to shrink (`min-w-0`) and wrap, selects clamp to `max-w-full`, and the toolbar is usable at every width from 360px up.
- **Mobile: the header consumed a fifth of the viewport.** The header wrapped to four rows (158px on a 390x844 phone) with a trailing row holding only the theme toggle. Padding and row gaps are tightened on phones (`py-2`, `gap-y-1.5`), the title scales down (`text-base sm:text-lg`), and narrower phone input widths let the theme toggle join the input row. The header now folds to ~118px on a 390px phone (and 49px on desktop, unchanged).
- **Tap targets in the toolbar and header were below the 30px touch floor.** Every bordered toolbar control and header button/input now carries `py-1.5` on phones (≥30px tall) while `sm:py-1` preserves the denser desktop rhythm.

### Added

- `client/src/lib/mobileToolbar.test.mjs` — a 5-test source-contract guard asserting the shrink-and-wrap contract (no rigid non-shrinking control row, `min-w-0` + `flex-wrap` on the control group and root, `py-1.5` touch padding on every bordered control, `max-w-full` on each select, compact header rhythm + scaled title). All five assertions were falsified against the pre-fix code before being accepted.

### Quality gates

Server suite: 300 tests across 43 suites. Client suite: 107 tests. `tsc -b`, `vite build`, `make sec`, the version lockstep test and the doc-mirror parity check all pass.

## [2.5.8] — 2026-09-24

### Fixed

- **BUG-03 — `createTask` was a side door around the claim contract.** Any token holder could create a task directly in `BUILDING`, `IN_REVIEW`, `IN_TEST` or `DONE`, skipping the role gate, the dependency gate and the entire claim/lease lifecycle — fabricating completed work or floating work nobody owned. Creating a task in one of those work states now requires a privileged credential (`403` otherwise). `BACKLOG` (the normal create status) and `BLOCKED` (a parking state and a bulk-import target) stay open to unprivileged creation.
- **BUG-04 — caller-supplied `assigned_agent` produced unclaimable orphans.** `createTask` took `assigned_agent` straight from the body and never joined it to a lease, so a `BACKLOG` card could look assigned while the contention check rejected every real claimer with `409` forever. Ownership is now written **only** by `POST /claim`; a body-supplied owner is ignored at create.
- **SEC-04 — forgeable audit provenance at create.** `stage_owners`, `agent_logs` and `comments` were accepted verbatim from the create body, letting a caller fabricate a review history for work nobody did. They now always start empty and are written only by real transitions and real endpoints.
- **BUG-05 — unbounded / silently-coerced create fields.** `depends_on` as a bare string was silently dropped to `[]`; a non-object `metadata` was silently swallowed into `{}`; a 90 000-character title was accepted. `depends_on` must now be an array of non-empty task ids, `metadata` a plain object of at most 8 000 bytes, and `title`/`description` are capped at 200 / 20 000 characters. The same shape rules apply on `PATCH`.

### Changed

- `store.createTask(data, project, { caller })` now takes the authenticated caller; the `POST /api/tasks` route threads `req.caller` through so the status privilege check is derived from the credential (not a client-asserted role header).

### Quality gates

- Server suite: **300 tests across 43 suites** (adds `kanban.createinput.test.js`, 14 tests). Client suite: 102 tests. Each of the four new gates was falsified (neutralized → tests red → restored byte-exact) before release.

## [2.5.7] — 2026-09-24

### Added

- **Optional read authentication (ENH-01).** `KANBAN_READ_AUTH=token` now gates every read (GET + SSE) behind a credential; unset/empty/`off`/`0`/`false` keeps reads open, so existing deployments are unchanged. When enabled, a read must present either the usual bearer token or a short-lived stream ticket. Liveness probes (`/api/health`, `/healthz`) stay open for platform healthchecks and the client's version chip.
- **Single-use stream tickets for `EventSource`.** `EventSource` cannot set request headers (and the long-lived token must never go in a URL), so a new `POST /api/auth/stream-ticket` (token-gated) mints a 60-second, single-use HMAC ticket bound to a role + project. The SSE client presents it as `?ticket=` and re-mints on every (re)connect; a ticket's `jti` is recorded at mint time and deleted on first verification, so a replayed or leaked ticket is inert. Signed with `KANBAN_AUTH_SECRET` when set, else the global `KANBAN_AUTH_TOKEN`.
- **Client support.** Read fetches now send the stored bearer token, and `subscribeToEvents`/`subscribeToSettings`/`subscribeToDiffs` mint a ticket before opening their `EventSource`.

### Quality gates

Server suite: 286 tests across 43 suites, 0 failures (new `kanban.readauth.test.js`: 8 tests covering open-by-default reads, gated reads, the always-open health probe, ticket issuance, single-use consumption, gated-vs-open SSE, ticket-bound bookkeeping and flag parsing; read gate falsified by neutralizing it — 3 red — then restored byte-exact). Client suite: 102. `tsc -b`, `vite build`, `make sec`, version lockstep, doc-mirror parity and markdown-table checks all green.

## [2.5.6] — 2026-09-24

### Added

- **Soft-delete trash sink + restore (ENH-03).** `DELETE /api/tasks/:id` and the default `POST /api/tasks/purge` no longer destroy data — they park the task (stamped `deleted_at`/`deleted_by`, version bumped) in a per-project `trash/` sink beside the archive, on both the JSON and git backends (git cards are parked as plain untracked YAML under `<root>/trash/<project>/` so history stays clean). New endpoints: `GET /api/tasks/trash` (lists the sink, project-scoped), `POST /api/tasks/trash/:id/restore` (returns the card to BACKLOG with owner/lease/stage-owners cleared, a `restored_at` stamp, an agent-log entry, and a fresh claimable state), and `DELETE /api/tasks/trash/:id` (admin-only permanent removal from the sink).
- **True permanent purge preserved.** `POST /api/tasks/purge` with `{ "hard": true }` bypasses the sink for irreversible deletion.
- **Retention sweep.** `KANBAN_TRASH_DAYS` (default 30; 0/negative disables) hard-deletes sink rows older than the window, anchored on `deleted_at || updated || created_at`; the sweep runs on the existing archive-sweep cadence (GET /tasks, /archive, /metrics all sweep first) and trash survives service restarts via `loadStore()`. A trash row whose id collides with a live card cannot be restored (409).

### Quality gates

Server suite: 278 tests across 42 suites, 0 failures (new `kanban.trash.test.js`: 8 tests covering soft-delete parking, restore, project scoping, restore-conflict, hard delete, hard purge, restart persistence and retention off-switch; restore path falsified by stubbing then restored byte-exact). Client suite: 102. `tsc -b`, `vite build`, `make sec`, version lockstep, doc-mirror parity and markdown-table checks all green.

## [2.5.5] — 2026-09-24

### Added

- **Backups wired into the deploy blueprint (ENH-02).** `render.yaml` now sets `KANBAN_BACKUP_ENABLED=1`, `KANBAN_BACKUP_INTERVAL_MS=600000` (10 min) and `KANBAN_BACKUP_KEEP=10` so the Render deployment snapshots `/data` on a schedule (Railway users set the same three variables in the dashboard — `railway.json` cannot declare env vars).
- **Backup status in `GET /api/health`** — a new `backup` block reports `{enabled, running, interval_ms, keep, backup_root, backup_count, last_backup_at}` so operators can see at a glance whether snapshots are being taken and how fresh the newest one is.
- **Restore tooling + runbook** — new `scripts/restore-backup.mjs` (`<snapshot-dir> --into <data-dir> [--dry-run]`) copies a snapshot over the data tree (refusing empty/missing snapshots), and `docs/RESTORE.md` documents the full procedure: verify via the health `backup` block, copy snapshots off the volume nightly (same-volume snapshots protect against corruption, not volume loss), restore with the script, restart, verify.

### Quality gates

Server suite: 270 tests across 41 suites, 0 failures (adds backup-status and health-backup-block coverage to the existing backup suite). Client suite: 102. `tsc -b`, `vite build`, `make sec`, version lockstep, doc-mirror parity and markdown-table checks all green.

## [2.5.4] — 2026-09-24

### Fixed

- **Field-type validation on create and patch (BUG-02, external review).** `createTask` accepted a non-string `title` (silently HTML-escaped into an empty string) and a non-string `priority` (stored verbatim) — the stored shape crashed the board's `filterTasks` client helper (`toLowerCase` on a non-string) and blanked the whole board above the ErrorBoundary. Both write paths now validate: `title` must be a non-empty string, `description` a string, and `priority` one of `low|medium|high` (case-insensitive, normalised to lowercase; absent defaults to `medium`). Violations return `400` with an explicit message. New suite `server/test/kanban.fieldtypes.test.js` (10 tests), falsified by neutralising the guards (4 tests red) and restoring byte-exact.

### Quality gates

- Server suite: 268 tests across 41 suites, 0 fail (adds 10 tests).
- Client suite: 102 tests, 0 fail (unchanged).
- `tsc -b`, `vite build`, `make sec`, banned-pattern grep, version lockstep, mirror parity, markdown table integrity, and the version-bump guard all pass.

## [2.5.3] — 2026-09-24

### Changed

- **Dark theme matched to riazrahaman.com.** The dark palette is now a
  green-tinted charcoal (`--bg #1b211d`, `--surface #252d27`) with a brighter
  sage `--muted #b4beaf` (8.5:1 on bg, up from 5.84:1) and fully visible
  hairlines (`--line #445047`, previously an alpha-white that read as
  invisible). Semantic state tokens (up/down/warn/block/live/test) are
  unchanged and all clear WCAG AA on the new surface tones. The two sites now
  read as one product family in dark mode.

### Quality gates

- Server suite: 258 tests across 41 suites, 0 fail (unchanged).
- Client suite: 102 tests, 0 fail; `tsc -b` clean; production build clean.

## [2.5.2] — 2026-09-24

### Fixed

- **SEC-01 — purge cross-project scope bypass.** `purgeTasks` clamps its scope
  to the caller's authorized project: an unscoped purge now only reaches the
  default project (previously it swept EVERY project), and a `filter.project`
  that disagrees with the `?project=` scope is rejected with 403 rather than
  silently widening the blast radius. `deleteTask` gained the same scope clamp
  (defense-in-depth per the Reviewer) so a composite `project:id` path segment
  cannot address another project's card.
- **SEC-02 — destructive ops no longer trust the asserted role.** The
  `X-Agent-Role` header is caller-declared; any token holder could previously
  self-declare `admin` and purge everything. Destructive operations (task
  delete / bulk purge) now require `caller.privileged`, which the auth
  middleware derives from the **credential**: the `KANBAN_ADMIN_TOKEN` bearer
  or a session token whose server-issued role is privileged. Per-project
  tokens are by-convention worker credentials (functional roles such as
  builder/reviewer/tester stay assertable; privileged ops do not). Legacy
  single-token deployments keep their historical semantics unchanged.
- **BUG-01 — corrupt data file could be wiped.** `JsonStorage.load()` now
  fails closed: an existing but corrupt/unparseable data file makes
  `loadStore()` throw and `startServer` refuse to boot (the file is preserved
  for recovery), instead of starting empty and letting the next save overwrite
  the board. An absent file still boots normally as an empty board. The git
  backend's directory-level load failure also refuses boot now; per-card
  corruption is still skipped with a warning (git files are independent).

### Added

- 3 new purge/delete scope + privilege tests (`kanban.purge.test.js`) and a
  new `kanban.corruptfile.test.js` suite (5 tests) covering the fail-closed
  load behavior on both the JSON and git backends.

### Removed

- **Advisory WIP capacity badges** (the client-side `n/3` per-column limit
  guard shipped in v2.4.0). They were advisory-only (never server-enforced)
  and misread as a hard constraint; column headers now show the plain task
  count. Server behavior is unchanged.

### Quality gates

- Server suite: 258 tests across 41 suites, 0 fail (adds 8 tests; both new
  gates falsified and restored byte-exact). Client suite: 102 tests, 0 fail.
- `tsc -b` clean, `vite build` clean, `make sec` clean, banned-pattern grep
  clean, release-version guard 5/5, doc mirror parity IDENTICAL ×3.

## [2.5.1] — 2026-09-24

### Changed

- **About-page tour screenshots refreshed.** The six `/landing/*.png` screenshots in the in-app
  About view were still v2.2.0-era captures; they are re-taken against a seeded v2.5.0 board so
  they now show the filter/sort/export toolbar, priority badges, effort chips, WIP capacity
  badges, stage step numbers, the distinct violet IN_TEST accent, a custom BUILDING accent,
  the task sheet's comment thread, and both themes plus the 390px mobile layout. The board and
  task-sheet `TOUR_SHOTS` alt/caption text in `client/src/lib/aboutContent.ts` were updated to
  describe the new features.

### Quality gates

- Server suite: 250 tests / 39 suites (unchanged — no runtime code touched). Client suite:
  102 tests. `tsc -b` clean; `vite build` clean; mirror parity identical; tables clean.

## [2.5.0] — 2026-09-24

### Added

- **Custom column colors (per-project, server-persisted).** A new display-settings store
  (`/api/settings`, GET public / PUT token-gated) persists a per-project `column_colors`
  override, resolved as stock -> board default -> project override. The palette reuses the
  design system's 8 accent tokens (muted/live/warn/test/fail/pass/block/line) — raw hex never
  crosses the wire, so every choice keeps validated WCAG contrast. Both storage backends
  round-trip settings (JSON sibling file / git `settings.yml`). A "Columns" control in the
  filter toolbar opens a swatch popover with per-column picks and Reset-to-defaults; the SSE
  stream gained an `event: settings` push so an operator's save applies live in every open
  browser.
- **Task comments / discussion thread.** A new `comments[]` field on every task, written only
  through `POST /api/tasks/:id/comments` (mirrors `/logs`: agent_id + message required, §2.6 CAS
  guard, escapeHtml on write, one version bump, KB-05 persist-first). Deliberately separate from
  `agent_logs` — the machine audit trail stays clean. The task sheet now renders a Comments
  thread (oldest-first, entities decoded for display) with its own composer that shares the
  sheet's single Agent ID field. Comments are defaulted to `[]` on read for legacy records and
  round-trip through git cards.

### Changed

- README roadmap: items 1 (Ticket Details Panel) and 3 (Custom Column Colors) are now shipped
  and removed from the roadmap; the remaining opt-* backlog cards stay tracked.

### Quality gates

- Server suite: 250 tests across 39 suites (adds `kanban.comments.test.js` 7 tests and
  `kanban.settings.test.js` 9 tests, both falsified).
- Client suite: 102 tests (adds the column-colors contract, 8 tests).
- `tsc -b` clean, `vite build` clean, `make sec` clean, banned-pattern grep clean,
  version lockstep 5/5, mirror parity 3× identical, markdown tables clean.

## [2.4.0] — 2026-09-24

### Added

- **Search Bar & Quick Filters (`client/src/components/BoardFilters.tsx`, `client/src/lib/filterTasks.ts`)**:
  - Live substring search matching across task titles, IDs, descriptions, and branch names with instant filtering.
  - Multi-criteria quick filters: priority filter (`high`, `medium`, `low`), dynamic assignee selector populated from active/held tasks, and instant `Reset` action.
- **Work-In-Progress (WIP) Capacity Limits & Effort Sizing (`client/src/components/Column.tsx`, `client/src/components/TaskCard.tsx`)**:
  - Configurable WIP capacity limits on active columns (`BUILDING` cap 3, `IN_REVIEW` cap 3) with warning badges and limit violation banners.
  - Sizing & effort indicator badge (`⚡ <estimate>`) dynamically rendered from task metadata (`estimate`, `points`, `size`).
- **High-Impact Ticket Prioritisation & Clear Status Workflow Labels**:
  - Prominent high-priority card right-accent (`border-r-2 border-r-fail`) and priority badge chips.
  - Numbered workflow steps (`01 Backlog`, `02 Building`, `03 In Review`, `04 In Test`) for transparent visual flow.
- **Live Metrics Dashboard Summary (`client/src/components/MetricsDashboard.tsx`, `client/src/lib/dashboardMetrics.ts`)**:
  - Toggleable summary dashboard banner showing Total Tickets, Backlog, In-Flight WIP, Blocked, Completed, Average Cycle Time (derived from completed work), and Overdue/Stalled active tasks exceeding the freshness threshold.
  - The dashboard always summarises the WHOLE board scope — it is deliberately fed the unfiltered task list, so totals stay stable while filters narrow the board.
- **JSON Export (`client/src/App.tsx`, `client/src/components/BoardFilters.tsx`)**:
  - One-click JSON export with ISO datestamp for backing up and sharing board task states. (A paired import was considered and dropped: a browser-side merge into local state was invisible to the server and silently discarded by the next SSE snapshot — export remains, import awaits a server-backed design.)
- **In-Column Sorting (`client/src/lib/boardSort.ts`)**:
  - Explicit column-ordering control (`Sort: Priority | Recently Updated | Task ID`), persisted per browser (`localStorage kanban.sort`) and re-applied on every SSE snapshot. Priority sort ranks high → medium → low and keeps the server's recency order within a rank (stable sort); ties never jump.
  - This replaces the first-draft ▲/▼ move controls, which mutated only local state and were silently wiped by the next live update.
- **Double-Click Inline Title Editing**:
  - Instant inline title editing directly on cards with Enter/Blur persistence and Escape cancellation, backed by optimistic CAS version verification.
- **Distinct verification-stage colour (IN_TEST)**:
  - New `--test`/`--test-bg` violet token pair (light + dark, WCAG AA); `IN_TEST` cards now use the violet left-stripe and badge and the In Test column a violet top accent — previously `BUILDING` and `IN_TEST` shared the identical blue treatment and were indistinguishable at a glance.

### Quality gates

- Server suite: 234 tests across 37 suites, 0 fail. Client suite: 94 tests, 0 fail (adds `boardSort.test.mjs`, 8 tests; trust metrics self-check keeps the About page counts in lockstep with the real suite sizes).
- `tsc -b` clean; production bundle builds clean; `make sec` clean; visual-contract grep clean; version lockstep guard 5/5; `check-version-bump.sh` exit 0 (2.3.13 → 2.4.0); docs mirrors prose-identical; markdown tables clean.
- Future enhancements from the original recommendations file (Ticket Details Panel comments, operator assignment, custom column colours, milestones, integration hooks) are recorded in the README **Roadmap** section and as `opt-*` backlog cards on the live board; the two root handover files were removed.

## [2.3.13] — 2026-09-24

### Fixed

- **Legacy dirty `branch` values are now normalised on READ paths (issue #30).**
  The write paths (serializeCard / createTask / patchTask) all normalise `branch`
  through the shared `toBranch()` normaliser, but `backfillLeaseFields()` — the hook
  every storage backend's load path runs — normalised only `version`,
  `claim_expires_at` and `reclaim_count`. A legacy record with a dirty branch
  (`""`, whitespace-only, or a non-string) therefore re-emerged verbatim in every
  API response and, on the git backend, was re-serialised onto cards from memory on
  every save — so read and write disagreed forever. `backfillLeaseFields()` now
  applies the same normaliser on read: a usable string is kept verbatim (padding
  and all), everything else becomes `null`, and an absent key stays absent. The
  git-backend memory-vs-card divergence disappears with the same change, since
  cards re-serialise from the normalised memory value.

### Changed

- **Documentation sync.** Removed a stale out-of-order `## [Unreleased]` section from
  this changelog (the version-bump guard it described shipped inside v2.3.7);
  corrected stale test counts in `docs/PRESENTATION_NOTES.md` and the standalone
  one-pager (server 222 → **234**, client 68 → **77**; one-pager badge → v2.3.13).

### Quality gates

- Server suite **234 tests / 37 suites / 0 fail** (the branch suite gains 4 read-path
  normalisation tests, including the git-YAML card round-trip; falsified by
  neutralising the backfill normaliser — the suite went red and was restored
  byte-exact); client suite **77 tests / 0 fail** (About trust-metric guard now
  asserts 234); `tsc -b` and the production build clean.

## [2.3.12] — 2026-09-24

### Fixed

- **`PATCH` was a side door around the dependency gate.** `claimTask` and
  `nextClaim` refuse to start a task whose `depends_on` is not fully `DONE`
  (409 `dependency_unsatisfied`), but `patchTask` never checked the gate, so a
  caller could `PATCH {status:'BUILDING'}` a dependency-blocked card straight
  into an active stage — reaching a state the claim path would never grant.
  The transition is now gated inside `patchTask` for every move INTO an active
  stage (BUILDING / IN_REVIEW / IN_TEST), after the state-machine (409) and
  role (403) checks so those errors keep precedence, and the PATCH route
  forwards the same `reason` + `unresolved_dependencies` payload the claim
  route already emits. Transitions into DONE / BLOCKED / BACKLOG stay ungated:
  completion and unblocking are lock-internal moves, and a worker must never
  be trapped by its own dependency on the way out. Creating a task directly
  in an active stage remains deliberately ungated (the bulk-import path and
  the archive suite rely on it).

### Quality gates

- Server suite 230 tests / 37 suites / 0 fail (adds the KB-11b PATCH-gate
  describe: blocked PATCH 409 with the unresolved list, unblocked PATCH after
  the dependency is DONE, the ungated createTask path preserved, and the
  dep-free regression). Gate proven load-bearing by falsification — neutralising
  it turned exactly the blocked-PATCH test red. Client suite 77 / 0 fail.
  `make sec` clean; `tsc -b` and the production build clean.

## [2.3.11] — 2026-09-24

### Changed

- **Default claim TTL raised 300 s → 600 s** (`getClaimTtlMs`, `KANBAN_CLAIM_TTL_MS`).
  Measured production evidence: across 2,066 gaps between worker progress logs the
  median gap was 46 s but the p95 was 315 s, so a 5-minute TTL was reaping leases
  from live workers mid-build — 6.0% of heartbeating claims at 300 s versus 2.6% at
  600 s. Headless workers report progress with `POST /logs` and never call
  `/heartbeat`, so the lease was the only thing keeping the card alive.
- **Orphan grace decoupled from the TTL** (`getOrphanGraceMs`,
  `KANBAN_ORPHAN_GRACE_MS`). The grace default was "fall back to the claim TTL",
  which meant raising the TTL would have silently doubled the orphan window to
  10 minutes. The orphan grace now defaults to a fixed **300 s** — the two knobs
  answer different questions (how long a live worker may pause vs. how long an
  ownerless card may sit untouched).
- **A holder PATCH now extends the lease** (`patchTask`). Progress logs already
  extended the holder's lease (`appendLog`); a status transition did not, so a
  worker that only moved the card (the documented orchestrator flow) could lose
  its lease mid-flight. Any committed write by the lease holder — log, heartbeat,
  or status/field PATCH — now re-arms the full TTL. A non-holder write still never
  extends or steals the lease.

### Quality gates

- Server suite 226 tests / 36 suites / 0 fail (adds `lease hardening (v2.3.11)`:
  default-TTL probe, holder-PATCH extension, stranger/admin PATCH leaves the lease
  untouched; `kanban.notify.test.js` pins its own TTL so the default raise cannot
  drift its 6-minute sweeps). Client suite 77 / 0 fail. `make sec` clean; `tsc -b`
  and the production build clean.

## [2.3.10] — 2026-09-23

### Fixed

- **Stored HTML entities reached the user as visible noise.** The server escapes
  untrusted text on write (`escapeHtml`: `& < > " '`), but the client rendered
  the stored value verbatim, so a log saying "it's done" displayed as
  "it&#039;s done" — on cards, in the task sheet's title/description, in the
  agent-log panel, and in the signal rail. `client/src/sanitize.ts` (previously
  dead code) now carries `decodeStored`, mirroring `server/notifier.js`'s
  `DECODE_ORDER` with the same load-bearing invariant: the specific entities
  decode first and `&amp;` LAST, so a stored `&amp;lt;` decodes exactly once and
  can never become a real tag. Applied at every render site: `TaskSheet` title /
  description / log message, `TaskCard` title, `SignalRail` message + title.
  XSS-safe by construction: the decoded value is still rendered as a JSX text
  node, so `<script>` stays inert text; the server-side escape (the real
  defense) is untouched, and `kanban.test.js`'s XSS contract now asserts the
  decode wrapper is present alongside the `dangerouslySetInnerHTML` ban.

- **The agent-log panel read backwards.** `TaskSheet` sorted log entries
  newest-first, but the log is a narrative — entries are appended in
  chronological order, so the panel now reads oldest-first (writing order).
  The SignalRail "recent activity" feed is unchanged: it is a live ticker, where
  newest-first is correct.

### Quality gates

- Server suite **223 tests / 35 suites / 0 fail** (the XSS contract test now
  asserts the decode wrapper); client suite **77 tests / 0 fail** (adds the
  `sanitize.test.mjs` decode/round-trip suite and updates the responsive +
  About source-contract guards to the new call shape); `tsc -b` and the
  production build clean.

## [2.3.9] — 2026-09-23

### Fixed

- **2.3.8 regression: long task ids were squashed into a ~30px sliver.** The 2.3.8 fix
  put `overflow-wrap:anywhere` on the card's id `<span>`. That class lowers an element's
  **min-content size** — which is exactly why it was chosen (it stops a long token widening
  the lane) — but the span sits in the header's flex row (`justify-between`, `nowrap`) with
  `min-width:auto` and `flex-shrink:1`. With a near-zero min-content size the span absorbed
  nearly all the shrink: `init-agent-investment-advisor` rendered **30px wide × 176px tall,
  wrapping character-by-character over 11 lines** (`ini/t-/age/ntc/inv/est/men/t-/adv/iso/r`),
  against a normal card's 86px × 16px one-liner. 64 of 142 live cards had a multi-line header.

  Verified this was introduced by 2.3.8, not pre-existing, by reverting the class live:
  before, 3 cards wrapped (max 3 lines) with 1 row overflowing 55px; after, the overflow was
  gone but 3 cards squashed, one to 11 lines.

  The rule is now: **prose wraps, identifiers ellipsise.** Task ids, project slugs, agent ids
  and log agent ids are identifiers and must stay on ONE line — `min-w-0` + `truncate`, with
  the full value in a `title` tooltip, and their flex siblings pinned `shrink-0` so they cannot
  squeeze them. Titles, descriptions, log messages and raw error text stay wrapped with
  `overflow-wrap:anywhere`, which is where that class belongs.

  Corrected in `TaskCard.tsx` (header id, assigned agent, issues badge) and `TaskSheet.tsx`
  (id, project badge, assigned-agent badge, stage owners, log agent id, log timestamp).

- **CI gap that let the regression ship.** No unit test could catch it: asserting a className
  string cannot know how the browser lays that class out. Added
  `scripts/check-card-layout.mjs`, which drives a real headless Chrome over CDP, loads the
  built board, and measures **every** card's header-row height and id line count — failing if
  any card's header wrapped. It seeds its own worst-case fixture (the id that regressed plus a
  long unbreakable token) so an empty board cannot pass vacuously, and runs as a CI step after
  the client build.

### Quality gates

- The layout guard was verified **both ways**: against the reintroduced 2.3.8 code it fails
  naming `init-agent-investment-advisor` (`headerH=80px, idLines=5`); against the fix it passes
  across every card (≤26px, zero horizontal overflow).
- `responsive.test.mjs` now splits its 16 sites into prose vs identifier contracts, so a
  regression to either behaviour fails. Proved non-vacuous: reverting the id span to the 2.3.8
  classes fails it (72 → 70 pass / 2 fail).
- Server suite 223 / 0 fail; client 72 / 0 fail; production build clean; `make sec` clean.

## [2.3.8] — 2026-09-23

### Fixed

- **Long unbreakable tokens overflowed task cards and widened the board column.** A title
  carrying a slash-joined path with no break opportunity (e.g.
  `AOV_BUILD_PROGRESS/TEST_REPORT/HANDOVER/CLAUDE.md/CHANGELOG`) painted straight out of its
  card. Measured live at 1280px: the title `<p>` was 242px wide but overflowed by 278px, and the
  DONE lane's list was `clientWidth 286 / scrollWidth 543` — the column silently scrolled
  sideways. Length alone was never the cause: control titles of 45/52/79 characters with a
  longest token of 29 characters never overflowed.

  Fixed with `break-words [overflow-wrap:anywhere]`. `overflow-wrap:break-word` alone is
  insufficient — only `anywhere` also shrinks the element's *min-content* size, which is what
  stops a token from forcing its flex parent wider. The card's id `<span>` proved load-bearing,
  not cosmetic: with only the title fixed, the lane still overflowed `321` vs `286`, because a
  different card's header row (id span + project badge) shrank its flex child to min-content.

- **The same defect at 10 further render sites, found by a codebase-wide sweep.** The whole
  task-detail drawer was affected, not just cards. Overflow measured against the parent's
  content-box edge, before → after (px painted past the parent):

  | site | before | after |
  |---|---|---|
  | `TaskSheet` id span | 213 | −6 |
  | `TaskSheet` title | 405 | −5 |
  | `TaskSheet` project badge | 81 | −9 |
  | `TaskSheet` assigned-agent badge | 81 | −9 |
  | `TaskSheet` description | 270 | −9 |
  | `TaskSheet` stage owners | 99 | −6 |
  | `TaskSheet` log agent badge | 121 | −87 |
  | `TaskSheet` log message | 205 | −8 |
  | `TaskCard` assigned agent | 266 | −4 |
  | `ErrorBoundary` error message | 336 | −2 |

  Applied **per site**, not as a global CSS rule. A systemic rule was measured and rejected: it
  fixed the targets but also re-wrapped unrelated elements, breaking the `BACKLOG` status badge
  mid-word (19px → 34px). A global rule cannot distinguish a leaf text node from a layout
  container. Per-site produced **0 geometry diffs** on normal content (171-element whole-tree
  diff).

  Deliberately not changed: the metadata `<pre>` (already `overflow-auto`; wrapping would
  reformat the JSON) and every `truncate` site (`white-space:nowrap` wins over `overflow-wrap`,
  so they stay ellipsised — verified: 7/7 still nowrap + ellipsis, none gained wrapping).

- **Board lanes rendered in raw array order, not recency order.** A lane draws top-to-bottom in
  the order the API returns, so "what just moved" sat wherever the record happened to land — the
  DONE lane opened on a day-old smoke test. `getTasks()` now orders by `updated` descending (the
  key stamped on create and on every mutation), falling back to `created_at`, with records
  carrying neither sorting last rather than throwing. Sorted on a **copy**: `tasks` is the live
  array the store mutates, and an in-place sort would have reordered the store's internals on
  every read. Verified against a live server (seed A,B,C,D then touch A): `D,C,B,A` → `A,D,C,B`,
  stable across repeated reads.

### Fixed (tooling)

- **The client test-count guard could not see node:test subtests.** `about.test.mjs` counted
  top-level `it(`/`test(` declarations with a line-anchored regex, so a nested
  `t.test(...)` subtest — which the runner *does* execute and count — was invisible. It counted
  68 while the runner executed 69, i.e. the About page displayed a stale number while the guard
  that exists to catch stale numbers reported green. The regex now allows a receiver
  (`(?:[\w$]+\.)?`), so the count matches the runner (server 223, client 72). This is the same
  defect class as the `203`-vs-`222` drift fixed in 2.3.7, one level down.

### Quality gates

- Server suite **223 / 0 fail**; client **72 / 0 fail**; production build clean; `make sec` clean.
- Both new guards proven non-vacuous by mutation: removing a wrapping class fails the responsive
  guard (72 → 70 pass / 2 fail); removing the recency sort fails the ordering test
  (223 → 222 pass / 1 fail).
- Live verification on a locally served production build with a hostile fixture: page overflow
  `0`, lane `clientWidth/scrollWidth` `286/286`, drawer scroller `441/441`.

## [2.3.7] — 2026-09-23

### Fixed

- **The About page's proof strip showed a stale test count.** It read `203 server tests` when the
  suite was 222. The 2.3.6 branch-integrity guard added 19 tests and a 24th file, pushing the real
  total to 222; the docs and one-pager were refreshed at the time but this one spot inside the app
  was missed.
- **The guard that should have caught it was not a guard.** `about.test.mjs` contained a test
  literally named *"the trust metrics report the real suite sizes (no stale counts)"* that asserted
  a hardcoded `'203'`. It checked that the number had not changed from the number it asserted — it
  could never detect drift, and passed for as long as the metric was wrong. It now counts the test
  declarations in `server/test/*.test.js` and `client/src/**/*.test.mjs` and compares the metric
  against that, so the next drift fails the build. Both counts also assert `> 0`, so a silent
  discovery failure fails loudly instead of passing vacuously.

### Changed

- **`docs/with-images/FILE_BY_FILE_EXPLANATION.md` re-synced with its twin.** The 2.3.6 pass updated
  `docs/FILE_BY_FILE_EXPLANATION.md` to 222 tests / 24 files but left the `with-images/` mirror on
  203 / 23, and did not add `kanban.branch.test.js` to its coverage list. Both files now agree.
- **`docs/HANDOVER_MULTI_PROJECT.md`** "last verified" line corrected from server 203/203 to 222/222.
- Version strings bumped to 2.3.7 in `SYSTEM_DESIGN_AND_ARCHITECTURE.md`, `USER_AND_OPERATOR_MANUAL.md`
  and their `docs/with-images/` mirrors.

### Quality gates

- Server suite 222 tests / 34 suites / 0 fail; client suite 68 / 0 fail; client status check pass;
  `make sec` clean; `tsc -b` and the production build clean. The About bundle hash changed
  (`index-DNuh978L.js` → `index-Dj-XYvTS.js`), confirming the metric reached the shipped artifact
  rather than only the source.
- While fixing this, the new counted test immediately caught a missing `readdirSync` import in its
  own first run — evidence it exercises real behaviour rather than passing trivially.

## [2.3.6] — 2026-09-22

### Fixed

- **`branch` no longer fabricated as `task/<id>`.** An absent branch was invented as a ref
  that does not exist in git, and orchestrator-created tasks could silently inherit a *stale
  branch belonging to a previously created task*. Because `branch` is rendered to a human in
  reclaim alerts, a lease-expiry notification could advertise a branch that does not exist, or
  someone else's branch. Both sites are now pinned to the caller's own value, `null` when absent.
- **The PATCH path skipped normalisation.** `createTask` and `serializeCard` coerced blanks to
  `null` while the `patchTask` allow-list assigned verbatim, so the *same* task could report
  `"   "` or `123` over REST and persist it, yet read back as `null` from the git YAML card. All
  three write paths now call one shared exported `toBranch` so they cannot drift apart again.

  The rule, now a single definition in `server/store.js`: a string with non-whitespace content is
  kept **verbatim, untrimmed** (a ref is the caller's exact claim — `"  fix/padded  "` stays
  byte-for-byte as sent); everything else — absent, `null`, `""`, whitespace-only, and non-strings
  such as `123` — becomes `null`. `escapeHtml` is deliberately not applied to `branch`: it is a
  ref, not prose, and has never been HTML-escaped on any path.

- **Reclaim alerts omit the Branch row entirely when there is no branch**, rather than printing a
  dangling label.

### Added

- **Branch-integrity regression guard** (`server/test/kanban.branch.test.js`, 19 tests). It pins
  the invariant at every layer that matters — the HTTP API, both persisted sinks (JSON + git YAML
  card), and the notifier text a human actually reads — across hostile inputs including `""`,
  `"   "`, `"\t"`, `123`, `0`, `false`, `[]`, `{}`, and a `null`-vs-omitted distinction. The
  git-card cases run with `autoCommit: false`, so the suite stays hermetic.

### Known limitation

- **Existing records are not migrated.** Normalisation happens on *write*, not on *read*: a card
  written by an older build keeps its dirty value until something rewrites it. A pre-fix card
  holding `branch: "   "` or a fabricated `task/<id>` is still served verbatim by `GET`, and can
  still render a blank `Branch:` row in a reclaim alert. On a git-backed board an unrelated write
  re-serialises that card, so its card value becomes `null` while memory/REST still hold the raw
  value. Cleaning is a data operation, not a code one — patch the card (`PATCH {branch: null}`) or
  migrate the sink. Treat a branch as fabricated only when it exactly equals `task/` + **that
  task's own id**; a looser "starts with `task/`" rule destroys real refs.

### Quality gates

- Server suite **222 tests / 34 suites / 0 fail**; client suite 68 tests / 0 fail; `make sec`
  clean; `tsc -b` and the production build are clean. Verified on Node 20.x and 22.x via CI.

## [2.3.5] — 2026-09-21

### Changed

- **Documentation sync for the 2.3.4 reclaim fix.** The standalone one-pager
  (`docs/Agent_Kanban_Board_OnePager_v5.html`) was left behind by the 2.3.4 release: its nav badge
  still read `v2.3.3` and its proof strip still claimed **196** server tests. Both are corrected to
  `v2.3.5` and **203**.
- **`ONBOARDING.md` reclaim wording corrected.** It described an ownerless active task as
  normalized "the same way" as an expired lease, i.e. immediately. That is no longer true — the
  orphan grace window (`KANBAN_ORPHAN_GRACE_MS`, default = the lease TTL) now applies. The section
  says so explicitly, including that a status-only `PATCH` into an active stage is not instantly
  reverted.

### Quality gates

- Server suite 203 tests / 33 suites / 0 fail; client suite 68 tests / 0 fail; `tsc -b` and the
  production build are clean. Documentation-only change — no runtime code was touched.

## [2.3.4] — 2026-09-21

### Fixed

- **Reclaim false-positives.** Two features added days apart contradicted each other:
  per-stage ownership (`a47a81d`) deliberately made `patchTask` write only `stage_owners`
  and leave `assigned_agent` as the lease holder, while orphan normalization (`a741d16`)
  then declared any *ownerless active* task "structurally stuck, always reclaim" with no
  grace period. The documented orchestrator flow enters a stage with a status-only `PATCH`,
  so every card driven into `BUILDING`/`IN_REVIEW`/`IN_TEST` was reverted to `BACKLOG` by
  the next 30 s sweep (one live card was reclaimed 16 s after a write). Two changes:
  - **Orphan grace window** — `KANBAN_ORPHAN_GRACE_MS` (default = `KANBAN_CLAIM_TTL_MS`,
    i.e. 5 min): an ownerless active task is only normalized once it has been untouched
    for the window, anchored on `updated`, so any later write resets the clock. `0`
    restores immediate reaping. A genuinely abandoned orphan is still cleaned up.
  - **Holder progress-log extends the lease** — `appendLog` now renews `claim_expires_at`
    when the caller is the lease holder. Headless builders/reviewers report progress with
    `POST /logs` and never call `/heartbeat` (only the browser client does, every 5 s), so
    long builds were losing their lease at the TTL and being reaped mid-flight. A
    non-holder log never extends or steals the lease.

### Changed

- **`riaz` orchestration skill v1.2.1** (outside this repo, at
  `~/.agents/skills/riaz/SKILL.md`) — Stage B now enters an active stage by **claiming**
  (`POST /claim` writes owner + lease and promotes `BACKLOG → BUILDING`) instead of a
  status-only `PATCH`; added an explicit heartbeat cadence (every TTL/2) and a
  lease-loss recovery rule, and clarified that `expected_version` guards the CAS check
  but not the state machine.

### Quality gates

- Server suite 203 tests / 33 suites / 0 fail (was 196); new coverage in
  `kanban.orphan.test.js` (grace window, clock reset, opt-out) and `kanban.lease.test.js`
  (holder vs non-holder log). Falsification confirmed the new tests fail without the fixes.
- Client suite 68 tests / 0 fail; `tsc -b` and the production build are clean.

## [2.3.3] — 2026-09-21

### Changed

- **Documentation sync** — corrected markdown rendering and stale About copy; completed
  code-flow coverage for purge/delete/heartbeat/issues, `stage_owners`, project deep
  links, and `RECLAIM_FLOW`; corrected presentation counts; synchronized the HANDOVER
  living state and recommendations status.

### Quality gates

- Server and client release checks pass with the version guard validating this changelog
  section and the synchronized documentation version strings.

## [2.3.2] — 2026-09-20

### Changed

- **About page now tells the reclaim-alert story** — the in-app product
  overview explained the lease + reaper mechanism but never said that a human
  actually gets *alerted*. Added additively (no existing section removed):
  a fourth "why a normal board isn't enough" card for the silent-reclaim
  failure mode; a new **"What happens when an agent disappears"** code-flow
  subsection walking stalled heartbeat → `reapExpiredClaims` →
  `reclaimTaskInner` → `notify()` → `notifier.js` → Telegram, including the
  fail-silent delivery guarantee; and an FAQ entry documenting
  `KANBAN_TELEGRAM_BOT_TOKEN` / `KANBAN_TELEGRAM_CHAT_ID` and the
  off-by-default behaviour. The client regression guard was extended to cover
  all three (client suite 65 → 68 tests).
- **Documentation sync** — the User & Operator Manual §5.7 (and its
  `with-images` mirror) now describes the reclaim-alert subsection.

## [2.3.1] — 2026-09-20

### Changed

- **Onboarding guide** — `ONBOARDING.md` §7 ("Storage notes for the owner") now
  covers reclaim notifications: the two required env vars, the off-by-default
  behaviour, the delivery guarantees, and a pointer to the full setup
  walkthrough in the User & Operator Manual. Documentation only — no code or
  behaviour change.

## [2.3.0] — 2026-09-20

### Added

- **Telegram alerts when a task is reclaimed to `BACKLOG`** — when the lease
  reaper returns an idle task to `BACKLOG`, the server now posts a full-detail
  alert to a Telegram group or chat.
  - New `server/notifier.js` — a pure subscriber on the `store.onDiff` stream
    (`kind === 'reclaimed'`), covering both `lease_expired` (a dead agent) and
    `orphan_normalized` (an active task found with no owner). No mutation-path
    surface: the reaper's write has already committed before the alert is sent.
  - Full-detail HTML message: project, task id, title, priority + round, branch,
    dependencies, issues, a truncated description, reason, previous owner, lease
    expiry, last activity, reclaim count, per-stage owners, the last agent log
    entry, and a deep link back to the board.
  - **No new dependency** — the Bot API is a plain HTTPS `POST` using the global
    `fetch` already available on Node 20/22 (the CI matrix).
  - **Fail-silent delivery** — sends are fire-and-forget and wrapped, so a
    Telegram outage is logged (`[kanban notify] send failed: …`) and can never
    break a reclaim; the task still returns to `BACKLOG`.
  - **One message per task**, serialized with a configurable minimum gap and
    `429 retry_after` support, so a sweep reclaiming several tasks cannot trip
    Telegram's per-chat rate limit.
  - **Off by default** — inert unless both `KANBAN_TELEGRAM_BOT_TOKEN` and
    `KANBAN_TELEGRAM_CHAT_ID` are set. The token is server-side only and redacted
    from logs.
  - Config: `KANBAN_NOTIFY_EVENTS`, `KANBAN_NOTIFY_PROJECTS`,
    `KANBAN_NOTIFY_INCLUDE_DESC`, `KANBAN_NOTIFY_MIN_INTERVAL_MS`,
    `KANBAN_BOARD_URL`.
- **Deep-linkable project scope** — the client now honours `?project=<id>` on
  load, so a reclaim alert's link opens the board already scoped to that task's
  project (falling back to the persisted scope, then "all projects"). The query
  param is consumed and dropped via `history.replaceState`.

### Quality gates

- Server suite: 196 tests (33 suites) — adds `kanban.notify.test.js` (10 tests:
  config gating, event/project filtering, full-detail rendering, single-escape
  of stored entities, description truncation, one-send-per-reclaim end to end,
  a failing webhook never breaking the reclaim, no-op when unconfigured, and
  token redaction in logs).
- Client suite: 65 tests. `tsc -b` clean; `vite build` clean.
- Live end-to-end proof: a real server with a 2.5 s lease TTL delivered
  `[kanban notify] delivered 1 reclaim alert to telegram` and the task returned
  to `BACKLOG` with `reclaim_count` 1.

## [2.2.0] — 2026-09-19

### Added

- **About view: Architecture & code flow section** — the in-app About view gains
  an additive "Architecture & code flow" section that goes deeper than the
  capability list:
  - **The stack, in one table** — layer → choice → why → code location.
  - **What happens when an agent claims a task** — a step-by-step walk of the
    real `next-claim` path (route → auth middleware → `withMutationLock` →
    `dependencyGate` eligibility → `applyClaim` → persist-before-memory →
    SSE `notify`).
  - **Three safety layers around every write** — optimistic concurrency
    (`version` + `If-Match`), the deterministic state machine
    (`canTransition` / `canRoleTransition`), and lease ownership, with the
    persist-first footer.
  - **Six layers, top to bottom** — a compact mirror of the system-design
    chapter.
  - New data exports in `client/src/lib/aboutContent.ts` (`STACK_ROWS`,
    `CLAIM_FLOW`, `SAFETY_LAYERS`, `SAFETY_FOOTER`, `ARCH_LAYERS`,
    `ARCH_INTRO`), rendered by `client/src/components/About.tsx`. The section is
    mobile-first: the stack table collapses into labelled cards on narrow
    screens (verified at 360/390/1280).

### Changed

- **About trust strip** — corrected stale test counts from `181` server / `48`
  client to the real `186` / `59`.
- Docs synced: README, `docs/FILE_BY_FILE_EXPLANATION.md` (+ `with-images`
  mirror), and §5.7 of the User & Operator Manual (+ mirror) now describe the
  architecture section.

### Quality gates

- Server suite: 186 tests. Client suite: 65 tests (was 59; adds the
  architecture-content + additive-preservation guards in `about.test.mjs`).

## [2.1.2] — 2026-09-19

### Changed

- **Custom production domain** — the live board is now reachable at
  **<https://agent-kanban.riazrahaman.com>** (a custom domain on Railway, in
  addition to the `*.up.railway.app` hostname). Pointed the in-app About view's
  live-demo link (`ABOUT_LIVE_URL`), the README deployment section, `ONBOARDING.md`
  examples, the presentation notes, and the standalone one-pager at the new
  domain; the one-pager's stale `v1.0.0` badge was also corrected.

## [2.1.1] — 2026-09-19

### Changed

- **Documentation sync** — the in-app **About view** is now documented in the
  User & Operator Manual (new §5.7, plus the header switch relabelled
  "Board / Portfolio / About Switcher" in the UI diagram) and in the System
  Design & Architecture frontend table (new "Top-Level Views" row). The same
  edits were mirrored into the `docs/with-images/` copies.
- **Corrected stale test counts** — the docs now report the real figures:
  the server suite is 186 tests across 22 files (was listed as 151/17), and the
  new coverage is named (`kanban.host`, `kanban.orphan`, `kanban.purge`,
  `kanban.stageowners`, `kanban.version`). README and CHANGELOG server counts
  updated from 181 to 186.

## [2.1.0] — 2026-09-19

### Added

- **In-app About view** — a third top-level view alongside Board and Portfolio.
  It presents the product pitch (a headless-first state register for agent
  swarms), a curl walkthrough, a trust strip, the "why a normal board isn't
  enough" cards, the lifecycle walk, a capabilities table, a curated tour of
  screenshots served from `client/public/landing/`, an FAQ, and community CTAs.
  The header now shows a single segmented Board / Portfolio / About switcher,
  and the page reads the live server `version` so it can never show a stale one.
  Content is data-driven (`client/src/lib/aboutContent.ts`) and guarded by
  `client/src/lib/about.test.mjs`.

### Changed

- **Softer dark theme** — replaced the near-black dark palette
  (`--bg: #0c0d0f`) with a warm charcoal one (`--bg: #1a1b1e`, `--surface:
  #232428`) so the dark theme mirrors the cream light palette and reads as the
  same product. Text/state tints were lifted for warmth while keeping WCAG AA
  contrast. Defined solely in `client/src/index.css`.

### Quality gates

- Client suite: 59 tests (Adds the About-page source-contract + content tests.)

## [2.0.0] — 2026-09-19

The third hardening + feature round ("R3") plus the accessibility/UX work. This
is the first tagged release with the full operator surface (delete/purge,
per-stage ownership) and the custom, Safari-safe project picker.

### Added

- **Admin delete + bulk purge** — `DELETE /api/tasks/:id` and
  `POST /api/tasks/purge` (by `ids[]` or a `filter` of `status` / `project` /
  `older_than_days` / `assigned_agent`). Privileged-role gated (runner / system /
  human / admin), fully audited, persisted before memory is mutated.
- **Per-stage ownership** — each task now records `stage_owners`
  (`BUILDING` / `IN_REVIEW` / `IN_TEST` / `DONE` → acting agent), stamped on
  every real transition from the authenticated caller. Surfaced on the task card
  and in the task sheet. `assigned_agent` remains the lease holder.
- **Custom `ProjectPicker`** — replaces the native `<select>` with a keyboard-
  and ARIA-accessible listbox, fixing unreliable native dropdown behaviour in
  Safari.
- **Stale-scope auto-recovery** — if the saved project scope no longer exists on
  the board, the client resets to "all projects" and clears the bad key instead
  of showing an empty board.
- **Explicit empty state** — an empty board now explains what to do next rather
  than rendering blank.
- **`/api/health`** reporting `store_loaded`, task counts, listeners, reaper
  state, and the live version.
- **Presentation notes + live product tour screenshots** (`docs/PRESENTATION_NOTES.md`).

### Changed

- **Ownerless active tasks are normalized** — a task created directly in an
  active status with no owner is now reclaimed to `BACKLOG` by the reaper
  instead of being permanently stuck.
- **Bracketed IPv6 `HOST` values** (`[::]`) are normalized before `listen()`,
  fixing Railway deploys.
- **Mobile-friendly layout** — wrapping header, snap-scrolling columns
  (`85vw` below `md`), slide-over Signal Rail drawer, larger touch targets,
  `100dvh` handling.
- **Discoverable horizontal scroll** — edge fades + paging chevrons on the board.
- **Warm cream light palette** replacing the near-white light theme (WCAG AA).
- **Header help popover** explaining the agent-id and API-token fields.

### Fixed

- Stale project scope silently emptying the board.
- Native dropdown unusable in Safari.
- Ownerless `BUILDING` cards showing "unassigned" forever.
- Concurrent-write retry bug in the mutation lock (round 1 carry-over).
- Stored-XSS gap on task `issueId` (round 1 carry-over).

### Quality gates

- Server suite: 186 tests. Client suite: 59 tests. CI runs the full matrix on
  Node 20.x and 22.x.

## [1.0.0] — 2026-09-18

The second round ("round 2") — hardening + observability + security. The board
became deployable to a persistent host and gained a real operator surface.

### Added

- **HMAC session-token auth** (variant B) — `POST /api/auth/session` handshake
  issuing stateless, scoped, expiring bearer tokens, additive to static tokens;
  enabled by `KANBAN_AUTH_SECRET`.
- **`/api/health`** + `/healthz` alias (reports store reaper + counts).
- **Admin-token audit trail** — admin writes emit an auditable `admin_write`
  event.
- **Auth-failure logging** gated by `KANBAN_AUTH_LOG` (redacted).
- **CORS allow-list** as a comma-separated list via `KANBAN_ALLOWED_ORIGIN`.
- **Rate-limit headers** (`X-RateLimit-Limit` / `-Remaining`).
- **Opt-in periodic backup** of task data (`KANBAN_BACKUP_*`).
- **GitHub Actions CI** (`.github/workflows/ci.yml`) on push/PR to `main`.

### Fixed

- `next-claim` role smuggling — the claim role now comes from the authenticated
  caller, never a query parameter.
- `addIssue` stored-XSS (escapes `issueId`).
- Bracketed-host and client API-base deploy issues.

### Changed

- Incremental aggregate caching for `getMetrics` / `getProjectSummaries`.
- `React.memo` on `Column` / `TaskCard` + memoized grouping.

## [0.1.0] — 2026-09-18

The first round of review-driven fixes and the initial deployable build.

### Added

- Dark/light theme toggle (explicit choice beats OS preference, pre-paint).
- Horizontal scroll affordance on the board.
- Header version chip sourced from `/api/health`.

### Fixed

- Mutation-lock retry passing an error object into operations (race/corruption).
- Client hardcoded `localhost` API base (broke deployed UI).

## [0.0.0] — 2026-09-17

Initial system: strict `BACKLOG → BUILDING → IN_REVIEW → IN_TEST → DONE`
state machine (+ `BLOCKED`), role-based access control, process-local mutation
lock, lease-based ownership with a background reaper, pluggable JSON /
git-backed YAML persistence with atomic writes, and SSE push to the client.
