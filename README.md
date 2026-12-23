<div align="center">

# 🎯 Agent Kanban Board

**A local-first, real-time Kanban state machine for swarms of autonomous AI agents.**

Headless agents claim tasks, move them through a deterministic 8-state lifecycle
(`BACKLOG → READY → PLANNING → IN_PROGRESS → IN_REVIEW → VALIDATION → READY_TO_SHIP → DONE`, `+ BLOCKED`),
and append structured operational logs over a lightweight HTTP API. Human operators
watch the swarm live over Server-Sent Events — zero page refreshes, zero cloud,
zero telemetry.

[![Release](https://img.shields.io/github/v/release/riazrahaman/agent-kanban-board?label=release)](https://github.com/riazrahaman/agent-kanban-board/releases/latest)
[![CI](https://github.com/riazrahaman/agent-kanban-board/actions/workflows/ci.yml/badge.svg)](https://github.com/riazrahaman/agent-kanban-board/actions/workflows/ci.yml)
[![Tests](https://img.shields.io/badge/tests-2053%20passing-3fb950)](#development--verification)
[![License](https://img.shields.io/github/license/riazrahaman/agent-kanban-board?color=blue)](LICENSE)
[![Deploy](https://img.shields.io/badge/deploy-Railway-8b5cf6)](https://railway.app)

[Quickstart](#quickstart) ·
[Project Layout](#project-layout) ·
[State Machine & Role Ownership](#state-machine--role-ownership) ·
[Security & Authentication](#security--authentication) ·
[API Reference](#api-reference) ·
[Operator Manual](docs/USER_AND_OPERATOR_MANUAL.md) ·
[Architecture](docs/SYSTEM_DESIGN_AND_ARCHITECTURE.md) ·
[Orchestrator Skill](skills/kanban/SKILL.md)

<img src="client/public/landing/board.png" alt="Agent Kanban Board — live board with solo-run severity marks" width="100%">

**Agents drive the board over HTTP; operators supervise.** Severity dots (🟢 separation held ·
🟡 solo-run · 🔴 solo-run severe) show when one agent walked multiple stages of the same card —
the self-approval pattern made visible.

<sub>Everything runs locally on <code>localhost</code> — no accounts, no cloud, no telemetry.</sub>

</div>

> [!TIP]
> **Connecting a new client or project?** See [ONBOARDING.md](ONBOARDING.md) for the
> project-implicit model, per-role credential distribution, and a curl walkthrough.

Operators get rich supervisory tools: real-time substring search (task id, title, description, branch, assignee and, since v3.29.3, project name), multi-criteria quick filters, persisted column sorting, effort sizing badges, a live metrics summary dashboard and JSON export (both currently hidden in the UI, their code kept), and inline title editing. An optional, captcha-protected "Report a Bug/Request a feature" form lets any visitor send the board owner one private Telegram message straight from the UI (no card, no GitHub issue) — off by default; see [Enabling Report-a-bug](#enabling-report-a-bug).

---

## Project Layout

```
.
├── client/           Vite + React + Tailwind frontend (editorial-minimalist design system)
│   ├── public/landing/  Screenshots served to the in-app About view
│   └── public/media/    24-minute system walkthrough video & poster
├── DESIGN.md         The visual contract: tokens, typography, components, bans
├── skills/           Bundled agent skills — skills/kanban/SKILL.md is the orchestrator protocol
├── server/           Node/Express API with atomic JSON & git-backed YAML storage
├── docs/             System design, architecture, file reference, and operator manual
├── scripts/          test-agents.js — headless multi-agent workflow demo
├── .github/          CI workflow for automated testing and builds
├── render.yaml       Render.com deploy blueprint (Node service + persistent disk)
├── railway.json      Railway deploy config (Railpack + healthcheck)
├── Makefile          Standard build, test, and security check targets
└── LICENSE           MIT License
```

---

## Quickstart

Requires **Node.js 20.3 or newer** (declared in `engines`; the Ask route uses `AbortSignal.any`).

### 1. Start the API Server

```bash
# From repository root
npm start   # = node server/server.js
```

`npm start` execs the server directly rather than wrapping it in a second npm
process, so `SIGTERM` reaches it and a `Ctrl-C` or a container stop is a clean
exit — the same invocation production uses (see [Deployment](#deployment)).

The REST API and Server-Sent Events stream run on `http://localhost:4000`. The default JSON store is local to this clone, so the server starts with no configuration. Read-only monitoring works immediately; configure `KANBAN_AUTH_TOKEN` before sending mutations. The optional git-backed YAML store is selected explicitly with `KANBAN_STORAGE_BACKEND=git` and `KANBAN_GIT_DIR=/path/to/cards`.

### 2. Start the Frontend Client

In a separate terminal:

```bash
cd client
npm install
npm run dev
```

Open `http://localhost:5173` in your browser to view the board. The header switches between the top-level views — **Board** and **About** (the third view, **Portfolio**, a cross-project rollup, still ships in the code but its header tab is currently hidden; un-comment its entry in `client/src/App.tsx` to bring it back). On desktop the board's filter row (search, priority/assignee/sort, severity, reset, columns) is docked into that same header: brand, tabs and project picker on the left, the filters in the middle, and task count, agent id, token, help and theme on the right. **About** is (the in-app product overview with the headless-first pitch, a 24-minute interactive system walkthrough video with chapter jump chips, an architecture & code-flow walkthrough — the stack, the next-claim path through the code, the three safety layers around every write — plus the reclaim-alert path and live screenshots).

### 3. Drive It With the Orchestrator Skill

The repo bundles an opencode skill at **`skills/kanban/SKILL.md`** — the strict orchestrator protocol that turns a coding agent into the board's admin: claim-first transitions, `?project=` scoping on every task path, `expected_version` optimistic locking, and builder / reviewer / tester dispatch. Each role uses **its own token, bound to that role in `KANBAN_PROJECT_TOKENS`** (`{"token":"…","role":"…"}`) — the server derives the caller's role from the credential, so a header cannot re-declare it. From v3.12.8 a credential may also bind **`agent_id`** (`{"token":"…","role":"builder","agent_id":"agent-7"}`), so the acting agent identity is derived from the credential too. It also documents the optional Telegram reclaim alerts (off unless `KANBAN_TELEGRAM_BOT_TOKEN` and `KANBAN_TELEGRAM_CHAT_ID` are set), the out-of-band signal for the lease-loss recovery path. Copy it into your opencode skill path to load it:

```bash
# project-local (gitignored) or global
cp -r skills/kanban .opencode/skills/kanban
cp -r skills/kanban ~/.config/opencode/skills/kanban
```

---

## State Machine & Role Ownership

The board enforces a strict lifecycle state machine and role-based permissions:

```
BACKLOG ──► READY ──► PLANNING ──► IN_PROGRESS ──► IN_REVIEW ──► VALIDATION ──► READY_TO_SHIP ──► DONE
              ▲           ▲              ▲             │              │              │
              │           │              └─────────────┴──────────────┴──────────────┘ (rejection/return)
              └───────────┴──────────────────────────────────────────────────────────── (unclaim/return)
```

- **`BLOCKED`** can be set from any state except `DONE`, and only by a privileged role (runner, system, human or admin). Regular agent roles cannot exit `BLOCKED` either (v3.30.0): leaving `BLOCKED` requires a privileged move or `POST /api/tasks/:id/unblock`. The previous state is not remembered: leaving `BLOCKED` is an explicit move to `BACKLOG`, `READY`, `PLANNING`, `IN_PROGRESS`, `IN_REVIEW` or `VALIDATION` (not straight to `READY_TO_SHIP` or `DONE`), by a role allowed to move a card into that state. When the last unfinished `depends_on` card of a `BLOCKED` card reaches `DONE`, the server moves the card to `READY` itself only for `dependency` or untyped blocks (`block_kind`), clearing owner and lease (unless `KANBAN_AUTO_PROMOTE` is off).
- **Reclaim circuit breaker & two-way Telegram control bot (v3.30.0):** after `KANBAN_MAX_RECLAIMS` consecutive reclaims (default `3`, `0` disables; per-card `max_retries` overrides), the reaper parks the card in `BLOCKED` with a typed `block_kind`, tracks `block_recurrences` / `block_escalated`, and emits `circuit_breaker_tripped`. An optional, fail-closed Telegram webhook (`POST /api/telegram/webhook`) supports read-only queries (`/status`, `/blocked`, `/stalled`, `/card`, `/logs`, `/metrics`, `/health`), safe actions (`/unblock`, `/block`, `/comment`, `/assign`, `/priority`, `/backup`, inline buttons, reply-to-alert comments), `/ask`, and an optional periodic digest (`KANBAN_TELEGRAM_DIGEST_INTERVAL_MS`).
- **PR completion contract, run ledger, handoff guard & scheduled wake (v3.31.0):** optional `completion_contract` (`OWNER/REPO` or PR URL) gates `READY_TO_SHIP → DONE` on exact-head GitHub CI (`KANBAN_GITHUB_TOKEN` for private repos, `409 pr_contract_failed` on failure); closed claims append additive summary rows to `task.runs[]` (spilled beyond 50 rows, rolled up as `runs_by_harness` in `GET /api/metrics`); `KANBAN_REQUIRE_HANDOFF_EVIDENCE` (or per-transition `require_handoff_evidence: true`) requires handoff notes or post-claim logs and `created_cards` verifies same-project IDs; `scheduled_until` parks unowned cards in `BACKLOG` (or `BLOCKED` with `block_kind: 'scheduled'`) lease-free until due.
- **Ask-the-Board chatbot upgrade (v3.32.0):** multi-turn `history[]`, `mode: 'short' | 'deep'`, deterministic zero-LLM fast-path (`server/askFastPath.js`), rule-first topic guard + optional `KANBAN_ASK_VERIFY_PASS=1` second pass + citation validation (`server/askGuard.js`), `AskDrawer` UI with `SafeMarkdown` rendering, and evaluation harness (`scripts/eval-ask.mjs`).
- **Illegal transitions** (e.g., jumping directly from `BACKLOG` to `DONE`) return `409 Conflict`.
- **Role Ownership Rules**:
  - **Planner**: Advances `BACKLOG → READY`, `READY → PLANNING`, `PLANNING → IN_PROGRESS`, or returns to `READY`.
  - **Builder**: Advances `READY → IN_PROGRESS` (via claim), `IN_PROGRESS → IN_REVIEW`. Cannot mark `DONE`.
  - **Reviewer**: Advances `IN_REVIEW → VALIDATION`, or returns `IN_REVIEW → IN_PROGRESS`. Cannot mark `DONE`.
  - **Validator / Tester**: Advances `VALIDATION → READY_TO_SHIP`, or returns `VALIDATION → IN_PROGRESS`. Cannot mark `DONE`.
  - **Releaser**: Advances `READY_TO_SHIP → DONE`.
  - **Runner / Admin**: May administer `BLOCKED` state transitions and orchestrate recoveries.
  - Roles are **server-enforced**. With role-bound `KANBAN_PROJECT_TOKENS` credentials (`{"token":"…","role":"builder"}`), the role comes from the credential that proved the request — an `X-Agent-Role` header that conflicts with the bound role is ignored and audited (`role_binding_mismatch`), and a `role` field in a PATCH body is rejected with `400`. Header-declared roles continue to work only for legacy unbound tokens (and browser sessions, whose roles are server-issued); the admin token derives `admin`. A missing role cannot pass a status transition; unauthorized role transitions return `403 Forbidden`.
  - **Agent identity is server-enforced too (v3.12.8, A7).** A credential may bind `agent_id` (`{"token":"…","agent_id":"agent-7"}`, optionally with a role). A bound identity wins over `X-Agent-Id`/body `agent_id`; a conflict is ignored and audited (`identity_binding_mismatch`), and sessions minted from that credential carry the same identity. On an unbound legacy credential the header is still honored, but a body `agent_id` alone is no longer identity for a non-privileged caller — send `X-Agent-Id`. The admin token and an UNBOUND privileged session may assert identity via header or body; a session minted from an identity-bound credential keeps that identity even when its role is privileged.
- **Claim Contention**: Only `READY` tasks can be claimed (`POST /api/tasks/:id/claim`). Once an agent claims a task, a second agent cannot claim or hijack it (`409 Conflict`) until released or expired. Claiming a `READY` task as builder automatically lifts to `IN_PROGRESS`; claiming as planner lifts to `PLANNING`.
- **Lease Custody Follows the Stage** (v3.21.0): `assigned_agent` is whoever currently holds the card. A legal transition by the expected stage worker transfers `assigned_agent` + a fresh lease window (reviewer at `VALIDATION`, tester at `READY_TO_SHIP`, releaser at `DONE`, planner at `PLANNING`, builder at `IN_PROGRESS`/`IN_REVIEW`); rejection and demotion edges release ownership so the card returns to the claimable pool. Privileged repair PATCHes never move the lease, with one exception (v3.24.0): a demotion INTO `READY` always clears `assigned_agent` and the lease, whoever makes it, so the card is claimable by any agent; `DONE` keeps its owner for attribution, and a heartbeat on a `READY` card is refused (`409 not_claimed`).
- **Harness Attribution (v3.22.0)**: agents send `X-Agent-Harness` (one of `claude`, `codex`, `agy`, `hermes`, `devin`, `pi`, `opencode`; `KANBAN_AGENT_HARNESSES` replaces the list). Cards record `stage_harnesses` next to `stage_owners`, a `last_actor: {agent_id, role, harness}`, and the role and harness on every caller-written log entry and (since v3.22.1) comment. A header sent twice with the same name is accepted (v3.22.1). A mutation with a harness outside the list gets a plain `400` listing the allowed values and writes nothing; reads ignore the header. `GET /api/tasks?harness=codex` filters the list, and a credential may bind `"harness":"codex"`. Cards show a `codex · builder` chip, and the board filters gain a harness select. See the [v3.22.0 changelog](CHANGELOG.md#3220---2026-12-10).
- **Browser Claim Coordinator (v3.21.1)**. Auto-claim waits for the current task snapshot and pauses during stream outages, identity mismatches, and permanent request errors. The coordinator keeps renewing held leases across project switches. Since v3.23.3 a card it owns that is already in `DONE` or `READY` is no longer heartbeated and does not block claiming, the bound agent id is the same string the server sees in `X-Agent-Id` (ids with no printable ASCII are refused), `409 claim_limit` and `429` back off (honouring `Retry-After`) and a `401`/`403` heartbeat pauses until the token changes, a lost lease is not picked up again from a stale stream copy, and rebinding aborts the old binding's in-flight requests. See the [v3.21.1](CHANGELOG.md#3211---2026-12-09) and [v3.23.3](CHANGELOG.md#3233---2026-12-17) changelog for the full list of fixes.
- **Event-Driven Deploy Drift (v3.23.0)**: `.github/workflows/deploy-drift.yml` runs when CI on `main` completes. A red CI opens the `ops` drift issue at once; a green CI does one non-blocking, close-only check and never waits for the deploy (Railway holds a deploy until every check suite on the commit finishes). A daily 05:17 UTC run replaces the old `*/30` cron as the safety net and closes the issue only when the in-app reason is `match`/`running_ahead`, the live version is at least `main`'s, and `main`'s tip CI is green. The in-app check now runs every 2 h by default (`KANBAN_DEPLOY_DRIFT_INTERVAL_MS=7200000`), with one recheck of a pending mismatch 60 s after the grace boundary. Since v3.23.1 a failure to file the issue on the safety-net run is a warning, not a red run (a red check suite on `main`'s tip could make Railway skip a waiting deploy; the CI-failure path stays fatal), and closing covers every open `Deploy drift:` issue. Since v3.23.2 an unknown `deploy_drift.status` or a health body that is not a JSON object is an `::error::` annotation plus a run-summary line, not a red run, and every payload value is reduced to one safe token before it reaches `$GITHUB_OUTPUT`, an annotation or an issue title. See the [v3.23.0](CHANGELOG.md#3230---2026-12-16), [v3.23.1](CHANGELOG.md#3231---2026-12-17) and [v3.23.2](CHANGELOG.md#3232---2026-12-17) changelog.

---

## Storage Backends

The board features pluggable persistence:

1. **Standalone JSON Storage**:
   - Persists all tasks in `server/tasks.json`.
   - Writes are atomic: writes land in a temporary file and atomically rename into place (`rename`), preventing corruption from crashes mid-write.
2. **Git-Backed YAML Storage**:
   - Enabled explicitly via environment variables:
     ```bash
     KANBAN_STORAGE_BACKEND=git
     KANBAN_GIT_DIR=/path/to/cards
     ```
   - Persists each task as an individual YAML card (`<ID>.yml`).
   - Automatically commits git transitions on disk (`ops(<ID>): kanban <STATUS>`), eliminating state drift between the board and version control.

   3. **Multi-Project Partitioning (§2.1)**:
   - Every task carries a `project` field (default `default`). Tasks are keyed internally by the composite `project/id`; two projects may share a short `id`.
   - The default project **reuses the legacy location** (`KANBAN_DATA_FILE` / `server/tasks.json`, or the flat git root), so single-project deployments are byte-for-byte unchanged with no migration.
   - A *named* project is stored separately: JSON at `KANBAN_DATA_DIR/tasks/<project>.json`, Git at `KANBAN_GIT_DIR/<project>/<id>.yml` and committed as `ops(<project>/<id>): kanban <STATUS>`.
   - Scope any request with `?project=` (or the `workspace_id` body alias on create, or the `X-Kanban-Project` header); composite ids of the form `atlas:task-1` are accepted on detail lookups. A blank or whitespace-only scope value in any of these places counts as absent (since v3.14.1), so it never overrides another channel.
   - `GET /api/projects` returns a per-project summary: `{ project, task_count, done_count, live_count, archived_count, updated }`.

   4. **Archiving & Storage Hygiene (§2.8)**:
   - `DONE` tasks whose `completed_at` (falling back to `created_at`/`updated`) is older than `KANBAN_ARCHIVE_AFTER_DAYS` (default `30`; set to `0` to disable) are moved to an archive sink (JSON `tasks/archive/<project>.json`, Git `archive/<project>/<id>.yml`) and tagged with `archived_at`.
   - The sweep runs at boot and lazily before list/archive reads; `GET /api/tasks/archive?project=` returns archived tasks. Archived tasks leave the live set but stay queryable.

### Environment variables

Variables marked † have more detail in the notes below the table. The complete generated list is in [docs/CONFIGURATION.md](docs/CONFIGURATION.md).

| Env var | Default | Purpose |
|---|---|---|
| `KANBAN_STORAGE_BACKEND` | `json` | `json` or `git`. |
| `KANBAN_DATA_FILE` | `server/tasks.json` | Default-project JSON file. |
| `KANBAN_DATA_DIR` † | `server/data` | Root for per-project JSON files and their archives. |
| `KANBAN_GIT_DIR` † | `server/data` | Git root for the `git` backend. |
| `KANBAN_GIT_COMMIT` | `true` | `false` disables auto-commit. |
| `KANBAN_STORAGE_JOURNAL` † | *(on)* | Append each JSON mutation to a journal instead of rewriting the whole file. `0` or `false` opts out. |
| `KANBAN_JOURNAL_COMPACT_BYTES` | `1048576` | Journal size (bytes) that triggers a compaction into the canonical partition file. |
| `KANBAN_INLINE_LOG_CAP` | `50` | Newest `agent_logs` entries kept inline per task; older ones spill to a sidecar JSONL under `spill/<project>/`. `0` = unbounded. |
| `KANBAN_INLINE_COMMENT_CAP` | `50` | Newest `comments` kept inline per task; older ones spill to the sidecar. `0` = unbounded. |
| `KANBAN_AUDIT_LOG` | *(off)* | Set truthy to append every committed mutation as one JSON line to `<data-dir>/audit.jsonl`, readable via `GET /api/audit`. |
| `KANBAN_DEFAULT_PROJECT` | `default` | Name of the implicit single-project. |
| `KANBAN_ARCHIVE_AFTER_DAYS` | `30` | Age after which `DONE` tasks archive (`0` disables). |
| `KANBAN_TRASH_DAYS` | `30` | Age after which soft-deleted tasks are permanently removed from the trash sink (`0` disables the sweep; trash rows persist until then). |
| `KANBAN_TELEGRAM_BOT_TOKEN`<br>`KANBAN_TELEGRAM_CHAT_ID` | *(unset)* | Both required to enable Telegram alerts when the lease reaper returns a task to `READY`. Off when either is unset. |
| `KANBAN_NOTIFY_EVENTS` † | *(all five)* | Which reclaim reasons and warnings send an alert. |
| `KANBAN_NOTIFY_PROJECTS` | *(all)* | Optional project allow-list for alerts. |
| `KANBAN_NOTIFY_INCLUDE_DESC` | `true` | Include a truncated task description in the alert. |
| `KANBAN_NOTIFY_MIN_INTERVAL_MS` | `1000` | Minimum gap between Telegram alerts. |
| `KANBAN_TELEGRAM_BACKUP_ENABLED` † | *(unset)* | Send a full daily backup of all board data to the Telegram chat. |
| `KANBAN_TELEGRAM_BACKUP_HOUR`<br>`KANBAN_TELEGRAM_BACKUP_TZ` | `3`<br>`Asia/Dubai` | When the daily backup is sent: 03:00 Abu Dhabi time (UTC+4, no DST) by default. Any IANA zone works. |
| `KANBAN_CLAIM_TTL_MS` | `600000` | Default lease window (10 min) used when a claim passes no `lease_ms`. |
| `KANBAN_MIN_LEASE_MS` | `60000` | Lower bound a requested `lease_ms` is clamped to (1 min). |
| `KANBAN_MAX_LEASE_MS` | `7200000` | Upper bound a requested `lease_ms` is clamped to (2 h). |
| `KANBAN_MAX_WAIT_MS` | `7200000` | v3.29.0: total budget for a chain of consecutive holder-declared waits (`POST /api/tasks/:id/logs` `wait`), counted from the first wait; each wait is clamped to it and further waits get `409 wait_budget_exhausted` (2 h). `0` disables declared waits (a `wait` is then a `400`). |
| `KANBAN_HOLDER_WRITE_RENEWS_ALL` | `1` | When on, a holder's log/PATCH/claim also re-arms all its other leases (scoped to the same project as the write). |
| `KANBAN_MAX_CLAIMS_PER_AGENT` † | *(unlimited)* | Cap on active claims one agent may hold at once. |
| `KANBAN_ORPHAN_GRACE_MS` † | `300000` | How long an ownerless active task may sit before it returns to `READY`. |
| `KANBAN_BOARD_URL` | *(hosted board)* | Base URL used in the alert's deep link (`?project=`). Default: `https://agent-kanban.riazrahaman.com`. |
| `KANBAN_READ_AUTH` † | `off` | Set to `token` to require a credential on every read. |
| `KANBAN_MASTER_PASSWORD` † | *(unset)* | Optional master password for card details. |
| `KANBAN_MAX_SSE_STREAMS` | `100` | Cap on concurrent `/api/events` streams. Over-cap requests get a 503 (before any SSE headers). A negative value disables the cap. |
| `KANBAN_MAX_SSE_STREAMS_PER_IP` † | `20` | Cap on concurrent `/api/events` streams per client IP. |
| `KANBAN_AUTH_RATE_LIMIT_PER_MIN` † | `60` | Failed auth attempts allowed per client address per window. `0` disables this limiter only; the master-password unlock and Ask-the-Board then use their own limit of 10. |
| `KANBAN_SESSION_NONCE_MODE` † | `required` | Session handshake proof mode. `legacy` accepts the old challenge-less proof. |
| `KANBAN_ADMIN_TOKEN` † | *(unset)* | Admin credential spanning every project; needed for destructive operations. |

**Notes**

- **`KANBAN_DATA_DIR`**: Root for `tasks/<project>.json` and `tasks/archive/<project>.json`. When unset, defaults to an in-repo `server/data` (with a one-time warning) — never a sibling checkout.
- **`KANBAN_GIT_DIR`**: Git root; `<project>/<id>.yml`, flat root used for default. Same in-repo default as `KANBAN_DATA_DIR`.
- **`KANBAN_STORAGE_JOURNAL`**: Since v3.16.0 each JSON mutation is appended to `<partition>.journal.jsonl` instead of rewriting the whole partition (on by default; `1` still works). Set `0` or `false` to opt out and restore whole-partition rewrites. Replayed on load; compacted into the canonical file past `KANBAN_JOURNAL_COMPACT_BYTES`. An existing data directory without a journal loads unchanged and the journal is created on the first write. Since v3.12.10 every journalled project is discovered at load (including named projects that have not compacted yet), an existing journal is replayed whatever the flag says, and a full save clears the journal, so switching the flag on or off neither loses nor replays writes. Since v3.14.0 which journal lines apply is decided by a generation counter recorded in the canonical file rather than by file timestamps (journals from earlier releases keep the timestamp rule); lines that loading ignores are folded into a new canonical file and the journal is moved aside to `<journal>.stale-<epochms>` with a warning, so a later write cannot revive a purged or superseded card. Each journal append and truncation is synced to disk, which bounds throughput to a few hundred writes per second on slow disks.
- **`KANBAN_NOTIFY_EVENTS`**: Default: `lease_expired`, `orphan_normalized`, `progress_stalled`, `stall_warning`, `lease_warning`. Which reclaim reasons alert, plus `stall_warning` (the early warning at 80% of a card's stall window, before any reclaim) and `lease_warning` (the same at 80% of a held card's lease window, before `lease_expired`). An operator who sets the list must add `lease_warning` to keep it.
- **`KANBAN_TELEGRAM_BACKUP_ENABLED`**: v3.17.0 — set truthy to send a full `.tar.gz` backup of ALL board data (every project, archive, trash, settings, journal; no board data stripped; the `.secrets/` master-unlock signing secret is never included) to the Telegram chat once a day. Needs the bot token + chat id above. Use a private chat.
- **`KANBAN_MAX_CLAIMS_PER_AGENT`**: Cap on active claims one agent may hold at once. A fresh claim past the cap gets a `409 claim_limit`. Privileged roles (runner/system/human/admin) are exempt.
- **`KANBAN_ORPHAN_GRACE_MS`**: How long an ownerless ACTIVE task may sit untouched before the reaper normalizes it to READY. Decoupled from the claim TTL (raising the TTL does not stretch this window). Anchored on `updated`, so any later write resets it. `0` reaps orphans immediately.
- **`KANBAN_READ_AUTH`**: Set to `token` to require a credential on every read (GET/SSE). `EventSource` cannot set headers, so browsers exchange their token for a 60 s single-use ticket via `POST /api/auth/stream-ticket` and append `?ticket=`. Tickets are typed and verified separately from session tokens (v3.12.10), so neither can stand in for the other, and a ticket carries the credential's bound `agent_id`. Unset/`off`/`0` keeps reads open. Health probes stay open; the absolute backup directory in the health `backup` block is shown only to callers authorised for all projects.
- **`KANBAN_MASTER_PASSWORD`**: Optional master password for **card details**. Unset: every reader gets full cards, as before. Set (12+ characters; startup refuses a value equal to any token or to `KANBAN_AUTH_SECRET`): the board stays publicly viewable, but `description`, `agent_logs`, `comments`, `metadata` and `GET /api/tasks/:id/logs` are served only to a caller with a board token or the master unlock. See [Security & Authentication](#security--authentication).
- **`KANBAN_MAX_SSE_STREAMS_PER_IP`**: Cap on concurrent `/api/events` streams per client IP (same 503). A negative value disables the per-IP cap; the global cap still applies. Keys on `req.ip`, so it depends on `KANBAN_TRUST_PROXY` being set correctly for your deployment.
- **`KANBAN_AUTH_RATE_LIMIT_PER_MIN`**: Default: `60` (or `KANBAN_RATE_LIMIT_PER_MIN` when that is set). Failed auth attempts (401/403) per client address per window on mutations, gated reads and the session/ticket handshakes. Failures over the limit are answered 429 (`retry_after_ms`, `Retry-After`) while valid credentials are still served; an address over 10× the limit is refused outright until the window ends. `0` disables this limiter only. Ask-the-Board and the master-password unlock read the variable too, each with its own counter and its own default of 10; `0` does not disable those, it puts them back on that default. Forwarding headers are ignored unless `KANBAN_TRUST_PROXY` is set.
- **`KANBAN_SESSION_NONCE_MODE`**: Session handshake proof mode (`required` is the default since v3.14.0). By default `POST /api/auth/session` needs a fresh single-use `server_nonce` from `POST /api/auth/challenge`. Only the exact value `legacy` accepts the old challenge-less proof (logged as a startup warning); any other value means `required`.
- **`KANBAN_ADMIN_TOKEN`**: Admin credential spanning every project. Destructive operations (delete, purge, trash restore/hard-delete) need it, or a privileged session, in every auth mode; a declared `X-Agent-Role: admin` is not enough. With only `KANBAN_AUTH_TOKEN` set and no admin token, those operations return 403 (startup warning). Must differ from `KANBAN_AUTH_TOKEN` and every token in `KANBAN_PROJECT_TOKENS`; the server refuses to start otherwise (the error names the variables, not the values).

---

## Security & Authentication

- **Authentication (A07)**:
  - Configure `KANBAN_AUTH_TOKEN=<secret>` in your environment; there is no default or fallback token.
  - Mutating endpoints (`POST`, `PATCH`, `PUT`, `DELETE`) require `Authorization: Bearer <token>` or `X-API-Token: <token>`. If the token is not configured, mutations fail closed with `503`.
  - Per-project isolation via `KANBAN_PROJECT_TOKENS`; each credential may be role-bound and/or identity-bound — `{"project":"tok"}` (legacy string), `{"project":{"token":"tok","role":"builder"}}` (one role-bound credential), `{"project":{"token":"tok","role":"builder","agent_id":"agent-7"}}` (role + identity bound, v3.12.8), or several under `{"project":{"credentials":[{"token":"…","role":"planner"},{"token":"…","role":"builder"},…]}}`. A bound role/identity is forced server-side; roles `runner`/`system`/`human`/`admin` can never be bound to a shared credential. `agent_id` must be 1-64 chars from `[A-Za-z0-9._@:/-]`; one token bound to two different agent ids across projects is rejected. An admin token (`KANBAN_ADMIN_TOKEN`) spans every project, derives the `admin` role, and is audited as `admin_write`. Under isolation mode (v3.3.0+), client tokens strictly isolate project listings (`GET /api/projects`), health probe metadata (`GET /api/health`), and task feeds (`GET /api/tasks`).
  - HMAC session tokens are available when `KANBAN_AUTH_SECRET` is set — clients negotiate a stateless 24h token via `POST /api/auth/challenge` (a single-use `server_nonce`) followed by `POST /api/auth/session` instead of holding a static secret; since v3.14.0 the challenge is required unless `KANBAN_SESSION_NONCE_MODE=legacy`. Sessions minted while presenting an identity-bound credential carry that `agent_id` too. See [ONBOARDING.md](ONBOARDING.md).
  - Identity is sent as `X-Agent-Id` + `X-Agent-Role`, lowercased, validated against `VALID_ROLES`. For migrated credentials the role and/or identity is conferred by the credential itself and a conflicting header is ignored/audited (`role_binding_mismatch` / `identity_binding_mismatch`); the headers only matter for legacy unbound tokens, and a `role` in the JSON body of a task request never supplies the role. A body `agent_id` alone is not identity for a non-privileged caller (A7) — use `X-Agent-Id`; the admin token and an unbound privileged session may assert via body or header; a session minted from an identity-bound credential keeps that identity.
  - Harness (v3.22.0): send `X-Agent-Harness: <name>` on every request. The name is lowercased and must be on the allowlist (default `claude,codex,agy,hermes,devin,pi,opencode`; set `KANBAN_AGENT_HARNESSES` to replace it). On a mutation an unlisted value is a plain `400` (not an auth failure); on a read it is ignored. Since v3.22.1 a header repeated with the same name (folded to `codex, codex`) is accepted; differing values stay a `400`. A credential may bind `"harness":"codex"`; the bound value wins and a conflicting header is audited as `harness_binding_mismatch`.
  - Credentials without an `agent_id` binding (legacy string tokens, `{"token":...}` entries, `KANBAN_AUTH_TOKEN`) take identity from the caller-declared `X-Agent-Id`. Startup logs how many such credentials exist (counts only). Set `KANBAN_REQUIRE_BOUND_CREDENTIALS=1` to reject writes from them with `403`; it is off by default.
  - HTTPS: responses carry `Strict-Transport-Security: max-age=31536000; includeSubDomains` only on secure requests (`req.secure`, which honours `KANBAN_TRUST_PROXY`); it is never sent over plain http.
  - Known trade-off: the browser client keeps its token in `localStorage`, so an XSS bug would expose it. The strict CSP is the mitigation; the auth model was not redesigned.
  - A request that names different projects across query (`project` / `workspace`), `X-Kanban-Project`, body (`project` / `workspace_id`) or a composite `project:id` path is rejected with `400`; blank values count as absent.
  - Read-only endpoints (`GET /api/tasks`, `GET /api/events`) remain open for non-blocking monitoring, but scope to authorized projects when `KANBAN_PROJECT_TOKENS` is active.
- **Master password for card details (optional)**:
  - **Not configured (`KANBAN_MASTER_PASSWORD` unset): nothing changes.** Every reader, anonymous included, gets full cards and can click a card to open its details.
  - **Configured:** the board is still publicly viewable (columns, titles, badges, assignee, counts, signal rail), but a caller that presents neither a board credential (project/shared/admin token, session, stream ticket) nor the master unlock receives the **summary shape** of every task: `description` is `""`, `agent_logs` and `comments` are `[]`, `metadata` keeps only `estimate`/`points`/`size`, `branch` and any other field are omitted, `activity` lists who/when for the latest log entries without their text, and `details_locked: true` marks the reduced shape. **The summary shape still contains free text**: `title`, `milestone`, the `issues` ids and short (32 characters or fewer) `metadata.estimate`/`points`/`size` values stay public, so do not put anything confidential in a card title or milestone. This holds on `GET /api/tasks`, `/api/tasks/:id`, `/api/tasks/archive`, `/api/tasks/trash` and on every `/api/events` frame (prime, snapshot and diff); `GET /api/tasks/:id/logs` answers `403 details_locked`. Agents that send a valid token see full data exactly as before. While the feature is on, task reads carry `Cache-Control: private, no-store` and `Vary: Authorization, X-API-Token, X-Kanban-Unlock`, so a shared cache can never hand an unlocked body to an anonymous reader.
  - **Unlocking in the browser:** type the master password into the header's token box. The browser asks the server once (`POST /api/auth/unlock`, password in the JSON body, never in a URL) and receives a 12-hour unlock token; it stores only that token (`localStorage`, `kanban.unlock`), never the password, sends it as `X-Kanban-Unlock` on reads and exchanges it for a single-use stream ticket for SSE. **The box only keeps a value the server recognises:** the master password becomes an unlock, a valid board credential is stored as the API token, and anything else (a typo of either) is not stored or sent anywhere; the box marks it "Not recognised: not saved". This holds with no master password configured too: a mistyped API token is "Not recognised: not saved" rather than stored. A token stored by an earlier build that the server does not recognise is removed on the next load. Lock again from the header's "i" help.
  - **Token and key design:** the unlock token is `payload.mac` with `mac = HMAC-SHA256(key, payload)` and `key = HMAC-SHA256(serverSecret, scrypt(password, salt))`. `serverSecret` (32 random bytes) and `salt` are generated once and kept in `<data dir>/.secrets/master-unlock.json` (directory `0700`, file `0600`), so unlocks survive a restart; if that file cannot be written the secret lives for the process only and a restart asks every browser for the password again (logged once). Nothing a client holds can be checked offline against a password guess, because verifying needs the server's random secret; the scrypt fingerprint only binds the key to the current password, so rotating the password (or deleting the file) invalidates every outstanding unlock. If the file exists but cannot be read (EACCES, EIO) it is never overwritten: that run uses a per-process secret, a warning names the path, and the startup line says "per-process"; an empty or corrupt file is replaced with a warning (or, on a read-only volume, left as it is with a warning that this run is per-process), and a group- or world-writable `.secrets/` directory is tightened back to `0700`. A `.secrets` directory or secret file that is a symbolic link is never followed, read, chmodded or written through (since 3.18.1): that run uses a per-process secret and a warning names the path. Stream tickets are signed with `KANBAN_AUTH_SECRET`, else a random per-process key (so a ticket always mints), and since 3.18.1 never with `KANBAN_AUTH_TOKEN` (a project-token holder can mint tickets, and a ticket MACed with the shared token would let them test guesses of it offline). A ticket never reads more than its minting credential reads as a bearer (since 3.18.1: before, a project-scoped ticket streamed every project on `/api/events`, with full card details when a master password is set). Minted without a project, a ticket reads exactly the bearer's scope: every project for the admin token, the shared token and an admin session (since 3.19.1; an admin session's ticket was pinned to the project stamped on the session), the token's one project for a single-project token, the token's exact set of projects for a token listed under several (since 3.19.1; before, it was refused unless that set held the default project, so the browser's "All projects" view fell back to the redacted anonymous stream), and its own project for any other session. Naming a project narrows the ticket to it, and naming one outside the credential's scope is refused. `.secrets/` is never part of a backup: local snapshots and the Telegram archive leave it out and `scripts/restore-backup.mjs` never copies it back, so a board restored onto a fresh volume generates a new secret and everyone enters the master password again (`docs/RESTORE.md`).
  - **What the unlock may do:** read card details, and save column colours (`PUT /api/settings`, for the board-wide palette or a project that already exists; it cannot create settings for a new project name). Nothing else: it carries no role, project scope or agent identity, so it cannot create, patch, claim, log, delete, purge or administer. With `KANBAN_READ_AUTH=token` it counts as a read credential for **every** read, which there includes `GET /api/audit`, `/api/metrics`, `/api/milestones` and `/api/projects` as well as the cards.
  - **Not covered by the master password:** Ask-the-Board. Anyone who holds `KANBAN_ASK_PASSWORD` can get card text in an answer (that password is an owner credential over the whole board by design); set the two passwords with that in mind.
  - **Guessing is throttled:** `POST /api/auth/unlock` allows 10 unrecognised values per client address per minute (`KANBAN_AUTH_RATE_LIMIT_PER_MIN` when set above 0; `0` keeps the 10), then answers `429` until the window ends. It is a hard lockout, checked before any comparison (constant-time): while an address is locked out even the correct password is refused. The counter is separate from the board's failed-auth limiter, and a valid API token typed into the box is not a strike. **Behind a reverse proxy set `KANBAN_TRUST_PROXY`** (for example `1` on Railway): without it every visitor is seen as the proxy's address and shares one counter, so one person's typos lock everyone out for a minute. A lockout is logged to the console (with the address) and to the audit stream as `unlock_lockout` (count only); each failure is also logged when `KANBAN_AUTH_LOG` is on. The password, guessed values and the unlock token never appear in a log line, an audit entry or an error body.
  - **Column colours are not migrated:** a palette that an earlier version kept only in one browser's `localStorage` is not uploaded. After the upgrade the board shows the server's palette (stock until someone saves one); pick the colours once more after unlocking.
- **CORS Lockdown (A05)**:
  - CORS is restricted to `http://localhost:5173` by default. Set `KANBAN_ALLOWED_ORIGIN` (a comma-separated list) to allow other client origins; wildcard `*` is prohibited.
  - Untrusted origins receive no `Access-Control-Allow-Origin` header.
- **Input Sanitization (A03)**:
  - All untrusted input from agents (task titles, descriptions, and log messages) is escaped to prevent Stored XSS.
- **Report-a-bug is the one unauthenticated write route**, by design (an
  anonymous visitor has no board token) — it is off until explicitly
  configured, honeypot + captcha + rate-limit gated, and mounted so it never
  weakens auth on any other endpoint. See
  [Enabling Report-a-bug](#enabling-report-a-bug).

---

## Report a Bug/Request a feature

A visitor can click **Report a Bug/Request a feature** — a small bug-icon
button in the header, immediately beside the theme toggle (v2.17.0+), or again
on the About page — to send a title + description **privately to the board
owner on Telegram**, as one message from the board's existing Telegram bot.
No account, no attachments and no contact field are collected, and the
report creates **neither a board card nor a GitHub issue** (before this
change reports were filed as public GitHub issues labelled `user-report`).
It is protected by
[Cloudflare Turnstile](https://www.cloudflare.com/products/turnstile/), a
honeypot field, and both a global daily cap and a per-IP hourly cap. The
route is unauthenticated by design (`POST /api/bug-reports` takes no board
token, no `?project=`) — see [Security & Authentication](#security--authentication).

The message carries a header, the title in bold, the description in a
`<pre>` block (so visitor text can never form Telegram markup), and a small
footer: board version, viewport, browser user agent, and the board URL when
`KANBAN_BOARD_URL` is set. It never carries the visitor's IP address, a token
or a cookie. Only `& < >` are escaped (Telegram's HTML subset). Invisible
characters are stripped from the title, description and user agent before
the report is validated, so a title made only of them is rejected as empty:
control characters, the line/paragraph separators, bidi embedding/override/
isolate controls, LRM/RLM/ALM marks, zero-width space/non-joiner, word joiner
and BOM (a zero-width joiner survives only inside an emoji sequence). Since
3.19.1 the other characters that render as nothing are stripped the same way,
so a title or description made only of them is rejected too: the soft hyphen,
combining grapheme joiner, Hangul fillers (U+3164, U+115F, U+1160, U+FFA0),
Khmer inherent vowels, Mongolian vowel separator, invisible operators, tag
characters, variation selectors and every other default-ignorable code
point, plus the interlinear annotation and Egyptian hieroglyph format
controls (U+FFF9-U+FFFB, U+13430-U+1343F), U+1D159 MUSICAL SYMBOL NULL
NOTEHEAD and lone UTF-16 surrogates. They
survive only as part of real text, right after a visible character that is
itself kept: VS16 right after an emoji (a lone one goes), tag characters
inside a subdivision flag such as England's, a Hangul filler that builds an
old-style syllable block, and one variation selector on a CJK or Mongolian
character (a run of selectors keeps at most the first, and one after an
invisible or removed character goes). Cleaning is idempotent: the text that
is validated is exactly the text that is sent.
The Braille blank U+2800 becomes an ordinary space (it is the Braille word
space), and Hangul syllables and the Braille dot patterns U+2801-U+28FF are
untouched. In the
title and user agent exactly two things are neutralised: `@` (so `@name` is
not a mention) and `://` (so `scheme://...` is not a link). **Bare domains
such as `example.com` or `t.me/x` in the title may still be made clickable by
Telegram**; link previews are always off. The description sits in a `<pre>`
block, where Telegram creates no mentions or links. The message stays within
Telegram's 4096-character limit: a description longer than roughly 3,850
characters (less with a long title or user agent, or many `& < >`) is
shortened at a whole character, never inside a tag, entity or emoji, with a
visible "description shortened (N more characters)" note, even though the
form accepts up to 5,000. Treat the report text as untrusted.

**The feature is OFF until explicitly configured** — unset, `GET
/api/bug-reports/config` reports `{enabled:false}` and the UI never shows the
entry point; `POST /api/bug-reports` 404s.

### Enabling Report-a-bug

It needs both Turnstile keys plus the board's Telegram bot and a chat id
(server-side; see `.env.example` / [docs/CONFIGURATION.md](docs/CONFIGURATION.md)
for the full reference):

| Variable | Secret? | Required | Where to get it |
| :--- | :--- | :--- | :--- |
| `TURNSTILE_SECRET` | **secret** | yes | From the [Cloudflare Turnstile dashboard](https://dash.cloudflare.com/?to=/:account/turnstile) — add a widget, copy its secret key. |
| `TURNSTILE_SITE_KEY` | public | yes | The matching site key from the same widget. Served to the browser via `GET /api/bug-reports/config`; never the secret. |
| `KANBAN_TELEGRAM_BOT_TOKEN` | **secret** | yes | The board's one Telegram bot (the same one that sends reclaim alerts and the daily backup), from [@BotFather](https://t.me/BotFather). There is no separate report bot. |
| `KANBAN_TELEGRAM_CHAT_ID` | public | yes, unless the next row is set | The chat that already receives reclaim alerts; reports go here by default. |
| `KANBAN_REPORT_TELEGRAM_CHAT_ID` | public | optional | Sends reports to a different chat or channel (same bot). Unset: `KANBAN_TELEGRAM_CHAT_ID`. |
| `TURNSTILE_HOSTNAMES` | public | optional, **recommended in production** | Comma-separated allow-list that a siteverify response's `hostname` must appear in (e.g. `agent-kanban.riazrahaman.com`). Unset skips the check and logs one startup warning. |
| `KANBAN_REPORT_DAILY_CAP` | public | optional | Global cap on reports in any rolling 24-hour window (not a calendar/UTC day). Default `50`. Resets on restart (in-memory). |
| `KANBAN_REPORT_PER_IP_PER_HOUR` | public | optional | Per-IP cap in any rolling hour. Default `3`. Resets on restart (in-memory). Both caps are checked before and counted after a successful send, so a burst of simultaneous requests can overshoot them by the size of the burst (an abuse guard, not a hard limiter). |
| `KANBAN_BOARD_URL` | public | optional | When set, shown in the message footer. |
| `KANBAN_REPORT_TELEGRAM_API_URL` | public | optional, local only | Overrides the Bot API base (default `https://api.telegram.org`) so a demo/test talks to the local stub (`scripts/stub-telegram.mjs`). **Ignored in production** (`NODE_ENV=production`, or Railway's `RAILWAY_ENVIRONMENT` / `RAILWAY_PROJECT_ID` present): the real API is used and a startup warning names the variable. |
| `TURNSTILE_SITEVERIFY_URL` | public | optional, local only | Overrides Cloudflare's siteverify URL, for the same stub. **Ignored in production** the same way (real Cloudflare siteverify, startup warning naming the variable), so a forgotten stub URL can never replace real captcha verification. |
| `KANBAN_TRUST_PROXY` | public | optional | Express `trust proxy` setting. Unset (default): no proxy is trusted, forwarding headers are ignored and per-address limits key on the connecting peer. Behind a reverse proxy set a hop count (`1` for a single proxy such as Railway's edge), or an address/CIDR list; `0`/`false` is explicit no-proxy. Needed for the per-IP caps to see the real client address. |

**The bot must be allowed to post in the target chat.** For a private chat,
start a conversation with the bot; for a group, add it as a member; for a
channel, add it as an **administrator with permission to post messages**.
Otherwise Telegram answers 403 and every report fails (see Troubleshooting).

**Removed:** `KANBAN_REPORT_GITHUB_TOKEN`, `KANBAN_REPORT_REPO` and
`KANBAN_REPORT_GITHUB_API_URL` are no longer read. They can be deleted from
your deployment's variables (revoke the old fine-grained PAT too).

If Turnstile is configured but there is no `KANBAN_TELEGRAM_BOT_TOKEN`, or no
chat id resolves, the server logs one startup warning
(`[kanban bug-report] WARNING: Report-a-bug is DISABLED: ...`) and the
feature stays off (the header icon is hidden).

**`KANBAN_TRUST_PROXY` must match your deployment topology.** Unset, the
server trusts no proxy: `X-Forwarded-For` is ignored and every per-address limit
keys on the connecting peer, which is correct for a board exposed directly. A
deployment behind a reverse proxy (including a hosted one behind Railway's edge)
must set `KANBAN_TRUST_PROXY=1` (one hop), otherwise all clients share the
proxy's address; the server logs a one-time warning when it sees
`X-Forwarded-For` while the setting is unset. Use `true` only if you know how
many proxies sit in front. The startup log prints the mode in effect.

**Never commit a real token or secret.** `.env.example` ships only
placeholders; `.gitignore` already excludes a real `.env`. If you paste a
token or secret into a chat, an issue, or a commit by mistake, revoke and
rotate it immediately — the bot token from @BotFather (`/revoke`), the
Turnstile secret from the dashboard linked above.

**Testing without real credentials.** Cloudflare publishes fixed test
keys for exactly this purpose — they are designed to be shared in docs and
test suites, not secrets:

| Key | Behaviour |
| :--- | :--- |
| `1x0000000000000000000000000000000AA` (secret) | Always passes |
| `2x0000000000000000000000000000000AA` (secret) | Always fails |
| `3x0000000000000000000000000000000AA` (secret) | Always answers as an already-used/expired token |
| `1x00000000000000000000AA` (site key) | Always-pass test site key, safe to render in a browser |

Note: Cloudflare's test secrets return a fixed canned response (no real
`action`/`hostname`), so hitting the **real** Cloudflare network with them
will not pass this server's `action==='bug-report'` check end-to-end — that
check is exactly what `server/test/kanban.bugreports.test.js` exercises
instead, with a fully injected fetch. For a local end-to-end run, use the
bundled stub (below), which answers siteverify as well.

### Troubleshooting: Could Not Send The Report

If the form returns "Could not send right now" (HTTP 502 `could_not_send`)
even though the Turnstile captcha visibly passes, Telegram did not accept the
message. The server logs **one line per failed request** (not one per
attempt), prefixed `[kanban bug-report]`, rate-limited to at most one line
per 60 seconds per status so a flood or an outage can't fill the log:

```
[kanban bug-report] could_not_send: telegram status=403 description="Forbidden: bot is not a member of the channel chat" attempts=1 hint="bot is not a member of the chat or may not post there (make it a channel admin)"
```

Read the `status`/`hint` and fix accordingly:

| Telegram status | Hint | Fix |
| :--- | :--- | :--- |
| `400` | bad request: chat id wrong (chat not found) or message rejected | Check `KANBAN_REPORT_TELEGRAM_CHAT_ID` / `KANBAN_TELEGRAM_CHAT_ID` (channel ids start with `-100`). |
| `401` | bot token invalid/revoked | `KANBAN_TELEGRAM_BOT_TOKEN` is wrong or was revoked; reclaim alerts will be failing too. |
| `403` | bot is not a member of the chat or may not post there | Add the bot to the chat; for a channel, make it an admin allowed to post. |
| `404` | wrong bot token or KANBAN_REPORT_TELEGRAM_API_URL | The token is malformed, or the API URL override points somewhere wrong. |
| `429` | Telegram rate limit; retry later | When `retry_after` is 10 s or less the server waits and retries once; a longer wait fails at once. Either way report sends then **pause** for `retry_after` (capped at 60 s): further reports fail fast without calling Telegram (logged as `paused (recent 429, no call made)`), so report traffic cannot keep the shared bot rate-limited and starve the reclaim alerts or the daily backup. Transient. |
| `5xx` | Telegram outage | Transient; no retry is made, the visitor is asked to try again later. |
| network error | network/DNS error or wrong KANBAN_REPORT_TELEGRAM_API_URL | The server couldn't reach Telegram at all. Check connectivity and that the override (if set) is unset in production. |

A failed send never spends the visitor's per-IP or daily budget. Turnstile
verification failures are logged the same way, with Cloudflare's own
`error-codes` array instead of a Telegram status. Every remote/untrusted
value that reaches one of these lines — Telegram's `description`,
Cloudflare's `error-codes`/`action`/`hostname` — is run through a shared
sanitizer first: control characters and the Unicode line/paragraph
separators are stripped and the value is length-capped, and the bot
token/Turnstile secret are redacted from the raw text before that truncation
(so a secret straddling the length cut can't leak a surviving prefix). None
of these lines ever contain the bot token (it is part of the Bot API URL, so
URLs are never logged), the Turnstile secret, the report's
title/description, the rendered message, or the reporter's IP address. A
successful send logs only `delivered 1 report to telegram`.

### Running the local demo

No real Telegram message and no Cloudflare call — a bundled stub plays both
Telegram's `sendMessage` and Turnstile's siteverify:

```bash
node scripts/stub-telegram.mjs &

KANBAN_REPORT_TELEGRAM_API_URL=http://127.0.0.1:3457 \
TURNSTILE_SITEVERIFY_URL=http://127.0.0.1:3457/turnstile/v0/siteverify \
KANBAN_TELEGRAM_BOT_TOKEN=000000:stub-bot-token \
KANBAN_TELEGRAM_CHAT_ID=-1000000000000 \
TURNSTILE_SECRET=1x0000000000000000000000000000000AA \
TURNSTILE_SITE_KEY=1x00000000000000000000AA \
KANBAN_REAP_ENABLED=false KANBAN_DEPLOY_DRIFT_INTERVAL_MS=0 \
npm --prefix server start
```

`KANBAN_REAP_ENABLED=false` and `KANBAN_DEPLOY_DRIFT_INTERVAL_MS=0` matter:
the dummy bot token also arms the reclaim alerts and the drift alert, which
always talk to the real `api.telegram.org`. `GET /api/bug-reports/config` now
reports `{enabled:true,...}`; the browser widget still loads Cloudflare's
script, so for a fully offline run the repo's e2e check replaces it with a
local stand-in. `curl http://127.0.0.1:3457/__messages` shows every message
the stub received; `curl -X POST 'http://127.0.0.1:3457/__mode?mode=500'`
makes the next sends fail (also `429`, `403`, `ok`). Or run
`npm --prefix server test -- test/kanban.bugreports.test.js` to exercise the
entire flow (honeypot, validation, every Turnstile outcome, rate limits,
Telegram retry/failures, message formatting) with no network at all.

### Verify it is live

Once the variables are set on a real deployment:

```bash
curl <board-url>/api/bug-reports/config
```

returns `{"enabled":true,"siteKey":"..."}` when everything resolves, or
`{"enabled":false}` otherwise (check the startup log for the DISABLED
warning). That confirms configuration only — a real Turnstile token can only
be produced by the widget running in a browser, so the first genuine
end-to-end check is submitting one real report from the site itself and
seeing it arrive in the Telegram chat.

---

## Ask the Board

The About page opens with **Ask the Board** (v3.4.0 backend, v3.5.0 console,
second provider in v3.7.0): a password-gated, read-only assistant that answers
questions about *this* board — its protocol, engine, client, deployment and
configuration. It is the first thing on the page rather than a footnote,
because it is the only part of the guide a reader can interrogate.

How it answers: the question is tokenised, a cached index of `server/`,
`client/src/` and `scripts/` ranks every real module — by exported symbol, route
path or topic, not only a curated list — and a window around the match is folded
into the system prompt
(`server/askKnowledge.js` — `rankSourceFiles` / `gatherSourceContext`),
alongside a live read-only board snapshot (`gatherSnapshot`), board metadata
such as milestones, archive and backup state (`gatherBoardFacts`), and — when
the question names a card by id or title — that card's full record, log history
and comments (`gatherTaskDetails`). So it can explain the code itself, trace a
single card's history, or report what the whole board is doing.

What it cannot do: it never mutates the board and never accepts a board token.
It does read: card records are assembled in-process and rendered into the
prompt, so the model *can* see card text. Credential-shaped strings (`sk-…`,
`ghp_…`, `Bearer …`, `*TOKEN=…`, URLs with userinfo) are redacted to
`[redacted]` first; `KANBAN_ASK_INCLUDE_LOGS=raw` sends card text verbatim.
`server/routes/ask.js` is mounted ahead of the auth
middleware (like bug reports) and carries its own gate and its own limits — a
global per-day cap, a per-IP per-hour cap, and a separate wrong-password
counter.

### Two providers (v3.7.0)

The answer can come from a hosted model or from a model running on your own
machine. `resolveProvider` picks between them: an explicit `KANBAN_ASK_PROVIDER`
wins; otherwise the provider is `ollama` when `KANBAN_ASK_OLLAMA_HOST` is set
*without* an OpenRouter key, and `openrouter` in every other case.

- **`openrouter`** — any model in the OpenRouter catalogue, one API key.
- **`ollama`** — an Ollama instance. Local by default
  (`http://localhost:11434`), or a remote one over a tunnel. Two tunnel
  recipes are documented in
  [docs/USER_AND_OPERATOR_MANUAL.md](docs/USER_AND_OPERATOR_MANUAL.md): a
  Cloudflare Tunnel in front of `scripts/gateway/ollama-tunnel-gateway.js`
  (a token-verifying reverse proxy), or a persistent Tailscale Funnel
  (`scripts/setup-ollama-persistent-tunnel.sh`). Either way the bearer goes in
  `KANBAN_ASK_OLLAMA_AUTH_HEADER`. Since v3.13.0 the gateway accepts only
  `Authorization: Bearer <token>` (a bare token is rejected; the board always
  sends the `Bearer ` prefix) and proxies only the chat-completions and
  model-list routes.

**The feature is OFF until explicitly configured, and it is fail-closed.**
`KANBAN_ASK_PASSWORD` is required for *both* providers; `openrouter`
additionally requires `KANBAN_ASK_OPENROUTER_API_KEY`. Miss a required secret
and `GET /api/ask/config` reports `{enabled:false}`, the console collapses to a
one-line note, and `POST /api/ask` is unavailable.

| Variable | Required | Purpose |
|---|---|---|
| `KANBAN_ASK_PASSWORD` | yes | The shared gate on `POST /api/ask`, sent as the `x-ask-pass` header. Required by both providers. |
| `KANBAN_ASK_OPENROUTER_API_KEY` | openrouter only | The upstream key; never returned or logged. |
| `KANBAN_ASK_PROVIDER` | no | `openrouter` or `ollama`. Auto-detected when unset (see above). |
| `KANBAN_ASK_OLLAMA_HOST` | no | Base URL of the Ollama instance. Default `http://localhost:11434`. |
| `KANBAN_ASK_OLLAMA_AUTH_HEADER` | no | Bearer token sent to the Ollama host — the shared secret the tunnel gateway verifies. |
| `KANBAN_ASK_GITHUB_TOKEN` | no | Optional **read-only** GitHub token for the recent-commits lookup; the bug-report token is never used here. Unset = unauthenticated public API, limited to 60 requests per hour per IP. Results are cached, a rate-limited or failed lookup is remembered for 5 minutes and just omits the section, so on shared-IP hosts set this token or the section will often be empty. |
| `KANBAN_ASK_MODEL` | no | Model id. Default `openai/gpt-oss-20b` (OpenRouter) or `qwen3.6:latest` (Ollama). |
| `KANBAN_ASK_DAILY_CAP` | no | Global answers per UTC day. Default 50. |
| `KANBAN_ASK_PER_IP_PER_HOUR` | no | Per-IP answers per hour. Default 3. |
| `KANBAN_ASK_TIMEOUT_MS` | no | Upstream timeout. Default 45000. |
| `KANBAN_ASK_MAX_PROMPT_TOKENS` | no | Prompt budget. Default 24000 (raised from 6000 in v3.11.0, since the prompt now carries card history). Ignored for a local Ollama, where no budget is applied. |
| `KANBAN_ASK_MAX_OUTPUT_TOKENS` | no | Answer budget. Default 1500 — **but on the `ollama` provider `max_tokens` is omitted entirely unless this is set explicitly** (v3.7.2), because the cap also bounds a reasoning model's chain of thought and truncated it mid-answer. |

> The topic limit is a **prompt instruction, not a hard fence**. The assistant
> is told to stay on this board, but it is the same model answering, so treat
> an off-topic reply as expected behaviour rather than a security bug.

Verify a deployment the same way as report-a-bug:

```bash
curl -H 'x-ask-pass: <password>' <board-url>/api/ask/config
```

With the password, `{"enabled":true,"gated":true,"provider":"...","model":"...","scope":"all"}`
confirms configuration — `provider` tells you which engine is live. Without a
valid `x-ask-pass` (or while locked out) the response is only
`{"enabled":true,"gated":true}`; a wrong password counts toward the Ask
failed-attempt lockout. The first genuine end-to-end check is asking one real
question from the page.

### Troubleshooting: "The assistant is temporarily unavailable"

That one message covers **both** `502 gateway_error` and `503 timeout` — the UI
deliberately tells a visitor nothing about the upstream. Since **v3.6.1** the
server logs one line per failed request (at most one per kind per 60s) in its
console output; on Railway, `railway logs`:

```
[kanban ask] request failed: OpenRouter answered 401 — KANBAN_ASK_OPENROUTER_API_KEY invalid, revoked or a placeholder [model=openai/gpt-oss-20b]
```

The table below is the OpenRouter path. On the `ollama` provider the hints
differ: `404` means the model is not pulled on that instance (`ollama pull
<model>`), and `401`/`403` means `KANBAN_ASK_OLLAMA_AUTH_HEADER` does not match
what the tunnel gateway expects.

| Logged status | Meaning | Fix |
|---|---|---|
| `401` | Key invalid, revoked, or a placeholder | Issue a new OpenRouter key and redeploy |
| `402` | Credit balance exhausted | Top up the OpenRouter account |
| `403` | Key not permitted to use this model | Check `KANBAN_ASK_MODEL` and the key's scope |
| `404` | Model id wrong or retired | Check `KANBAN_ASK_MODEL` against <https://openrouter.ai/models> |
| `429` | OpenRouter's own rate limit | Retry later, or raise the plan |
| `400` | Prompt over the model's context | Lower `KANBAN_ASK_MAX_PROMPT_TOKENS` |
| `5xx` | Provider down or no route | Upstream outage; retry |
| `could not reach OpenRouter: … ENOTFOUND` | DNS failure from the container | Check the host's outbound DNS / egress |
| `… ECONNREFUSED` / `ENETUNREACH` | Outbound connection blocked | Check the host's egress networking (on Railway, the service's egress settings) |
| `… CERT_` / `UNABLE_TO_VERIFY` | TLS interception or a stale CA bundle | Check the base image's CA certificates |
| `timed out after Nms` | No answer inside `KANBAN_ASK_TIMEOUT_MS` | Raise the budget, or pick a faster model |
| `empty answer (length)` | 2xx with no content | Raise `KANBAN_ASK_MAX_OUTPUT_TOKENS` |

A boot-time line also fires when the key does not have the shape of an
OpenRouter key:

```
[kanban ask] WARNING: KANBAN_ASK_OPENROUTER_API_KEY does not look like an OpenRouter key (placeholder?)
```

The upstream response **body** is never logged, and the key and password are
redacted from every line.

---

## Design System

The visual interface follows an editorial-minimalist design system. The full
contract — every colour token, type stack, geometry rule, status encoding and
enforced anti-pattern — lives in [DESIGN.md](DESIGN.md). In brief:
- **Hairlines**: Depth is achieved solely through 1px hairlines (`border-line`); shadows and heavy gradients are banned.
- **Typography**: System sans-serif for body UI, display serif (`Instrument Serif`) for the page title, the italic "i" of the header help button and the bug-report sheet heading, and monospace (`JetBrains Mono` / system mono) with `tabular-nums` for all metrics, IDs, counts, and timestamps. One scoped exception (v3.5.0): the About field guide sets its reading column in `IBM Plex Sans` at a 16.5px base and its hero and chapter headings in bold sans, with the serif for the hero's italic accent words and the back-matter headings; see DESIGN.md §3.
- **Form + Colour**: Status is encoded in form as well as colour: left 3px severity stripe, text badge, status glyphs (`▲` for review), and active pulsing indicators.
- **No Inter/Roboto**: Typography conforms strictly to system and curated fonts.
- **Theming**: A warm-cream light palette and a midnight-navy blueprint dark palette (adopted from the Stack Field Guide), controlled by a single header button cycling Auto -> Light -> Dark (v2.17.0; Auto follows the OS preference live, no reload needed, and is the default with no stored choice); an explicit Light/Dark choice wins over the OS preference and native controls follow via `color-scheme`.
- **Responsive**: The shell wraps instead of overflowing, board columns snap-scroll at `85vw` on mobile (`w-72` from `md` up), and the Signal Rail collapses into a slide-over drawer below `md`. On touch devices (`pointer: coarse`) header and filter-row controls grow to 44px tap targets, and on any device with a touchscreen (`any-pointer: coarse`) text inputs use 16px text (no iOS focus-zoom) and selects 13px; mouse/trackpad layouts are unchanged.
- **Ticket scope and blank-report fixes (v3.19.1)**: Live-stream tickets for admin sessions and multi-project tokens now match their credential's read scope exactly; bug reports made only of invisible or blank-looking characters are rejected with a clear message.
- **Bug reports go to Telegram (v3.19.0)**: The "Report a Bug/Request a feature" dialog delivers each report as one Telegram message through the existing bot to the existing chat (no GitHub issue, no card); see the Report section for the settings.
- **Task sheet write forms hidden (v3.18.2)**: The comment, log-entry and Assign/Release forms in the task sheet are no longer shown (code kept); agents use the API. The comments and agent-log lists stay.
- **Security follow-ups (v3.18.1)**: Live-stream tickets never read more than the token that minted them (a project-token ticket previously streamed every project, bypassing the master-password redaction); tickets are no longer signed with the shared token; backups and restores leave out the unlock secret; the secret file handles corruption, unreadable files and symlinks safely; invalid tokens on the details and health checks count as failed logins under read-auth.
- **Master password for card details (v3.18.0)**: With `KANBAN_MASTER_PASSWORD` set, the board stays public but card details (description, log, comments) are served only to a browser that typed the master password into the header token box, or to a valid board token; enforced on every read surface including the live stream. Clicking a card opens its details again (v3.10.0 regression), double-click no longer edits a title, and column colours are saved on the server (board-wide palette for "all projects").
- **Filters in the header (v3.17.2)**: On desktop the search box, priority/assignee/sort selects, severity dots and Columns sit in the top header (one row from 1880px wide, a second header row below that), grouped as navigation, filters, identity. The Portfolio tab, `read-only` chip, Export button and Metrics toggle are hidden (code kept); phones are unchanged.
- **Docs and skill refresh (v3.17.1)**: The About page, user/operator manual, system design, handover, onboarding and the bundled orchestration skill now describe the daily Telegram backup, and the standalone `kanban-orchestrator` skill repository is re-synced from `skills/kanban/`.
- **Header logo + daily Telegram backup (v3.17.0)**: The header now carries the favicon "Three-Column Ledger" as an inline brand mark (it follows the app theme), and its blue live-agent card is the pulsing live-connection signal that replaced the old blue square. Separately, with `KANBAN_TELEGRAM_BACKUP_ENABLED` and the existing Telegram bot configured, the server sends a full compressed backup of all board data to Telegram every day at 03:00 Abu Dhabi time (`docs/RESTORE.md`).
- **Favicon (v3.16.4)**: The primary icon is the adaptive SVG (`favicon.svg`, dark-mode aware via `prefers-color-scheme`), declared last and used by Chrome, Firefox and Safari 26+. Legacy targets are covered by a 32×32 `favicon.ico` at the site root (Safari < 26 ignores SVG icon links and probes `/favicon.ico` directly) and a 32×32 `favicon.png` with a 180×180 `apple-touch-icon.png` for iOS "Add to Home Screen". All icon URLs carry a `?v=` release parameter because Safari keeps a per-host favicon cache that survives the icon files changing — a URL change forces stale entries to refresh. `client/scripts/render-favicon-png.mjs` re-renders the PNGs and the ICO from the SVG if the design changes.

---

## Multi-Agent Headless Demo

With the server running, run:

```bash
node scripts/test-agents.js
```

This simulates two autonomous agents collaborating headlessly:
1. **Agent-Alpha** has a planner promote a task `BACKLOG → READY`, claims it (`READY → IN_PROGRESS`), moves it to `BLOCKED` as a runner, and logs the blocker reason.
2. **Agent-Beta** readies and claims another task, then transitions it through `IN_REVIEW → VALIDATION → READY_TO_SHIP → DONE`, each move made by the role that owns it (builder, reviewer, tester, releaser) and carrying the card's current `expected_version`, and logs completion notes.

Point it at another server or project with `KANBAN_URL`, `KANBAN_AUTH_TOKEN` and `KANBAN_PROJECT`.

All mutations broadcast instantaneously to the open browser dashboard over SSE.

---

## API Reference

| Method | Endpoint | Description | Auth / Role Gated |
|---|---|---|---|
| `GET` | `/api/tasks` | List all tasks (`?project=` scopes to one project; unfiltered spans all) | Public |
| `POST` | `/api/tasks` | Create task (`id` and `title` required; `project`/`workspace_id`/`?project=` scopes the card) | Auth required |
| `POST` | `/api/tasks/purge` | Bulk-delete selected or filtered tasks (soft into trash by default; `{"hard": true}` = permanent) | The admin token or a privileged session |
| `GET` | `/api/tasks/trash` | List soft-deleted tasks in the trash sink (project-scoped) | Read |
| `POST` | `/api/tasks/trash/:id/restore` | Restore a soft-deleted task to READY (owner and lease cleared) | The admin token or a privileged session |
| `DELETE` | `/api/tasks/trash/:id` | Permanently remove a task from the trash sink | The admin token or a privileged session |
| `GET` | `/api/tasks/:id` | Get single task details (composite `atlas:task-1` or `?project=` accepted) | Public |
| `DELETE` | `/api/tasks/:id` | Delete one task | The admin token or a privileged session |
| `PATCH` | `/api/tasks/:id` | Update task status or fields (`project` is immutable) | Auth + Role gated |
| `POST` | `/api/tasks/:id/claim` | Claim task for the calling agent (identity from the credential or `X-Agent-Id`; optional `lease_ms`); the returned card carries `stall_deadline_at` / `stall_window_ms` | Auth + Contention gated |
| `POST` | `/api/tasks/:id/heartbeat` | Renew the claimant's task lease (optional `lease_ms` re-windows it). Does NOT move `stall_deadline_at`: a heartbeat is not progress | Auth required |
| `POST` | `/api/agents/:agent_id/heartbeat` | Renew EVERY active lease that agent holds in one call. `?project=` is required for a non-privileged (self) caller and narrows the sweep to that project; a privileged caller may omit it for an all-projects sweep. | Auth required |
| `POST` | `/api/tasks/:id/logs` | Append operational log entry `{message}` as the calling agent (identity from the credential or `X-Agent-Id`; a body `agent_id` counts only for a privileged caller); v3.29.0: optional `wait: {reason, for_ms}` declares a bounded wait (holder only, see below); v3.29.1: optional `expected_claim_id` (`409 claim_id_mismatch` if different) | Auth required |
| `GET` | `/api/tasks/:id/logs` | Page a task's logs (`?offset=`/`?limit=`/`?include_spilled=1`); returns `{inline, spilled_count, entries}` | Public |
| `POST` | `/api/tasks/:id/comments` | Append a comment `{message}` to the card's thread as the calling agent (same identity rule as logs) | Auth required |
| `GET` | `/api/tasks/:id/issues` | List task issue IDs | Public |
| `POST` | `/api/tasks/:id/issues` | Append a task issue ID | Auth required |
| `POST` | `/api/tasks/next-claim` | Claim next available task (`?project=` scopes, and is required for a project-scoped token; identity and role come from the credential, or from `X-Agent-Id` / `X-Agent-Role` on an unbound one; optional `lease_ms`) | Auth required |
| `GET` | `/api/projects` | Per-project summary (`task_count`, `done_count`, `live_count`, `archived_count`, `updated`) | Public |
| `GET` | `/api/tasks/archive` | List archived tasks (`?project=` scopes to one project) | Public |
| `POST` | `/api/tasks/archive/sweep` | Run the archive sweep now (returns `{ moved, projects }`) | Auth required |
| `GET` | `/api/events` | Server-Sent Events stream of per-task diff events (default); `?mode=snapshot` for whole-board snapshots, `?prime=1` to get an initial `event: tasks` snapshot, `?project=` scopes. Diff frames carry `{kind, task, project, actor, reason, ts}` (no `prev` since v3.13.0); a `: ping` comment keeps idle streams alive every 20 s | Public |
| `GET` | `/api/metrics` | Cross-project metrics (`?project=` scopes; cycle time, `by_status`, contention) | Public |
| `GET` | `/api/audit` | Persisted audit entries, newest first (`?limit=` default 100, max 1000; `?since=`, `?project=`, `?kind=`); entries are recorded only while `KANBAN_AUDIT_LOG` is on | Public |
| `GET` | `/api/settings` | Column colours: the board-wide palette, or one project's with `?project=` | Public |
| `PUT` | `/api/settings` | Save column colours, board-wide or for `?project=` | Auth required, or the master unlock (`X-Kanban-Unlock`) |
| `GET` | `/api/health`, `/healthz` | Read-only liveness probe (always 200 without a token; with `KANBAN_READ_AUTH=token` an invalid token counts a failed-auth strike and can get 429, since 3.18.1; includes version and boot-time `credential_map` coverage check status, covered/missing/extra project counts §2.10) | Public |
| `GET` | `/api/health/ready` | Readiness probe — 200 once the store has loaded, 503 before (used by the deploy healthcheck) | Public |
| `POST` | `/api/auth/challenge` | Issue a single-use `server_nonce` for the session handshake (requires `KANBAN_AUTH_SECRET`) | Public |
| `POST` | `/api/auth/session` | HMAC session-token handshake; needs a fresh `server_nonce` from `/api/auth/challenge` unless `KANBAN_SESSION_NONCE_MODE=legacy` (requires `KANBAN_AUTH_SECRET`) | Proof-of-secret |
| `POST` | `/api/auth/revoke` | Revoke the caller's own HMAC session token immediately (jti deny-list) | Bearer session token |
| `POST` | `/api/auth/stream-ticket` | Exchange a credential for a 60-second single-use ticket, sent as `/api/events?ticket=` because `EventSource` cannot set headers | Any board credential, or the master unlock |
| `POST` | `/api/auth/unlock` | Exchange the master password (`{password}` body) for a 12-hour card-details unlock token; rate-limited per client address | Master password |
| `GET` | `/api/auth/details` | Whether this caller may read card details (`{details, unlock}`, plus `expires_at` with a valid unlock) | Public |
| `POST` | `/api/tasks/:id/assign` | v2.11.0 — privileged assign-to-agent; `agent_id` is required (an explicit `null` releases) | Bearer + role |
| `GET` | `/api/milestones` | v2.11.0 — per-milestone rollup (total / done / %), `?project=` scoped | none (reads open) |
| `GET` | `/api/bug-reports/config` | Whether public bug reporting is configured (`{enabled, siteKey}`); drives whether the UI shows the entry point | Public |
| `POST` | `/api/bug-reports` | v2.16.0 — send a visitor's bug report / feature request to the owner as one private Telegram message (Turnstile + honeypot + daily/per-IP caps; creates no card and no issue). No board token, no `?project=` | Public (unauthenticated by design) |
| `GET` | `/api/ask/config` | v3.4.0 — whether Ask-the-Board is configured (`{enabled, gated}`; `provider`, `model` and `scope` are added only when a valid `x-ask-pass` is sent); the console only renders when enabled | Public (limited view) / Shared password (full view) |
| `POST` | `/api/ask` | v3.4.0 — ask a read-only question about this board. `{question}` behind an `x-ask-pass` password header; never mutates a card, reads the named card's record and logs in-process (redacted by default) | Shared password (not a board token) |

**Derived stall fields on every task body.** Every task the API returns (list, single read, create/PATCH/claim/heartbeat/log responses, and the `task` inside SSE frames) carries two derived, never-persisted fields: `stall_deadline_at` (ISO-8601, = `last_progress_at` + the card's stall window) and `stall_window_ms`. They are set only while the reaper's progress-stall check covers the card (an owned, leased `PLANNING`/`IN_PROGRESS` card on `KANBAN_PROGRESS_STALL_MS`, or `IN_REVIEW`/`VALIDATION` on `KANBAN_STAGE_STALL_MS`), and are both present-but-`null` otherwise (`READY`, `BACKLOG`, `READY_TO_SHIP`, `DONE`, `BLOCKED`, an ownerless card, or a window set to `0`). Progress (claim, log, PATCH, assignment) moves the deadline; a heartbeat never does. The reaper reclaims the card as `progress_stalled` when the clock reaches `stall_deadline_at`.

**Holder-declared bounded wait (v3.29.0).** A holder that is legitimately waiting (CI, a deploy, a gate script, the owner) can say so instead of logging every few minutes: `POST /api/tasks/:id/logs?project=X` with the header `X-Agent-Id: builder-1` and the body `{"message":"waiting on CI run 123","wait":{"reason":"CI run 123","for_ms":3600000}}`. Only the current lease holder with a LIVE lease may declare one (anyone else, an unclaimed card, or a holder whose lease has already expired but not yet been swept gets `409` with `reason:"not_lease_holder"`, the same answer a non-holder heartbeat gets, and the log is not written); a malformed `wait` (not an object, empty or over-200-character `reason`, `for_ms` not a positive integer) is a `400`. **Waits are budgeted as a chain:** consecutive waits by the same holder (nothing else written in between) share one `KANBAN_MAX_WAIT_MS` budget (default 2 h) counted from the first wait, so each `waiting_until` is clamped to chain start + budget, and once the budget is spent further waits get `409` with `reason:"wait_budget_exhausted"` and are NOT written: no progress, no lease renewal, so the reaper reclaims the card by budget end + stall window at the latest. A plain log, a PATCH, a claim, an assignment, a release, a reclaim or a restore starts a fresh chain. (Since v3.29.0 a plain log from a holder whose lease has expired is still recorded but no longer renews the dead lease. Since v3.29.1 no holder write renews a lapsed lease on a card in an active stage: a `PATCH` from the former holder (field edit or status transition) is accepted without renewing it or its sibling leases, a single-card heartbeat or a re-claim of the card it still names gets `409 not_lease_holder`, and the bulk heartbeat keeps skipping it. A transition that hands the card to a different worker still gives that worker a fresh lease. A `BLOCKED` card, which is never swept, differs: a single-card heartbeat (holder or privileged) or any `PATCH` by the holder renews its lapsed lease, and a `PATCH` from `BLOCKED` to an active stage re-arms the lease of the card's owner, whoever makes it; a log, a declared wait and the bulk heartbeat do not. Recovery: the reaper returns a lapsed card to `READY` (claim it again there), but it never reclaims a `READY_TO_SHIP` card and does nothing with `KANBAN_REAP_ENABLED=false`; then an operator hands it back with `POST /api/tasks/:id/assign` (admin credential; `agent_id: null` releases it). The `409` carries that advice as a `hint`. Every task body also carries `claim_id` (v3.29.1): a server-issued identifier, fresh on every claim, assignment (even to the same agent) and hand-off to a different worker, kept across renewals and the holder's own transitions, and `null` when nobody holds the card. `POST /api/tasks/:id/logs` accepts an optional `expected_claim_id` and rejects `409` with `reason:"claim_id_mismatch"` (writing nothing) when it differs from the card's current `claim_id`; omitting it leaves log behaviour unchanged. `agent-watch` uses `claim_id` to tell one claim from the next.) The card then carries `waiting_until` (ISO-8601, write time + `for_ms`) and `waiting_reason` (HTML-escaped), and its `stall_deadline_at` becomes the LATER of the normal deadline and `waiting_until`; the `stall_warning` sweep and the reaper use that same deadline, so the warning moves to 20% of the window before `waiting_until` and `progress_stalled` waits for it. The wait never touches the lease: the log renews the lease by the normal holder-write rule only, and `lease_expired` still fires during a wait, so keep a heartbeat (or `agent-watch --keepalive`) running. The wait ends at `waiting_until`, or earlier at the holder's next write that is not itself a wait (a plain log, a PATCH, a status change), at a release or reclaim, and at any owner change. Every task body carries `waiting_until` / `waiting_reason` (present, `null` when there is no active wait) and `lease_window_ms`, the effective lease window behind `claim_expires_at` (the pinned `claim_lease_ms`, else the default TTL; `null` when unleased); summary readers under `KANBAN_MASTER_PASSWORD` get `waiting_until` but not the reason. The card shows a quiet "waiting: <reason> · until HH:MM" chip while the wait is in the future. The wait is persisted with the card (JSON store, journal, git-yaml cards).

**`stall_warning` event.** When a covered card reaches 80% of its stall window without progress, the reaper sweep emits ONE `stall_warning` for that card per window, on the same channel as a reclaim: an SSE frame `event: task.stall_warning` (`{kind:"stall_warning", task, project, actor:"system", reason:"stall_warning", ts}`, the `task` carrying `stall_deadline_at`), the Telegram notifier (in the default `KANBAN_NOTIFY_EVENTS`), outbound webhooks and the audit stream. It is a signal, not a write: the card's `version`, `updated` and `last_progress_at` do not change. Later sweeps in the same window stay silent; progress (claim, log, PATCH, assignment) re-arms it for the next window, a heartbeat does not. A card first seen at or past its deadline is reclaimed instead of warned. The dedupe is in memory, so a restart can re-send one warning for a card already past 80%.

**`lease_warning` event.** The lease-expiry twin of `stall_warning`. When a held card (owned and leased, in any active stage except `READY_TO_SHIP`: the cards a `lease_expired` reclaim covers) reaches 80% of its lease window (`claim_lease_ms`, else `KANBAN_CLAIM_TTL_MS`) without a renewal, the reaper sweep emits ONE `lease_warning` for that card per lease window, on the same channels: SSE `event: task.lease_warning` (same payload shape, `reason:"lease_warning"`), the Telegram notifier (a "Lease expiring" message naming the holder and the expiry; in the default `KANBAN_NOTIFY_EVENTS`), outbound webhooks and the audit stream. It is a signal, not a write, and not progress: `version`, `updated` and `last_progress_at` do not change. A renewal (heartbeat, claim, or any write by the holder) re-arms it for the new window. A log posted under a different agent id counts as progress for the stall clock but does not renew the holder's lease, so it neither moves the expiry nor re-arms the warning. A card first seen at or past its expiry is reclaimed instead. Dedupe is in memory, like `stall_warning`'s.

**Watch helper: `scripts/agent-watch.mjs`.** Agents only read the board when they take a turn, so a warning nobody reads does not save the card. The helper is a zero-dependency Node script that follows one project's SSE stream (minting a single-use stream ticket from the token exactly as the browser does, so it works under `KANBAN_READ_AUTH=token`). It has two modes:

- **Wake (default).** It EXITS, printing one line, the first time a card held by the given agent id is warned or reclaimed. Run it in a terminal that wakes the agent when the process exits (for example an AgentGrid `spawn_terminal` with `notifyOnExit`). A host wake is best-effort: use it to act on a result, never as the only thing keeping a card.
- **Keep-alive (`--keepalive`, since v3.29.0).** It keeps the cards itself. When a held card comes within `--stall-margin` minutes of its `stall_deadline_at` (or within `--lease-margin` of its lease), or a `stall_warning` / `lease_warning` arrives, including one missed while the stream was down (checked against the local deadlines), it posts a holder log `waiting: <--wait-reason> (agent-watch keep-alive #n)` to `POST /tasks/:id/logs` as the holder agent id, with a declared wait (`wait: { reason, for_ms }`, bounded by what is left of `--max-wait`). That moves the stall clock and renews the lease by the normal holder-write rule. Every write is a declared wait; it never falls back to a plain log (that would count as genuine progress and reset the server's wait budget). It sends `expected_claim_id` when known and scopes a wait refusal (`400`, or `409 wait_budget_exhausted`) to that `(card, claim generation)` only: a subsequent same-agent `/assign` (fresh `claim_id`) resumes keep-alives for the card. A `409 not_lease_holder` or `409 claim_id_mismatch` is reconciled by reading the card (a higher `reclaim_count`, even if re-claimed by this agent, or now someone else's: exit `12`; still ours but the lease expired: exit `11`; a newer `claim_id` of ours: retry without stopping the new claim). After `--max-wait` minutes (default 120), or as soon as every card still held has refused its wait (re-checked whenever a card leaves custody), it stops writing and exits `14`, so a wedged agent is still reaped. A reclaim still exits `12`. It needs `KANBAN_TOKEN`.

```bash
KANBAN_URL=https://agent-kanban.riazrahaman.com/api KANBAN_TOKEN=<token> \
  node scripts/agent-watch.mjs --project kanbann --agent builder-1 --lease-margin 2

KANBAN_URL=https://agent-kanban.riazrahaman.com/api KANBAN_TOKEN=<token> \
  node scripts/agent-watch.mjs --project kanbann --agent builder-1 \
    --keepalive --wait-reason "CI on main" --max-wait 90
```

**Reconnect (both modes, since v3.29.0).** A connect failure, a closed stream (a board redeploy restarts the server and closes every stream) or a silent one (no data or ping for 65 s) no longer ends the watch: the helper retries with jittered backoff from 1 s up to 30 s, mints a fresh stream ticket each time and re-primes its held map with `?prime=1`. On the re-prime it reports what the gap hid: a card whose `reclaim_count` went up exits `12`, even if this agent has re-claimed it since; a stall (or pinned-lease) warning point that fell inside the gap exits `10` / `11`, or under `--keepalive` triggers a keep-alive. It gives up with `13` only on 401/403, when it has never connected for 2 minutes, or when an outage lasts until within max(`--lease-margin`, 1 min) of the nearest held stall or lease deadline. With no held cards it retries indefinitely.

| Exit | Line | When |
|---|---|---|
| `10` | `stall_warning <id> ...` | a held card reached 80% of its stall window (default mode) |
| `11` | `lease_warning <id> ...` | a held card reached 80% of its lease, or came within `--lease-margin` minutes of expiry (checked locally, so it also works against a server without `lease_warning`; default mode); under `--keepalive`, a keep-alive refused because the lease already expired |
| `12` | `reclaimed <id> ...` | the reaper took a held card back to `READY` (both modes, including a reclaim seen only on re-prime), or under `--keepalive` a refused keep-alive showed the card is no longer ours |
| `13` | `stream lost: ...` | auth refused (401/403, on the stream, the ticket mint or a keep-alive write), never connected within 2 minutes, or an outage that reached a held deadline |
| `14` | `keepalive expired: ...` / `keepalive stopped: ...` | `--keepalive` only: `--max-wait` elapsed, or every held card refused its wait (`400` / `409 wait_budget_exhausted`); keep-alive writes stopped |
| `0` | `stopped (SIGTERM)` / `free: no cards held` | told to stop, or `--until-free` and the agent holds no cards |
| `64` | usage error on stderr | missing project/agent, bad flag, `--token` on the command line, `--keepalive` without `--wait-reason` or `KANBAN_TOKEN`, or a keep-alive flag without `--keepalive` |

| Setting | Flag | Env | Default |
|---|---|---|---|
| Board API base | `--url` | `KANBAN_URL` | `http://localhost:4000/api` |
| Project | `--project` | `KANBAN_PROJECT` | *(required)* |
| Holder agent id | `--agent` | `KANBAN_AGENT_ID` | *(required)* |
| Local lease margin (minutes, `0` = off) | `--lease-margin` | `KANBAN_WATCH_LEASE_MARGIN_MIN` | `2` |
| Exit 0 once nothing is held | `--until-free` | | off |
| Keep held cards alive instead of waking | `--keepalive` | | off |
| What the agent waits for (required with `--keepalive`, max 200 chars) | `--wait-reason` | | |
| Stop keep-alive writes and exit 14 after (minutes) | `--max-wait` | | `120` |
| Keep alive this long before the stall deadline (minutes) | `--stall-margin` | | `8` |
| Token | *(none, by design)* | `KANBAN_TOKEN` | *(anonymous; fine when reads are open; required for `--keepalive`)* |
| Role / harness headers | | `KANBAN_AGENT_ROLE` / `KANBAN_AGENT_HARNESS` | `builder` / *(unset)* |

"Held" means owned by that agent id in `PLANNING`, `IN_PROGRESS`, `IN_REVIEW` or `VALIDATION`, exactly the statuses the reaper can warn about or reclaim; a `READY_TO_SHIP` card keeps its owner and lease but is never reaped, so the helper ignores it and it does not block `--until-free`. Each connection attempt is bounded by the same 65 s watchdog, so a board or proxy that stalls before answering counts as an outage and is retried. A keep-alive write answered `404` drops that card from the watch; any other failure is retried on the next tick (at most one write per card per 15 s; every eligible card is handled each tick). Against a server with declared waits disabled (`KANBAN_MAX_WAIT_MS=0`, a `400`) keep-alive stops for that card rather than posting plain logs. The token is never accepted as an argument and is scrubbed from anything the script prints. These variables are read by the script on the agent's machine, not by the server, so they are not in `docs/CONFIGURATION.md`. The decision logic (holder filtering, which events trigger, the margins, keep-alive, gap and outage decisions, backoff) is the pure module `scripts/agent-watch-core.mjs`, tested by `server/test/kanban.agentwatch.test.js`.

---

## Deployment

The server is a stateful long-running process (in-memory store, background lease reaper, open SSE connections), so it needs a host that runs a persistent process — **not** a serverless/FaaS platform. Two deploy blueprints ship in the repo:

- **Render** — [`render.yaml`](render.yaml): a single Node web service that builds the client and serves API + SPA on one port, with a persistent disk at `/data`. The healthcheck probes `GET /api/health/ready`, which returns 503 until the store has loaded, so the platform will not route traffic to a half-booted instance.
- **Railway** — [`railway.json`](railway.json): Railpack build, start command `node server/server.js`, healthcheck at `/api/health`. The production instance lives at **<https://agent-kanban.riazrahaman.com>** (custom domain on Railway).

  **Do not run `npm --prefix server start` as the Railway start command (v3.2.5).** npm forwards `SIGTERM` to the server correctly, but npm itself then exits non-zero — so Railway reports every clean shutdown, including a routine redeploy, as **"Deploy Crashed"** and emails you about it, even though nothing actually crashed. `railway.json` already sets the correct `node server/server.js` command; a value set in the Railway dashboard under Settings → Deploy → Custom Start Command silently **overrides** `railway.json`, so check there too if emails keep coming. Since v3.5.1 the repo's own `npm start` is that same direct `node server/server.js`, so it is no longer a wrapper either.

  **There was a second cause, fixed in v3.5.1 (#108).** Even started directly, the
  server did not actually exit on `SIGTERM`: `server.close()` waits for every open
  connection, and every browser tab parks on the `GET /api/events` SSE stream,
  which never ends by itself. The process sat there until the 5-second fallback —
  but Railway stops the container about two seconds sooner, so it was killed
  rather than exiting, and the platform recorded a crash. Shutdown now ends the
  open streams first (a clean end, so `EventSource` reconnects to the new
  container on its own) and then calls `closeAllConnections()`, which takes the
  measured shutdown from ~5s to ~0.1s. If you are self-hosting an older build
  behind a short grace period, expect the same symptom.

For either host, attach a **persistent volume/disk** and point the storage env vars at it (`KANBAN_DATA_FILE=/data/tasks.json` for the default project, `KANBAN_DATA_DIR=/data` for named projects + archives), set an auth mechanism (`KANBAN_AUTH_TOKEN`, or scoped `KANBAN_PROJECT_TOKENS` — ideally one role-bound credential per agent role), and set `KANBAN_ALLOWED_ORIGIN` to the public URL. Without a disk, data is lost on every redeploy. The server auto-binds `0.0.0.0` when `PORT` is injected.

---

## Development & Verification

```bash
# Run test suite (Node.js test runner)
make test
# or: npm test

# Build client production bundle
make build
# or: npm run build

# Run security checks (no hardcoded secrets or absolute paths)
make sec
```

`npm test` runs the server suite (1568 tests at the time of writing, including the v3.2.5 Report-a-bug failure-logging suite (now the Telegram delivery failure-logging suite: status, Telegram's `description`, a per-status hint, never the bot token, report text or IP; originally, GH incident: a placeholder `KANBAN_REPORT_GITHUB_TOKEN` 401ing on every attempt with nothing in the deploy logs to show it — one line per failed GitHub-filing or Turnstile-verification request, at most one per 60 seconds per status and repo (not every failed attempt), with the status, GitHub's `message` (secrets redacted from the raw value before truncation, so a token straddling the cut can't leak a prefix), a per-status hint (401/403/404/410/422/429/5xx/network error/a 201 with an unreadable body), and the Cloudflare `error-codes` — every remote value run through a shared `safeLogValue` sanitizer that strips C0/C1 control characters and the Unicode line/paragraph separators before logging, so an upstream response can never inject a raw control byte or fake a second log line; a boot-time check warns when the Turnstile site key looks like a placeholder, when the bot or chat id is missing, and when a local-only stub override is set in production; neither the bot token, the Turnstile secret, the report text, nor the client IP is ever logged), the v3.2.1 auth rate-limiter trust-proxy hardening suite (§SEC-09; GH #90) and body-parser error-translation catch-all suite (GH #91), the v3.2.0 health credential-map project name confidentiality suite (§2.10; withholding project names from anonymous/invalid callers, providing missing/extra arrays to authenticated callers, zero token value leakage), the v3.1.0 credential-map coverage check suite (§2.10; Map/object input flexibility, store-project deduplication, log redaction, non-fatal errors, live /api/health probe integration), the v3.0.0 AgentOS 8-state workflow test suite (state machine transitions, role permissions, backward-compatible alias normalization, transparent store migration), the Report-a-bug suite (feature gate and bot/chat resolution, honeypot, validation, Turnstile outcomes, rate limits, Telegram 429 retry and upstream failures, message escaping and the 4096-char fit; v2.16.0 originally filed GitHub issues) and its global body-parser error-translation guard (malformed JSON -> 400, oversized body -> 413, across both the new and an existing route), the v2.13.0 lease-window review fixups suite (I-1..I-8: version-churn, cross-project reach, broadcast timing, semantic tagging, lease_ms validation; plus KANBAN_MAX_CLAIMS_PER_AGENT and last_progress_at), the v2.12.0 lease-window suite (per-task `lease_ms`, bulk agent heartbeat, holder-write renewal), the v2.11.0 opt-features suite (milestones, operator assignment, outbound webhooks), including the v2.9.0 ops suite (persisted audit stream + config-reference drift guard), the v2.8.0 performance suite (SSE diff-default, JSON storage journal, bounded inline logs/comments), the v2.7.0 server-robustness suite (archive-name collision, dependency-cycle validation, listen-error handling, in-repo storage default, readiness endpoint, Telegram truncation, CORS scheme), the v2.6.0 security-hardening suite (constant-time token compare, HMAC proof binding, purge-filter guard, SSE stream cap, auth-failure rate limiting, log/comment validation), the v2.5.7 read-auth/stream-ticket suite, the v2.5.6 trash-sink suite, the v2.5.5 backup-status suite, the Telegram reclaim-notifier guard, the branch-integrity regression guard, the v2.5.0 comments/settings suites, and the v2.5.2 purge-scope/privilege + corrupt-file fail-closed suites, and the v2.5.4 field-type validation suite; About tour screenshots refreshed in 2.5.1), the client status check, the client unit suite (485 tests, including the v3.29.5 modal task sheet, reduced-motion and colour-token contrast guards, the v3.2.4 About-page audit guards (the v3 8-state lifecycle walk, READY reclaim, real stack versions, 10-minute default lease), including the v3.2.4 phone layout (GH #103) — on a touch phone below `md` the document itself scrolls, like a normal website, so iOS Safari draws the board behind its floating toolbar (desktop/tablet keep the `h-screen` shell with internal column scrolling): the phone-layout media block contract (html scroller, sticky header, columns aligned to the top so short columns stay short, sticky current-column bar), the `phoneBoard.ts` suite (25-card cap with "Show N more", snapped-column tracking, re-aligning the page to a column's top after a swipe), and the `scrollLock.ts` overlay scroll-lock suite (position restore, stacked overlays, rotation across the 768px breakpoint); the v3.2.4 viewport-clamped dropdown placement (`menuPlacement.ts`; the project picker opened off-screen left on iPhone); the v3.2.4 zoom fix: the universal `touch-action: pan-x pan-y` contract (no `manipulation`/`auto`/`pinch-zoom` anywhere) and the pinch guard's multi-touch `touchmove` decision logic on document and window (and that it registers no wheel listener); the v3.2.3 real-iPhone mobile follow-up (GH #103): the `touchend` double-tap guard regression check, `text-size-adjust: 100%`, and the Column/Portfolio/About floating-toolbar bottom-clearance padding, plus the v3.2.2 mobile full-bleed Safari background, bottom clearance reclamation, zoom restriction, and header disclosure persistence suites (GH #103), the v3.2.1 mobile typography & Safari floating bottom bar clearance guards (GH #101; safe-area inset bottom padding, viewport-fit=cover, compact 13px select font, truncation-free placeholders), the v3.1.1 mobile layout density and bottom viewport clearance guards (GH #99; proportional system font on coarse pointers preventing text/placeholder truncation, Board container vertical stretch and tightened mobile padding eliminating bottom dead space), the v2.16.0/v2.17.0 Report-a-bug lib + UI-contract suite (pure validation/char-counters/payload logic, a source scan of the dialog's iOS/WebKit overflow-zoom-bottom-clearance fixes, App.tsx/HeaderHelp.tsx/About.tsx wiring, and api.ts — including the regression guard that the header icon entry point sits directly beside the theme toggle and that neither the old popover row nor the footer link survive), the v2.17.0 theme suite (Auto/Light/Dark resolution, cycling and stored-value parsing), a round-3 regression guard that the theme toggle is a fixed width and the api-token input carries the bug-icon width-absorption classes scoped to md and reset at xl, a round-4 regression guard that the token input's placeholder stayed short ("token", not "api token") with its full aria-label unchanged, the v2.11.0 opt-features source-contract guard, including the mobile-responsive, mobile-toolbar, dashboard-metrics, column-colors, visit-counter, and About-page regression guards — the visit-counter guard asserts the hook is called once in `App.tsx` (so every site load counts, not just the About tab) and is not called in `About.tsx`; the About guard now also asserts the bundled `skills/kanban/SKILL.md` exists and carries its frontmatter; the v2.9.1 mobile-layout fixes were verified at 390/414/768/1024/1440px), and compiles the production bundle.

CI additionally drives a real headless Chrome over the DevTools protocol
(`scripts/check-card-layout.mjs`, `scripts/check-browser-smoke.mjs`, and —
new in v2.16.0 — `scripts/check-header-layout.mjs`) against the built
client, since a wrapped flex row, a squashed card header, or a popover
clipped off the viewport edge is a rendered geometry outcome no class-name
assertion can see. The header-layout guard measures the real header height
at twelve widths (320-1920px, two-sided — a drop below baseline fails just
as a rise above it does) under a NON-coarse pointer (a resized desktop
window), AND repeats a subset of those widths under an emulated COARSE
pointer (`Emulation.setTouchEmulationEnabled`, matching a real touch phone/
tablet — the two measure genuinely different, both-correct heights, since
several controls grow under `pointer-coarse:` Tailwind variants). It also
opens the "i" help popover at eight widths (320-1440px) to assert its
bounding box stays fully inside the viewport with a margin, and (v2.17.0)
checks the header icon entry point is fully on-screen and immediately beside
the theme toggle at those same widths. All of this runs with the
Report-a-bug feature turned ON — the guard asserts the resulting header
height is identical, at every width and in both pointer environments, to a
feature-OFF build, which is the v2.17.0 hard requirement now that the entry
point is a real icon in the toolbar's flex row again (not an `absolute`
popover costing zero width by construction, as it did in v2.16.0-2.16.3).

### Releasing

Every user-visible change ships a version bump so the header can never lag the
code:

1. Bump `version` in `server/package.json` (the UI reads it live via
   `GET /api/health`) and mirror the same number into the root `package.json`.
   Additive features bump the **minor** number; fixes and polish bump the
   **patch** number; breaking changes bump the **major** number.
2. Move the accumulated `## [Unreleased]` entries in [CHANGELOG.md](CHANGELOG.md)
   into a new `## [x.y.z] — YYYY-MM-DD` section.
3. Sync the version string in every file `server/test/kanban.version.test.js`
   pins: `docs/SYSTEM_DESIGN_AND_ARCHITECTURE.md`,
   `docs/USER_AND_OPERATOR_MANUAL.md`, `docs/PRESENTER_RUNBOOK.md`,
   `docs/presentation/index.html`,
   `docs/presentation/deck/slides/cover.html` and the frontmatter of
   `skills/kanban/SKILL.md`. Then run
   `npm --prefix server install --package-lock-only` so the lockfile's own
   version matches.
4. Update this README wherever the change is user-visible (configuration
   rows, endpoint behaviour, test counts).
5. Merge the feature branch into `main` with `--no-ff` and push the commit.
6. Wait for CI to pass on that `main` commit (Railway deploys only after a
   green CI), then tag it (`git tag -a vX.Y.Z -m "..."`), push the tag, and
   publish a GitHub release for the tag whose notes are that version's
   CHANGELOG section (`gh release create vX.Y.Z --notes-file ...`).
7. Confirm the deploy: `GET /api/health` reports the new `version` and
   `deploy_drift.status` is `in_sync`. Right after tagging, during the grace
   window, it reads `in_sync` with reason `behind_within_grace` (not `drift`)
   until the new build is live and the reason becomes `match`.

CI enforces step 1: `scripts/check-version-bump.sh` fails the build when
user-visible source changed but `server/package.json` still carries the base
branch's version. It is scoped deliberately — docs-only, test-only and
tooling-only changes do **not** require a bump, since those are not user-visible
behaviour. `kanban.version.test.js` cannot catch a missing bump (it only asserts
that the current version is internally consistent), which is why the rule lives
in the workflow.

The `Audit Dependencies` CI step runs `scripts/npm-audit-gate.mjs` rather than a
bare `npm audit --audit-level=high`, so an advisory with **no upstream fix**
(any published version of the package is affected) does not block every commit
indefinitely. The bar is unchanged for everything else; the only exemptions are
dated, reasoned entries in `scripts/audit-allowlist.json` (currently none).
Entries expire fail-closed: past the expiry date the advisory
blocks the gate again, so remove an entry as soon as a patched release ships.

Run it locally against your base branch:

```sh
git fetch origin main
./scripts/check-version-bump.sh origin/main
```

---

## Roadmap / Future Enhancements

Ideas captured from community feedback (formerly `kanban_recommendations.md` /
`kanban_handover.md`) that are deliberately **not** built yet. They are also
tracked as `opt-*` backlog cards on the live board. Honest status per item:

1. ~~**Ticket Details Panel**~~ — **shipped in v2.5.0**: the task sheet now
   carries a comments thread (server-persisted `comments[]`,
   `POST /api/tasks/:id/comments`) beside the description and activity log.
   The sheet's comment, log-entry and Assign / Release forms are currently
   hidden at the owner's request (code kept); agents post comments and log
   entries, and privileged callers assign, through the API.
2. ~~**Operator Assignment**~~ — **shipped in v2.11.0**: a privileged caller
   can assign a task to a named agent (or release it) with
   `POST /api/tasks/:id/assign`; a plain assignment sets the owner + lease and
   lifts to IN_PROGRESS (or appropriate active state).
3. ~~**Custom Column Colors**~~ — **shipped in v2.5.0** (board-wide palette saved from the all-projects view since the master-password release): per-column accent
   overrides via `PUT /api/settings`, persisted per project and applied live
   over SSE.
4. ~~**Milestones / Goals**~~ — **shipped in v2.11.0**: cards carry an optional
   `milestone` label and `GET /api/milestones` rolls them up per goal (total /
   done / %) for the portfolio view.
5. ~~**Integration Hooks**~~ — **shipped in v2.11.0**: signed outbound JSON
   webhooks (`KANBAN_WEBHOOK_URLS`, HMAC-SHA256 `x-kanban-signature`) deliver
   task diff events to GitHub/Jira/any HTTP sink, alongside the Telegram
   reclaim notifier.

### From the external security & quality review (Sep 2024)

A third-party review of the codebase identified 22 findings and 12
enhancement proposals. All are triaged and tracked as `rev-*` backlog cards on
the live board (metadata `source: claude-external-review-2026-09-24`). Top
priority items:

1. ~~**Purge cross-project scope bypass (SEC-01)**~~ / ~~**Role self-assertion
   via `X-Agent-Role` (SEC-02)**~~ / ~~**Corrupt-store fail-closed (BUG-01)**~~
   — **Shipped in v2.5.2** (purge scope clamped to the authorized project,
   destructive privilege derived from the credential, corrupt store refuses to
   boot rather than loading empty).
2. ~~**Field-type validation (BUG-02)**~~ — **Shipped in v2.5.4** (non-string
   title/priority/description rejected; priority normalised to low/medium/high).
3. ~~**Soft-delete trash sink (ENH-03)**~~ — **Shipped in v2.5.6** (`DELETE`
   parks tasks in a per-project trash sink; `GET/POST/DELETE /api/tasks/trash*`).
4. ~~**Optional read authentication (ENH-01)** — `KANBAN_READ_AUTH` to gate
   GETs/SSE, with single-use HMAC stream tickets for `EventSource`.~~
   **Shipped in v2.5.7** (`KANBAN_READ_AUTH=token`, `POST /api/auth/stream-ticket`,
   client re-mints on every SSE (re)connect).
5. ~~**Backups in the deploy blueprint (ENH-02)** — enable `KANBAN_BACKUP_*` in
   `render.yaml`/`railway.json` plus a restore runbook.~~ **Shipped in v2.5.5**
   (render.yaml defaults + `scripts/restore-backup.mjs` + `docs/RESTORE.md`
   + `backup` block on `/api/health`).
6. ~~**`createTask` input hardening (BUG-03/04/05 + SEC-04)** — direct creation
   in a work state bypassed the claim contract, a body-supplied owner created
   unclaimable orphans, audit fields were forgeable, and several shapes/lengths
   were unbounded.~~ **Shipped in v2.5.8** (privileged-only non-`BACKLOG`
   creation, owner always from `/claim`, empty audit fields, validated
   `depends_on`/`metadata` + length caps).

7. ~~**Security hardening batch (BUG-07, SEC-03, SEC-05, SEC-07, ENH-09)** —
   empty/typo'd purge filters wiped the board, the HMAC session proof was
   only nonce-bound (replayable across roles/projects), SSE streams were
   uncapped, token comparison leaked length, and failed auth was unthrottled.~~
   **Shipped in v2.6.0** (recognized-key purge guard, `client_nonce:role:project`
   proof binding, `KANBAN_MAX_SSE_STREAMS`, shared constant-time
   `server/utils/constantTime.js`, `KANBAN_AUTH_RATE_LIMIT_PER_MIN`).

8. ~~**Server robustness batch (BUG-06, BUG-08, BUG-10, BUG-11, IMPL-01, IMPL-02,
   ENH-05)** — an `archive`-named project disappeared on restart, dependency
   cycles were accepted, a port-bind failure crashed the process, a stale
   sibling-repo storage path could be used when unconfigured, the deploy
   healthcheck hit an always-200 endpoint, Telegram alerts lost their critical
   rows under truncation, and the deploy CORS origin lost its scheme.~~
   **Shipped in v2.7.0** (archive skip removed, depth-capped dependency-cycle
   DFS, `server.on('error')` in `startServer`, in-repo `server/data` default,
   `GET /api/health/ready` + `render.yaml` healthcheck, protected-row Telegram
   truncation, `RENDER_EXTERNAL_URL` + scheme-normalising CORS).

The full list (SEC-01..07, BUG-01..11, PERF-01/02, IMPL-01/02,
ENH-01..12) lives on the `kanbann` project of the live board.

9. ~~**Performance batch (PERF-01/02, ENH-08)** — SSE re-sent the whole board
   per mutation, every JSON write rewrote the whole partition under the global
   lock, and `agent_logs`/`comments` grew unbounded.~~ **Shipped in v2.8.0**
   (diff events by default + one combined board/settings stream, optional
   `KANBAN_STORAGE_JOURNAL` append-only JSON journal, `KANBAN_INLINE_LOG_CAP` /
   `KANBAN_INLINE_COMMENT_CAP` inline caps with sidecar spill and
   `GET /api/tasks/:id/logs` paging).

10. ~~**Ops / tooling batch (ENH-04/06/07/10, SEC-06)** — no persisted audit
    log, no dependency auditing in CI, no browser-level smoke test, no
    generated config reference, and a Vite dev-server advisory.~~ **Shipped in
    v2.9.0** (`KANBAN_AUDIT_LOG` + `GET /api/audit`, `npm audit` + Dependabot in
    CI, `scripts/check-browser-smoke.mjs`, `docs/CONFIGURATION.md` +
    `.env.example` + drift guard, Vite 5 → 7).

11. ~~**Mobile rendering (board unusable on phone-width viewports)** — the
    header + filter chrome free-wrapped into ~10 rows, the column scroll-arrow
    buttons overlaid card content, and task-card IDs collapsed to 1–2
    characters behind the badge row.~~ **Shipped in v2.9.1** (phone-only
    `⋯` / `Filters` disclosures collapse the secondary controls, the paging
    arrows are `hidden … md:flex`, and the card badge group wraps full-width on
    phones; chrome measured 299px → 155px at 390px).

12. ~~**Revocable sessions + a modular store**~~ — **shipped in v2.10.0**:
    HMAC session tokens now carry a `jti` and can be revoked instantly via
    `POST /api/auth/revoke` (ENH-12), and the ~3.9k-line `server/store.js`
    monolith was split into `state-machine.js` / `task-identity.js` /
    `task-fields.js` / `storage.js` with `store.js` re-exporting every symbol so
    all importers are unchanged (ENH-11).

---

## License

MIT License. See [LICENSE](LICENSE) for details.
