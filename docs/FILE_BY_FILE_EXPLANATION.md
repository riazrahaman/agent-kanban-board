# Agent Kanban Board — File-by-File Technical Reference

This document provides a comprehensive, exhaustive walkthrough of every source, configuration, script, and documentation file across the entire `agent-kanban-board` repository.

---

## 1. Codebase Dependency & Architecture Topology

```mermaid
flowchart TD
    subgraph Root ["Root Configuration & Tooling"]
        PackageJson["package.json\n(npm workspace scripts)"]
        Makefile["Makefile\n(test, build, sec)"]
        CI["CI Workflow\n(.github/workflows/ci.yml)"]
    end

    subgraph Server_Module ["Server Subsystem (Node.js ESM · Express 5)"]
        ServerEntry["server.js\n(Express App & Composition Root)"]
        PreAuth["Pre-Auth Routers\n(routes/auth.js, routes/bugReports.js, routes/ask.js)"]
        RoutesTasks["routes/tasks.js\n(Task REST API Router)"]
        AuxRouters["Auxiliary Routers\n(projects, agents, metrics, settings, milestones, audit, health)"]
        Store["store.js facade + store/*\n(core: Mutation Lock Queue & State; listeners, aggregates,\nleases, archive, trash, backups)"]
        StateMachine["state-machine.js\n(8 States + BLOCKED, canTransition, canRoleTransition)"]
        StorageEngine["storage.js\n(JsonStorage, GitYamlStorage, writeAtomic)"]
        AskEngine["askKnowledge.js\n(Verbatim Source-Code Retrieval & Live Snapshot)"]
        AuthMiddleware["middleware/auth.js\n(Token, Role & Project Scope Auth)"]
        RateLimit["middleware/rateLimit.js\n(Per-Project Mutation Limiter)"]
        CorsMiddleware["middleware/cors.js\n(CORS Origin Lockdown)"]
        FanOutBus["Fan-Out Event Bus\n(notifier.js, webhooks.js, auditLog.js, SSE diffs)"]
    end

    subgraph Client_Module ["Client Subsystem (Vite 8 + React 19 + Tailwind v4)"]
        ClientEntry["main.tsx\n(React Root Mount)"]
        App["App.tsx\n(App Shell & State Coordinator)"]
        APIClient["api.ts\n(Fetch Client & EventSource SSE)"]
        AskClient["lib/ask.ts\n(Ask-the-Board Client Surface)"]
        AboutContent["lib/aboutContent.ts\n(Field Guide Data & Pinned Contracts)"]
        ClaimCoordinator["lib/useClaimCoordinator.ts\n(Single-Writer Heartbeat & Claim Core)"]
        
        subgraph Components ["React Components (components/)"]
            ErrorBoundary["ErrorBoundary.tsx\n(Render Crash Shield)"]
            Board["Board.tsx\n(Horizontal Column Grid)"]
            Column["Column.tsx\n(Column Card Container)"]
            TaskCard["TaskCard.tsx\n(Card Component)"]
            StatusBadge["StatusBadge.tsx\n(Editorial Status Tag)"]
            TaskSheet["TaskSheet.tsx\n(Slide-Over Inspector Drawer)"]
            SignalRail["SignalRail.tsx\n(Metrics & Activity Stream)"]
            About["About.tsx\n(13-Chapter Interactive Field Guide & Diagram)"]
            Portfolio["Portfolio.tsx\n(Cross-Project Milestone Rollup)"]
        end
    end

    subgraph Scripts_Module ["Operational Scripts (scripts/)"]
        CheckVersionBump["check-version-bump.sh\n(CI Version Discipline Guard)"]
        GenConfigRef["gen-config-reference.mjs\n(CONFIGURATION.md Generator)"]
        TestAgents["test-agents.js\n(Headless Multi-Agent Swarm Simulation)"]
        TestClientStatus["test-client-status.js\n(Client Helper Resilience Test)"]
    end

    PackageJson --> Server_Module
    PackageJson --> Client_Module
    PackageJson --> Scripts_Module

    ServerEntry --> CorsMiddleware
    ServerEntry --> PreAuth
    ServerEntry --> AuthMiddleware
    ServerEntry --> RateLimit
    ServerEntry --> RoutesTasks
    ServerEntry --> AuxRouters
    ServerEntry --> Store

    RoutesTasks --> Store
    AuxRouters --> Store
    Store --> StateMachine
    Store --> StorageEngine
    Store --> FanOutBus
    PreAuth --> AskEngine

    ClientEntry --> App
    App --> ErrorBoundary
    App --> Board
    App --> SignalRail
    App --> TaskSheet
    App --> About
    App --> Portfolio
    App --> APIClient
    App --> ClaimCoordinator
    About --> AskClient
    About --> AboutContent

    Board --> Column
    Column --> TaskCard
    TaskCard --> StatusBadge
    TaskSheet --> StatusBadge

    TestAgents --> ServerEntry
    CheckVersionBump --> PackageJson
    GenConfigRef --> Server_Module
```

---

## 2. Server Request Pipeline & Execution Flow

```mermaid
sequenceDiagram
    autonumber
    participant Client as Client (Agent / Browser)
    participant Express as server.js
    participant CORS as middleware/cors.js
    participant PreAuth as Pre-Auth Routers (/api/auth, /api/bug-reports, /api/ask)
    participant Auth as middleware/auth.js & rateLimit.js
    participant Router as routes/*.js
    participant Engine as store.js facade + store/core.js (withMutationLock)
    participant Machine as state-machine.js (RBAC & Transitions)
    participant Storage as storage.js (JsonStorage / GitYamlStorage)
    participant EventBus as store/listeners.js notify()
    participant SSE as SSE (/api/events)
    participant Sinks as Notifier / Webhooks / Audit

    Client->>Express: Incoming HTTP Request
    Express->>CORS: Evaluate Origin Header
    alt Disallowed Origin
        CORS-->>Client: Refuse Access-Control-Allow-Origin
    else Valid Origin
        alt Pre-Auth Route (/api/auth, /api/bug-reports, /api/ask)
            Express->>PreAuth: Route to Pre-Auth Router
            PreAuth-->>Client: Response (Handshake / Bug Issue / Ask Q&A)
        else Guarded Route
            Express->>Auth: Verify Token / Project Scope & Check Rate Limit
            alt Invalid Token / Unauthorized Project / Rate Limit Exceeded
                Auth-->>Client: HTTP 401 / 403 / 429
            else Authorized
                Auth->>Router: Hand off to Feature Router
                Router->>Engine: withMutationLock(async operation)
                Note over Engine,Machine: Sequential Promise queue serializes mutations
                Engine->>Machine: Verify Transitions & Role Permissions
                alt State or Role Validation Fails
                    Machine-->>Router: Error { status: 403 | 409, error }
                    Router-->>Client: HTTP 403 / 409 Response
                else Valid Mutation
                    Engine->>Storage: saveTask(candidate) — PERSIST FIRST (KB-05)
                    Storage->>Storage: writeAtomic() -> temp file -> rename (or git commit)
                    alt Disk Write Fails
                        Storage-->>Engine: Throw Error (Memory Left Untouched)
                        Engine-->>Router: HTTP 500 / 503
                        Router-->>Client: Fail-Closed Error Response
                    else Disk Write Confirmed
                        Storage-->>Engine: Write Confirmed
                        Engine->>Engine: Update In-Memory tasks[] & index
                        Engine->>EventBus: notify({ kind, task, prev, project })
                        EventBus->>SSE: Emit task.<kind> diff frame
                        SSE-->>Client: Push SSE diff to browsers
                        opt Active Alerts / Hooks
                            EventBus->>Sinks: Post Telegram alert / signed webhook / audit line
                        end
                        Engine-->>Router: Success { task }
                        Router-->>Client: HTTP 200 / 201 Response
                    end
                end
            end
        end
    end
```

---

## 3. Client Component Hierarchy & Data Flow

```mermaid
flowchart TD
    App["App.tsx\nState: tasks, openTaskId, theme, loading, error\nEffect: getTasks() & subscribeToBoard()"]
    
    Header["Header Bar\nLive indicator, task count, theme toggle"]
    ErrorBoundary["ErrorBoundary.tsx\nCatches render crashes, displays fallback"]
    
    Board["Board.tsx\nReceives tasks array;\nComputes grouped tasks via groupTasks()"]
    SignalRail["SignalRail.tsx\nReceives tasks array;\nComputes signalStats & 20 recent activities"]
    TaskSheet["TaskSheet.tsx (Modal Drawer)\nReceives active task object or null;\nLive agent log feed & comments (read-only;\ncomment/log/assign forms hidden)"]

    ColBacklog["Column: 01 BACKLOG"]
    ColReady["Column: 02 READY (claimable)"]
    ColPlanning["Column: 03 PLANNING"]
    ColBuilding["Column: 04 IN_PROGRESS"]
    ColReview["Column: 05 IN_REVIEW"]
    ColTest["Column: 06 VALIDATION"]
    ColShip["Column: 07 READY_TO_SHIP"]
    ColBlocked["Column: BLOCKED"]
    ColDone["Column: DONE (opacity-70)"]
    ColUnknown["Column: UNKNOWN (Quarantine)"]
    ColIssues["Column: ISSUES (Swimlane)"]

    TaskCard["TaskCard.tsx\nID, StatusBadge, Title, Assigned Agent, Issue pill\nClick triggers onOpen(task.id)"]
    StatusBadge["StatusBadge.tsx\nNormalized label + glyphs (▲, •)"]

    App --> Header
    App --> ErrorBoundary
    ErrorBoundary --> Board
    ErrorBoundary --> SignalRail
    App --> TaskSheet

    Board --> ColBacklog
    Board --> ColReady
    Board --> ColPlanning
    Board --> ColBuilding
    Board --> ColReview
    Board --> ColTest
    Board --> ColShip
    Board --> ColBlocked
    Board --> ColDone
    Board --> ColUnknown
    Board --> ColIssues

    ColBacklog --> TaskCard
    ColReady --> TaskCard
    ColPlanning --> TaskCard
    ColBuilding --> TaskCard
    ColReview --> TaskCard
    ColTest --> TaskCard
    ColShip --> TaskCard
    ColBlocked --> TaskCard
    ColDone --> TaskCard
    ColUnknown --> TaskCard
    ColIssues --> TaskCard

    TaskCard --> StatusBadge
    TaskSheet --> StatusBadge
```

---

## 4. Detailed File-by-File Technical Directory

### 4.1 Root Manifests & Orchestration

#### `package.json`
- **Path:** [`package.json`](../package.json)
- **Type:** Root npm configuration (`"type": "module"`).
- **Scripts:**
  - `npm test`: Runs server tests, client status tests, client unit tests, and compiles the client bundle.
  - `npm start`: Runs the backend API on port 4000. Since v3.5.1 this execs `node server/server.js` directly instead of spawning a nested `npm --prefix server start`, so `SIGTERM` reaches the server rather than an npm wrapper that would then exit non-zero and be read as a crash by the host.
  - `npm run build`: Produces production client bundle in `client/dist`.

#### `Makefile`
- **Path:** [`Makefile`](../Makefile)
- **Targets:**
  - `all`: Runs `test` and `build`.
  - `test`: Invokes `npm test`.
  - `build`: Invokes `npm run build`.
  - `start`: Launches backend server via `npm start`.
  - `sec`: Security audit target:
    1. Verifies that no personal absolute user home paths are leaked into tracked repository files.
    2. Enforces that `dangerouslySetInnerHTML` is never used inside `client/src/`.

#### `README.md`
- **Path:** [`README.md`](../README.md)
- **Content:** System description, quickstart guide, state machine transitions, storage engine modes, security/auth model, design system, API table, and headless demo instructions. Links to `ONBOARDING.md`.

#### `ONBOARDING.md`
- **Path:** [`ONBOARDING.md`](../ONBOARDING.md)
- **Content:** "Connect a new project" guide: the project-implicit model (no registration endpoint), the four token mechanisms, project-tagging channels, and a curl walkthrough.

#### `skills/kanban/SKILL.md`
- **Path:** [`skills/kanban/SKILL.md`](../skills/kanban/SKILL.md)
- **Type:** Bundled opencode skill (Markdown with `name`/`description`/`version` frontmatter).
- **Content:** The strict Kanban orchestrator protocol — local deployment and config resolution, mandatory `?project=` scoping on every task path, the claim-first Build → Review → Test lifecycle with builder/reviewer/tester dispatch, safety rules (`expected_version` optimistic locking, heartbeat leases, lease-loss recovery, the 3-cycle limit), optional Telegram reclaim alerts (off unless `KANBAN_TELEGRAM_BOT_TOKEN` + `KANBAN_TELEGRAM_CHAT_ID` are set), and branch-normalization data-integrity notes.
- **Install:** Copy the directory to a project-local `.opencode/skills/kanban/` (gitignored here) or a global `~/.config/opencode/skills/kanban/`.

#### `skills/kanban/README.md` and `skills/kanban/LICENSE`
- **Paths:** [`skills/kanban/README.md`](../skills/kanban/README.md), [`skills/kanban/LICENSE`](../skills/kanban/LICENSE)
- **Content:** The human-facing overview of the skill, and its MIT license.

#### `render.yaml`
- **Path:** [`render.yaml`](../render.yaml)
- **Content:** Render.com blueprint — a single Node web service that builds the client and serves both API + SPA, with a persistent disk mounted at `/data` and auto-generated auth tokens.

#### `railway.json`
- **Path:** [`railway.json`](../railway.json)
- **Content:** Railway config-as-code — Railpack builder, start command `node server/server.js`, and `/api/health` healthcheck. The start command runs node directly because an npm wrapper exits non-zero after a clean `SIGTERM`, which the host reports as a crash.

#### `LICENSE`
- **Path:** [`LICENSE`](../LICENSE)
- **License:** MIT License.

#### `.gitignore`
- **Path:** [`.gitignore`](../.gitignore)
- **Entries:** Ignores `node_modules`, `dist`, build artifacts, and local environments.

---

### 4.2 Backend Server (`server/`)

#### `server/package.json`
- **Path:** [`server/package.json`](../server/package.json)
- **Dependencies:** `express` (^5.3.0), `compression` (^1.8.2), `cors` (^2.8.5), `yaml` (^2.9.1), with `qs` (^6.16.0) security override.
- **Scripts:** `"start": "node server.js"`, `"test": "node --test"`.

#### `server/server.js`
- **Path:** [`server/server.js`](../server/server.js)
- **Functions:**
  - `createApp()`: Instantiates Express and mounts, in order: the security headers, compression (which skips `/api/events`), CORS, the JSON body parser, the three pre-auth routers (`/api/auth`, `/api/bug-reports`, `/api/ask`), the auth and rate-limit middleware, then the feature routers (`/api/tasks`, `/api/projects`, `/api/metrics`, `/api/audit`, `/api/health` and `/healthz`, `/api/settings`, `/api/milestones`, `/api/agents`). It handles the `/api/events` Server-Sent Events stream (diff events by default; `?mode=snapshot` for whole-board snapshots, `?prime=1` to send an initial `event: tasks` snapshot; `event: settings` rides the same connection in both modes), serves the built client (`client/dist`) with an SPA fallback, and configures the global 500 error handler.
  - `startServer(port, host)`: Asynchronously loads tasks from storage into memory, logs the startup configuration (auth posture, CORS, rate limit), and binds the HTTP server. Host defaults to `0.0.0.0` whenever `PORT` is set (hosted) and `127.0.0.1` otherwise (local dev).
  - `registerShutdownHandlers(server, opts)`: Attaches the `SIGTERM`/`SIGINT` handlers a rolling deploy depends on. Order is load-bearing — **drain, then close, then drop idle sockets** — and is documented with a sequence diagram in `SYSTEM_DESIGN_AND_ARCHITECTURE.md` §9. `exit`, `log`, `timeoutMs` and `drain` are injectable so the unit tests can observe the ordering without a real socket. Returns a cleanup callback that removes the listeners.
  - `drainSseStreams()`: Ends every open `/api/events` response and returns how many were ended. Called **before** `server.close()`, which waits for every open connection and would otherwise block forever on streams that are held open by design (#108, v3.5.1). It calls `res.end()` rather than destroying the socket, so the browser's `EventSource` sees a normal stream end and reconnects onto the replacement container by itself.
  - `openSseStreams` (module-private `Map`) / `liveSseStreamCount()` / `resetSseStreams()`: The map holds the live response objects so they can be ended on shutdown; the count behind `liveSseStreamCount()` backs the `KANBAN_MAX_SSE_STREAMS` cap (SEC-05). A counter alone cannot satisfy the first job — **any future endpoint that holds a connection open must register in this map too**, or it will reintroduce the hang.
  - CLI Auto-runner: Detects direct execution, starts the server and installs the shutdown handlers.

#### `server/version.js`
- **Path:** [`server/version.js`](../server/version.js)
- **Function (v3.12.5):** the one reader of the running release. `APP_VERSION` comes from `server/package.json`, resolved relative to the module, and is `'unknown'` if the manifest cannot be read. Health, deploy drift, Ask and bug reports import it.

#### `server/logger.js`
- **Path:** [`server/logger.js`](../server/logger.js)
- **Function (v3.12.5):** small dependency-free structured logger. `createLogger(scope)` emits `[kanban <scope>] <msg> key=value` lines; `warnOnce(key, ttlMs, …)` is the shared dedupe helper. A failing console sink never propagates.

#### `server/store.js`

v2.5.0 additions: the per-project settings store (`projectSettings` map,
`COLUMN_COLOR_KEYS`/`COLUMN_COLOR_TOKENS`/`STOCK_COLUMN_COLORS`, `getSettings`
resolution, `updateSettings` under the mutation lock, `onSettings` listeners,
`loadSettings`/`saveSettings` on both storage classes) and the comments field
(defaulted in `backfillLeaseFields`, seeded in `createTask`, round-tripped in
`serializeCard`, written only through `addComment` — deliberately outside
`patchTask`'s allowlist).
v2.10.0: `store.js` became a thin stateful core that re-exports four extracted modules (`state-machine.js`, `task-identity.js`, `task-fields.js`, `storage.js`); every existing importer was unchanged and `store.X === module.X` identity is asserted by `kanban.modulesplit.test.js`.
v3.12.5: the engine itself is split by responsibility behind that facade — [`server/store/core.js`](../server/store/core.js) is the single home of state (live `tasks`, composite index, archive/trash/settings sinks, mutation queue and lock, storage factory, serials, read accessors, `nextVersionFor`/`versionConflict`), `store/listeners.js` owns the snapshot/diff/audit/settings buses behind `notify()`, `store/aggregates.js` the project summaries/metrics caches and claim contention, `store/leases.js` the clock, lease windows, claim caps, reclaim path and reaper, and `store/archive.js` / `store/trash.js` / `store/backups.js` the sweeps and periodic snapshots. Extracted modules import the state (ESM live bindings) and `store.js` re-exports every moved symbol with its original identity, so every `../store.js` importer is unchanged (`kanban.modulesplit.test.js` pins the identities).
v2.8.0 additions: an **append-only journal** for `JsonStorage` (on by default since v3.16.0; `KANBAN_STORAGE_JOURNAL=0` or `false` opts out. It appends one `{op,id,task}` line per mutation to `<partition>.journal.jsonl`, `_replayJournal` replays it on load and `_writeCanonical` compacts past `KANBAN_JOURNAL_COMPACT_BYTES`; an existing journal is replayed on load whatever the setting) and **bounded inline logs/comments** (`getInlineLogCap`/`getInlineCommentCap`, `spillOverflow`/`appendSpill`/`readSpill`, which keep the newest `KANBAN_INLINE_LOG_CAP`/`KANBAN_INLINE_COMMENT_CAP` entries inline and spill older ones to `spill/<project>/<taskId>.jsonl`, read back via `getTaskLogs`).
- **Path:** [`server/store.js`](../server/store.js) is the facade; the engine modules live in [`server/store/`](../server/store) (`core.js`, `listeners.js`, `aggregates.js`, `leases.js`, `archive.js`, `trash.js`, `backups.js`, `attribution.js`). The pure state machine lives in [`server/state-machine.js`](../server/state-machine.js).
- **Core Domain State & Engine:**
  - `STATUSES`: Dictionary of the v3 loop statuses (`BACKLOG`, `READY`, `PLANNING`, `IN_PROGRESS`, `IN_REVIEW`, `VALIDATION`, `READY_TO_SHIP`, `DONE`, `BLOCKED`; ADR-004).
  - `normalizeStatus(status)`: Normalizes casing and legacy aliases (`TODO` $\to$ `BACKLOG`, `BUILDING` $\to$ `IN_PROGRESS`, `IN_TEST` $\to$ `VALIDATION`).
  - `canTransition(fromStatus, toStatus)`: Verifies if the proposed state jump exists in `VALID_TRANSITIONS`.
  - `canRoleTransition(role, fromStatus, toStatus)`: Enforces role permissions.
  - `writeAtomic(filePath, content)`: Creates unique temp file (`.tmp_<timestamp>_<random>`), writes content, and executes `rename` for atomic POSIX replacement.
  - `withMutationLock(operation)`: Queues mutations on a sequential Promise chain to serialize asynchronous operations.
  - `JsonStorage`: Standalone single-file JSON persistence engine.
  - `GitYamlStorage`: Git-backed YAML storage engine with path traversal protection and automated `git commit`.
  - CRUD Methods: `createTask()`, `patchTask()`, `claimTask()`, `appendLog()`, `addIssue()`.
  - Input hardening (v2.5.8): `createTask(data, project, { caller })` validates shapes and bounds on create — `depends_on` must be an array of non-empty task ids (`validateDependsOn`), `metadata` a plain object of at most 8000 bytes (`validateMetadata`), `title`/`description` capped at 200 / 20000 characters. Creating a task directly in a **work state** (`PLANNING`/`IN_PROGRESS`/`IN_REVIEW`/`VALIDATION`/`READY_TO_SHIP`/`DONE`, see `IMPORT_GATED_STATUSES`) requires a privileged credential (`403` otherwise); `BACKLOG` and `BLOCKED` stay open. A body-supplied `assigned_agent` is ignored (ownership is written only by a claim), and `stage_owners`/`agent_logs`/`comments` always start empty so audit provenance cannot be forged at create. The same shape rules apply inside `patchTask`'s allow-list loop.
  - Lease & reaper: `getClaimTtlMs()` (`KANBAN_CLAIM_TTL_MS`, default 600000), `getReapIntervalMs()`, `getOrphanGraceMs()` (`KANBAN_ORPHAN_GRACE_MS`, decoupled from the TTL, default 300000), `applyClaim()`, `renewLease()`, `reapExpiredClaims()`, `reclaimTaskInner()`. An owned task with an expired lease is reaped immediately; an *ownerless active* task must be untouched for the grace window first, anchored on `updated`. Any committed write by the lease holder — `appendLog()`, `renewLease()` and now `patchTask()` — extends `claim_expires_at` to the full TTL (headless workers log and PATCH instead of heartbeating); a non-holder write never extends or steals, and since v3.29.1 the holder cannot renew a lease that has already expired (`leaseLapsedAt()`) on a card in an active stage: a heartbeat or re-claim gets `409 not_lease_holder`, and a log or `PATCH` is accepted without renewing. On a `BLOCKED` card `renewLease()` and a holder's `patchTask()` still renew a lapsed lease, and a `PATCH` to an active stage re-arms it; `appendLog()` does not.
  - Stall deadlines and warnings (`store/leases.js`): `stallWindowMsFor()` / `stallDeadlineMsFor()` are the one predicate shared by the reaper, the warnings and the API; `withStallFields()` adds the derived `stall_deadline_at`, `stall_window_ms`, `lease_window_ms`, `waiting_until`, `waiting_reason` and `claim_id` to task bodies; the sweep emits `stall_warning` and `lease_warning` at 80% of their windows. See `SYSTEM_DESIGN_AND_ARCHITECTURE.md` §5.3.
  - Branch normalisation: `toBranch()` normalises the branch value on every write path (non-empty string kept verbatim, anything else `null`), and `backfillLeaseFields()` applies the same normaliser on every READ path — so a legacy dirty `branch` (empty, whitespace-only or non-string) is nulled on load and never re-emerges in API responses or on git-backend cards.

#### `server/store/attribution.js`
- **Path:** [`server/store/attribution.js`](../server/store/attribution.js)
- **Function (v3.22.0):** harness attribution helpers. `recordStageActor()` writes `stage_owners` and `stage_harnesses` as a pair, `setLastActor()` records `last_actor`, `logAttribution()` supplies the `role` and `harness` on log and comment entries, and `taskMatchesHarness()` backs `GET /api/tasks?harness=`. Every one of these fields is server-owned; a request body cannot set them.

#### `server/routes/tasks.js`
- **Path:** [`server/routes/tasks.js`](../server/routes/tasks.js)
- **Endpoints:**
  - `GET /`: Returns all tasks (`?project=` scopes, `?harness=` narrows to cards that involve that harness).
  - `POST /`: Creates a new task card (Status: 201).
  - `GET /archive`: Lists archived tasks (`?project=` scopes).
  - `POST /archive/sweep`: Runs the archive sweep now.
  - `GET /trash`: Lists soft-deleted tasks (`?project=` scopes).
  - `POST /trash/:id/restore`: Restores a trashed task; privileged credential required, honours `expected_version`.
  - `DELETE /trash/:id`: Permanently deletes a trashed task; privileged credential required.
  - `POST /purge`: Bulk-deletes selected or filtered tasks; declared before `/:id`. v2.5.2: the purge scope is clamped to the caller's authorized project (unscoped purges only reach the default project; a disagreeing `filter.project` gets 403) and the delete/purge privilege is derived from the credential (`caller.privileged`), not the asserted `X-Agent-Role`.
  - `POST /next-claim`: Claims the next available task (role from header, `?project=` scopes).
  - `GET /:id`: Retrieves single task or returns 404.
  - `DELETE /:id`: Deletes one task; privileged-role gated via `isPrivilegedRole`.
  - `PATCH /:id`: Updates status or task attributes. A transition into an active stage is now dependency-gated like a claim (409 `dependency_unsatisfied` + `unresolved_dependencies`); DONE/BLOCKED/BACKLOG transitions stay ungated.
  - `POST /:id/claim`: Claims task for an agent ID.
  - `POST /:id/assign`: Hands the task to a named agent, or releases it with an explicit `agent_id: null` (a missing field is a `400`); privileged credential required.
  - `POST /:id/heartbeat`: Renews a live task lease. A lapsed lease gets `409 not_lease_holder` with a recovery `hint`, except on a `BLOCKED` card, where it is renewed.
  - `POST /:id/logs`: Appends structured operational log; since v3.29.0 an optional `wait: {reason, for_ms}` lets the lease holder declare a bounded wait (`waiting_until` / `waiting_reason`, clamped by `KANBAN_MAX_WAIT_MS`) that pushes `stall_deadline_at` out but never the lease. Since v3.29.1 an optional `expected_claim_id` pins the log to one claim: a different current `claim_id` gets `409 claim_id_mismatch` and nothing is written.
  - `GET /:id/logs`: Pages a task's logs (`?offset=`/`?limit=`/`?include_spilled=1`), returning `{inline, spilled_count, entries}`.
  - `GET /:id/issues`: Lists issue IDs associated with the task.
  - `POST /:id/issues`: Appends an issue ID to the task.
  - `POST /:id/comments`: Appends a comment to the task's discussion thread.

#### `server/routes/projects.js`
- **Path:** [`server/routes/projects.js`](../server/routes/projects.js)
- **Endpoint:** `GET /` — per-project summary (task/live/done/archived counts + `updated`).

#### `server/routes/metrics.js`
- **Path:** [`server/routes/metrics.js`](../server/routes/metrics.js)
- **Endpoint:** `GET /` — cross-project metrics (`?project=` scopes; cycle time, `by_status` histogram, claim contention, active agents).

#### `server/routes/health.js`
- **Path:** [`server/routes/health.js`](../server/routes/health.js)
- **Endpoints:** `GET /` (and `/healthz` alias), the read-only liveness probe: store state, task counts, listener counts, reaper status, credential map, deploy drift and version. `GET /ready` answers 503 until the store has loaded.

#### `server/routes/audit.js`
- **Path:** [`server/routes/audit.js`](../server/routes/audit.js)
- **Endpoint:** `GET /` — persisted audit entries, newest first (`?limit=` default 100 and at most 1000, `?since=`, `?project=`, `?kind=`). Results are clamped to the caller's authorized projects.

#### `server/routes/ask.js`
- **Path:** [`server/routes/ask.js`](../server/routes/ask.js)
- **Endpoints:** `GET /config` (`{enabled, gated}`; the provider, model and snapshot scope are added only for a valid `x-ask-pass`) and `POST /` (one question, one answer). Mounted before auth because it carries its own password gate.
- **Design:** `resolveProvider()` picks `openrouter` or `ollama`. `isEnabled()` always requires `KANBAN_ASK_PASSWORD`, and requires `KANBAN_ASK_OPENROUTER_API_KEY` only for the `openrouter` provider. It owns the usage caps, the wrong-password lockout and the upstream call.

#### `server/askKnowledge.js`
- **Path:** [`server/askKnowledge.js`](../server/askKnowledge.js)
- **Function:** builds the Ask-the-Board prompt: the curated protocol summary (`PROTOCOL_KNOWLEDGE`), ranked verbatim source excerpts from a cached index of `server/`, `client/src/` and `scripts/` plus the docs named in `FILE_MAP` (`rankSourceFiles`, `gatherSourceContext`), recent commits, the live in-process snapshot (`gatherSnapshot`), board metadata (`gatherBoardFacts`) and any card the question names (`gatherTaskDetails`). `redactSecrets()` masks credential-shaped values in card text, and `buildSystemPrompt()` trims to the token budget (`DEFAULT_MAX_PROMPT_TOKENS`, 24000).
- **Snapshot scope:** every project by default, which is an owner decision; `KANBAN_ASK_SNAPSHOT_PROJECTS` narrows it.

#### `server/streamTicket.js`
- **Path:** [`server/streamTicket.js`](../server/streamTicket.js)
- **Functions:** `createStreamTicket()`, `verifyStreamTicket()`, `streamTicketTtlMs()`, `liveStreamTicketCount()`, `resetStreamTickets()`.
- **Purpose:** v2.5.7 (ENH-01) short-lived single-use tickets for the SSE endpoint (EventSource cannot set headers). Format `<payload-base64url>.<mac-hex>`; the `jti` is recorded at mint time and deleted on first successful verification, so a replay is inert. Signed with `KANBAN_AUTH_SECRET` when set, else a random per-process key (since 3.18.1 never the global `KANBAN_AUTH_TOKEN`, which would let a project-token holder test guesses of it offline). The issued-set lives in process memory, so a ticket never verifies across processes or restarts anyway.

#### `server/masterUnlock.js`
- **Path:** [`server/masterUnlock.js`](../server/masterUnlock.js)
- **Functions:** `masterPasswordConfigured()`, `masterPasswordMatches()`, `createUnlockToken()`, `verifyUnlockToken()`, `requestUnlock()`, `redactTaskDetails()`, `shapeTaskFor()` / `shapeTasksFor()`, `detailsLockedFor()`, and the unlock endpoint's failed-attempt counter (`recordUnlockFailure()`, `unlockLockedOut()`, `unlockRetryAfterMs()`).
- **Purpose:** the optional master password (`KANBAN_MASTER_PASSWORD`). Mints and verifies the 12-hour unlock token a browser gets from `POST /api/auth/unlock`. The HMAC key is `HMAC(serverSecret, scrypt(password, salt))` with a random `serverSecret` and `salt` kept in `<data dir>/.secrets/master-unlock.json` (0600; per-process when the file cannot be written, or for one run when it exists but cannot be read, in which case it is never overwritten; a corrupt or empty file is replaced with a warning; never included in a backup), so no token can be checked offline against a password guess while rotating the password still revokes every unlock. Keeps the per-address hard lockout for unrecognised values (10 per minute, separate from the board's failed-auth limiter; overflow addresses share one counter), and owns the ALLOW-list redaction (`SUMMARY_TASK_FIELDS`) that turns a task into its summary shape (`details_locked: true`) for a reader with neither a board credential nor the unlock. The auth middleware sets `req.caller.detailAccess` on every read; the task routes and the SSE stream only consult that.

#### `server/sessionAuth.js`
- **Path:** [`server/sessionAuth.js`](../server/sessionAuth.js)
- **Functions:** `authSecret()`, `createSessionToken()`, `verifySessionToken()`, `revokeSessionToken()`, `revokedSessionCount()` — stateless HMAC-SHA256 session tokens (24h expiry, role+project bound). v2.10.0: each token carries a random `jti`; `verifySessionToken` rejects a token whose `jti` is on the in-memory deny-list (legacy no-`jti` tokens verify but cannot be revoked), and `POST /api/auth/revoke` lets the holder revoke their own token immediately.
- **Identity (v3.12.8, A7):** the payload optionally carries `agent_id`, set only when the minting handshake presented a credential that binds an identity. `verifySessionToken` returns it alongside `role`/`project`; tokens minted before this release have no `agent_id` and still verify.

#### `server/sessionChallenge.js`
- **Path:** [`server/sessionChallenge.js`](../server/sessionChallenge.js)
- **Functions:** `createSessionChallenge()`, `consumeSessionChallenge()`, `sessionNonceMode()`, `sessionChallengeTtlMs()`.
- **Purpose:** the single-use challenge behind the session handshake. Issuance is stateless: the challenge carries its own issue time and HMAC, so requesting challenges cannot exhaust memory. A nonce is recorded only after a fully valid proof, in a set bounded by time and size; if that set were full, proofs would be refused. Only the exact value `KANBAN_SESSION_NONCE_MODE=legacy` accepts the older challenge-less proof.

#### `server/routes/auth.js`
- **Path:** [`server/routes/auth.js`](../server/routes/auth.js)
- **Endpoints:**
  - `POST /challenge`: issues the short-lived, single-use challenge the session proof must bind (503 when `KANBAN_AUTH_SECRET` is unset).
  - `POST /session`: HMAC session-token handshake, gated by `KANBAN_AUTH_SECRET`. The proof covers the challenge, client nonce, role and project (`challengeProofInput`); `proofInput` is the older challenge-less form, accepted only with `KANBAN_SESSION_NONCE_MODE=legacy`.
  - `POST /revoke`: v2.10.0, revokes the caller's own session token via the `jti` deny-list; 400 for a legacy no-`jti` token.
  - `POST /stream-ticket`: v2.5.7, exchanges a bearer credential for a 60 s single-use ticket used by `EventSource` via `?ticket=`.
  - `POST /unlock`: exchanges the master password for a 12-hour unlock token. It also reports whether the submitted value is a known board credential, and has its own per-address lockout.
  - `GET /details`: tells a browser whether it will be served card details, and when its unlock expires.

#### `server/routes/settings.js`
v2.5.0 per-project display settings. `GET /api/settings` returns the resolved
column colors (stock -> board default -> project override; public read with the
project-scope guard); `PUT /api/settings?project=X` persists a validated
`column_colors` override (any authenticated token, per-project token isolation
inherited from `referencedProjects`).

#### `server/deployDrift.js`
- **Path:** [`server/deployDrift.js`](../server/deployDrift.js)
- **Role (v3.9.5):** the deploy-drift monitor. `startDeployDrift()` runs one check shortly after boot and then every `KANBAN_DEPLOY_DRIFT_INTERVAL_MS` (default 2 h since v3.23.0, was 30 min; `<= 0` disables), plus at most one extra recheck 60 s (`GRACE_RECHECK_SLACK_MS`) after the grace boundary of a pending mismatch, so the longer interval does not delay a `drift` verdict; each check reads `https://api.github.com/repos/riazrahaman/agent-kanban-board/releases/latest` (override with `KANBAN_DEPLOY_DRIFT_API_URL`, no token required) and compares its `tag_name` with `APP_VERSION` from `server/package.json`.
- **Why it exists:** a Railway service with `checkSuites: true` does not fail a push-triggered deployment when CI is red — it **skips** it, and the previous build keeps answering `/api/health` with 200. That is a silent failure, so the board now says it out loud.
- **Decision (semver since v3.12.7):** `evaluateDrift({ running, latestTag, now, driftSince, graceMs })` compares versions with `server/semver.js` rather than string equality, and drift is one-directional: `drift` only when `running < latest`, and only after the mismatch has persisted past the grace window (default 45 min, `KANBAN_DEPLOY_DRIFT_GRACE_MS`). `running > latest` is `in_sync` (`reason: 'running_ahead'`) — a build ahead of the newest release is not drift. Equal clears `drift_since`. Unparsable input is `unknown` (`unparseable_running` / `unparseable_latest`), never drift. A fetch failure is `unknown` (`check_failed`) and never throws, and it keeps the previous `latest_tag`, `source` and `drift_since`.
- **Tags fallback (v3.12.7):** both feeds are read each check. The release tag is used unless it is missing/unparsable or OLDER than the highest semver tag on `/tags`; in those cases the highest tag wins. The tags endpoint defaults to the same repo's `/tags?per_page=100` (derived from the release URL by `deriveTagsApiUrl`) and can be overridden with `KANBAN_DEPLOY_DRIFT_TAGS_API_URL`. `source: 'release' | 'tags'` on the snapshot records which feed produced the verdict. This is what fixes the v3.10.5-era false "skipped deploy": releases/latest had not been published past v3.10.5 while the board ran 3.12.x.
- **State & wiring:** `deployDriftStatus()` is read by `server/routes/health.js` for the public, secret-free `deploy_drift` block (`{ status, reason, running, latest_tag, source, checked_at, drift_since }`). The timer mirrors `startReaper`/`startBackup` — unref'd, started only from `startServer` (never `createApp`, so the HTTP-contract tests make no network call), stopped on shutdown.
- **Alerts:** reuses `KANBAN_TELEGRAM_BOT_TOKEN` + `KANBAN_TELEGRAM_CHAT_ID` and `KANBAN_BOARD_URL`, sends exactly one message on the transition into `drift` and one on the return to `in_sync`, and stays silent when either is unset. Only a behind-drift says the deploy is behind / likely SKIPPED; a running-ahead recovery gets its own "not drift" wording, and `unknown` has a distinct message that makes no deploy claim (it is not sent, because a GitHub outage is not board news). `.github/workflows/deploy-drift.yml` mirrors that verdict into one GitHub issue labelled `ops`.
- **Client:** `client/src/lib/deployDrift.ts` (`driftChip`) renders a header chip only when the status is bad; `in_sync`, and "never checked", render nothing.

#### `server/semver.js`
- **Path:** [`server/semver.js`](../server/semver.js)
- **Role (v3.12.7):** the smallest semver parser/orderer the deploy-drift monitor needs, and nothing more. Pure — no I/O, no imports.
- **Functions:** `parseSemver(value)` (numeric triple + prerelease identifiers, optional leading `v`, build metadata ignored), `isValidVersion(value)`, `compareSemver(a, b)` (`-1 | 0 | 1`, or `null` when either side is unparsable), and `pickHighestTag(tags)` (accepts strings or GitHub's `{ name }` objects, ignores unparsable entries, returns the highest by semver — never array order, never lexicographic).
- **Ordering:** numeric components compare as numbers, so `3.12.10 > 3.12.9`; a prerelease is LOWER than its release (`3.12.7-rc.1 < 3.12.7`); prerelease identifiers follow semver 11.4 (numeric identifiers compare numerically and rank below alphanumeric ones).
- **Why a module:** the monitor had two separate needs for ordering — "is the release newer than the running build?" and "is the release older than the newest tag?" — and inline string comparisons got both wrong. Pinning it here is what lets `kanban.deploydrift.test.js` assert the ordering directly.

#### `server/notifier.js`
- **Path:** [`server/notifier.js`](../server/notifier.js)
- **Purpose:** §2.11 outbound Telegram alerts when the lease reaper returns a task to `READY`, or warns that it soon will.
- **Functions:** `notifierConfig()`, `shouldNotify()`, `formatReclaimMessage()`, `startNotifier()`, `stopNotifier()`, `isNotifierRunning()`.
- **Design:** a pure subscriber on `store.onDiff` (no mutation-path surface). It handles five events by default (`DEFAULT_EVENTS`): the reclaim reasons `lease_expired`, `orphan_normalized` and `progress_stalled`, and the early warnings `stall_warning` and `lease_warning`. `KANBAN_NOTIFY_EVENTS` replaces that list and `KANBAN_NOTIFY_PROJECTS` limits the projects. It renders a full-detail HTML message (project, task, title, work context, branch, dependencies, issues, truncated description, reason, previous owner, lease expiry, last activity, reclaim count, stage owners, last log, deep link), and POSTs it to the Bot API with the global `fetch` — **no new dependency**. Sends are serialized with a minimum interval and honour `429 retry_after`. Delivery is fail-silent: an outage is logged and never affects the board. Off unless both `KANBAN_TELEGRAM_BOT_TOKEN` and `KANBAN_TELEGRAM_CHAT_ID` are set; the token is redacted from logs.

#### `server/telegramBackup.js`
- **Path:** [`server/telegramBackup.js`](../server/telegramBackup.js)
- **Functions:** `telegramBackupConfig()`, `msUntilNextRun()`, `runTelegramBackupNow()`, `startTelegramBackup()`, `stopTelegramBackup()`.
- **Purpose (v3.17.0):** once a day, at `KANBAN_TELEGRAM_BACKUP_HOUR` in `KANBAN_TELEGRAM_BACKUP_TZ`, takes a consistent snapshot of all board data, packs it as `.tar.gz` and sends it to the Telegram chat. Off unless `KANBAN_TELEGRAM_BACKUP_ENABLED` is truthy and the reclaim-alert bot is configured. The marker file `<backup root>/.telegram-last-sent` stops a restart from sending again within 24 hours. A failure is logged and never affects a request.

#### `server/routes/telegramWebhook.js`, `telegramCommands.js`, `telegramActions.js`, `telegramAsk.js` and `server/telegramDigest.js`
- **Paths:** [`server/routes/telegramWebhook.js`](../server/routes/telegramWebhook.js), [`server/routes/telegramCommands.js`](../server/routes/telegramCommands.js), [`server/routes/telegramActions.js`](../server/routes/telegramActions.js), [`server/routes/telegramAsk.js`](../server/routes/telegramAsk.js), [`server/telegramDigest.js`](../server/telegramDigest.js)
- **Purpose (v3.30.0):** two-way Telegram control bot mounted before board auth/rate-limit middleware (`POST /api/telegram/webhook`). Fail-closed unless bot token, chat id, webhook secret, and allowed user IDs are all set; verifies `X-Telegram-Bot-Api-Secret-Token` in constant time, enforces both `chat.id` and `from.id`, refuses destructive commands, and audits `actor: "tg:<user_id>"` with `adminCredential: false`.
  - `telegramCommands.js`: in-process read-only queries (`/status`, `/blocked`, `/stalled`, `/card`, `/logs`, `/metrics`, `/health`).
  - `telegramActions.js`: safe actions (`/unblock`, `/block`, `/comment`, `/assign`, `/priority`, `/backup`), inline callbacks (`unblock:*`, `logs:*`), and reply-to-alert comment routing.
  - `telegramAsk.js`: `/ask <question>` reusing `server/askKnowledge.js` in-process with ASCII-only header hygiene.
  - `telegramDigest.js`: optional periodic digest push (`KANBAN_TELEGRAM_DIGEST_INTERVAL_MS`, default `0` = off), started only from `startServer()` with `timer.unref()`.

#### `server/prCompletionContract.js`, `runLedger.js`, `handoffGuard.js` and `scheduledWake.js`
- **Paths:** [`server/prCompletionContract.js`](../server/prCompletionContract.js), [`server/runLedger.js`](../server/runLedger.js), [`server/handoffGuard.js`](../server/handoffGuard.js), [`server/scheduledWake.js`](../server/scheduledWake.js)
- **Purpose (v3.31.0):**
  - `prCompletionContract.js`: validates `completion_contract`/`published_pr` and verifies exact-head GitHub CI outside `withMutationLock` on `READY_TO_SHIP -> DONE`, using optional `KANBAN_GITHUB_TOKEN` (ASCII-only headers, never logged/returned) and failing closed with `409 pr_contract_failed`.
  - `runLedger.js`: additive per-claim `task.runs[]` ledger (`handed_off`, `reclaimed`, `released`, `done`), bounded inline (`RUNS_INLINE_CAP = 50`) with overflow spilled to `<datadir>/spill/<project>/<taskId>.runs.jsonl`, redaction helper for `masterUnlock.js`, and `summarizeRunsByHarness()` for `getMetrics()`.
  - `handoffGuard.js`: optional handoff evidence gate on `IN_PROGRESS -> IN_REVIEW` and `READY_TO_SHIP -> DONE` (`KANBAN_REQUIRE_HANDOFF_EVIDENCE` or per-transition `require_handoff_evidence: true`) plus same-project `created_cards` existence check.
  - `scheduledWake.js`: pure helpers for lease-free `scheduled_until` validation, due-check (`BACKLOG` or `BLOCKED` with `block_kind: 'scheduled'`), and same-project `depends_on` verification during reaper wake sweeps.

#### `server/routes/bugReports.js` and `server/telegramSend.js`
- **Path:** [`server/routes/bugReports.js`](../server/routes/bugReports.js), [`server/telegramSend.js`](../server/telegramSend.js)
- **Purpose:** the public "Report a Bug/Request a feature" endpoint (`GET /api/bug-reports/config`, `POST /api/bug-reports`), mounted before auth and rate limiting. A valid report becomes ONE private Telegram message to the owner; it creates no card and no GitHub issue (v2.16.0 filed GitHub issues).
- **Functions:** `createBugReportsRouter()`, `formatReportMessage()`, `reportTelegramTarget()`, `escapeWithin()`, `neutralizeEntities()`, `safeLogValue()`, `hintForTelegramStatus()`; `sendTelegramMessage()`, `htmlEscape()`, `scrubSecret()` in `telegramSend.js`.
- **Design:** honeypot, validation (title 1-120, description 10-5000), peek-then-consume per-IP/daily caps, Turnstile siteverify (action + optional hostname allow-list), then a synchronous `sendMessage` with the same bot as the reclaim alerts (`KANBAN_TELEGRAM_BOT_TOKEN`) to `KANBAN_REPORT_TELEGRAM_CHAT_ID` or else `KANBAN_TELEGRAM_CHAT_ID`. Telegram HTML with only `& < >` escaped, the description in `<pre>`, invisible and blank-rendering characters (bidi controls, zero-width, LRM/RLM, BOM, the other default-ignorables such as Hangul fillers and stray tag/variation characters, lone surrogates; the Braille blank becomes a space) stripped before validation and rendering alike, so blank-looking text is rejected, `@` and `://` in the title and user agent neutralised (bare domains may still auto-link; previews are off), a 4096-character fit that never cuts a tag, an entity or an emoji, and no visitor IP. A 429 is retried once only when `retry_after` <= 10 s, and sets a shared pause (<= 60 s) during which report sends fail fast without calling Telegram, so reports cannot starve the alerts/backup on the same bot. The local-stub URL overrides are ignored in production (NODE_ENV=production or Railway) with a startup warning. Any other failure answers 502 `could_not_send` without spending the visitor's budget and logs one secret-free line per minute per status.

#### `server/middleware/auth.js`
- **Path:** [`server/middleware/auth.js`](../server/middleware/auth.js)
- **Enforcement:**
  - Permits open read-only access for `GET` requests.
  - Fails closed with 503 if no auth mechanism (`KANBAN_AUTH_TOKEN`, `KANBAN_PROJECT_TOKENS`, `KANBAN_AUTH_SECRET`, or `KANBAN_ADMIN_TOKEN`) is configured.
  - Tries HMAC session tokens first, then falls back to static tokens: per-project (`KANBAN_PROJECT_TOKENS`), admin (`KANBAN_ADMIN_TOKEN`, audited as `admin_write`), or global (`KANBAN_AUTH_TOKEN`). Returns 401 on mismatch.
  - Validates caller role against `VALID_ROLES`. Missing/unauthorized role returns 403.
  - v3.8.0 (ADR-005, role binding): `KANBAN_PROJECT_TOKENS` credentials accept the legacy string, `{"token":"…"}` (unbound), `{"token":"…","role":"…"}` (**role-bound**), or `{"credentials":[…]}`. A bound credential forces `req.caller.role` from the credential (`roleSource: 'credential'`) and a conflicting `X-Agent-Role` header is ignored but audited as `role_binding_mismatch`; unbound credentials keep the header role; privileged roles cannot be bound. The `KANBAN_ADMIN_TOKEN` bearer derives `caller.role = "admin"`. A `role` field on a task `PATCH` body is rejected 400 downstream (`patchTask`).
  - v3.12.8 (A7, identity binding): credentials also accept an optional `agent_id` (1-64 chars of `[A-Za-z0-9._@:/-]`; invalid => malformed map). A bound identity forces `req.caller.agent_id` (`agentSource: 'credential'` for a project token, `'session'` for a session) and a conflicting `X-Agent-Id`/body `agent_id` is ignored but audited as `identity_binding_mismatch`. One token bound to different agent ids across projects is rejected. For unprivileged callers a body `agent_id` is no longer identity — only the header (or the credential) is; the admin token and an UNBOUND privileged session may assert via header/body (`agentSource: 'admin_token' | 'session'`); a session minted from an identity-bound credential keeps that identity. Identity binding is silent on reads and on the stream-ticket path.
  - v2.5.2: derives `req.caller.privileged` from the **credential** for destructive operations — the `KANBAN_ADMIN_TOKEN` bearer or a privileged session role confer it; per-project tokens do not (they are worker credentials); since v3.13.1 (A8) destructive operations (delete, purge, trash restore/hard-delete) require the admin token or a privileged session in every mode, including legacy single-token mode, where a declared header role still drives only the non-destructive role gates.
  - v2.5.7 (ENH-01): `KANBAN_READ_AUTH=token` also gates reads — a GET/SSE must present the bearer token or a single-use stream ticket (`?ticket=`). `/api/health` + `/healthz` stay open. Unset/`off` keeps reads public.
  - Optional redacted auth-failure logging via `KANBAN_AUTH_LOG`.

#### `server/middleware/projectScope.js`
- **Path:** [`server/middleware/projectScope.js`](../server/middleware/projectScope.js)
- **Enforcement:** Extracts every project a request references (body, query, header, composite path) and guards invalid `?project=` as 400 — never a silent widening to the whole portfolio.

#### `server/middleware/rateLimit.js`
- **Path:** [`server/middleware/rateLimit.js`](../server/middleware/rateLimit.js)
- **Enforcement:** Per-project fixed-window rate limiting on mutations, off unless `KANBAN_RATE_LIMIT_PER_MIN` is set.

#### `server/middleware/cors.js`
- **Path:** [`server/middleware/cors.js`](../server/middleware/cors.js)
- **Enforcement:** Enforces an explicit allow-list of origins (`KANBAN_ALLOWED_ORIGIN`, comma-separated, defaults to `http://localhost:5173`). Forbids wildcard `*` and empty entries.

#### `server/middleware/securityHeaders.js`
- **Path:** [`server/middleware/securityHeaders.js`](../server/middleware/securityHeaders.js)
- **Enforcement (v3.12.4):** mounted first, so every response carries `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Cross-Origin-Opener-Policy`, `Permissions-Policy` and the `Content-Security-Policy`. `Strict-Transport-Security` is added on secure requests only. The one inline script in `client/index.html` is allowed by its SHA-256 hash, which `kanban.headers.test.js` re-computes.

#### `server/utils/sanitize.js`
- **Path:** [`server/utils/sanitize.js`](../server/utils/sanitize.js)
- **Function:** `escapeHtml(str)` escapes HTML characters (`&`, `<`, `>`, `"`, `'`) to prevent Stored XSS.

#### `server/auditLog.js`
- **Path:** [`server/auditLog.js`](../server/auditLog.js)
- **Function:** Persisted audit stream (ENH-04, v2.9.0). When `KANBAN_AUDIT_LOG` is truthy, `appendAudit(entry)` writes one compact JSON line (`ts`, `kind`, `project`, `task_id`, `actor`, `reason` — never the whole task payload) to `<data-dir>/audit.jsonl`; `readAudit({limit, since, project, kind})` reads it back newest-first; `resetAuditLog()` is the test helper. Wired to `store.onAudit` in `startServer` and read by `GET /api/audit`. Best-effort: a disk failure is logged and swallowed so an audit write can never break a mutation.

#### `server/state-machine.js`
- **Path:** [`server/state-machine.js`](../server/state-machine.js)
- **Function:** ENH-11 (v2.10.0) pure lifecycle module extracted from `store.js` (zero imports). Exports `STATUSES`, `VALID_STATUS_LIST`, `normalizeStatus`, `isValidStatus`, `VALID_TRANSITIONS`, `canTransition`, `canRoleTransition`. `store.js` re-exports every symbol (`store.normalizeStatus === stateMachine.normalizeStatus`).

#### `server/task-identity.js`
- **Path:** [`server/task-identity.js`](../server/task-identity.js)
- **Function:** ENH-11 (v2.10.0) identity/path helpers extracted from `store.js`: `writeAtomic` (temp file + `rename`), the project/task id validators and regexes, `toBranch`, `defaultProjectName`, `normalizeProject`, `resolveProjectScope`, `gitRoot`/`jsonDataDir` (in-repo `server/data` default) and `backfillLeaseFields`.

#### `server/task-fields.js`
- **Path:** [`server/task-fields.js`](../server/task-fields.js)
- **Function:** ENH-11 (v2.10.0) pure field validation extracted from `store.js`: `PRIVILEGED_ROLE_SET`, `isPrivilegedRole`, `validatePriority`, the `MAX_TITLE_LEN`/`MAX_DESCRIPTION_LEN`/`MAX_METADATA_BYTES` caps, `validateDependsOn`, `validateMetadata`, `priorityRank`.

#### `server/storage.js`
- **Path:** [`server/storage.js`](../server/storage.js)
- **Function:** ENH-11 (v2.10.0) the persistence backends extracted from `store.js`: `JsonStorage` (atomic single-file, with an append-only journal that is on by default since v3.16.0; `KANBAN_STORAGE_JOURNAL=0` opts out) and `GitYamlStorage` (per-card YAML with `git commit` audit trail). `store.js` imports and re-exports both classes.

#### `server/routes/milestones.js`
- **Path:** [`server/routes/milestones.js`](../server/routes/milestones.js)
- **Function:** v2.11.0 (opt-milestones). `GET /api/milestones` returns per-goal rollups `{milestone, project, total, done, by_status, progress}` for one project (`?project=`) or all projects, behind the project-scope guard.

#### `server/routes/agents.js`
- **Path:** [`server/routes/agents.js`](../server/routes/agents.js)
- **Function:** v2.12.0 (RC-2 fix). `POST /api/agents/:agent_id/heartbeat` renews EVERY active lease the given agent holds in one call, so an orchestrator holding N cards no longer needs N heartbeat calls. A non-privileged caller may only heartbeat its own agent id (else `403`); a privileged role may renew on another agent's behalf; an optional `?project=` narrows the sweep. Lapsed leases are deliberately not revived. Behind the project-scope guard; wraps `store.renewAllLeases`.

#### `server/idempotency.js`
- **Path:** [`server/idempotency.js`](../server/idempotency.js)
- **Function:** D3 (v3.12.6) retry safety for `POST /api/tasks`. A bounded in-memory map (`KANBAN_IDEMPOTENCY_TTL_MS`, `KANBAN_IDEMPOTENCY_MAX_ENTRIES`, oldest evicted) records only successful creations against an `Idempotency-Key`, namespaced by project plus a SHA-256 fingerprint of the RESOLVED credential (`extractToken`, so `Authorization: Bearer` and `x-api-token` agree; caller-declared agent/role headers are ignored). A retry with the same payload hash replays the original 201 body (`Idempotency-Replayed: true`); the same key with a different body is `409 idempotency_key_reuse`; a duplicate while the first is committing is `409 idempotency_key_in_progress`; a failed create releases the reservation. Test seam: `resetIdempotencyState()`.

#### `server/webhooks.js`
- **Path:** [`server/webhooks.js`](../server/webhooks.js)
- **Function:** v2.11.0 (opt-integration-hooks), retries since v3.12.6 (D6). Generic outbound JSON webhooks: a pure `store.onDiff` subscriber that POSTs a flat event envelope (`{event, kind, project, task_id, status, priority, milestone, actor, reason, timestamp}`) to every URL in `KANBAN_WEBHOOK_URLS`. Optional HMAC-SHA256 body signing (`KANBAN_WEBHOOK_SECRET`, headers `x-kanban-signature`/`x-kanban-event`/`x-kanban-timestamp`) and event filtering (`KANBAN_WEBHOOK_EVENTS`). Delivery is queued per URL and never awaited by a board write, but it is no longer fire-and-forget: transient failures (network throw/timeout, 408, 425, 429, 5xx) retry with exponential backoff up to `KANBAN_WEBHOOK_MAX_ATTEMPTS` (honouring `Retry-After` up to 30 s), terminal failures land in a bounded per-URL in-memory dead-letter ring (`KANBAN_WEBHOOK_DEAD_LETTER_MAX`), and the queue is capped at `KANBAN_WEBHOOK_MAX_QUEUE` by dropping the oldest event. Exports `webhookConfig`, `shouldDeliver`, `buildPayload`, `signBody`, `startWebhooks`, `stopWebhooks`, `isWebhooksRunning`, plus the test seams `resetWebhookState`/`getWebhookStats`/`awaitWebhookIdle`. No new dependency (global `fetch`).

#### `server/utils/constantTime.js`
- **Path:** [`server/utils/constantTime.js`](../server/utils/constantTime.js)
- **Function:** `tokensMatch(a, b)` — SEC-07 (v2.6.0) shared constant-time-ish comparison used by the auth middleware, session tokens, stream tickets and the session handshake. Unlike the four per-module copies it replaced, it does not early-return on a length mismatch: the length difference is folded into the accumulator and the loop always runs over the longer input, so the comparison time does not leak the secret's length.

#### `server/utils/credentialMap.js`
- **Path:** [`server/utils/credentialMap.js`](../server/utils/credentialMap.js)
- **Function:** §2.10 (v3.1.0) boot-time credential-map coverage check: `checkCredentialCoverage` compares configured projects in `KANBAN_PROJECT_TOKENS` against projects discovered in the local store directory, classifying coverage as `ok`, `undercovered`, `overcovered`, `unset`, or `malformed`. `reportCredentialCoverage` logs results non-fatally at boot with recovery guidance for platforms like Railway. Exposes status to `GET /api/health`.

#### `server/utils/addressKey.js`
- **Path:** [`server/utils/addressKey.js`](../server/utils/addressKey.js)
- **Function:** `addressOwnerKey(address)` groups client addresses for the per-address limits in `routes/ask.js` and `masterUnlock.js`: IPv4 by full address (IPv4-mapped IPv6 is unwrapped), IPv6 by its /64 prefix.

#### `server/utils/roleCrossing.js`
- **Path:** [`server/utils/roleCrossing.js`](../server/utils/roleCrossing.js)
- **Function (v3.9.0, ADR-006):** `noteRolePresentation(project, agentId, role)` remembers, in process memory, which bound roles an agent has presented on a project and reports a crossing when a different one appears. `roleCrossingAuditEnabled()` reads `KANBAN_ROLE_CROSSING_AUDIT`: unset, empty, `0` and `false` are off, any other value is on.

#### `server/utils/staticCache.js`
- **Path:** [`server/utils/staticCache.js`](../server/utils/staticCache.js)
- **Function (v3.12.4):** `staticCacheControl(filePath)` sets the cache policy for the built SPA: `no-cache` for HTML, one year and `immutable` for hashed files under `assets/`, one hour for everything else. `setStaticHeaders()` is the `express.static` adapter.

#### `server/test/` (Node.js built-in test runner)
- **Paths:** `server/test/kanban.*.test.js`
- **Coverage:** The server suite (1568 tests across 112 files) covers duplicate prevention and CRUD (`kanban.test.js`), state transitions + role gating, claim leases and the reaper (`kanban.lease.test.js`), dependency-gated unblocking (`kanban.deps.test.js`), metrics aggregation (`kanban.metrics.test.js`), projects/portfolio summaries (`kanban.projects.test.js`), archive sweep (`kanban.archive.test.js`), SSE diff events (`kanban.events.test.js`), concurrency/mutation-lock behavior (`kanban.concurrency.test.js`), per-project token isolation (`kanban.projectauth.test.js`), cross-project scoping (`kanban.scoping.test.js`), next-claim role binding (`kanban.nextclaim.test.js`), fail-closed auth, HMAC session tokens (`kanban.sessionauth.test.js`), redacted auth logging (`kanban.authlog.test.js`), CORS allow-list (`kanban.cors.test.js`), the health endpoint (`kanban.health.test.js`), periodic backups (`kanban.backup.test.js`), restoring them (`kanban.restorebackup.test.js`), the IPv6/HOST resolution fix (`kanban.host.test.js`), ownerless-active task normalization (`kanban.orphan.test.js`), admin delete + bulk purge incl. the v2.5.2 scope/privilege hardening (`kanban.purge.test.js`), per-stage ownership (`kanban.stageowners.test.js`), the release-version guard (`kanban.version.test.js`), branch-field integrity (`kanban.branch.test.js`), Telegram reclaim notifications (`kanban.notify.test.js`), task comments + column-color settings (`kanban.comments.test.js`, `kanban.settings.test.js`), and corrupt-file fail-closed loading (`kanban.corruptfile.test.js`), the v2.5.5 backup-status block (`kanban.backup.test.js`), the soft-delete trash sink + restore (`kanban.trash.test.js`), read-auth + stream tickets (`kanban.readauth.test.js`), the v2.5.8 createTask input hardening (`kanban.createinput.test.js`), the v2.6.0 security-hardening batch — constant-time token compare, HMAC proof binding, purge-filter guard, SSE stream cap, auth-failure rate limiting, log/comment validation (`kanban.security260.test.js`), the v2.7.0 server-robustness batch — archive-name collision, dependency-cycle validation, listen-error handling, in-repo storage default, readiness endpoint, Telegram truncation, CORS scheme (`kanban.robustness270.test.js`), the v2.8.0 performance batch — SSE diff-default + single combined stream, optional JSON append-only journal, bounded inline logs/comments with sidecar spill and paging (`kanban.performance280.test.js`), the v2.9.0 ops batch — persisted audit stream + config-reference drift guard (`kanban.audit.test.js`, `kanban.config.test.js`), and the v2.9.1 mobile-rendering fix set (phone-only header/filter disclosures, paging arrows off below `md`, full-width card badge group) guarded by the client `mobileToolbar` / `responsive` suites, plus the v2.10.0 session-revocation suite (`kanban.revocation.test.js`) the store-split re-export guard (`kanban.modulesplit.test.js`), the v2.11.0 opt-features batch — milestones, operator assignment, outbound webhooks (`kanban.optfeatures211.test.js`), and the v2.12.0 lease-window batch — per-task `lease_ms` windows, bulk agent heartbeat, holder-write renewal (`kanban.leasewindow.test.js`), and the v2.13.0 lease-window review fixups — sibling-renewal version churn, cross-project reach, broadcast timing, semantic event tagging, stricter lease_ms validation, the per-agent claim cap, and last_progress_at (`kanban.leasewindow2.test.js`), the v2.16.0 Report-a-bug batch — feature gate, honeypot, validation, Turnstile outcomes, rate limits, GitHub retry/label fallback, issue-body sanitisation (`kanban.bugreports.test.js`), plus its global body-parser error-translation guard (`kanban.bodyparser.test.js`), the v3.0.0 AgentOS 8-state workflow test suite (`kanban.statemachine.test.js`, `kanban.migration.test.js`), the v3.1.0 credential-map coverage check suite (`kanban.credentialmap.test.js`), and the deploy-drift monitor (`kanban.deploydrift.test.js`, including the v3.23.0 2 h default and grace-boundary recheck) plus the v3.23.0 event-driven `deploy-drift.yml` workflow contract (`kanban.deploydriftworkflow.test.js`, which loads the workflow and runs its step scripts with fake `gh`/`curl` through the non-test helper `server/test/support/workflowStep.js`), and the v3.30.0 reclaim circuit-breaker & two-way Telegram bot suites (`kanban.breaker.test.js`, `kanban.telegramwebhook.test.js`, `kanban.telegramcommands.test.js`, `kanban.telegramactions.test.js`, `kanban.telegramdigest.test.js`), and the v3.31.0 Hermes adoption suites (`kanban.prcontract.test.js`, `kanban.runledger.test.js`, `kanban.handoffguard.test.js`, `kanban.scheduledwake.test.js`).

#### `server/tasks.json`
- **Path:** `server/tasks.json` (runtime file)
- **Role:** Default-project JSON store when `KANBAN_DATA_FILE` is unset. It is created and updated at runtime, gitignored, and not part of the repository.

---

### 4.3 Frontend Client (`client/`)

#### `client/package.json`
- **Path:** [`client/package.json`](../client/package.json)
- **Dependencies:** `react` (^19.3.1), `react-dom` (^19.3.1).
- **DevDependencies:** `vite` (^8.3.8), `@vitejs/plugin-react` (^5.2.0), `typescript` (^7.0.2), `tailwindcss` + `@tailwindcss/vite` (^4.3.5), `esbuild` (^0.25.0), and the `@types/*` packages. Tailwind v4 needs no `postcss`/`autoprefixer` entries — the Vite plugin handles it.
- **Scripts:** `dev`, `build` (`tsc -b && vite build`), `preview`, `test`.

#### `client/vite.config.ts`
- **Path:** [`client/vite.config.ts`](../client/vite.config.ts)
- **Settings:** Configures the Vite dev server port (`VITE_PORT`, default 5173), `@tailwindcss/vite` plugin, the React plugin, and a dev proxy forwarding `/api` to `http://localhost:4000` (changeOrigin) so same-origin `/api` calls reach the backend during local development.

#### `client/src/index.css`
- **Path:** [`client/src/index.css`](../client/src/index.css)
- **Styling & Theme:** Tailwind CSS v4 entry point (`@import "tailwindcss";`), custom class-based dark variant (`@custom-variant dark`), and `@theme` token definitions (`bg`, `surface`, `line`, `ink`, `muted`, `pass`, `fail`, `warn`, `block`, `live`, and font stacks).
- **Styles:** Light (warm cream) and dark theme CSS variable definitions meeting WCAG AA contrast standards, explicit `color-scheme` per theme (so native form controls match), `@supports (height:100dvh)` shell-height override, `.board-scroll` visible-scrollbar rules, tabular numeric font setup, and minimal global scrollbars. It also holds the phone-layout media block, the `.about-*` rules and, since v3.29.5, one `prefers-reduced-motion: reduce` block that turns off every CSS animation and makes every transition instant. Every foreground token clears 4.5:1 on its own tint, at rest and on a hovered card; `designHybrid.test.mjs` computes the pairs from this file.

#### `client/tsconfig.json`, `tsconfig.app.json`, `tsconfig.node.json`
- **Paths:** [`client/tsconfig.json`](../client/tsconfig.json), [`client/tsconfig.app.json`](../client/tsconfig.app.json), [`client/tsconfig.node.json`](../client/tsconfig.node.json)
- **Settings:** Strict TypeScript type checking rules for browser and build environments.

#### `client/index.html`
- **Path:** [`client/index.html`](../client/index.html)
- **Content:** Single-page entry HTML, Google font preloading, responsive `<meta name="viewport">`, and an inline pre-paint theme script that applies the stored/OS theme before React mounts (avoids a flash of the wrong theme).

#### `client/src/main.tsx`
- **Path:** [`client/src/main.tsx`](../client/src/main.tsx)
- **Execution:** Mounts `<App />` into the DOM root under `<React.StrictMode>`.

#### `client/src/App.tsx`
- **Path:** [`client/src/App.tsx`](../client/src/App.tsx)
- **Components & Hooks:** App shell and state coordinator. Manages `tasks`, `openTaskId`, `project` filter, `view` (Board/About; the Portfolio tab is currently hidden, its view and code remain), `theme`, `railOpen`, the agent-id/api-token identity, and the board filter/sort state (search, priority, assignee, plus the persisted column sort from `lib/boardSort.ts`). Fetches `getTasks` then applies SSE **diff events** to the local array (upsert by `(project, id)`; drop on `removed`/`archived`) via a single `subscribeToBoard` stream scoped by project, fetches `/api/health` for the header version chip, and exports the visible tasks to JSON. Renders a wrapping responsive header (with the three-way Board/Portfolio/About segmented switcher), `<Board />`, `<About />`, `<SignalRail />` (docked at `md`+, slide-over drawer below), `<TaskSheet />`, and `<ErrorBoundary />`. While a task sheet is open the header and `<main>` are `inert`, and Escape is left to the sheet rather than the phone rail drawer below it (v3.29.5). The metrics dashboard is fed the unfiltered task list on purpose so its totals stay stable while filters narrow the board.

#### `client/src/vite-env.d.ts`
- **Path:** [`client/src/vite-env.d.ts`](../client/src/vite-env.d.ts)
- **Definitions:** One `/// <reference types="vite/client" />` line, giving TypeScript the ambient types for Vite's `import.meta.env` and asset imports.

#### `client/src/types.ts`
- **Path:** [`client/src/types.ts`](../client/src/types.ts)
- **Definitions:** Core data types (`TaskStatus`, `TaskPriority`, `AgentLog`, `Task`).

#### `client/src/api.ts`
- **Path:** [`client/src/api.ts`](../client/src/api.ts)
- **Functions:** HTTP client for REST operations (`getTasks`, `getTask`, `patchTask`, `claimTask`, `appendLog`, `addComment`, `getTaskLogs`, `getSettings`, `saveSettings`) and `subscribeToBoard(onDiffEvent, onSettings, { project })` for native `EventSource` SSE integration — one diff-mode stream that carries both `task.<kind>` events and `event: settings` (minting a single-use stream ticket first when read-auth is on).

#### `client/src/status.js` & `status.d.ts`
- **Paths:** [`client/src/status.js`](../client/src/status.js), [`client/src/status.d.ts`](../client/src/status.d.ts)
- **Functions:** `normalizeStatus()` and `statusStyle()` resolving status strings to border stripes and badge color combinations.

#### `client/src/board-model.js` & `board-model.d.ts`
- **Paths:** [`client/src/board-model.js`](../client/src/board-model.js), [`client/src/board-model.d.ts`](../client/src/board-model.d.ts)
- **Function:** `groupTasks(tasks)` categorizing tasks into column arrays by status (`BACKLOG`, `READY`, `PLANNING`, `IN_PROGRESS`, `IN_REVIEW`, `VALIDATION`, `READY_TO_SHIP`, `DONE`, `BLOCKED`, `UNKNOWN`) and aggregating issues into a dedicated `ISSUES` array.

#### `client/src/priority.ts`
- **Path:** [`client/src/priority.ts`](../client/src/priority.ts)
- **Function:** `normalizePriority()` safely mapping triage ratings (`P0-critical`, etc.) to `'high' | 'medium' | 'low'`; `priorityBadgeClass()` and `PRIORITY_WEIGHT` drive the priority badge chips and the default sort order.

#### `client/src/sanitize.ts`
- **Path:** [`client/src/sanitize.ts`](../client/src/sanitize.ts)
- **Function:** Client-side HTML entity handling. `escapeHtml` mirrors the server's escaping (the definition of the entity set); `decodeStored` inverts it for display — the server escapes untrusted text on write, so the client decodes the known entity set at render time (`TaskSheet` title/description/log message, `TaskCard` title, `SignalRail` message). Decode order matters: specific entities first, `&amp;` last, so a stored `&amp;lt;` never becomes a real tag. Decoded values are still rendered as JSX text nodes — never HTML. Guarded by `client/src/lib/sanitize.test.mjs`.

#### Components (`client/src/components/`)
- **`Board.tsx`:** Renders the horizontally snap-scrolling column container for all 8 columns including `UNKNOWN`, with paging chevrons that appear when columns are off-screen (the edge-fade gradients were removed in v3.26.0). `COLUMNS` carries the workflow step numbers (`01`–`04`) down to each `Column` (the v2.4.0 advisory WIP limits were removed in v2.5.2). The paging chevrons are `hidden … md:flex` (v2.9.1) so they never overlay card content in a narrow `85vw` mobile column — touch devices use the native swipe + snap instead. The chevrons scroll smoothly, or jump under `prefers-reduced-motion` (v3.29.5).
- **`BoardFilters.tsx`:** Filter/sort toolbar. On desktop it is portalled into the app header (`docked`); on phones and touch tablets it renders above the board. Live substring search, priority and assignee quick filters, the persisted column sort selector (`Priority | Updated | Task ID`), a `Reset` action when any filter is active and the column-colours control. The JSON export button and the metrics-dashboard toggle are currently hidden (commented out, not removed). Shows an `n of m tasks` counter when not docked; docked, the header chip carries it. Below `sm` the secondary controls (selects, Reset, export, column colours, metrics) collapse behind a phone-only `Filters` disclosure (v2.9.1) so the toolbar is ~two rows instead of ~ten.
- **`ColumnColorsControl.tsx`:** v2.5.0 popover (mirrors HeaderHelp: outside-click + Escape) with one swatch row per swimlane and Reset-to-defaults; picks are saved optimistically via `PUT /api/settings` and applied live over SSE.
- **`MetricsDashboard.tsx`:** Toggleable summary banner with 7 tiles (Total, Backlog, In Flight, Blocked, Completed, Avg Cycle Time, Overdue/Stalled) computed from the unfiltered task list by `lib/dashboardMetrics.ts`.
- **`Column.tsx`:** Renders a column header with workflow step number, a plain task count badge (the advisory WIP badges/banner were removed in v2.5.2) and vertically scrolling card container. Each column carries a distinct top accent per stage (violet for In Test). Responsive: `85vw` with snap alignment below `md`, fixed `w-72` from `md` up. Memoized.
- **`TaskCard.tsx`:** Renders card ID, status stripe, priority badge, effort/estimate chip (`⚡` from task metadata), title (display-only; a card whose details the server withheld, `details_locked`, has no click handler and shows the "Enter the master password" tooltip), project chip (unscoped board only), agent assignment, and issues badge. High-priority cards get a red right accent. Memoized. The header row wraps on phones and the badge group goes full-width (`w-full … sm:w-auto`, v2.9.1) so the id keeps a readable width instead of collapsing to 1–2 characters.
- **`StatusBadge.tsx`:** Renders status glyphs (`▲`, `•`) and styling.
- **`TaskSheet.tsx`:** Slide-over modal displaying card details (including the project), metadata, the comments thread and the agent log timeline. Since v3.29.5 it is a modal dialog (`role="dialog"`, `aria-modal`, named by the card id and title, `inert` while closed) with Escape and focus handled by `lib/useModalDialog.ts`. Its human write forms (comment composer, log composer with the Agent ID field, and the Assign / Release block) are currently hidden at the owner's request: the JSX is commented out with a restore note and the handlers and `api.ts` calls are kept; agents write comments and logs through the API.
- **`SignalRail.tsx`:** Right sidebar rendering Signal Overview metric tiles and recent activity feed. Docked at `md`+, rendered as a mobile slide-over drawer below `md`.
- **`Portfolio.tsx`:** Cross-project aggregate view with per-project summary rows.
- **`About.tsx`:** In-app product overview (third top-level view). Renders the elevator pitch, a headless-first curl snippet, a trust strip, the "why a normal board isn't enough" cards, the lifecycle walk, capabilities, an **Architecture & code flow** section (the stack table, the step-by-step next-claim code path, the three safety layers around every write, and a six-layer summary — all data-driven and mobile-first, with the stack table collapsing to labelled cards below `sm`), a curated tour of `/landing/*.png` screenshots, an FAQ, and the community CTA. Takes the live server `version` as a prop so the page can never show a stale version. The footer shows an **anonymous visit count** (v2.9.1, `useVisitCount`; hoisted to `App.tsx` in v2.14.2 so it counts every site load rather than only the About tab) with honest copy — no accounts, no tracking, one counter, no per-visitor data.
- **`HeaderHelp.tsx`:** Header `i` button opening a popover that explains the agent-id (auto-claim) and api-token header fields.
- **`BugReportDialog.tsx`:** v2.16.0 "Report a Bug/Request a feature" sheet behind the header bug icon and the About CTA; the server delivers each report privately to the owner on Telegram. Two fields plus a hidden honeypot, live character counters from `lib/bugReport.ts`, a Cloudflare Turnstile widget (`size: 'flexible'`), and `submitBugReport` from `api.ts`. Carries the v2.17.0 iOS/WebKit defences reported from a real device: `overflow-x-hidden`/`max-w-[100vw]` on the sheet, `inert` when closed, `100dvh` height, and a submit button pinned outside the scrollable body with safe-area bottom padding. Locks the document via `useDocumentScrollLock`.
- **`ProjectPicker.tsx`:** Header project selector. A `role="listbox"` of `role="option"` rows (not a native `<select>`) so the current project can carry a count badge. Anchored with `lib/useMenuPlacement.ts` from `sm` up — `position: fixed`, viewport-clamped — because the old `absolute right-0` placement ran off the left edge on a phone. Menu width is 192px on fine pointers, 256px on coarse so long project names are not truncated.
- **`BrandMark.tsx`:** The "Three-Column Ledger" favicon drawn inline so it follows the app theme. Its centre card pulses as the live-connection mark. Keep its geometry in step with `client/public/favicon.svg`.
- **`SeverityDot.tsx`:** The solo-run mark on a card, coloured by `lib/ownership.ts`, with a tooltip. Hollow for a `DONE` card with too little stage history to judge.
- **`StageIcon.tsx`:** v3.28.0 small decorative mark for `BLOCKED` and `DONE` only; every other stage stays text.
- **`ErrorBoundary.tsx`:** React Class Error Boundary containing card render errors.

#### About page sections (`client/src/about/`)
- **`ChapterBody.tsx`:** Renders one field-guide chapter (ELI5, under the hood, snippet, gotcha) plus its reference blocks, from `lib/aboutContent.ts`.
- **`ArchitectureDiagram.tsx`:** The hand-authored inline SVG architecture diagram; every colour is a theme token.
- **`Ask.tsx`:** `AskCard`, the Ask-the-Board console in the page hero, and `AskArchitectureFigure`, the dual-provider figure. Its moving SVG dots are not animated under `prefers-reduced-motion` (v3.29.5).
- **`VideoShowcase.tsx`:** The walkthrough video with its chapter seek buttons.
- **`primitives.tsx`:** Small shared pieces: `Cta`, `FieldLabel`, `FlowRow`, `Kicker`, `FileChips`.

#### Client Libraries (`client/src/lib/`)
- **`theme.ts`:** Pure tri-state theme resolution helpers (`parseStoredMode`, `resolveMode`, `nextMode`, `isDark`, `modeLabel`, `themeToggleTitle`, `THEME_STORAGE_KEY`) — Auto/Light/Dark, v2.17.0.
- **`status.ts`:** `CANONICAL_STATUSES` and `ACTIVE_STATUSES` matching backend definitions.
- **`filterTasks.ts`:** Pure filter predicate — live substring search (id/title/description/branch/assigned_agent/project), normalized-priority filter, and assignee filter including `unassigned`. Guarded by `filterTasks.test.mjs`.
- **`boardSort.ts`:** Column ordering for the board — `sortTasks(tasks, sort)` over `priority | updated | id` (stable, non-mutating; priority reuses `PRIORITY_WEIGHT`), plus `readStoredSort`/`writeStoredSort` persisting the choice under `localStorage kanban.sort` so column order survives SSE snapshots and reloads. Guarded by `boardSort.test.mjs`.
- **`columnColors.ts`:** v2.5.0 column-color palette module — token ids, literal `ACCENT_CLASS`/`SWATCH_CLASS` maps (Tailwind JIT requires literal class strings), `DEFAULT_COLUMN_COLORS` (mirrors the server stock palette), `resolveColumnAccent(status, colors)`, and `isStockPalette`. Guarded by `columnColors.test.mjs`.
- **`dashboardMetrics.ts`:** Pure computations behind the metrics dashboard (total/backlog/wip/blocked/done counts, average cycle time, overdue/stalled). Guarded by `dashboardMetrics.test.mjs`.
- **`signalStats.ts`:** `computeSignalStats(tasks)` calculating active/blocked/done counts.
- **`portfolioMetrics.ts`:** Cross-project rollup calculations for the Portfolio view.
- **`claimCoordinator.ts` / `useClaimCoordinator.ts`:** Client-side lease heartbeat + auto-claim coordination bound to the operator's agent identity.
- **`authToken.ts`:** Browser-local storage/wiring of the operator's API token.
- **`stageOwners.ts`:** `formatStageOwners(task)` — renders the per-stage owner trail from a card's stage history in canonical lifecycle order (legacy `BUILDING`/`IN_TEST` fold in beside their v3 names). Guarded by `stageOwners.test.mjs`.
- **`bugReport.ts`:** Pure validation and payload logic for the Report-a-bug form (v2.16.0), mirroring the limits in `server/routes/bugReports.js` so the UI can reject invalid input before spending a Turnstile token. Exports `TITLE_MIN/MAX`, `DESCRIPTION_MIN/MAX`, `HONEYPOT_FIELD`, `TURNSTILE_ACTION`, `validateTitle`, `buildBugReportPayload`, `canSubmitBugReport` and `describeSubmitError`. No network calls — those live in `api.ts`. Guarded by `bugReport.test.mjs` and `bugReportContract.test.mjs`.
- **`uiSettings.ts`:** v2.14.4 persistence for every display setting — search text, priority/assignee filters, metrics visibility, view mode, signal-rail state and the phone filters disclosure — each under its own `localStorage` key (`FILTERS_STORAGE_KEY`, `METRICS_STORAGE_KEY`, `VIEW_STORAGE_KEY`, `RAIL_STORAGE_KEY`, `MOBILE_FILTERS_STORAGE_KEY`) so they survive a refresh. Guarded by `uiSettings.test.mjs`.
- **`useMediaQuery.ts`:** `useMediaQuery(query)` — live `matchMedia(query).matches` via `useSyncExternalStore`, false where `matchMedia` is unavailable (SSR, old engines). Also exports `REDUCED_MOTION_QUERY`.
- **`useModalDialog.ts`:** v3.29.5 behaviour of a modal sheet that stays mounted while closed; used by `TaskSheet`. Focus moves to the given element on open and back to the opener on close, or to a fallback if the opener is gone. `escapeCloses()` decides whether a key press closes the sheet: not when it was already handled, not during an IME composition, and not when another dialog is on top (`isTopmostModal()`). It does not trap focus; `App.tsx` makes the page behind the sheet `inert`. Guarded by `useModalDialog.test.mjs`.
- **`menuPlacement.ts` / `useMenuPlacement.ts`:** v3.2.4 viewport-clamped placement for anchored dropdowns. `placeMenu()` is pure — right-aligned to the trigger when it fits, otherwise left-aligned, always clamped `MENU_EDGE_MARGIN` inside the viewport; the hook measures the trigger in a layout effect so the first painted frame is already correct, and `menuMaxHeight()` caps the list. Exists because `ProjectPicker`'s `absolute right-0 w-48` menu ran ~7rem off the left edge on a real iPhone, cutting project names in half. Guarded by `menuPlacement.test.mjs`.
- **`scrollLock.ts`:** Owns `PHONE_LAYOUT_QUERY` (`(max-width: 47.99rem) and (pointer: coarse)`) — the single definition of "phone layout", kept in sync with the matching block in `index.css`. `lockDocumentScroll` / `useDocumentScrollLock` fix the body at `-scrollY` while an overlay is open and restore the position on release, ref-counted (`scrollLockCount`) so stacked overlays nest, and `bindScrollLockToQuery` follows the query live across a rotation. Guarded by `scrollLock.test.mjs`.
- **`phoneBoard.ts`:** v3.2.4 pure helpers behind the phone board, where the document is the single scroller shared by every column. `capCards` applies `PHONE_CARD_LIMIT` (25) with a "Show N more" tail so a ~300-card DONE column cannot make the page enormous; `snappedColumnIndex` tracks which column is swiped into view and `columnAlignTarget` computes where to re-align the page when it changes. Guarded by `phoneBoard.test.mjs`.
- **`pinchZoomGuard.ts`:** v3.2.3, hardened in v3.2.4. iOS Safari has ignored `user-scalable=no` since ~iOS 10, and `touch-action` is not inherited — WebKit resets it at every scroll container — so a root-only rule never reached the board. `installPinchZoomGuard` adds non-passive capturing `touchmove`/`gesture*` listeners on both document and window and cancels multi-touch gestures (`isPinchTouch`). Deliberately registers no `wheel` listener: cancelling ctrl+wheel killed desktop zoom and forced main-thread wheel scrolling. Guarded by `pinchZoomGuard.test.mjs`.
- **`aboutContent.ts`:** Pure data for the About view — since v3.5.0 "Field Guide Nº 02": the thirteen `CHAPTERS` (each with an ELI5 line, an under-the-hood paragraph, a labelled real snippet, a gotcha and the files it names), `FIELD_GUIDE` / `HERO` (the hero's italic accent words are pulled out so the component can set them in the display face without splitting the string), `ENV_VARS`, `TRUST_METRICS`, why-cards, lifecycle steps, capabilities, FAQ, curl snippet, `RECLAIM_INTRO` / `RECLAIM_FLOW` and the architecture data. No JSX, so it is unit-testable and keeps the copy out of the component.
- **`aboutSources.mjs`:** Test helper that returns the source of `components/About.tsx` and `about/*.tsx` as one string, so the page contracts scan the whole page.
- **`boardStream.ts`:** Pure helpers for App's SSE wiring: whether a snapshot belongs to the current subscription, the claim coordinator's readiness flags, the `subscribeToBoard` callbacks, and the header's stream and claim labels.
- **`deployDrift.ts`:** `driftChip()` turns the health snapshot's `deploy_drift` into a header chip, or `null` when nothing is wrong.
- **`detailLock.ts`:** Client side of the master password: which cards are locked (`details_locked`), what a click may open, the activity feed for locked cards, and storage of the unlock token (never the password) under `kanban.unlock`.
- **`harness.ts`:** The card chip and tooltip for the last actor, for example `codex · builder`.
- **`ownership.ts`:** Derives solo-run severity from `stage_owners` (`deriveOwnership`): green for two or more agents, amber for one agent across two or three stages, red for one agent across four or more. Also holds the tooltip text and colours.
- **`stall.ts`:** Card helpers for the "stalls in Nm" countdown (`IN_PROGRESS` and `PLANNING` only), the "reclaimed ×N" badge and the declared-wait chip. All tolerate an older server that omits the fields.
- **`useNow.ts`:** `useNow()`, a coarse clock on one shared 30-second interval for every subscriber.
- **`ask.ts`:** v3.5.0 client surface for Ask-the-Board. `getAskConfig()` decides whether the console renders at all; `askQuestion(q, password)` posts to `/api/ask` with the shared password in the `x-ask-pass` **header** (never a query string), and the password is remembered in `localStorage` under `kanban.askPass`. Failures throw a typed `AskError` carrying the HTTP `status` and the server's `error` code, which the console maps to specific messages (401 wrong password, 429 backoff, 502/503 unavailable) rather than one generic failure.
- **`useVisitCount.ts`:** v2.9.1 anonymous visit counter for the About footer. `useVisitCount()` counts the first page-view per browser session (`sessionStorage` flag `kanban-visit-counted`) against the public visit counter at `abacus-production-cbb0.up.railway.app` (`COUNTER_BASE`) under its own namespace `agent-kanban.riazrahaman.com`, returning `{count, counted}` (null when offline/blocked — the UI simply omits the line). As of v2.14.2 the hook is called from `App.tsx`, so it counts **every site load** (board-first visitors included) and the state is passed down to `About` as the `visit` prop — previously it lived inside `About` and so only counted About-tab opens. `formatVisitCount` renders `1 visit` / `1,234 visits`. Deliberately not per-visitor tracking. Guarded by `useVisitCount.test.mjs`.
- **Test files (`*.test.mjs`):** `signalStats`, `boardModel`, `memoComparator`, `portfolioMetrics`, `claimCoordinator`, `theme`, `authToken`, `stageOwners`, `filterTasks`, `dashboardMetrics`, `boardSort`, `sanitize`, `about`, `aboutFieldGuide`, `responsive`, `mobileToolbar`, `useVisitCount`, `useModalDialog`, `reducedMotion`, and `unblockUi` (v3.30.0 `block_kind` badge & token-gated `Unblock → Ready` UI contract) — run under `node:test` (TypeScript compiled on the fly via `esbuild`). The `memoComparator` and `reactStubForMemoTest` pair use a React stub to exercise the `React.memo` comparators directly; `responsive.test.mjs` is the mobile-layout regression guard (shell, columns, rail, viewport, card-header stacking), and `mobileToolbar.test.mjs` guards the board toolbar's shrink-and-wrap contract, the phone `⋯` / `Filters` disclosures and the mobile paging-arrow rule (v2.5.9/v2.9.1). `useModalDialog.test.mjs` runs the Escape decision against fakes and checks the dialog, inert and focus wiring in the source; `reducedMotion.test.mjs` scans every client source file so that no SVG `<animate>` or smooth scroll ignores the reduced-motion preference.

---

### 4.4 Scripts & CI Workflows

#### `scripts/test-agents.js`
- **Path:** [`scripts/test-agents.js`](../scripts/test-agents.js)
- **Role:** Headless multi-agent workflow demo script simulating Agent-Alpha and Agent-Beta claiming, transitioning, and logging against cards via REST calls.

#### `scripts/test-client-status.js`
- **Path:** [`scripts/test-client-status.js`](../scripts/test-client-status.js)
- **Role:** Test validating client status normalizer resilience against malformed inputs.

#### `scripts/check-version-bump.sh`
- **Path:** [`scripts/check-version-bump.sh`](../scripts/check-version-bump.sh)
- **Role:** CI guard that fails when user-visible source changed since a base ref but `server/package.json` was not bumped. Docs-only and test-only changes are excluded. Usage: `scripts/check-version-bump.sh <base-ref>`.

#### `scripts/gen-config-reference.mjs`
- **Path:** [`scripts/gen-config-reference.mjs`](../scripts/gen-config-reference.mjs)
- **Role:** Generates `docs/CONFIGURATION.md` from its `DESCRIPTIONS` map and the environment variables the source reads. `kanban.config.test.js` fails when the two drift.

#### `scripts/agent-watch.mjs`
- **Path:** [`scripts/agent-watch.mjs`](../scripts/agent-watch.mjs)
- **Role (v3.27.0):** zero-dependency helper an agent runs while it holds cards. It follows the SSE stream for one project and agent id and exits with one line: 10 stall warning, 11 lease warning, 12 reclaimed, 13 stream lost, 14 keep-alive ended, 64 usage error. It reconnects after a dropped stream. With `--keepalive --wait-reason <text>` it posts the holder's own log with a declared wait instead of waking the agent, up to `--max-wait`. The token is read only from `KANBAN_TOKEN` and never printed.

#### `scripts/agent-watch-core.mjs`
- **Path:** [`scripts/agent-watch-core.mjs`](../scripts/agent-watch-core.mjs)
- **Role:** the pure decisions behind `agent-watch.mjs` (frame, tick, gap and outage handling, claim generations, backoff, argument parsing), tested by `kanban.agentwatch.test.js`.

#### `scripts/npm-audit-gate.mjs`
- **Path:** [`scripts/npm-audit-gate.mjs`](../scripts/npm-audit-gate.mjs)
- **Role:** runs `npm audit` for one manifest and fails on any advisory at or above `--level` unless it is allowlisted. CI runs it for `server` and `client`; `--self-test` checks the decision logic without the network.

#### `scripts/audit-allowlist.json`
- **Path:** [`scripts/audit-allowlist.json`](../scripts/audit-allowlist.json)
- **Role:** the dated exemptions for `npm-audit-gate.mjs`. Each entry has an advisory id, a reason and an expiry date; after that date it no longer exempts anything.

#### `scripts/gateway/ollama-tunnel-gateway.js`
- **Path:** [`scripts/gateway/ollama-tunnel-gateway.js`](../scripts/gateway/ollama-tunnel-gateway.js)
- **Role:** Lightweight local reverse proxy and firewall sitting between ingress tunnels (Tailscale Funnel or Cloudflare) and the local Ollama instance (`:11434`). Verifies the `Authorization: Bearer <TOKEN>` header before forwarding requests.

#### `scripts/setup-ollama-persistent-tunnel.sh`
- **Path:** [`scripts/setup-ollama-persistent-tunnel.sh`](../scripts/setup-ollama-persistent-tunnel.sh)
- **Role:** Automated setup script for persistent local Ollama connectivity. Configures the token gateway as a macOS background LaunchAgent service (`~/Library/LaunchAgents/com.riazrahaman.ollama-tunnel-gateway.plist`), enables Tailscale Funnel on port 11435, and updates Railway environment variables.

#### `scripts/start-ollama-tunnel.sh`
- **Path:** [`scripts/start-ollama-tunnel.sh`](../scripts/start-ollama-tunnel.sh)
- **Role:** Quick-start ephemeral tunnel launcher using Cloudflare Quick Tunnel (`trycloudflare.com`) for testing local Ollama against Railway without a persistent domain.

#### `scripts/start-ollama-cloudflare-tunnel.sh`
- **Path:** [`scripts/start-ollama-cloudflare-tunnel.sh`](../scripts/start-ollama-cloudflare-tunnel.sh)
- **Role:** installs a Cloudflare **named** tunnel as a macOS launchd service in front of the token gateway on port 11435, so the hosted board can reach a local Ollama at a stable address across reboots. Needs root and a tunnel token from the Cloudflare dashboard.

#### `scripts/check-card-layout.mjs`
- **Path:** [`scripts/check-card-layout.mjs`](../scripts/check-card-layout.mjs)
- **Role:** Layout guard asserting every task card's header row renders on ONE line. Exists because the v2.3.8 long-token overflow fix (`overflow-wrap:anywhere` on the card id) lowered the element's min-content size and silently produced a worse defect — ids collapsing to one or two characters per line.

#### `scripts/check-header-layout.mjs`
- **Path:** [`scripts/check-header-layout.mjs`](../scripts/check-header-layout.mjs)
- **Role:** Header guard with two assertions: the toolbar must not grow taller or wrap an extra row at any measured width whether or not the Report-a-bug icon renders, and the `i` help popover must stay fully inside the viewport with a safe margin at every width.

#### `scripts/check-browser-smoke.mjs`
- **Path:** [`scripts/check-browser-smoke.mjs`](../scripts/check-browser-smoke.mjs)
- **Role:** v2.9.0 (ENH-07) browser smoke test. Where the card-layout guard measures one symptom against whatever data happens to be on the board, this seeds a worst-case fixture project and drives a real browser over it.

#### `scripts/restore-backup.mjs`
- **Path:** [`scripts/restore-backup.mjs`](../scripts/restore-backup.mjs)
- **Role:** v2.5.5 restore tooling — `node scripts/restore-backup.mjs <backup-dir> --into <data-dir> [--default-into <dir>] [--git-into <dir>] [--dry-run]` recovers board data from a periodic backup snapshot. It accepts any snapshot that holds board data, including one with only a journal. It refuses unknown options. Live board data already in a target is first moved to `<data-dir>/backups/.pre-restore-<timestamp>/`, so nothing is deleted or mixed with the snapshot (v3.29.6). The runbook around it is [`docs/RESTORE.md`](RESTORE.md).

#### `scripts/stub-telegram.mjs`
- **Path:** [`scripts/stub-telegram.mjs`](../scripts/stub-telegram.mjs)
- **Role:** Zero-dependency local stand-in for the Telegram Bot API `sendMessage` endpoint and Cloudflare Turnstile siteverify, so Report-a-bug can be demoed or tested end to end without sending a real message or calling Cloudflare. Point `KANBAN_REPORT_TELEGRAM_API_URL` and `TURNSTILE_SITEVERIFY_URL` at it; `GET /__messages` returns what it received and `POST /__mode?mode=500|429|403|ok` scripts failures. Replaced `scripts/stub-github-issues.mjs` when reports moved from GitHub issues to Telegram.

#### `docs/PRESENTER_RUNBOOK.md`
- **Path:** [`docs/PRESENTER_RUNBOOK.md`](PRESENTER_RUNBOOK.md)
- **Role:** Single ordered walkthrough for demoing the board live — concept, install (manual and via the bundled skill), local configuration, per-project tokens, Telegram reclaim alerts, Ask-the-Board, a one-card `curl` demo, and on-stage troubleshooting. A **living document**: its `Agent Kanban Board vX.Y.Z` line is checked against `server/package.json` by `kanban.version.test.js`, and §11 lists the changes that must be reflected in it in the same commit.

#### `docs/presentation/index.html`
- **Path:** [`docs/presentation/index.html`](presentation/index.html)
- **Role:** The presenter's runbook as one self-contained, shareable page — hero, the four mechanics, architecture, tabbed install (by hand / with the skill) and configuration (tokens / Telegram / AI), the seven-call demo, on-stage troubleshooting and the doc map. No build step and no external dependency beyond a Google Fonts stylesheet; theme-aware, with copy buttons and a scroll-spy nav. Version-pinned by `kanban.version.test.js` alongside `PRESENTER_RUNBOOK.md`, and the two are meant to change together.

#### `docs/presentation/deck/`
- **Path:** [`docs/presentation/deck/`](presentation/deck/)
- **Role:** The same walkthrough as a 15-slide presentation deck: `deck.json` holds the title and slide order, and `slides/*.html` is one 1920×1080 inline-styled `<section>` per slide (cover, problem, statement, lifecycle, claim, conflicts, reclaim, architecture, setup, skill, tokens, telegram, ask, demo, close). Each slide's `<aside>` carries its presenter notes — what to say, what to set up beforehand, what to cut when short on time. Built from the Artifact Slides type, so it renders as a deck when published and exports to PPTX or PDF. Version-pinned by `kanban.version.test.js` through the version rendered in the cover's footer strip.

#### `.github/workflows/deploy-drift.yml`
- **Path:** [`.github/workflows/deploy-drift.yml`](../.github/workflows/deploy-drift.yml)
- **Role (v3.9.5; event-driven since v3.23.0):** turns a skipped Railway deploy (`checkSuites: true` skips the deploy when CI on `main` is red, and the old build keeps a healthy `/api/health`) into ONE GitHub issue titled `Deploy drift: ...` and labelled `ops`. Triggered by `workflow_run` when the workflow named `CI` completes on `main` (push events only; a run superseded by a newer tip stops): a failure opens or updates the issue immediately; a success makes one immediate, non-blocking check and closes an open issue only when the live version is >= `server/package.json` at `head_sha`. It never polls and never fails on deploy state, because Railway holds the deploy until every check suite on the commit, including this run's, has finished. A daily safety-net cron (05:17 UTC) and `workflow_dispatch` read the board's cached `deploy_drift` verdict, open the issue on `drift`, and close it only when `reason` is `match`/`running_ahead`, live >= `server/package.json` on `main`, and the latest push CI run on `main`'s tip concluded `success`. The close step closes EVERY open `Deploy drift:` issue (a duplicate from overlapping runs included) and never fails the run; failing to file the issue is fatal only on the CI-failure path (that deploy is already skipped), and a warning with exit 0 on the safety-net path, whose check suite sits on `main`'s tip where a red run could make Railway skip a waiting deploy. `GITHUB_TOKEN` only; permissions `contents: read`, `issues: write`, `actions: read`. Pinned by `server/test/kanban.deploydriftworkflow.test.js`, which runs each branch's script under bash with fake `gh`/`curl` via `server/test/support/workflowStep.js`.

#### `.github/workflows/ci.yml`
- **Path:** [`.github/workflows/ci.yml`](../.github/workflows/ci.yml)
- **Pipeline:** Automated CI running discrete steps — the version-bump guard, `npm ci`, the dependency audit gate (`scripts/npm-audit-gate.mjs`), security checks (`make sec`), server tests (`npm --prefix server test`), client status tests, client unit tests (`npm --prefix client test`), and the production build — across Node 20.x and 22.x, using `actions/checkout@v7` and `actions/setup-node@v7`. The browser layout guards run on the 22.x leg only.
