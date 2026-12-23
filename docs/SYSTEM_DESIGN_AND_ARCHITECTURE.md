# Agent Kanban Board — System Design & Architecture Specification

**System Version:** 3.31.2<br>
**Target Environment:** Local-first Autonomous AI Agent Swarms & Human Ops Oversight  
**Repository:** `agent-kanban-board`

---

## 1. Executive Summary & Design Philosophy

The **Agent Kanban Board** is a specialized, local-first state dashboard and orchestration register engineered specifically for swarms of autonomous AI coding agents (such as Claude Code, Codex, Antigravity, or custom loop runners).

### Key Architectural Tenets

1. **Agent-Driven, Headless-First Operation:**
   Traditional Kanban tools (Jira, Trello, Linear) are human-centric, featuring drag-and-drop interactions, complex auth flows, and heavy relational dependencies. In contrast, this board is built for programmatic interaction via lightweight REST HTTP calls.
2. **Intentional Omission of Drag-and-Drop:**
   Drag-and-drop interactions are deliberately excluded from the user interface. In an autonomous swarm loop, cards represent executing git worktrees, active processes, and test runs. Accidental human clicks or drag events could corrupt state machines and cause split-brain executions.
3. **Local-First & Telemetry-Zero:**
   The entire system runs locally on `localhost` (API default: port 4000; UI default: port 5173). There are no cloud dependencies, external databases, SaaS subscriptions, or telemetry calls.
4. **Real-Time Human Observability via Server-Sent Events (SSE):**
   Human operators monitor autonomous swarms live. Any agent mutation (task creation, claim, transition, log entry) updates in-memory state and immediately broadcasts to all connected browser clients via an SSE stream with zero manual page refreshes.
5. **Strict State Machine & Role-Based Access Control (RBAC):**
   Transitions follow the v3 8-state lifecycle (ADR-004; `server/state-machine.js`): `BACKLOG → READY → PLANNING → IN_PROGRESS → IN_REVIEW → VALIDATION → READY_TO_SHIP → DONE`, plus the side state `BLOCKED`. Only `READY` cards can be claimed (a claim lands on `PLANNING` for a planner, `IN_PROGRESS` otherwise). Roles (`planner`, `builder`, `reviewer`, `tester`/`validator`, `releaser`, plus the privileged `runner`/`system`/`human`/`admin`) are strictly bound to allowable transitions. Legacy v2 names (`BUILDING`, `IN_TEST`, `TODO`) are still accepted on input and normalized to `IN_PROGRESS`, `VALIDATION` and `BACKLOG`.
6. **Dual Persistence Strategy (Pluggable Storage):**
   Supports standalone atomic single-file JSON persistence for isolated workstations, or Git-backed YAML cards (`ops/kanban/<id>.yml`) where every state transition creates an atomic Git commit (`ops(<id>): kanban <STATUS>`).

---

## 2. Technology Stack

### 2.1 Backend Server

| Layer / Concern | Technology | Version | Purpose / Rationale |
|---|---|---|---|
| **Runtime** | Node.js (ESM) | >=20.3 (CI: 20.x, 22.x) | Native ES Modules (`"type": "module"`), native `node:test` runner, native `fetch`, native `fs/promises`. |
| **HTTP Framework** | Express | ^5.3.0 | Minimalist HTTP routing, middleware pipeline, and streaming response handler for SSE. |
| **Persistence (YAML)** | `yaml` | ^2.9.1 | High-performance YAML parsing and stringification for Git-backed cards. |
| **Response Compression** | `compression` | ^1.8.2 | Compresses API and static responses. `/api/events` is excluded from this middleware and compresses its own frames when the client accepts it. |
| **Cross-Origin Control** | `cors` | ^2.8.5 | Restricts browser access strictly to the configured frontend origin. |
| **Version Control Integration** | `child_process.execFile` (promisified) | Native | Direct execution of `git add` and `git commit` without external Git wrapper overhead. |
| **Health & Readiness** | `server/routes/health.js` | Native | `GET /api/health` (+ `/healthz`) is a liveness probe that always answers 200 to a probe that sends no token (with `KANBAN_READ_AUTH=token` an invalid token presented there counts a failed-auth strike, since 3.18.1), with store/reaper/backup state and `credential_map` (§2.10); `GET /api/health/ready` returns 503 until the store has loaded, and `render.yaml` health-checks that path. |
| **Credential Coverage (§2.10)** | `server/utils/credentialMap.js` | Native | Boot-time comparison of `KANBAN_PROJECT_TOKENS` against known store projects; exposes `credential_map: { status, covered, missing, extra }` on `GET /api/health` to alert on truncated token maps without taking down the board. |
| **Deploy Drift (§2.10, v3.9.5; semver + tags fallback v3.12.7)** | `server/deployDrift.js`, `server/semver.js` | Native | Compares the running `server/package.json` version with the newest published version once after boot and every `KANBAN_DEPLOY_DRIFT_INTERVAL_MS` (default 2 h since v3.23.0, was 30 min), plus one extra recheck 60 s after the grace boundary of a pending mismatch, and exposes `deploy_drift: { status, reason, running, latest_tag, source, checked_at, drift_since }` on `GET /api/health`. The comparison is semver, not string equality, and it is one-directional: `drift` means only that the running build is BEHIND the newest version; a build ahead of the newest release is `in_sync`. The monitor reads `releases/latest` first and falls back to the repository's tag list (`KANBAN_DEPLOY_DRIFT_TAGS_API_URL`, derived from the release URL) when the release is missing or older than the highest semver tag; `source` records which feed won. Drift only after `KANBAN_DEPLOY_DRIFT_GRACE_MS` (default 45 min); the timer is started only from `startServer` and the Telegram alert fires on transitions only. It exists because a hosted service with `checkSuites: true` SKIPS a deploy when CI is red and keeps serving the previous build with a green health probe. The GitHub side (`.github/workflows/deploy-drift.yml`, v3.23.0) is event-driven, not polled: on `workflow_run` completion of CI for a push to `main`, a failure opens or updates the single `Deploy drift:` `ops` issue immediately, and a success makes ONE non-blocking check that closes an open issue only when the live `/api/health` version is >= `server/package.json` at `head_sha` (it must not wait, because Railway holds the deploy until every check suite on the commit, this run included, has finished). A daily safety-net cron (05:17 UTC) and `workflow_dispatch` read the cached `deploy_drift` verdict and close the issue only when `reason` is `match`/`running_ahead`, live >= `server/package.json` on `main`, and the latest push CI on `main`'s tip succeeded. The close step closes EVERY open `Deploy drift:` issue (a duplicate from overlapping runs included) and never fails the run; failing to file the issue is fatal only on the CI-failure path (that deploy is already skipped), and a warning with exit 0 on the safety-net path, whose check suite sits on `main`'s tip where a red run could make Railway skip a waiting deploy. `GITHUB_TOKEN` only (`contents: read`, `issues: write`, `actions: read`). |
| **Stateless Session & Stream Tickets** | `server/sessionAuth.js`, `server/sessionChallenge.js`, `server/streamTicket.js` | Native | HMAC stateless tokens for web sessions and single-use 60s stream tickets for EventSource streaming. |
| **Anonymous Bug Reports / Feature Requests** | `server/routes/bugReports.js`, `server/telegramSend.js` | Native (Telegram Bot API over global `fetch`) | Public "Report a Bug/Request a feature" form with Cloudflare Turnstile verification, honeypot protection and in-memory rate limiting. Each report is one private Telegram message to the owner, sent by the board's existing bot to `KANBAN_REPORT_TELEGRAM_CHAT_ID` or else `KANBAN_TELEGRAM_CHAT_ID`; it creates no card and no GitHub issue, and never carries the visitor's IP. |
| **Ask-the-Board Knowledge Engine** | `server/routes/ask.js`, `server/askKnowledge.js` | Native | Password-gated (`x-ask-pass`) Q&A assistant with verbatim source-code retrieval and in-process live snapshots. Supports OpenRouter API and local Ollama (`qwen3.6:latest`) models. |

### 2.2 Frontend Client

| Layer / Concern | Technology | Version | Purpose / Rationale |
|---|---|---|---|
| **Core UI Framework** | React | ^19.3.1 | Functional components, hooks (`useState`, `useEffect`, `useMemo`, `useCallback`, `useLayoutEffect`, `useRef`), `React.memo` render gating on `Column`/`TaskCard`, React.StrictMode. |
| **DOM Renderer** | React DOM | ^19.3.1 | Client-side root mounting (`createRoot`). |
| **Build & Dev Server** | Vite | ^8.3.8 | Lightning-fast HMR, ES module bundling, asset optimization, `/api` dev proxy to the backend. |
| **Language** | TypeScript | ^7.0.2 | Strict type definitions (`types.ts`, `status.ts`, component props). |
| **Styling Engine** | Tailwind CSS v4 | ^4.3.5 | Utility-first styling with `@tailwindcss/vite` adhering to the editorial minimalist design system. |
| **Theming** | CSS custom properties + `color-scheme` | Browser Native | Warm-cream light / midnight-navy blueprint dark palettes (adopted from the Stack Field Guide); explicit choice beats OS preference; persisted in `localStorage`; native controls follow the active scheme. |
| **Responsive Layout** | Tailwind breakpoints + `100dvh` + one phone-layout media block | Browser Native | Two layouts (v3.2.4). Desktop/tablet/mouse/landscape: the `h-screen` (`100dvh`) app shell with internal column scrolling, html/body `overflow: hidden`. Phone layout (`(max-width: 47.99rem) and (pointer: coarse)`): the document scrolls like a normal website (html scroller, sticky `.app-header`, full-height columns in the horizontal snap strip, Portfolio/About flow), the only way iOS Safari draws content behind its translucent floating toolbar; full-height overlays lock the document scroll (`lib/scrollLock.ts`). The header pads `env(safe-area-inset-top)` (`viewport-fit=cover`). `.h-screen` stays `100dvh` for TaskSheet/BugReportDialog so their pinned footers stay visible. `85vw` snap-scroll columns below `md` (`w-72` from `md` up) with bottom scroll padding of `safe-area-inset-bottom + 5rem` on coarse pointers below `md` (Column/Portfolio/About) so the last row can clear the floating toolbar, Signal Rail collapses into a slide-over drawer below `md`. Below `md`/`sm` the secondary header and toolbar controls collapse behind a `⋯` / `Filters` disclosure (v2.9.1), the column paging arrows are `hidden … md:flex`, and the task-card badge group wraps full-width so the id stays readable. Phone controls carry `py-1.5` touch padding. `touch-action: pan-x pan-y` on EVERY element (`*`, v3.2.4 — WebKit resets the effective value at each scroll container, so a root-only rule never reached the board) + a JS guard (multi-touch `touchmove`, WebKit `gesture*`; non-passive, capture, on document and window; no wheel listener, so desktop zoom is untouched) block pinch zoom without narrowing any scroll axis; `text-size-adjust: 100%` stops WebKit's text autosizer from inflating prose independently of the `any-pointer: coarse` input-zoom rule. |
| **Top-Level Views** | React state (no router) | Browser Native | A segmented **Board / About** switcher drives a `useState<'board' \| 'portfolio' \| 'about'>` (the **Portfolio** tab is currently hidden: its entry in `App.tsx` is commented out, the view and its code remain, and a stored `portfolio` view resolves to the board). The **About** view (`components/About.tsx`, data in `lib/aboutContent.ts`) is an in-app product overview that takes the live server `version` prop so it can never go stale, featuring an interactive 24-minute system walkthrough video with chapter jump chips. |
| **Board Filters & Sorting** | `components/BoardFilters.tsx`, `lib/filterTasks.ts`, `lib/boardSort.ts` | Browser Native | Live substring search (id/title/description/branch/agent/project), priority + assignee quick filters, and a persisted column sort (`priority \| updated \| id`, stable, re-applied on every SSE snapshot under `localStorage kanban.sort`). |
| **Metrics Dashboard** | `components/MetricsDashboard.tsx`, `lib/dashboardMetrics.ts` | Browser Native | Toggleable 7-tile summary (Total, Backlog, In Flight, Blocked, Completed, Avg Cycle Time, Overdue/Stalled) computed from the **unfiltered** task list so totals stay stable while filters narrow the board. |
| **Milestones** | `components/Portfolio.tsx`, `server/routes/milestones.js` | Browser Native | v2.11.0 (opt-milestones): cards carry an optional `milestone` label; `GET /api/milestones` rolls live cards up per goal (total / done / %) for the portfolio view. |
| **Lease Windows & Bulk Renewal** | `server/store.js` · `leaseWindowFor`, `renewAllLeases`, `routes/agents.js` | Server | v2.12.0: a claim may request its own `lease_ms` (persisted as `claim_lease_ms`, clamped to `KANBAN_MIN_LEASE_MS`..`KANBAN_MAX_LEASE_MS`); every later renewal keeps that window, so a long job is not shrunk back to the global TTL. `POST /api/agents/:agent_id/heartbeat` renews every lease the agent holds in one call, and a holder write re-arms the holder's other leases (RC-1/RC-2 false-reclaim fix). |
| **Operator Assignment** | `server/store.js` · `assignTask`, `components/TaskSheet.tsx` | Browser Native | v2.11.0 (opt-operator-assignment): a privileged caller can assign a task to a named agent (or release it) via `POST /api/tasks/:id/assign` (the sheet's Assign / Release block is currently hidden; the API is the way in); assignment sets the owner + lease and lifts a BACKLOG or READY card to IN_PROGRESS (releasing an active card returns it to READY), bypassing the dependency/contention gates by design. |
| **Integration Webhooks** | `server/webhooks.js` | Node HTTPS | v2.11.0 (opt-integration-hooks): signed (HMAC-SHA256) outbound JSON POSTs on task diff events to every `KANBAN_WEBHOOK_URLS` sink; fail-silent, no new dependency. |

| **Custom Column Colors** | `routes/settings.js`, `store.js` (`getSettings`/`updateSettings`), `lib/columnColors.ts`, `components/ColumnColorsControl.tsx` | Server + Client | v2.5.0 per-project accent overrides resolved stock → board default → project override, persisted through both storage backends and pushed live over an SSE `event: settings`; the palette is the design system's 8 accent tokens (no raw hex). |
| **Task Comments** | `store.js` (`addComment`), `POST /api/tasks/:id/comments`, `components/TaskSheet.tsx` | Server + Client | v2.5.0 discussion thread per card, a `comments[]` array deliberately separate from the `agent_logs` machine audit trail; escapeHtml on write, §2.6 CAS guard, one version bump, KB-05 persist-first. The sheet shows the thread read-only; its comment composer is currently hidden (agents post through the API). |
| **Project Deep Link** | URL query + local storage | Browser Native | On load the client reads `?project=` (as sent in reclaim alerts), scopes the board to that project, persists the choice, and removes the one-time query parameter. |
| **Stage Ownership** | `stage_owners` task map | Server + React UI | Create, patch-transition, and claim writes record the responsible actor for each stage; the task inspector and alerts surface that ownership history. Since v3.21.0 `assigned_agent` itself follows custody: a legal transition by the expected stage worker transfers the lease, and rejection/demotion edges release it to the pool. |
| **Privileged Cleanup** | `deleteTask` / `purgeTasks` | Express + store | `DELETE /api/tasks/:id` and `POST /api/tasks/purge` are privileged-role-only, audited cleanup operations. |
| **Real-Time Transport** | W3C `EventSource` (SSE) | Browser Native | Automatic reconnects, low overhead streaming, unidirectional server-to-client push. **Diff events are the default** (one `task.<kind>` per changed task); `?mode=snapshot` restores whole-board snapshots and `?prime=1` sends an initial `event: tasks` snapshot. A single client stream carries both diffs and `event: settings` (v2.8.0). |
| **Outbound Alerts** | Telegram Bot API via global `fetch` | Node 20/22 native | `server/notifier.js` subscribes to the diff event stream and posts a full-detail alert for five events by default: the reclaims `lease_expired`, `orphan_normalized` and `progress_stalled`, and the early warnings `stall_warning` and `lease_warning` (§5.3); `KANBAN_NOTIFY_EVENTS` replaces that list. No dependency; off unless a bot token + chat id are configured; delivery is fail-silent so an outage never affects the board. Alerts that exceed Telegram's 4096-char limit drop low-value rows first and always keep the reason, holder, and board deep link. |
| **Daily Backup (v3.17.1)** | Telegram Bot API `sendDocument`, system `tar` | Node 20/22 native `fetch` + `FormData` | `server/telegramBackup.js` snapshots all board data under the mutation lock (`runBackupNow`), packs a `.tar.gz` and sends it to the Telegram chat once a day at `KANBAN_TELEGRAM_BACKUP_HOUR` in `KANBAN_TELEGRAM_BACKUP_TZ` (default 03:00 `Asia/Dubai`). Off by default; DST-safe scheduler; retries, failure alert, 50 MB guard, 24 h marker file. |
| **Bundling for Tests** | `esbuild` | ^0.25.0 | On-the-fly TS bundling in `.mjs` test runner across Node 20.x & 22.x. |

### 2.3 Typography & Design System

- **Display Serif:** `Instrument Serif` (editorial headers, title badges).
- **Technical Monospace:** `JetBrains Mono` / System Monospace (`ui-monospace`, `SF Mono`, `Menlo`, `Consolas`) with `tabular-nums` for card IDs, counts, timestamps, and metric rollups.
- **Body Sans-Serif:** System UI stack (`system-ui`, `-apple-system`, `Segoe UI`, `Helvetica`, `Arial`).
- **Surface & Hairlines:** 1px borders (`border-line`), 0px radius on cards, 3px vertical severity stripe on cards; dropshadows and heavy gradients are banished.
- **Theme Support:** Dynamic CSS custom properties with an Auto/Light/Dark toggle (v2.17.0); Auto follows the OS `prefers-color-scheme` live (a `matchMedia` change listener, no reload needed) and is the default with no stored choice, an explicit Light/Dark choice wins outright, and `color-scheme` keeps native form controls in sync.
- **Responsive Behaviour:** The app shell wraps rather than overflowing horizontally; board columns snap-scroll at `85vw` on mobile; the Signal Rail is a docked sidebar at `md`+ and a slide-over drawer below `md`. On phones the secondary header/toolbar controls sit behind a `⋯` / `Filters` disclosure, the column paging arrows are hidden below `md`, and the task-card badge group wraps full-width under the id — so the board keeps most of the viewport and cards stay readable (v2.5.9 toolbar reachability, v2.9.1 chrome budget + card header).

---

## 3. Layered System Architecture

```mermaid
flowchart TD
    subgraph Layer1 ["1. Client & Actor Layer"]
        A_Builder["Autonomous Agent: Builder\n(Implementation & code authoring)"]
        A_Reviewer["Autonomous Agent: Reviewer\n(Diff review & quality gate)"]
        A_Tester["Autonomous Agent: Tester / Validator\n(Verification & regression check)"]
        A_Runner["Swarm Runner / Human Admin\n(Task initialization, triage & recovery)"]
        WebUI["Web Dashboard & Field Guide\n(React 19 + TypeScript + Vite 8 SPA)"]
    end

    subgraph Layer2 ["2. Transport, Ingress & Security Pipeline"]
        CORS_Gate["CORS Allow-List Guard\n(middleware/cors.js)"]
        BodyParser["Body Parser & Trust Proxy\n(express.json, trust proxy: off unless KANBAN_TRUST_PROXY)"]
        
        subgraph PreAuth ["Pre-Auth Routes (Mounted before Auth Guard)"]
            AuthRoute["/api/auth\n(HMAC Session Handshake, Tickets & Revocation)"]
            BugReports["/api/bug-reports\n(Turnstile Captcha, Honeypot & Rate Limits)"]
            AskRoute["/api/ask\n(Password Gate 'x-ask-pass' & Rate Limits)"]
        end
        
        AuthMiddleware["Auth & RBAC Middleware\n(Bearer / X-API-Token / KANBAN_PROJECT_TOKENS)"]
        RateLimitMiddleware["Per-Project Mutation Rate Limiter\n(middleware/rateLimit.js)"]
    end

    subgraph Layer3 ["3. API Routing & Knowledge Layer"]
        TaskRouter["/api/tasks\n(CRUD, Claim, Heartbeat, Logs, Comments, Assign, Purge)"]
        AuxRouters["Auxiliary Routers\n(/api/projects, /api/agents, /api/metrics, /api/settings,\n/api/milestones, /api/audit, /api/health)"]
        AskKnowledge["Ask Knowledge Engine (askKnowledge.js)\n(Verbatim Source-Code Retrieval & Live In-Process Snapshot)"]
        SSE_Route["Real-Time Streaming (/api/events)\n(SSE mode=diff, 60s Stream Tickets, Cap Guard)"]
    end

    subgraph Layer4 ["4. Core Engine & Concurrency Control (server/store.js)"]
        MutationLock["withMutationLock(operation)\n(Process-Local Sequential Promise Queue · ADR-003)"]
        FieldValidator["Field & Dependency Validator\n(validatePriority, validateDependsOn, validateMetadata)"]
        StateMachine["State Machine Engine (state-machine.js)\n(8 States + BLOCKED · canTransition · 409 Conflict)"]
        RoleGuard["Role Permission Guard\n(canRoleTransition · 403 Forbidden)"]
        ClaimCore["Lease & Claim Controller\n(applyClaim, renewAllLeases, leaseWindowFor)"]
        Reaper["Background Reaper (Every 30s)\n(Sweeps lease_expired, progress_stalled, orphan_normalized -> READY)"]
    end

    subgraph Layer5 ["5. Pluggable Storage Layer — PERSIST FIRST (KB-05)"]
        StorageFactory["getStorage(project)\n(Atomic Disk Write PRECEDES In-Memory State)"]
        JsonBackend["JsonStorage\n(writeAtomic tmp-rename to tasks/<project>.json · .journal.jsonl)"]
        GitBackend["GitYamlStorage\n(1 YAML card/task + 1 Git Commit/transition)"]
    end

    subgraph Layer6 ["6. In-Memory State & Event Fan-Out Bus"]
        MemState["In-Memory Cache & Index\n(tasks[] + project/id index updated only on disk success)"]
        EventBus["notify({ kind, task, prev, project })\nonDiff · onChange · onAudit Listeners"]
        Notifier["Telegram Notifier (notifier.js)\n(Reclaim alerts, stall & lease warnings)"]
        Webhooks["Signed Webhooks (webhooks.js)\n(HMAC-SHA256 event envelopes to subscriber URLs)"]
        AuditSink["Audit Logger (auditLog.js)\n(Appends JSONL audit lines)"]
    end

    A_Builder -->|"HTTP POST / PATCH"| CORS_Gate
    A_Reviewer -->|"HTTP PATCH"| CORS_Gate
    A_Tester -->|"HTTP PATCH"| CORS_Gate
    A_Runner -->|"HTTP POST / PATCH / DELETE"| CORS_Gate
    WebUI -->|"HTTP REST /api/*"| CORS_Gate
    WebUI -.->|"SSE /api/events"| SSE_Route

    CORS_Gate --> BodyParser
    BodyParser --> AuthRoute
    BodyParser --> BugReports
    BodyParser --> AskRoute
    AskRoute --> AskKnowledge
    BodyParser --> AuthMiddleware

    AuthMiddleware --> RateLimitMiddleware
    RateLimitMiddleware --> TaskRouter
    RateLimitMiddleware --> AuxRouters

    TaskRouter --> MutationLock
    AuxRouters --> MutationLock
    Reaper -.->|"Scheduled Sweep"| MutationLock

    MutationLock --> FieldValidator
    FieldValidator --> ClaimCore
    ClaimCore --> StateMachine
    StateMachine --> RoleGuard
    RoleGuard --> StorageFactory

    StorageFactory --> JsonBackend
    StorageFactory --> GitBackend

    JsonBackend -->|"Disk Write Confirmed"| MemState
    GitBackend -->|"Commit Confirmed"| MemState

    MemState --> EventBus
    EventBus -->|"Diff Events"| SSE_Route
    EventBus -->|"Reclaims & Warnings"| Notifier
    EventBus -->|"Webhook Envelopes"| Webhooks
    EventBus -->|"Audit Records"| AuditSink

    SSE_Route -->|"Live Diff Stream"| WebUI
```

---

## 4. State Machine & Access Control Engine

### 4.1 State Machine Transition Graph with RBAC

The loop lifecycle is strictly deterministic (ADR-001). Arbitrary state transitions are rejected with `409 Conflict`. Role violations are rejected with `403 Forbidden`.

**Roles are server-derived, not caller-declared (v3.8.0, ADR-005).** `req.caller.role` comes from the credential that proved the request: a role-bound `KANBAN_PROJECT_TOKENS` credential (`{"token":"…","role":"…"}`) forces its role and a conflicting `X-Agent-Role` header is ignored (audited as `role_binding_mismatch`); the `KANBAN_ADMIN_TOKEN` derives `admin`; session tokens carry their server-issued role; only legacy unbound credentials honor the header (never the `PATCH` body — a body `role` is a `400`). Privileged roles (`runner`/`system`/`human`/`admin`) cannot be bound to a shared credential.

**Identity is server-derived too (v3.12.8, A7).** `req.caller.agent_id` follows the same rule as the role: a credential may bind `agent_id` (`{"token":"…","agent_id":"agent-7"}`, optionally with `role`), and that bound identity wins over `X-Agent-Id` and over any body `agent_id`; a conflict is ignored and audited as `identity_binding_mismatch` (one redacted console line + one audit entry, never a token value), and `req.caller.agentSource` records where identity came from (`credential`, `session`, `admin_token`, `header`). Sessions minted by `POST /api/auth/session` carry the bound `agent_id` when the handshake presented an identity-bound credential, never a body value. On legacy unbound credentials the header remains the identity channel, but a body `agent_id` alone is no longer identity for a non-privileged caller — the fallback that let a project token claim to be any agent. The admin token and an UNBOUND privileged session may still assert identity via header or body; a session minted from an identity-bound credential keeps that identity even when its role is privileged. `agent_id` is 1-64 chars from `[A-Za-z0-9._@:/-]`, and one token bound to different agent ids across projects is rejected (identity must not change with scope), mirroring the role rule.

**Harness is declared and validated (v3.22.0).** `req.caller.harness` records which agent harness made the write, separately from the role. The middleware reads `X-Agent-Harness`, lowercases and trims it, and checks it against an allowlist (`claude,codex,agy,hermes,devin,pi,opencode`, replaced by `KANBAN_AGENT_HARNESSES`, read per request). An unlisted value on a mutation is answered with a plain `400` before any auth branch runs, so nothing is written on any path and no failed-auth strike is recorded; reads drop it silently. A credential may bind `"harness"` (format-checked in the parser, allowlist-checked per request, so an allowlist edit cannot make the token map malformed); the bound value wins over the header, a conflict is audited as `harness_binding_mismatch`, and sessions minted from that credential carry it. The store (`server/store/attribution.js`) writes `stage_harnesses[status]` wherever it writes `stage_owners` (claim, transition, assign; trash restore resets both; legacy status keys migrate together), a `last_actor {agent_id, role, harness}` on every caller-attributed write except lease-only renewals, and `role` + `harness` on caller-written `agent_logs` entries and (v3.22.1) comment entries; a comment does not move `last_actor`. All of these are server-owned: create builds an explicit record and PATCH applies an allowlist. Since v3.22.1 a header that arrives comma-joined (sent twice, folded by Node into `codex, codex`) is accepted when every part normalises to the same allowed name; differing, empty or unlisted parts stay a `400`.

**Multi-role detection (v3.9.0, ADR-006).** Because the role is derived from the credential, the server can also see when ONE `X-Agent-Id` presents **bound credentials for more than one role** on the same project. `server/utils/roleCrossing.js` records the bound roles each agent has presented (process-local, per project) and the middleware emits a `role_crossing` audit event — one console line plus one audit entry naming the roles, never a token value. The event is a **review prompt, not a violation**: the request is always served, the failed-auth rate limiter is untouched, and the admin token and legacy unbound credentials are not tracked. The signal is **off by default** (`KANBAN_ROLE_CROSSING_AUDIT`), because unlike `role_binding_mismatch` a crossing is easy to produce legitimately (an orchestrator, a CI runner, planner+builder work) — a deployment opts in deliberately. It is independent of the client-side solo-run severity marks, which are derived read-side from `stage_owners` and need no server signal.

```mermaid
flowchart LR
    subgraph Legend ["Permissions Legend (v3, ADR-004)"]
        L1["Planner: Ready, Planning, In Progress"]
        L2["Builder: In Progress, In Review"]
        L3["Reviewer: Validation, return to In Progress"]
        L4["Tester: Ready to Ship, return to In Progress"]
        L5["Releaser: Done"]
        L6["Runner/Admin: Blocked, any legal move"]
    end

    B[("BACKLOG")]
    RDY["READY (claimable)"]
    PLN["PLANNING"]
    PRG["IN_PROGRESS"]
    REV["IN_REVIEW"]
    VAL["VALIDATION"]
    RTS["READY_TO_SHIP"]
    BLK{{"BLOCKED"}}
    DN((("DONE (Terminal)")))

    B -->|"ready\n[Planner]"| RDY
    RDY -->|"claim (planner)\n[Planner]"| PLN
    RDY -->|"claim\n[Builder]"| PRG
    RDY -->|"deprioritize\n[Runner/Admin]"| B
    PLN -->|"plan done\n[Planner]"| PRG
    PLN -->|"un-plan\n[Planner]"| RDY
    PRG -->|"submit\n[Builder]"| REV
    PRG -->|"re-plan\n[Planner]"| PLN
    REV -->|"approve\n[Reviewer]"| VAL
    REV -->|"request changes\n[Reviewer]"| PRG
    VAL -->|"verified\n[Tester]"| RTS
    VAL -->|"regression\n[Tester]"| PRG
    RTS -->|"release\n[Releaser]"| DN
    RTS -->|"rework\n[Releaser]"| PRG

    B & RDY & PLN & PRG & REV & VAL & RTS -->|"blocked\n[Runner/Admin]"| BLK
    BLK -->|"unblock / deps done\n[Runner/Admin, auto]"| RDY

    classDef backlog fill:#f1f1ef,stroke:#787774,stroke-width:1px,color:#191b1e;
    classDef active fill:#e6eef2,stroke:#1f5673,stroke-width:2px,color:#1f5673;
    classDef review fill:#f7f0e0,stroke:#886812,stroke-width:2px,color:#886812;
    classDef blocked fill:#eeeeec,stroke:#4a4d52,stroke-width:2px,color:#4a4d52;
    classDef done fill:#edf3ec,stroke:#346538,stroke-width:2px,color:#346538;

    class B,RDY backlog;
    class PLN,PRG active;
    class REV,VAL,RTS review;
    class BLK blocked;
    class DN done;
```

#### Transition Table

Generated from `server/state-machine.js` (`VALID_TRANSITIONS` × `canRoleTransition`). `BLOCKED` can also return to `PLANNING`, `IN_PROGRESS`, `IN_REVIEW` or `VALIDATION` (privileged roles); dependency completion auto-returns a blocked card to `READY`. Any role may move a card into `IN_PROGRESS` because that is also every stage's "send back for rework" target.

| Origin State | Destination State | Allowed Roles | HTTP Status on Illegal Transition | HTTP Status on Role Violation |
|---|---|---|---|---|
| `BACKLOG` | `READY` | `planner`, `runner`, `system`, `human`, `admin` | `409 Conflict` | `403 Forbidden` |
| `BACKLOG` | `BLOCKED` | `runner`, `system`, `human`, `admin` | `409 Conflict` | `403 Forbidden` |
| `READY` | `PLANNING` | `planner`, `runner`, `system`, `human`, `admin` | `409 Conflict` | `403 Forbidden` |
| `READY` | `IN_PROGRESS` | `planner`, `builder`, `reviewer`, `tester`, `validator`, `releaser`, `runner`, `system`, `human`, `admin` | `409 Conflict` | `403 Forbidden` |
| `READY` | `BACKLOG` | `runner`, `system`, `human`, `admin` | `409 Conflict` | `403 Forbidden` |
| `READY` | `BLOCKED` | `runner`, `system`, `human`, `admin` | `409 Conflict` | `403 Forbidden` |
| `PLANNING` | `IN_PROGRESS` | `planner`, `builder`, `reviewer`, `tester`, `validator`, `releaser`, `runner`, `system`, `human`, `admin` | `409 Conflict` | `403 Forbidden` |
| `PLANNING` | `READY` | `planner`, `runner`, `system`, `human`, `admin` | `409 Conflict` | `403 Forbidden` |
| `PLANNING` | `BLOCKED` | `runner`, `system`, `human`, `admin` | `409 Conflict` | `403 Forbidden` |
| `IN_PROGRESS` | `IN_REVIEW` | `builder`, `runner`, `system`, `human`, `admin` | `409 Conflict` | `403 Forbidden` |
| `IN_PROGRESS` | `PLANNING` | `planner`, `runner`, `system`, `human`, `admin` | `409 Conflict` | `403 Forbidden` |
| `IN_PROGRESS` | `BLOCKED` | `runner`, `system`, `human`, `admin` | `409 Conflict` | `403 Forbidden` |
| `IN_REVIEW` | `VALIDATION` | `reviewer`, `runner`, `system`, `human`, `admin` | `409 Conflict` | `403 Forbidden` |
| `IN_REVIEW` | `IN_PROGRESS` | `planner`, `builder`, `reviewer`, `tester`, `validator`, `releaser`, `runner`, `system`, `human`, `admin` | `409 Conflict` | `403 Forbidden` |
| `IN_REVIEW` | `BLOCKED` | `runner`, `system`, `human`, `admin` | `409 Conflict` | `403 Forbidden` |
| `VALIDATION` | `READY_TO_SHIP` | `tester`, `validator`, `runner`, `system`, `human`, `admin` | `409 Conflict` | `403 Forbidden` |
| `VALIDATION` | `IN_PROGRESS` | `planner`, `builder`, `reviewer`, `tester`, `validator`, `releaser`, `runner`, `system`, `human`, `admin` | `409 Conflict` | `403 Forbidden` |
| `VALIDATION` | `BLOCKED` | `runner`, `system`, `human`, `admin` | `409 Conflict` | `403 Forbidden` |
| `READY_TO_SHIP` | `DONE` | `releaser`, `runner`, `system`, `human`, `admin` | `409 Conflict` | `403 Forbidden` |
| `READY_TO_SHIP` | `IN_PROGRESS` | `planner`, `builder`, `reviewer`, `tester`, `validator`, `releaser`, `runner`, `system`, `human`, `admin` | `409 Conflict` | `403 Forbidden` |
| `READY_TO_SHIP` | `BLOCKED` | `runner`, `system`, `human`, `admin` | `409 Conflict` | `403 Forbidden` |
| `BLOCKED` | `BACKLOG` | `runner`, `system`, `human`, `admin` | `409 Conflict` | `403 Forbidden` |
| `BLOCKED` | `READY` | `planner`, `runner`, `system`, `human`, `admin` | `409 Conflict` | `403 Forbidden` |
| `BLOCKED` | `PLANNING` | `planner`, `runner`, `system`, `human`, `admin` | `409 Conflict` | `403 Forbidden` |
| `BLOCKED` | `IN_PROGRESS` | `planner`, `builder`, `reviewer`, `tester`, `validator`, `releaser`, `runner`, `system`, `human`, `admin` | `409 Conflict` | `403 Forbidden` |
| `BLOCKED` | `IN_REVIEW` | `builder`, `runner`, `system`, `human`, `admin` | `409 Conflict` | `403 Forbidden` |
| `BLOCKED` | `VALIDATION` | `reviewer`, `runner`, `system`, `human`, `admin` | `409 Conflict` | `403 Forbidden` |
| `DONE` | *(Any)* | **None (Terminal state)** | `409 Conflict` | `409 Conflict` |

---

## 5. Concurrency & Contention Engineering

### 5.1 Claim Contention Sequence Diagram

In a multi-agent swarm, multiple agents may race to claim the same backlog item simultaneously. The diagram below illustrates how the process-local lock and claim validator handle contention deterministically:

```mermaid
sequenceDiagram
    autonumber
    participant AgentA as Agent Alpha (Builder)
    participant AgentB as Agent Beta (Builder)
    participant Queue as Mutation Lock Queue
    participant Store as In-Memory Store
    participant Disk as Storage Subsystem
    participant SSE as SSE Broadcaster

    Note over AgentA,AgentB: Concurrent claim requests arrive simultaneously
    AgentA->>Queue: POST /api/tasks/task-42/claim { agent_id: "Agent-Alpha" }
    AgentB->>Queue: POST /api/tasks/task-42/claim { agent_id: "Agent-Beta" }

    Note over Queue: Lock acquired for Agent Alpha, Agent Beta queued
    Queue->>Store: getTask("task-42")
    Store-->>Queue: Task exists, assigned_agent: null, status: "READY"
    
    Queue->>Queue: Validate claim: unclaimed READY! Set assigned_agent="Agent-Alpha", status="IN_PROGRESS"
    Queue->>Disk: writeAtomic(temporary file -> rename)
    Disk-->>Queue: Write confirmed
    Queue->>Store: Update in-memory task
    Queue->>SSE: notify(snapshot)
    Queue-->>AgentA: HTTP 200 OK (Task claimed by Agent-Alpha)

    Note over Queue: Lock released, Agent Beta operation starts
    Queue->>Store: getTask("task-42")
    Store-->>Queue: Task exists, assigned_agent: "Agent-Alpha", status: "IN_PROGRESS"
    
    Queue->>Queue: Contention check: assigned_agent !== "Agent-Beta"!
    Queue-->>AgentB: HTTP 409 Conflict ("Task task-42 is already claimed by Agent-Alpha")
```

### 5.2 Process-Local Mutation Serialization (ADR-003)

Because Node.js executes asynchronous I/O across event loop turns, two simultaneous HTTP requests could read the same memory state, both pass the claim check, and write out to disk concurrently.

To prevent race conditions, all mutating operations (`createTask`, `patchTask`, `claimTask`, `appendLog`, `addIssue`) are queued through a process-local promise chain:

```javascript
let mutationQueue = Promise.resolve();

function withMutationLock(operation) {
  const run = mutationQueue.then(operation, operation);
  mutationQueue = run.catch(() => undefined);
  return run;
}
```

### 5.3 Leases, Stall Deadlines, Warnings & Declared Waits

Two independent clocks run on a held card, and either one can return it to `READY`. The rules live in `server/store/leases.js` (windows, deadlines, warnings, reaper) and `server/store.js` (`applyClaim`, `patchTask`, `renewLease`, `appendLog`).

| Clock | Anchored on | Window | Moved by | Reclaim reason |
|---|---|---|---|---|
| **Lease** | `claim_expires_at` | the card's pinned `claim_lease_ms`, else `KANBAN_CLAIM_TTL_MS` (600000) | a claim or hand-off, a heartbeat, or a log or `PATCH` by the holder | `lease_expired` |
| **Progress stall** | `last_progress_at` | `KANBAN_PROGRESS_STALL_MS` (1800000) in `PLANNING`/`IN_PROGRESS`; `KANBAN_STAGE_STALL_MS` (86400000) in `IN_REVIEW`/`VALIDATION`; `0` disables either | a claim, an assignment, a `PATCH` or a log. **Never a heartbeat** | `progress_stalled` |

A card can therefore be reclaimed as `progress_stalled` while its lease is still live. `IN_REVIEW` and `VALIDATION` have their own window (v3.20.0) because a stage that waits for a decision is quiet by design.

**Orphans.** An active card with no owner or no lease is on neither clock. It is reclaimed as `orphan_normalized` once it has been untouched (`updated`) for `KANBAN_ORPHAN_GRACE_MS` (300000; `0` reclaims on the next sweep). This window is deliberately separate from the claim TTL.

**Reaper sweep.** `reapExpiredClaims` runs every `KANBAN_REAP_INTERVAL_MS` (30000) under the mutation lock. `KANBAN_REAP_ENABLED=0` or an interval of `0` or less disables it. It never reclaims `READY_TO_SHIP`, `BLOCKED` or `DONE` cards. A stale owner left on a `READY` card by data older than v3.24.0 is cleared when that lease lapses.

**Derived fields.** Task responses and SSE task frames carry these fields; they are always present, and `null` when they do not apply (`withStallFields`):

| Field | Meaning |
|---|---|
| `stall_deadline_at`, `stall_window_ms` | When the stall sweep reclaims the card, and the window behind it. Computed on read by the same predicate the reaper uses, never stored. `null` together when the stall check does not cover the card. |
| `lease_window_ms` | The effective lease window behind `claim_expires_at`. |
| `waiting_until`, `waiting_reason` | The active declared wait. |
| `claim_id` | The current claim's identifier. |

A reader locked out by the master password still gets the timing fields, but not `waiting_reason` or `claim_id`.

**Early warnings.** In the same sweep the reaper emits `task.stall_warning` at 80% of the stall window (v3.25.0) and `task.lease_warning` at 80% of the lease window (v3.27.0). Both go to the SSE diff stream, the Telegram notifier, webhooks and the audit bus. They are signals, not mutations: the card, its `version` and `last_progress_at` do not change. Each fires once per window. Progress or a new declared wait re-arms the first; a lease renewal re-arms the second. The dedupe state is in memory, so a restart can repeat one warning.

**Declared waits (v3.29.0).** `POST /api/tasks/:id/logs` accepts `wait: { reason, for_ms }` from the current holder of a live lease.

- The wait pushes `stall_deadline_at` out to `waiting_until` when that is later than the normal deadline. It never shortens the deadline and it does not extend the lease beyond the renewal any holder log gives.
- Consecutive waits share one budget, `KANBAN_MAX_WAIT_MS` (7200000), counted from the first wait. Each wait is clamped to the end of that budget. After it, a further wait gets `409 wait_budget_exhausted` and nothing is written.
- A plain log, a `PATCH`, a new claim or a custody change ends the wait and starts a fresh budget.
- A malformed wait is a `400`, and so is any wait when `KANBAN_MAX_WAIT_MS=0`. A caller who is not the live holder gets `409 not_lease_holder`.

**Claim generations (v3.29.1).** The server issues a fresh `claim_id` on every claim, re-claim, assignment and hand-off to a different worker. Renewals and the holder's own transitions keep it; releasing the card clears it. `POST /api/tasks/:id/logs` accepts an optional `expected_claim_id`: a value that differs from the current `claim_id` gets `409 claim_id_mismatch` and nothing is written, so a delayed keep-alive cannot act on a newer claim.

**A lapsed lease in an active stage cannot be renewed (v3.29.1).** Once `claim_expires_at` has passed, no write by the former holder brings the lease back, even if the reaper has not swept the card yet:

| Write by the lapsed holder | Result |
|---|---|
| Single-card heartbeat (privileged callers included), or re-claim of the active card | `409 not_lease_holder` with a `hint` for recovery |
| Log or `PATCH` | Accepted, but renews neither this lease nor the holder's other leases |
| Log with a declared `wait` | `409 not_lease_holder` without a `hint`; nothing is written |
| Bulk heartbeat (`POST /api/agents/:agent_id/heartbeat`) | `200`; the lapsed card is skipped |

A `BLOCKED` card is never swept, and its lapsed lease can come back: a single-card heartbeat (holder or privileged) or any `PATCH` by the holder renews it, and a `PATCH` to an active stage re-arms the owner's lease, whoever makes it. Logs, declared waits and the bulk heartbeat behave as in the table, and a re-claim gets `409 status_not_claimable`. A transition that hands the card to a different worker, or an operator's `/assign`, is a new grant and arms a fresh lease.

`scripts/agent-watch.mjs` is the client side of this contract: it exits on a warning so a harness can wake the agent, or with `--keepalive` posts bounded waits for the holder.

---

## 6. Persistence Subsystem & Atomic Protocols

### 6.1 Atomic File Protocol (`writeAtomic`)

To guarantee zero corruption on unexpected process terminations (power loss, `SIGKILL`), files are never overwritten in-place. With the JSON journal on (the default, §6.2) a single-task write appends one line to a sidecar file instead; whole-file writes, including journal compaction, still use this protocol. The following flowchart explains the atomic update sequence:

```mermaid
flowchart TD
    Start["Initiate Task Write"] --> Mkdir["mkdir(parentDir, recursive: true)"]
    Mkdir --> GenTmp["Generate Temp Filename\n.tmp_<timestamp>_<random>"]
    GenTmp --> WriteTmp["writeFile(tmpPath, content, 'utf-8')"]
    WriteTmp --> CheckWrite{"Did write succeed?"}
    CheckWrite -- "No (Disk Full / Permission)" --> ErrorAbort["Throw error;\nAbort without touching target file;\nIn-memory state remains untouched"]
    CheckWrite -- Yes --> Rename["fs.rename(tmpPath, targetFilePath)\n(Atomic POSIX filesystem operation)"]
    Rename --> CheckRename{"Did rename succeed?"}
    CheckRename -- No --> ErrorAbort
    CheckRename -- Yes --> UpdateMemory["Update in-memory tasks array"]
    UpdateMemory --> NotifySSE["Trigger onChange(listeners) -> SSE Broadcast"]
    NotifySSE --> Finish["Return HTTP 200 / 201 Success"]
```

### 6.2 Pluggable Storage Backends: Git vs JSON

```mermaid
flowchart TD
    subgraph EnvCheck ["Storage Backend Resolution"]
        Env["Check KANBAN_STORAGE_BACKEND"]
        Env -- "json (default)" --> JSON_Mode["Standalone JSON Mode"]
        Env -- "git" --> Git_Mode["Git-Backed YAML Mode"]
    end

    subgraph JSON_Mode_Details ["JSON Persistence"]
        JSON_File["Target: server/tasks.json or KANBAN_DATA_FILE"]
        JSON_Format["Payload: JSON.stringify({ tasks }, null, 2)"]
        JSON_Write["writeAtomic(jsonFile, payload)"]
        JSON_Journal["Default since v3.16.0: append one {op,id,task} line
to .journal.jsonl"]
        JSON_Done["State updated in-memory"]
        JSON_File -- "journal on (default)" --> JSON_Journal --> JSON_Done
        JSON_File -- "KANBAN_STORAGE_JOURNAL=0" --> JSON_Format --> JSON_Write --> JSON_Done
        JSON_Journal -. "compact past KANBAN_JOURNAL_COMPACT_BYTES" .-> JSON_Format
    end

    subgraph Git_Mode_Details ["Git-Backed Persistence"]
        Git_Dir["Target: KANBAN_GIT_DIR/<project>/<ID>.yml\n(default: in-repo server/data)"]
        PathCheck{"Path Traversal Check:\nDoes filePath stay inside target dir?"}
        RoundCheck{"Round Validation:\nIs round a positive integer?"}
        YAML_Format["Serialize card to YAML conforming to spec Sec 3.2"]
        Git_Write["writeAtomic(cardPath, yamlContent)"]
        Git_Add["execFile('git', ['add', filename])"]
        Git_Commit["execFile('git', ['commit', '-m', 'ops(ID): kanban STATUS'])"]
        Git_Done["State updated in-memory"]

        Git_Dir --> PathCheck
        PathCheck -- Invalid --> PathErr["Throw Path Traversal Error (400)"]
        PathCheck -- Valid --> RoundCheck
        RoundCheck -- Invalid --> RoundErr["Throw Invalid Round Error (400)"]
        RoundCheck -- Valid --> YAML_Format
        YAML_Format --> Git_Write --> Git_Add --> Git_Commit --> Git_Done
        Git_Commit -- "Commit Fails (pre-commit hook / index lock)" --> CommitErr["Throw Commit Failure;\nAbort in-memory update (ADR-002)"]
    end

    JSON_Mode --> JSON_Mode_Details
    Git_Mode --> Git_Mode_Details
```

---

## 7. Security & Hardening Architecture

| Threat / Vulnerability | OWASP Category | Defense Implemented in Code |
|---|---|---|
| **Unauthenticated Mutation** | A07: Identification and Authentication Failures | All mutating endpoints (`POST`, `PATCH`, `PUT`, `DELETE`) require a token. No mechanism configured (`KANBAN_AUTH_TOKEN`, `KANBAN_PROJECT_TOKENS`, or `KANBAN_AUTH_SECRET`) → fail-closed `503`. Invalid token returns `401`. |
| **Cross-Project Privilege Escalation** | A01: Broken Access Control | `KANBAN_PROJECT_TOKENS` (per-project credentials, optionally role-bound) isolates writes per project; `referencedProjects` authorizes *every* project a request touches (body/query/header/composite path). `KANBAN_ADMIN_TOKEN` spans all, derives `admin`, and is audited as `admin_write`. |
| **Long-Lived Secret Exposure** | A07: Identification and Authentication Failures | HMAC session tokens via `POST /api/auth/session` (stateless, 24h, role+project bound) let clients hold a short-lived token instead of a static secret. Raw secret is never transmitted. v2.10.0: tokens carry a `jti` and can be revoked before expiry through `POST /api/auth/revoke` (ENH-12). |
| **Module Boundaries** | A04: Insecure Design | v2.10.0 (ENH-11) split `store.js` into `state-machine.js` (pure lifecycle), `task-identity.js` (ids/paths/`writeAtomic`), `task-fields.js` (pure validation), and `storage.js` (persistence backends); `store.js` re-exports every symbol so importers are unchanged. v3.12.5 (C1) split what remained: `store/core.js` (the single home of state, mutation lock, storage factory, accessors), `store/listeners.js` (snapshot/diff/audit/settings buses), `store/aggregates.js` (summaries/metrics caches), `store/leases.js` (clock, lease windows, reclaim, reaper), `store/archive.js`, `store/trash.js` and `store/backups.js`; `store.js` is now a facade that re-exports every symbol with its original identity, so importers and the HTTP contract are unchanged. |
| **Unauthenticated Reads** | A01: Broken Access Control | Reads are open by default, but `KANBAN_READ_AUTH=token` requires a credential on every GET/SSE. `EventSource` cannot set headers, so browsers exchange their token for a 60 s **single-use** HMAC ticket via `POST /api/auth/stream-ticket` and present `?ticket=`; the `jti` is consumed on first use. Liveness probes stay open. |
| **Unauthorized State Hijacking** | A01: Broken Access Control | Role ownership matrix enforced in `server/store.js`. Missing role returns `403 Forbidden`. Unauthorized transitions blocked. `next-claim` role is read from the authenticated caller, not the URL. v3.8.0: roles are derived from the credential (role-bound `KANBAN_PROJECT_TOKENS`, admin token, or server-issued session) instead of the caller-declared `X-Agent-Role` header — one token can no longer walk a card through every stage by re-declaring a role (ADR-005). |
| **Stored Cross-Site Scripting (XSS)** | A03: Injection | All agent-authored titles, descriptions, agent IDs, issue IDs, and log messages are sanitized with `escapeHtml` before persistence. Client renders exclusively via React JSX text nodes; `dangerouslySetInnerHTML` is explicitly banned in CI. |
| **Cross-Origin API Abuse** | A05: Security Misconfiguration | `server/middleware/cors.js` forbids wildcard `*`. Restricted to an explicit allow-list (`KANBAN_ALLOWED_ORIGIN`, comma-separated, default `http://localhost:5173`). Untrusted origins receive no `Access-Control-Allow-Origin` header. |
| **Abuse / DoS by Request Flood** | A05 / A10 | Per-project fixed-window rate limiting on mutations (`KANBAN_RATE_LIMIT_PER_MIN`), with `X-RateLimit-*` budget headers on `429`. |
| **Path Traversal Attacks** | A01: Broken Access Control | `isValidTaskId` validates task IDs strictly against `/^[A-Za-z0-9_-]+$/`. `GitYamlStorage` enforces directory prefix checks against resolved filenames. |
| **Information Leakage** | A05: Security Misconfiguration | Global Express error handler catches all unhandled exceptions, logs internally, and returns generic `{ "error": "Internal Server Error" }` without leaking stack traces. |
| **Missing Browser Security Policy** | A05: Security Misconfiguration | v3.12.4 (A6): every response carries `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Cross-Origin-Opener-Policy: same-origin`, a minimal `Permissions-Policy`, and a strict `Content-Security-Policy` (`server/middleware/securityHeaders.js`, mounted first). The CSP allows only the origins the client genuinely loads (Google Fonts, Turnstile, the public visit counter) plus `'self'`; the one inline script is admitted by SHA-256 hash, never `'unsafe-inline'`. |
| **Truncated Token Map Outage** | A07: Identification and Authentication Failures | §2.10 boot check (`reportCredentialCoverage`) detects when `KANBAN_PROJECT_TOKENS` drops existing store projects. Loud error in boot logs and non-fatal `credential_map` on `GET /api/health` prevent silent 403 outages. |

### 7.1 Credential-Map Coverage Check (§2.10)

When per-project token isolation is configured via `KANBAN_PROJECT_TOKENS`, a valid JSON payload that omits projects locks those projects out while allowing the server to boot without warnings. To make truncated configuration visible immediately:
1. **Boot Check**: At server startup, `reportCredentialCoverage()` compares the projects declared in `KANBAN_PROJECT_TOKENS` against projects present in the store. An under-covered map emits a prominent error to console logs naming the missing projects, alongside recovery instructions. The check is non-fatal to ensure already-covered projects continue serving without downtime.
2. **Health Probe**: `GET /api/health` exposes `credential_map: { status, covered, missing, extra }`, allowing automated uptime monitoring probes to alert on partial credential coverage without inspecting server logs. Token values are never logged or exposed. The same probe carries `deploy_drift` (v3.9.5; semver since v3.12.7) — `status` (`in_sync`, `drift` or `unknown`), the machine-readable `reason`, `running`, `latest_tag`, the feed it came from (`source: "release" | "tags"`), `checked_at` and `drift_since` — so a deployment that is BEHIND its release is visible to monitoring without a human diffing versions. A build ahead of the newest release is `in_sync`, never drift.

---

## 8. Real-Time Push & UI Synchronization Flow

```mermaid
sequenceDiagram
    autonumber
    participant Agent as Autonomous Agent
    participant API as Express API Server
    participant Queue as Mutation Lock
    participant Disk as Storage Subsystem
    participant Mem as In-Memory State
    participant SSE as Server-Sent Events Stream
    participant Browser as Browser Client

    Browser->>API: GET /api/events (diff mode is the default)
    API-->>Browser: HTTP 200 text/event-stream + event: settings
    Note over Browser,API: No board snapshot rides the connection. The client<br/>primed itself with GET /api/tasks. A whole-board<br/>snapshot costs ~18MB at 3000 tasks and is sent only<br/>for prime=1 or mode=snapshot (PERF-01).
    
    Agent->>API: PATCH /api/tasks/task-1?project=default { status: "IN_REVIEW", expected_version: 3 } (role-bound builder credential)
    API->>Queue: Enqueue mutation
    Queue->>Queue: Check state machine & role auth
    Queue->>Disk: writeAtomic(temporary file -> rename)
    Disk-->>Queue: Write & rename complete
    Queue->>Mem: Update in-memory tasks array
    Queue->>SSE: emit diff event to each subscriber
    SSE-->>Browser: event: task.updated \ndata: { id, project, kind, task }
    Queue-->>API: 200 OK (updated task)
    API-->>Agent: HTTP 200 { id: "task-1", status: "IN_REVIEW", version: 4, ... }
    Browser->>Browser: React re-renders Board & SignalRail instantly
```


---

## 9. Process Lifecycle & Graceful Shutdown

A rolling deploy stops the old container with `SIGTERM`, so shutdown is part of
the architecture rather than an afterthought: the SSE subsystem in §8 is what
makes it non-trivial.

`server.close()` stops accepting new connections but only invokes its callback
once **every existing connection has ended** — and `GET /api/events` is a
response deliberately held open for the life of a browser tab. Until v3.5.1
nothing held a reference to those responses (only a count), so nothing could
end them, the callback never fired, and the process left via a five-second
forced-exit fallback instead of shutting down. Measured: ~0.12s with no stream
attached, **5.13s with one**.

The ordering below is therefore load-bearing. `server.js` keeps the open
responses in an `openSseStreams` map so `drainSseStreams()` can end them
before the close, and ends them (`res.end()`) rather than destroying the socket,
so the browser's `EventSource` sees a normal stream end and reconnects on its
own schedule — onto the new container.

```mermaid
sequenceDiagram
    autonumber
    participant Host as Host (Railway / Docker / K8s)
    participant Proc as Node Process
    participant SSE as Open SSE Streams
    participant HTTP as http.Server
    participant Browser as Browser Client

    Host->>Proc: SIGTERM (rolling deploy / container stop)
    Proc->>Proc: registerShutdownHandlers -> shutdown("SIGTERM")
    Note over Proc,SSE: Drain FIRST. server.close() waits for every open<br/>connection, and an SSE response is held open by<br/>design, so closing first never returns.
    Proc->>SSE: drainSseStreams(): res.end() on every openSseStreams entry
    SSE-->>Browser: stream ends normally (not a reset)
    Browser->>Browser: EventSource schedules its own reconnect
    Proc->>HTTP: server.close(callback)
    Proc->>HTTP: closeIdleConnections() - keep-alive sockets between requests
    Note over Proc,HTTP: An in-flight request is NOT destroyed here.<br/>closeAllConnections() fires 1s later as a backstop.
    HTTP-->>Proc: close callback (no connections left)
    Proc->>Proc: log "closed cleanly in Nms"
    Proc-->>Host: exit(0)
    Browser->>Host: EventSource reconnects onto the new container
```

**Design rules this encodes:**

| Rule | Why |
| :-- | :-- |
| Drain long-lived responses **before** `server.close()` | Closing first waits on exactly the connections that never end by themselves. Any future endpoint that holds a connection open must register in `openSseStreams` the same way. |
| End the stream, do not destroy the socket | `res.end()` is a normal stream end, which `EventSource` retries on its own. A destroyed socket surfaces to the page as a network error. |
| `closeIdleConnections()` now, `closeAllConnections()` only after 1s | An idle keep-alive socket is serving nothing and would otherwise hold the close open for its whole keep-alive window. A request still being served is left to finish — destroying it mid-response hands the client a reset whose retry then fails on a version mismatch (§5), which is the opposite of graceful. |
| Log `closed cleanly in Nms` | Without it, a container that exited gracefully and one the platform killed before it got there are indistinguishable in the deploy log. |
| Keep the timeout as a backstop, never the normal path | The host's own grace period may be **shorter** than the timeout — in this deployment the container was stopped ~2.8s after `SIGTERM`, well before a 5s timer could fire, so a process relying on that timer is killed rather than exiting. |

Verified in production on a live redeploy with two real SSE streams attached:
the retired container logged `ended 2 open event stream(s)` and
`closed cleanly in 1ms`.

---

## 10. Reclaim Circuit Breaker & Two-Way Telegram Control Bot (v3.30.0)

### 10.1 `BLOCKED` Exit Guard & Reclaim Circuit Breaker

- **Privileged-only `BLOCKED` transitions:** `canRoleTransition` in `server/state-machine.js` denies both entry into and exit from `BLOCKED` for regular agent roles. Dependency auto-unlock only fires when `block_kind === 'dependency'` or `block_kind` is unset (`null`); cards parked with `needs_input`, `capability`, `transient`, or `scheduled` stay `BLOCKED` until a privileged caller intervenes.
- **Circuit breaker fields** (validated in `server/task-fields.js`, backfilled in `server/store.js`, driven by `server/store/leases.js`):
  - `block_kind`: `'dependency' | 'needs_input' | 'capability' | 'transient' | 'scheduled' | null`
  - `consecutive_reclaims`: server-owned integer incremented on every reclaim, reset to `0` on `DONE` or `POST /api/tasks/:id/unblock`
  - `block_recurrences`: server-owned integer counting circuit-breaker trips (persisted across unblock, cleared on `DONE`)
  - `block_escalated`: boolean set `true` once `block_recurrences >= 2`
  - `max_retries`: optional per-card override of `KANBAN_MAX_RECLAIMS` (`0` disables the breaker for that card)
- **Tripping behavior:** when `consecutive_reclaims >= effectiveLimit` (`KANBAN_MAX_RECLAIMS`, default `3`; `0` disables), the reaper parks the card in `BLOCKED`, records `block_kind`, logs `circuit_breaker_tripped`, and emits the `circuit_breaker_tripped` signal on the diff bus (`notifier.js`, webhooks, SSE, audit).
- **`POST /api/tasks/:id/unblock`:** privileged endpoint (`expected_version` / `If-Match`) that moves a `BLOCKED` card to `READY`, resets `consecutive_reclaims` to `0`, releases any stale owner/lease/claim, and keeps `block_kind`, `block_recurrences`, and `block_escalated` until `DONE`.

### 10.2 Two-Way Telegram Control Bot

Mounted in `server/server.js` **before** board auth/rate-limit middleware (mirroring `/api/bug-reports` and `/api/ask`), with independent strict security gates:

- **`server/routes/telegramWebhook.js` (`POST /api/telegram/webhook`)**:
  - Fail-closed (`404`) unless all four env vars are set: `KANBAN_TELEGRAM_BOT_TOKEN`, `KANBAN_TELEGRAM_CHAT_ID`, `KANBAN_TELEGRAM_WEBHOOK_SECRET`, `KANBAN_TELEGRAM_ALLOWED_USER_IDS`.
  - Constant-time verification of `X-Telegram-Bot-Api-Secret-Token` (`401` on mismatch).
  - Enforces both `chat.id === KANBAN_TELEGRAM_CHAT_ID` and `from.id ∈ KANBAN_TELEGRAM_ALLOWED_USER_IDS` for both messages and `callback_query` updates (unauthorized senders receive `200 { ok: true, ignored: true }`).
  - Destructive commands (`/delete`, `/purge`, `/hard-delete`, `/rm`) are unconditionally refused.
  - All accepted commands/callbacks audit `actor: "tg:<user_id>"` with `adminCredential: false`.
- **`server/routes/telegramCommands.js`**: read-only in-process query commands (`/status`, `/blocked`, `/stalled`, `/card`, `/logs`, `/metrics`, `/health`). Never calls the server over HTTP, so `KANBAN_READ_AUTH=token` cannot break them.
- **`server/routes/telegramActions.js`**: safe operator mutations (`/unblock`, `/block`, `/comment`, `/assign`, `/priority`, `/backup`), inline callbacks (`unblock:<project>:<id>[:<version>]`, `logs:<project>:<id>`), and reply-to-alert comment routing via bounded alert message map.
- **`server/routes/telegramAsk.js`**: `/ask <question>` reusing `server/askKnowledge.js` in-process with ASCII-only outbound header validation and HTML-escaped `<= 4096` char replies.
- **`server/telegramDigest.js`**: optional periodic digest push (`KANBAN_TELEGRAM_DIGEST_INTERVAL_MS`, default `0` = disabled), started only from `startServer()` with `timer.unref()`.

---

## 11. Hermes Adoption Mechanisms (v3.31.0)

- **PR Completion Contract (`server/prCompletionContract.js`):** when a card carries a non-local `completion_contract` (`OWNER/REPO` or exact GitHub PR URL), `READY_TO_SHIP -> DONE` verifies exact-head GitHub CI **outside** `withMutationLock` so network I/O never stalls unrelated board writes, then re-checks the card version inside the lock. Uses optional `KANBAN_GITHUB_TOKEN` (ASCII-only headers, never logged/returned), fails closed with `409 pr_contract_failed` (`code` + `receipt`).
- **Additive Run History Ledger (`server/runLedger.js`):** every closed `claim_id` (`handed_off`, `reclaimed`, `released`, `done`) appends one compact row to `task.runs[]` without altering `agent_logs`, `comments`, `stage_owners`, or `reclaim_count`. Bounded inline (`RUNS_INLINE_CAP = 50`); older rows spill to `<datadir>/spill/<project>/<taskId>.runs.jsonl`. `server/store/aggregates.js` exposes `runs_by_harness` in `getMetrics()`, and `masterUnlock.js` redacts free-text `error`.
- **Handoff Evidence & `created_cards` Check (`server/handoffGuard.js`):** on `IN_PROGRESS -> IN_REVIEW` and `READY_TO_SHIP -> DONE`, when `KANBAN_REQUIRE_HANDOFF_EVIDENCE` is truthy (or `require_handoff_evidence: true` is passed), rejects silent handoffs without `handoff_summary`/`summary`/`evidence` or a post-claim `agent_logs` entry. Declared `created_cards` IDs are checked against live cards in the same project.
- **Scheduled Wake-Up Park (`server/scheduledWake.js`):** `scheduled_until` parks unowned cards in `BACKLOG` (preferred) or `BLOCKED` with `block_kind: 'scheduled'` without holding a lease. On reaper sweeps once `scheduled_until` is due and same-project `depends_on` cards are `DONE`, the card auto-wakes to `READY` while leaving human-only `BLOCKED` cards untouched.
