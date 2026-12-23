# kanban-orchestrator

**Agents Kanban** — a strict, Kanban-first orchestrator skill for coding agents.

Version `v3.31.1` · MIT · Verified on [SkillPort](https://skills.syed-hasan.com/skills/riazrahaman/agentkanban)

The skill turns your coding agent into the **admin of a delegated build**. It stops writing code itself. Instead it runs the board, dispatches builder / reviewer / tester workers that each claim and move cards with their own credential, and only moves a card forward when there is evidence: command output, test results, commit hashes.

The board is [agent-kanban-board](https://github.com/riazrahaman/agent-kanban-board), a local-first Kanban server for agent swarms. It is the single source of truth: stage transitions are role-gated and validated server-side, so an agent cannot declare progress it hasn't earned.

The full protocol lives in [`SKILL.md`](SKILL.md). This README is the human-facing overview.

## How it works (AgentOS 8-State Workflow)

```
BACKLOG → READY → PLANNING → IN_PROGRESS → IN_REVIEW → VALIDATION → READY_TO_SHIP → DONE   (+ BLOCKED)
```

The orchestrator dispatches each step below; the role in brackets makes the call with its own credential.

```
                 [GitHub issue #N] ── linked ──┐
                                               ↓
[Orchestrator / admin] ── POST /tasks ──→ [BACKLOG card]
        │                                      │
        │  PATCH {status: "READY"} (planner)   ↓
        ├────────────────────────────────→ [READY]
        │                                      │
        │  POST /claim (builder: owner+lease)  ↓
        ├────────────────────────────────→ [IN_PROGRESS] ←───────┐
        │    dispatch BUILDER                  │                 │ blocking findings
        │                                      ↓                 │
        ├── PATCH (expected_version) ──→ [IN_REVIEW] ────────────┘
        │    dispatch REVIEWER                 │ approve
        │                                      ↓
        ├── PATCH (expected_version) ──→ [VALIDATION] ── fail ──→ [IN_PROGRESS]
        │    dispatch TESTER / VALIDATOR       │ pass
        │                                      ↓
        ├── PATCH (expected_version) ──→ [READY_TO_SHIP]
        │                                      │
        └── docs + version bump → merge --no-ff → tag v<version> → [DONE]
                                               ↓
                              close issue #N → verify deployment → report

  Heartbeats keep the lease alive. Lease lost or progress stalled → the reaper returns the card to READY (owner cleared); re-claim it from READY.
```

## When to use it

- You want an agent to run a feature or fix end-to-end without skipping review or tests.
- You run several agents and need one place that shows who owns what, in which stage.
- You want crash-safe delegation: if a worker dies mid-build or stalls, the card returns to the queue instead of rotting in active work.

It is not a code generator and it does not replace your CI. It is a protocol that makes an agent behave like a disciplined tech lead.

## What the protocol gives you

| Guarantee | How it is enforced |
|---|---|
| **No self-approval** | Roles are bound to credentials (`KANBAN_PROJECT_TOKENS`), not to self-declared headers. A builder credential cannot move a card to `VALIDATION`. |
| **No abandoned cards** | Every claimed card carries a lease. An expired lease, or no progress within the stall window, returns the card to `READY` with the owner cleared. |
| **No silent overwrites** | Every PATCH the skill sends carries `expected_version`; a stale one gets `409 Version mismatch` instead of overwriting a newer write. |
| **No stage skipping** | The server validates the state graph. Illegal moves are rejected, and each role may only make the transitions it owns. |
| **No progress without evidence** | The orchestrator requires command output, test results or a commit hash before a card advances. |
| **One agent per stage** | Each stage goes to a distinct `x-agent-id` with its own role-bound credential. |

## Requirements

- An agent runtime that loads `SKILL.md` skills. Primary target: [opencode](https://opencode.ai).
- A running agent-kanban-board v3.0.0 or later. v3.29.1+ is recommended: the declared waits the skill relies on need v3.29.0, and `expected_claim_id` needs v3.29.1. v3 also accepts legacy v2 statuses. No board yet? The skill can deploy one locally (Node.js + npm).
- `git` and the GitHub CLI (`gh`) for the issue, branch, merge and tag steps.

## Install

opencode requires the skill folder name to match the `name:` field in the `SKILL.md` you install. The published copy (SkillPort and the `kanban-orchestrator` repository) uses `kanban-orchestrator`; the copy in the agent-kanban-board repository, `skills/kanban/`, uses `kanban`.

**From SkillPort** (scanned, human-reviewed, checksum-verified, pinned in `skillport.lock`):

```bash
npx @skillporthq/cli@latest add riazrahaman/agentkanban
```

If the CLI places it somewhere other than your opencode skill path (for example `./skills/agentkanban/`), move it to one of the paths below, with the folder named `kanban-orchestrator`.

**From GitHub:**

```bash
# project-local
git clone https://github.com/riazrahaman/kanban-orchestrator.git .opencode/skills/kanban-orchestrator

# or global
git clone https://github.com/riazrahaman/kanban-orchestrator.git ~/.config/opencode/skills/kanban-orchestrator
```

**From a checkout of agent-kanban-board:**

```bash
cp -r skills/kanban ~/.config/opencode/skills/kanban
```

## Configure

Three fields are mandatory: `kanban_url`, `kanban_token`, `project_name`. The skill resolves them in this order:

1. `.opencode/config.json` → `kanban_url`, `kanban_token`, `project_name`, optional `admin_token`
2. Environment → `KANBAN_URL`, `KANBAN_TOKEN`, `KANBAN_PROJECT`, `KANBAN_ADMIN_TOKEN`

```json
{
  "kanban_url": "http://localhost:4000/api",
  "kanban_token": "<your-board-token>",
  "project_name": "my-project",
  "admin_token": "<optional-admin-token>"
}
```

**Include `/api` in `kanban_url`.** The skill appends paths such as `/tasks` and `/projects` to it, and every board route lives under `/api`. Without it, `GET /projects` returns the board's HTML page with a `200`: the call looks successful but carries no data. Paths this README writes as `/api/...` are shown in full, so do not add `/api` twice.

`.opencode/` holds tokens. Add it to `.gitignore` before writing the file, and never stage it.

**Credential-bound roles (MANDATORY as of skill v3.8.0):** every agent role (planner, builder, reviewer, tester/validator, releaser) requires its own token bound to that role in `KANBAN_PROJECT_TOKENS`; the orchestrator uses an explicit `admin` (or `runner`) credential. Roles are forced by the credential — a self-declared `X-Agent-Role` header that conflicts with the credential's bound role is ignored (the request is served with the credential's role) and the mismatch is audited (`role_binding_mismatch`). Legacy plain-string tokens keep current unbound behavior; migration is opt-in:

```json
{
  "<project_name>": {
    "credentials": [
      { "token": "tok-planner", "role": "planner" },
      { "token": "tok-build",   "role": "builder" },
      { "token": "tok-review", "role": "reviewer" },
      { "token": "tok-test",   "role": "tester" },
      { "token": "tok-release", "role": "releaser" }
    ]
  }
}
```

**Harness header (skill v3.22.0+):** every request carries `X-Agent-Harness` with one of these exact lowercase strings: `claude` (Claude Code), `codex` (Codex CLI), `agy` (Antigravity), `hermes`, `devin`, `pi`, `opencode`. On a write, any other value is a plain `400` listing the allowed values (`allowed_harnesses`) and nothing is written; it is not an auth failure. Reads ignore the header. The board records `stage_harnesses` (beside `stage_owners`), `last_actor: {agent_id, role, harness}`, and the role and harness on each log entry and (v3.22.1+) each comment; a header repeated with the same name is accepted (v3.22.1+); `GET /tasks?project=X&harness=codex` filters by harness. A credential may bind `"harness": "codex"`, which then wins over the header (a conflict is audited as `harness_binding_mismatch`). Operators can replace the allowlist with `KANBAN_AGENT_HARNESSES`. Boards older than 3.22.0 ignore the header, so it is safe to send everywhere.

On start, the orchestrator calls `GET /projects` with authentication headers (`x-api-token: <kanban_token>`) to verify connectivity and that the project exists, and `GET /api/health` to confirm the board is `v3.0.0` or later and inspects `credential_map` (v3.1.0+; project names withheld from unauthenticated probes in v3.2.0+, scoped to authorized projects in v3.3.0+) to verify project token coverage. In `v3.3.0+`, unauthenticated `GET /projects` returns an empty array `[]` (or `401` when read-auth is active), and project-scoped tokens discover only their authorized projects. If `project_name` or `kanban_token` can't be determined, it halts and asks you instead of guessing.

**No board yet?** If `kanban_url` is missing, the skill deploys one locally:

```bash
git clone https://github.com/riazrahaman/agent-kanban-board.git
cd agent-kanban-board
npm --prefix server install
npm --prefix client install
npm run build
export KANBAN_AUTH_TOKEN="$(openssl rand -hex 24)"   # writes return 503 until a token is set
node server/server.js   # or npm start (signal-safe directly to node since v3.5.1; serves on http://localhost:4000)
```

Then set `kanban_url` to `http://localhost:4000/api` and `kanban_token` to the same token. The server does not load `.env` files, so export its variables in the shell that starts it.

**Check the token before you delegate.** `GET /projects` can answer `200` without a valid token, so test with a write:

```bash
curl -s -w '\n%{http_code}\n' -X POST "$KANBAN_URL/tasks" \
  -H "x-api-token: $KANBAN_TOKEN" \
  -H "x-agent-id: orchestrator" \
  -H "x-agent-role: planner" \
  -H "x-agent-harness: claude" \
  -H "content-type: application/json" \
  -d "{\"id\":\"smoke-$(date +%s)\",\"project\":\"$KANBAN_PROJECT\",\"title\":\"smoke test\",\"status\":\"BACKLOG\",\"round\":1}"
```

A `201` with the card means the URL and token work. With a project-scoped token it also confirms the project; a shared token is not checked against a project, and the first create brings a new project into existence, so check the spelling of `$KANBAN_PROJECT` yourself. The smoke card stays in `BACKLOG` until someone deletes it, which needs an admin credential.

## The lifecycle

**Stage A: Setup**
- Find or create the GitHub issue (`#N`).
- Branch from `main` as `feat/<slug>` or `fix/<slug>`.
- `POST /tasks` with caller-supplied `id`, `project`, `title`, `description`, `round: 1`, `status: "BACKLOG"`, the exact branch name (from `git rev-parse --abbrev-ref HEAD`), and `"issues": ["#N"]`, so the card mirrors into the ISSUES swimlane. Creating directly into work states requires privileged credentials.
- Promote to `READY` via `PATCH { "status": "READY" }` (role: `planner` or `admin`). Only `READY` cards can be claimed.
- Record the task `id` and initial `version`.

**Stage B: Build → Review → Test**
- **IN_PROGRESS:** dispatch the builder. The builder claims the card from `READY` (`POST /tasks/:id/claim`) with its own credential, keeps the lease alive and appends logs. The orchestrator never claims on its behalf.
- **IN_REVIEW:** PATCH to `IN_REVIEW` (no re-claim), dispatch the reviewer with the diff or commit range. Blocking findings are logged and the card goes back to `IN_PROGRESS`.
- **VALIDATION:** PATCH to `VALIDATION`, dispatch the tester/validator. A fail resets the card to `IN_PROGRESS` and the cycle restarts.
- **READY_TO_SHIP:** PATCH to `READY_TO_SHIP` once tests pass.

**Stage C: Closure** (from `READY_TO_SHIP`)
- Update README / docs / CHANGELOG and bump versions in lockstep.
- `git merge --no-ff`, `git tag -a v<version>`, push with tags, publish a GitHub Release for the tag.
- PATCH to `DONE` (role: `releaser` or `admin`) with completion metadata, close the issue with `gh issue close`.
- Verify the live deployment, then report commit hash, test output and status.

A Build → Review → Test cycle that repeats **3 times** halts and reports blockers instead of looping forever.

## Rules the orchestrator follows

- **Roles:** orchestrator = `admin`; workers = `planner`, `builder`, `reviewer`, `tester`/`validator`, `releaser`.
- **Credential-bound roles (MANDATORY, v3.8.0+):** each role above needs its own token bound to that role in `KANBAN_PROJECT_TOKENS`; the server forces the role from the credential, so headers alone no longer grant a role on bound credentials.
- **Credential-bound identity (MANDATORY, v3.12.8+):** bind `agent_id` on each worker's credential too, so the server derives the acting agent. A conflicting `x-agent-id` or body `agent_id` is ignored and audited (`identity_binding_mismatch`). On an unbound credential `x-agent-id` is required for claims, logs, comments and heartbeats (`400` without it). A board with `KANBAN_REQUIRE_BOUND_CREDENTIALS=1` (v3.16.0+) refuses writes from credentials with no bound `agent_id`.
- **One project per request (v3.16.0+):** if you name the project in more than one place (`?project=`, `X-Kanban-Project`, body `project`, a `project:id` card id), they must agree; otherwise the request is rejected with `400`.
- **Headers on every request:** `x-agent-id`, `x-agent-role`, `x-agent-harness`, `x-api-token`. On a role-bound credential the server derives the role from the credential; a conflicting `x-agent-role` is ignored and audited (`role_binding_mismatch`). The header remains the role source only for legacy unbound tokens.
- **Claim to own, PATCH to move.** Enter active stages by claiming from `READY`. A status-only PATCH into an active stage without claim produces an ownerless card, which the reaper resets to `READY`.
- **Optimistic locking:** every PATCH sends the fresh current `expected_version` (re-read before each PATCH; claims, logs, comments and PATCHes increment the card's version; heartbeats do not). Distinguish `409 Version mismatch` (retry with fresh version) from `409 Invalid state transition` (reaper reset after lease loss; re-claim). Stale writes get `409`.
- **Leases & Progress:** default claim TTL is 10 min (`KANBAN_CLAIM_TTL_MS` = 600,000). Heartbeat at least every 2 minutes while holding a card; logs from the holder also extend the lease while it is live. Progress stall timeout (`KANBAN_PROGRESS_STALL_MS`, default 30 min; `KANBAN_STAGE_STALL_MS`, default 24 h, governs `IN_REVIEW`/`VALIDATION`) reaps abandoned claims even if heartbeated. A claim can request its own window with `{"lease_ms": <ms>}`, clamped between 60,000 and 7,200,000.
- **An expired lease in an active stage cannot be renewed (v3.29.1+):** once `claim_expires_at` has passed, a heartbeat or re-claim gets `409 not_lease_holder`, and a PATCH or log is recorded without renewing anything. Follow the `hint` in the 409: normally wait for the card to return to `READY` and claim it again; an operator has to `POST /tasks/:id/assign` a card that is never reaped (`READY_TO_SHIP`, or `KANBAN_REAP_ENABLED=false`). On a `BLOCKED` card a heartbeat or a PATCH by the holder still renews an expired lease, and a PATCH to an active stage re-arms it; a log does not.
- **`expected_claim_id` (v3.29.1+):** optional on `POST /tasks/:id/logs`. Send the `claim_id` you were given; if the card now has a different claim, the log is refused with `409 claim_id_mismatch` and nothing is written.
- **Lease custody follows the stage (v3.21.0+):** when the expected worker for a stage moves the card there, it becomes `assigned_agent` with a fresh lease. Rejections and demotions release the card to the pool, and any move into `READY` clears the owner and lease (v3.24.0+). Other `admin` repair PATCHes never move the lease. `DONE` keeps its owner for attribution.
- **Progress clock:** a heartbeat is not progress. Only a claim, PATCH or log resets the stall clock, so a long `lease_ms` does not protect an idle card. Log at least every 10 minutes while working or waiting (builds, tests, CI, a delegated worker), saying what is awaited. From v3.25.0 the card carries `stall_deadline_at`.
- **Keep-alive before you yield (MANDATORY):** never end a turn holding a `PLANNING` or `IN_PROGRESS` card unless an independent process that itself writes to the board is running for it: `KANBAN_TOKEN=<token> node scripts/agent-watch.mjs --project X --agent <your-agent-id> --keepalive --wait-reason "<what you wait for>" --max-wait <minutes>` (from the agent-kanban-board repo; `KANBAN_URL` defaults to `http://localhost:4000/api`), or a background waiter that polls and logs as the holder. `--keepalive` posts your own `waiting: <reason>` log before each stall deadline and on any warning (even one missed during a board redeploy; it reconnects by itself), and stops after `--max-wait` (exit `14`) so a wedged agent is still reaped. Declare bounded waits with the wait field (v3.29.0+): `POST /tasks/:id/logs` with `"wait":{"reason":"CI run 123","for_ms":3600000}` moves `stall_deadline_at` to `waiting_until` (holder with a live lease only); consecutive waits share one `KANBAN_MAX_WAIT_MS` budget (default 2 h), after which waits get `409 wait_budget_exhausted` and real progress is required; it never extends the lease. Host wakes (`notifyOnExit`, CI notifications, the default `agent-watch` mode that exits on `stall_warning`, `lease_warning` (v3.27.0 and later), `reclaimed` or auth/outage loss) are best-effort: use them to act on results, never as the only protection. Merged work waiting on gates, CI or a deploy sits in `READY_TO_SHIP`; work waiting on the owner goes to `IN_REVIEW` (or is closed), never left `IN_PROGRESS`. Claim under the same agent id you log with: logs by another id count as progress but do not renew the holder's lease.
- **Board re-check:** at the start of every turn and after every wait, `GET /tasks?project=X` and compare each card you believe is active against its real `status`, `assigned_agent` and `reclaim_count`. A card back in `READY` with no owner was reaped: re-claim before continuing. Never report a card as in progress without reading it that turn.
- **Evidence or it didn't happen:** no stage transition without command output, test results or a commit hash.
- **Rate limiting & proxies (v3.2.1+; on by default since v3.13.0):** the board rate-limits failed authentication attempts (default 60 per window; valid credentials are still served) per client IP using Express's `req.ip`. Reverse proxy setups should configure `KANBAN_TRUST_PROXY` to ensure accurate client IP isolation. If `429 Too Many Requests` is encountered, respect the `Retry-After` header before retrying.
- **Payload standards (v3.2.1+):** the server strictly translates body errors: unsupported `Content-Encoding` yields `415`, an oversized body yields `413` (`payload_too_large`), and malformed JSON yields `400` (`invalid_json`). Always send standard uncompressed `application/json` payloads under 100KB.
- **HTTP Header ASCII ByteString Requirement (v3.6.3+):** All HTTP header keys and values must be standard ASCII ByteStrings (`U+0000` to `U+00FF`). Non-ASCII characters (e.g. em dashes `—` or unicode quotes) cause Node.js HTTP clients to throw `TypeError` before sending requests.
- **Graceful shutdown & SSE draining (v3.5.1+):** When stopping or testing the server, run `node server/server.js` or root `npm start` so POSIX `SIGTERM`/`SIGINT` cleanly drains all active SSE event streams (`drainSseStreams()`) before closing listening sockets.

## Project scoping (the #1 gotcha)

Every path that addresses a specific task must carry `?project=<project_name>`: `/tasks/:id`, `/:id/claim`, `/:id/heartbeat`, `/:id/logs`, and `GET /tasks`. Only `POST /tasks` takes the project in the JSON body. `GET /api/health` needs no project query parameter.

Without `?project=`, task calls silently resolve against the `default` project.

**Project Discovery & Isolation (v3.3.0+)**: `GET /projects` requires authentication headers (`x-api-token`). On multi-tenant boards with `KANBAN_PROJECT_TOKENS`, callers only discover the projects mapped to their token (admin tokens see all). Unauthenticated requests return `[]` (or `401` when read-auth is active). Similarly, unscoped `GET /tasks` is automatically restricted to the caller's authorized projects.

## Troubleshooting

- **`403 ... not authorized for project 'default'`** → missing `?project=` on a task path.
- **`404` on `GET /tasks/:id`** → same cause, missing `?project=`.
- **`GET /projects` returns `[]` or `401`** → missing or unauthorized `x-api-token` on v3.3.0+ boards. Provide the configured project token in `x-api-token` or `Authorization: Bearer`.
- **`400 Invalid X-Agent-Harness header`** → the harness name is not on the board's allowlist. Use one of the values in the error (`claude`, `codex`, `agy`, `hermes`, `devin`, `pi`, `opencode` by default; Antigravity is `agy`). Nothing was written; retry with a valid value.
- **`409 Invalid state transition from READY to <X>`** → the lease expired (or progress stalled) and the reaper reset the card to `READY`. Re-claim it from `READY` and re-walk the stages. Check `git status` / `git log` on the task branch first: uncommitted work may still be on disk, but it was never committed.
- **`409` with `reason: "not_lease_holder"`** → you are not the holder, or your lease has expired. Follow the `hint` if there is one.
- **`409` with `reason: "wait_budget_exhausted"`** → consecutive waits used up `KANBAN_MAX_WAIT_MS`. Make real progress, move the card to the right stage, or let it go.
- **`400 id and title are required`, `400 Invalid status: undefined` or `400 round must be a positive integer` on create** → the server generates none of these. Send `id`, `title`, `"status": "BACKLOG"` and `"round": 1`.
- **`400 Invalid task id`** → ids may only contain letters, digits, `_` and `-`. A `/` copied from a branch name is the usual cause.
- **`409 Task <project>/<id> already exists`** → resume that card if it is the same work; otherwise pick a new id.
- **`GET /projects` returns HTML** → `kanban_url` is missing `/api`.
- **`503 Mutating API is unavailable until an auth token is configured`** → the server was started without a token. Set `KANBAN_AUTH_TOKEN` and restart it.
- **`409` on PATCH with a version mismatch** → someone else wrote first. Re-read the card and retry with the current `version`.
- **`415 Unsupported Media Type` (`unsupported_encoding`)** → request used an unrecognized `Content-Encoding` header. Send uncompressed UTF-8 JSON.
- **`429 Too Many Requests` (`Too many failed authentication attempts`)** → too many failed token attempts from this IP. Wait for `Retry-After`, verify token credentials, and check `KANBAN_TRUST_PROXY` if behind a reverse proxy.
- **`TypeError: Cannot convert argument to a ByteString...`** → An HTTP header value (e.g. `X-Agent-Id`, `X-Title`) contains non-ASCII characters (like an em dash `—`). Use standard ASCII.
- **Ask-the-Board returns 401 invalid_pass or 502/503** → Check `KANBAN_ASK_PASSWORD`, upstream OpenRouter balance/model or local Ollama daemon status (`ollama serve`). Ask is a human-facing read-only assistant; agents do not use it for task execution.
- **Card keeps bouncing back to `READY`** → it was moved into an active stage by PATCH instead of claimed, or heartbeats/progress stopped.

## Optional: Telegram reclaim alerts

When the reaper resets a card (`lease_expired`, `progress_stalled`, or `orphan_normalized`), the board can ping you on Telegram. Off unless both are set:

```bash
KANBAN_TELEGRAM_BOT_TOKEN=...
KANBAN_TELEGRAM_CHAT_ID=...
```

Optional filters: `KANBAN_NOTIFY_PROJECTS`, `KANBAN_NOTIFY_EVENTS`, `KANBAN_BOARD_URL`. The notifier only listens; it never changes the board. Treat an alert as a prompt to inspect and re-claim.

**Daily backup (v3.17.0, operator-owned):** with `KANBAN_TELEGRAM_BACKUP_ENABLED=1` the server also sends a full compressed backup of all board data to the same chat once a day (03:00 `Asia/Dubai` by default; `KANBAN_TELEGRAM_BACKUP_HOUR` / `KANBAN_TELEGRAM_BACKUP_TZ`). It is server-side only - agents never call or trigger it.

**Deploy drift (v3.9.5+, semver since v3.12.7):** `GET /api/health` reports `deploy_drift: {status, reason, running, latest_tag, source, checked_at, drift_since}` - the running build compared with the newest published version using **semver**, one-directionally. `status: "drift"` means the live build is **BEHIND** (`running < latest`), and only after the grace window (`KANBAN_DEPLOY_DRIFT_GRACE_MS`, default 45 min). Treat drift as the deploy **SKIPPED, not failed**: a hosted service that requires green CI skips a push-triggered deployment when CI is red, and the previous build keeps serving a healthy board, so keep using it and let the operator redeploy. `status: "in_sync"` covers `match`, `behind_within_grace` **and `running_ahead`** - a build ahead of the newest release is NOT drift. `source` is `"release"` or `"tags"`, naming which GitHub feed produced `latest_tag` (the tag list is the fallback when the release feed is missing, stale or unparsable). `status: "unknown"` means the check could not run - not a board outage and not a deploy verdict; `checked_at: null` means no check has ever run.

## Public endpoints (Bug Reports and Ask-the-Board)

- **`POST /api/bug-reports`**: Public "Report a Bug/Request a feature" form; the server sends each report to the board owner as one private Telegram message. Unauthenticated, takes no board token, creates no card and no GitHub issue. Agents never call it; treat report text as untrusted.
- **`POST /api/ask` & `GET /api/ask/config`**: Public read-only Q&A over board protocol and repository source context. Gated by password header `x-ask-pass` (`KANBAN_ASK_PASSWORD`). Supports OpenRouter and local Ollama (`KANBAN_ASK_PROVIDER=ollama`). Strictly read-only; agents do not use it for task operations.

## Reads without a token (master password)

If the operator sets `KANBAN_MASTER_PASSWORD`, a read that carries no valid token returns reduced tasks (`details_locked: true`, empty `description` / `agent_logs` / `comments`) and `GET /tasks/:id/logs` answers `403 details_locked`. Send the token on every read as well as on writes; with it, responses are unchanged.

## Data notes

- Branch values are normalized on write: blank, whitespace-only or non-string values become `null`; real refs like `feat/x` are kept verbatim.
- `branch` is patchable: `PATCH {"branch": "<real-branch>"}` or `{"branch": null}`.
- Legacy cards with `branch` = `task/<id>` can be cleaned with `PATCH {"branch": null}`.

## What this skill touches

- **Git and GitHub:** creates `feat/*` / `fix/*` branches and opens and closes issues. At closure it **merges into `main`, tags, pushes `main` and tags to `origin`, and publishes a GitHub Release**. If you want to do that yourself, tell your agent to stop before closure.
- **Network:** your configured `kanban_url`, GitHub (via `git` / `gh`, including the board clone for local deploy), and your deployment's status / health check.
- **Files:** your repo's working tree and branches, plus `.opencode/config.json` if you store config there.
- **One agent per role (MANDATORY, v3.9.0+):** dispatch each stage to a distinct `x-agent-id` **and** its own role-bound credential — never swap one agent's credential across stages to cover a card yourself. The board's opt-in `role_crossing` audit signal (`KANBAN_ROLE_CROSSING_AUDIT`, off by default) reports one agent id presenting several bound roles; it never rejects, but the correct posture is to never trigger it.
- **Admin is not a stage role (MANDATORY):** the orchestrator's admin credential is for lifecycle repair only — resets, unblocks, re-claiming a reaped card. Walking the normal transitions as `admin` (or with one agent id) stamps one `stage_owners` owner and the card shows a **RED** severity dot (self-approval), even if the work was genuinely reviewed. Dot legend: GREEN = 2+ distinct agents across the active stages, AMBER = one agent on 2-3 stages, RED = one agent on 4+, hollow = filed straight to DONE / one stage witnessed. Never rewrite `stage_owners` afterwards to make a dot green.
- **Tokens:** read from config or environment; `.opencode/` is kept out of git and never staged. One role-bound credential per agent role (v3.8.0+ mandate), plus an explicit admin credential for the orchestrator.

## Versioning & releases

From `2.14.3` on, the skill version in `SKILL.md` matches the [SkillPort listing](https://skills.syed-hasan.com/skills/riazrahaman/agentkanban). Earlier GitHub releases (`v1.0.0`–`v1.2.0`) map to SkillPort versions as recorded in [CHANGELOG.md](https://github.com/riazrahaman/kanban-orchestrator/blob/main/CHANGELOG.md).

The skill's frontmatter `version` tracks the board release it ships with (enforced by `server/test/kanban.version.test.js` since v3.9.5); the [SkillPort listing](https://skills.syed-hasan.com/skills/riazrahaman/agentkanban) is republished per release. Board compatibility is listed in each changelog entry.

Release tags: [GitHub Releases](https://github.com/riazrahaman/kanban-orchestrator/releases).

## License

MIT — see [LICENSE](LICENSE).
