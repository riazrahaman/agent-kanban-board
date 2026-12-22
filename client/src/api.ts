import type { Task, ProjectSummary, MetricsResponse, MilestoneSummary } from './types'
import type { DeployDrift } from './lib/deployDrift'
import { authHeaders, CLIENT_ROLE, readStoredToken } from './lib/authToken'
import { classifyUnlockResponse, readStoredUnlock, unlockHeaders, type DetailStatus, type UnlockOutcome } from './lib/detailLock'

// Same-origin `/api`: the deployed server serves the client bundle AND the API
// on one origin, so a relative base works everywhere (local dev proxies it via
// vite.config.ts, Render serves it directly). `VITE_API_BASE` remains an escape
const API_BASE = (typeof import.meta !== 'undefined' && import.meta.env?.VITE_API_BASE) || '/api'

/**
 * §2.6 optimistic-concurrency surface.
 *
 * A 409 VersionConflict tells a caller its held `version` is stale: the server
 * advanced past the version the caller read. The error carries `currentVersion`
 * (and `details { expected, provided }`) so a caller can re-fetch the task and
 * re-apply its patch against the fresh base instead of clobbering it. `status:
 * 409` plus `isConflict === true` distinguishes this from a claim-contention 409
 * ("… already claimed by …"), which has no `currentVersion`.
 */
export class ConflictError extends Error {
  readonly status = 409
  readonly code = 'VERSION_CONFLICT'
  readonly isConflict = true
  readonly currentVersion: number
  readonly details?: { expected: number; provided: number }

  constructor(message: string, opts: { currentVersion: number; details?: { expected: number; provided: number } } = { currentVersion: -1 }) {
    super(message)
    this.name = 'ConflictError'
    this.currentVersion = opts.currentVersion ?? -1
    this.details = opts.details
  }
}

interface MutationOptions {
  /** §2.6: expected CAS version; sent as the `If-Match` header when set. */
  version?: number
  /** §2.1: optional project scope (sent as `?project=`). */
  project?: string
  /** §2.6: body-supplied expected version, equivalent to `version`/`If-Match`. */
  expected_version?: number
  /**
   * A7 (v3.12.8): the caller's OWN agent identity, sent as `X-Agent-Id`. This is
   * the channel the server trusts for a non-privileged credential; the body
   * `agent_id` is kept only for compatibility with pre-v3.12.8 servers.
   */
  agentId?: string
}

async function handleResponse<T>(res: Response): Promise<T> {
  if (!res.ok) {
    const text = await res.text().catch(() => res.statusText)
    throw new Error(`Request failed (${res.status}): ${text}`)
  }
  return res.json() as Promise<T>
}

function withProject(base: string, project?: string): string {
  return project ? `${base}?project=${encodeURIComponent(project)}` : base
}

/**
 * §2.3c (ENH-01) — headers for a READ. Reads are open by default, but when the
 * server sets KANBAN_READ_AUTH=token every GET must present the bearer token.
 * Sending it unconditionally is harmless (an open-read server ignores it), so
 * the same header set is used whether or not the deployment gates reads.
 */
/**
 * How long the server asked us to wait before retrying, in ms, or undefined.
 * Prefers the body's `retry_after_ms` (exact), else the `Retry-After` header
 * (delta-seconds or an HTTP date).
 */
export function retryAfterMsFrom(header: string | null | undefined, body: unknown, nowMs = Date.now()): number | undefined {
  const fromBody = body && typeof body === 'object' ? (body as { retry_after_ms?: unknown }).retry_after_ms : undefined
  if (typeof fromBody === 'number' && Number.isFinite(fromBody) && fromBody > 0) return fromBody
  const value = typeof header === 'string' ? header.trim() : ''
  if (!value) return undefined
  if (/^\d+$/.test(value)) {
    const seconds = Number(value)
    return seconds > 0 ? seconds * 1000 : undefined
  }
  const at = Date.parse(value)
  return Number.isNaN(at) || at <= nowMs ? undefined : at - nowMs
}

function readHeaders(): Record<string, string> {
  // Master password: an unlocked browser also presents its unlock token, which
  // is what lets a token-less reader receive card details.
  return { ...authHeaders(readStoredToken()), ...unlockHeaders() }
}

/**
 * Headers for EVERY mutating request. Single choke point on purpose: the server
 * rejects a mutation without both a token (401) and a valid role (403), so a new
 * mutation that built its own headers would silently fail auth. Carries the
 * §2.6 version guard too — an `If-Match` (Etag-style bare int) when a `version`
 * is supplied; routes also accept an `expected_version` body field.
 */
function mutationHeaders(opts: MutationOptions = {}): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  const v = opts.version ?? opts.expected_version
  if (v !== undefined) headers['If-Match'] = String(v)
  return { ...headers, ...authHeaders(readStoredToken(), undefined, opts.agentId) }
}

/**
 * Throws a `ConflictError` on a 409 version-conflict so callers can re-fetch +
 * re-apply. A contention 409 or any other error falls through to `handleResponse`'s
 * generic throw.
 */
async function handleVersionedResponse<T>(res: Response): Promise<T> {
  if (res.status === 409) {
    let body: any = null
    try {
      body = await res.json()
    } catch {
      body = null
    }
    // A version conflict carries currentVersion / details; a contention 409 does
    // not, so it is not surfaced as a ConflictError.
    if (body && (body.currentVersion !== undefined || body.details)) {
      throw new ConflictError(
        body.error || 'Version mismatch',
        { currentVersion: body.currentVersion, details: body.details },
      )
    }
    // Non-version 409 (e.g. claim contention): keep the original semantics.
    const text = (body ? JSON.stringify(body) : res.statusText) as string
    throw new Error(`Request failed (409): ${text}`)
  }
  return handleResponse<T>(res)
}

export async function getTasks(project?: string): Promise<Task[]> {
  const res = await fetch(withProject(`${API_BASE}/tasks`, project), { headers: readHeaders() })
  return handleResponse<Task[]>(res)
}

export async function getTask(id: string, project?: string): Promise<Task> {
  const res = await fetch(withProject(`${API_BASE}/tasks/${id}`, project), { headers: readHeaders() })
  return handleResponse<Task>(res)
}

/**
 * §2.6: pass `opts.version` (or `opts.expected_version`) to CAS-guard this
 * PATCH. A stale guard rejects with a `ConflictError` carrying `currentVersion`
 * so the caller can re-fetch and re-apply instead of clobbering.
 */
export async function patchTask(
  id: string,
  patch: Partial<Task>,
  opts: MutationOptions = {},
): Promise<Task> {
  const project = opts.project
  const res = await fetch(withProject(`${API_BASE}/tasks/${id}`, project), {
    method: 'PATCH',
    headers: mutationHeaders(opts),
    body: JSON.stringify({ ...patch, ...(opts.expected_version !== undefined ? { expected_version: opts.expected_version } : {}) }),
  })
  return handleVersionedResponse<Task>(res)
}

export async function claimTask(
  id: string,
  agentId: string,
  opts: MutationOptions = {},
): Promise<Task> {
  const project = opts.project
  const res = await fetch(withProject(`${API_BASE}/tasks/${id}/claim`, project), {
    method: 'POST',
    headers: mutationHeaders({ ...opts, agentId }),
    body: JSON.stringify({ agent_id: agentId, ...(opts.expected_version !== undefined ? { expected_version: opts.expected_version } : {}) }),
  })
  return handleVersionedResponse<Task>(res)
}

/**
 * v2.11.0 (opt-operator-assignment) — a privileged caller assigns a task to a
 * named agent (or releases it with `agentId: null`). Mirrors claimTask.
 *
 * A7 (v3.12.8): `agentId` here is the assignment TARGET, not the caller, so no
 * `X-Agent-Id` is sent — declaring the target as ourselves would misattribute
 * the operator and trip an identity_binding_mismatch against a bound credential.
 */
export async function assignTask(
  id: string,
  agentId: string | null,
  opts: MutationOptions = {},
): Promise<Task> {
  const project = opts.project
  const res = await fetch(withProject(`${API_BASE}/tasks/${id}/assign`, project), {
    method: 'POST',
    headers: mutationHeaders(opts),
    body: JSON.stringify({ agent_id: agentId, ...(opts.expected_version !== undefined ? { expected_version: opts.expected_version } : {}) }),
  })
  return handleVersionedResponse<Task>(res)
}

/**
 * Privileged unblock endpoint: moves a BLOCKED card back to READY, resets
 * `consecutive_reclaims`, and releases any stale owner/lease/claim.
 */
export async function unblockTask(
  project: string,
  taskId: string,
  expectedVersion: number,
  reason?: string,
): Promise<Task> {
  const trimmedReason = reason?.trim()
  const res = await fetch(
    withProject(`${API_BASE}/tasks/${encodeURIComponent(taskId)}/unblock`, project),
    {
      method: 'POST',
      headers: mutationHeaders({ project, version: expectedVersion, expected_version: expectedVersion }),
      body: JSON.stringify({
        expected_version: expectedVersion,
        ...(trimmedReason ? { reason: trimmedReason } : {}),
      }),
    },
  )
  return handleVersionedResponse<Task>(res)
}

export async function appendLog(
  id: string,
  agentId: string,
  message: string,
  opts: MutationOptions = {},
): Promise<Task> {
  const project = opts.project
  const res = await fetch(withProject(`${API_BASE}/tasks/${id}/logs`, project), {
    method: 'POST',
    headers: mutationHeaders({ ...opts, agentId }),
    body: JSON.stringify({ agent_id: agentId, message, ...(opts.expected_version !== undefined ? { expected_version: opts.expected_version } : {}) }),
   })
  return handleVersionedResponse<Task>(res)
}

/**
 * v2.5.0 — append a comment to a card's discussion thread (mirrors appendLog).
 */
export async function addComment(
  id: string,
  agentId: string,
  message: string,
  opts: MutationOptions = {},
): Promise<Task> {
  const project = opts.project
  const res = await fetch(withProject(`${API_BASE}/tasks/${id}/comments`, project), {
    method: 'POST',
    headers: mutationHeaders({ ...opts, agentId }),
    body: JSON.stringify({ agent_id: agentId, message, ...(opts.expected_version !== undefined ? { expected_version: opts.expected_version } : {}) }),
   })
  return handleVersionedResponse<Task>(res)
}

/**
 * §2.4 — renew the lease on a held task. The holder (or a privileged role)
 * extends `claim_expires_at` by the server's `KANBAN_CLAIM_TTL_MS`. A 409 with a
 * `reason` (`not_lease_holder` / `not_claimed`) signals a non-holder or an
 * unclaimed task; callers surface it and stop reusing the lease.
 */
export async function heartbeatTask(
  id: string,
  agentId: string,
  opts: MutationOptions & { signal?: AbortSignal } = {},
): Promise<Task> {
  const project = opts.project
  const res = await fetch(withProject(`${API_BASE}/tasks/${id}/heartbeat`, project), {
    method: 'POST',
    signal: opts.signal,
    headers: mutationHeaders({ ...opts, agentId }),
    body: JSON.stringify({ agent_id: agentId }),
   })
  if (!res.ok) {
    let body: any = null
    try {
      body = await res.json()
     } catch {
      opts.signal?.throwIfAborted()
      body = null
     }
     // A lease 409 carries a `reason` so callers can tell "not the holder" from
     // "not claimed" apart from a contention 409.
    const detail = body ? ` (${body.reason || body.error || res.statusText})` : ` (${res.statusText})`
    // `status` lets the coordinator pause on 401/403 without parsing the text.
    throw Object.assign(new Error(`heartbeat failed (${res.status})${detail}`), {
      status: res.status,
      reason: typeof body?.reason === 'string' ? body.reason : undefined,
    })
   }
  return handleResponse<Task>(res)
}

/**
 * §2.7 — atomically claim the highest-priority, unclaimed, dependency-satisfied
 * BACKLOG task. Returns the claimed `Task`, or `null` when nothing is claimable
 * (204). A `reason`-tagged 409 (e.g. `dependency_unsatisfied`) is surfaced as an
 * Error so the caller can branch on it; a contention 409 is also an Error.
 */
export async function nextClaim(
  agentId: string,
  opts: { role?: string; project?: string; signal?: AbortSignal } = {},
): Promise<Task | null> {
  // A7 (v3.12.8): identity travels BOTH ways — `X-Agent-Id` is the header the
  // server trusts for a non-privileged credential, and the body `agent_id` stays
  // for pre-v3.12.8 servers. Neither goes in the query: the server never reads
  // `?agent_id=` (it stopped doing so in v3.12.1), and putting identifiers in a
  // URL only serves to copy them into every access log.
  const params = new URLSearchParams()
  if (opts.project) params.set('project', opts.project)
  const query = params.toString()
  const res = await fetch(`${API_BASE}/tasks/next-claim${query ? `?${query}` : ''}`, {
    method: 'POST',
    signal: opts.signal,
    headers: mutationHeaders({ agentId }),
    body: JSON.stringify({ agent_id: agentId, ...(opts.role ? { role: opts.role } : {}) }),
    })
   if (res.status === 204) {
    return null
   }
  if (!res.ok) {
    let body: any = null
    try {
      body = await res.json()
     } catch {
      opts.signal?.throwIfAborted()
      body = null
     }
     const detail = body ? ` (${body.reason || body.error || res.statusText})` : ` (${res.statusText})`
    // `reason` + `retryAfterMs` drive the coordinator's backoff (claim_limit, 429).
    throw Object.assign(new Error(`next-claim failed (${res.status})${detail}`), {
      status: res.status,
      reason: typeof body?.reason === 'string' ? body.reason : undefined,
      retryAfterMs: retryAfterMsFrom(res.headers?.get?.('Retry-After'), body),
    })
   }
  return handleResponse<Task>(res)
}

/**
 * §health — deployed server version + liveness. Open GET.
 * GET /health
 *
 * v3.9.5: also carries `deploy_drift` — whether the RUNNING version is the
 * newest release (`in_sync` | `drift` | `unknown`). Optional in the type because
 * a board older than v3.9.5 does not send it, and the header chip hides then.
 */
export type HealthResponse = {
  version: string
  status: string
  deploy_drift?: DeployDrift | null
}

export async function getHealth(): Promise<HealthResponse> {
  const res = await fetch(`${API_BASE}/health`, { headers: readHeaders() })
  return handleResponse<HealthResponse>(res)
}

/**
 * §2.1 — portfolio of projects with live/done/archived counts.
 * GET /projects
 */
export async function getProjects(): Promise<ProjectSummary[]> {
  const res = await fetch(`${API_BASE}/projects`, { headers: readHeaders() })
  return handleResponse<ProjectSummary[]>(res)
}

/**
 * §2.9 — per-project + aggregate observability. Open GET.
 * GET /metrics[?project=]
 */
export async function getMetrics(project?: string): Promise<MetricsResponse> {
  const res = await fetch(withProject(`${API_BASE}/metrics`, project), { headers: readHeaders() })
  return handleResponse<MetricsResponse>(res)
}

/**
 * §2.8 — archived (DONE, aged-out) tasks. Open GET.
 * GET /tasks/archive[?project=]
 */
/** v2.11.0 (opt-milestones) — per-goal rollups (scoped or all projects). */
export async function getMilestones(project?: string): Promise<MilestoneSummary[]> {
  const res = await fetch(withProject(`${API_BASE}/milestones`, project), { headers: readHeaders() })
  const body = await handleResponse<{ milestones: MilestoneSummary[] }>(res)
  return body.milestones
}

export async function getArchivedTasks(project?: string): Promise<Task[]> {
  const res = await fetch(withProject(`${API_BASE}/tasks/archive`, project), { headers: readHeaders() })
  return handleResponse<Task[]>(res)
}

// ---------------------------------------------------------------------------
// v2.5.0 — per-project display settings (column colors)
// ---------------------------------------------------------------------------

export type SettingsResponse = {
  project: string | null
  column_colors: Record<string, string>
}

/** Read the resolved column colors (stock -> board default -> project override). */
export async function getSettings(project?: string): Promise<SettingsResponse> {
  const res = await fetch(withProject(`${API_BASE}/settings`, project), { headers: readHeaders() })
  return handleResponse<SettingsResponse>(res)
}

// ---------------------------------------------------------------------------
// v2.16.0 (opt-public-bug-reports) — in-app "Report a Bug/Request a feature"
// -> one private Telegram message to the board owner (was a GitHub issue).
// Both endpoints are UNAUTHENTICATED (no board token, no `?project=`): this
// is the one human-facing write surface on the board, meant for an anonymous
// visitor. See server/routes/bugReports.js for the server-side contract.
// ---------------------------------------------------------------------------

export type BugReportConfig = { enabled: boolean; siteKey?: string }

/**
 * Whether the operator has configured Report-a-bug, and (only when enabled)
 * the public Turnstile site key the widget needs. Never carries a secret.
 * Callers should fetch once and fail quiet (hide the entry point) on error.
 */
export async function getBugReportConfig(): Promise<BugReportConfig> {
  const res = await fetch(`${API_BASE}/bug-reports/config`)
  return handleResponse<BugReportConfig>(res)
}

export type BugReportSuccess = { ok: true }

/**
 * A failed submit is NOT thrown as an Error (unlike the rest of this file):
 * the form needs the exact `status` + `error` code to choose copy via
 * `describeSubmitError` (lib/bugReport.ts), not a stringified message.
 */
export type BugReportResult =
  | { ok: true }
  | { ok: false; status: number; code?: string }

export async function submitBugReport(
  payload: import('./lib/bugReport').BugReportPayload,
): Promise<BugReportResult> {
  const res = await fetch(`${API_BASE}/bug-reports`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  let body: any = null
  try {
    body = await res.json()
  } catch {
    body = null
  }
  if (!res.ok) return { ok: false, status: res.status, code: body?.error }
  return { ok: true }
}

/** A settings save the server refused; `status` tells "not allowed" from "broken". */
export class SettingsSaveError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.name = 'SettingsSaveError'
    this.status = status
  }
  /** 401/403: this browser holds no credential that may save here. */
  get rejected(): boolean {
    return this.status === 401 || this.status === 403
  }
}

/**
 * Persist column colours: a project's override, or (no project) the board-wide
 * palette. Authorised by a token for that project, the admin/shared token, or
 * the master unlock, which is sent alongside whatever token is stored.
 */
export async function saveSettings(
  project: string | undefined,
  columnColors: Record<string, string>,
): Promise<SettingsResponse> {
  const res = await fetch(withProject(`${API_BASE}/settings`, project), {
    method: 'PUT',
    headers: { ...mutationHeaders({ project }), ...unlockHeaders() },
    body: JSON.stringify({ column_colors: columnColors }),
  })
  if (!res.ok) {
    const text = await res.text().catch(() => res.statusText)
    throw new SettingsSaveError(res.status, `Request failed (${res.status}): ${text}`)
  }
  return res.json() as Promise<SettingsResponse>
}

/**
 * Master password: ask the server whether `value` (what the operator typed
 * into the header box) is the master password. The value travels once, in a
 * POST body, never in a URL or a header. See `classifyUnlockResponse` for what
 * each answer means; a network failure is `unverified`.
 */
export async function requestUnlock(value: string): Promise<UnlockOutcome> {
  try {
    const res = await fetch(`${API_BASE}/auth/unlock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: value }),
    })
    let body: unknown = null
    try {
      body = await res.json()
    } catch {
      body = null
    }
    return classifyUnlockResponse(res.status, body)
  } catch {
    return { kind: 'unverified' }
  }
}

/**
 * §2.3c (ENH-01) — mint a short-lived single-use stream ticket so an EventSource
 * can authenticate (it cannot set request headers). Only attempted when a token
 * is stored; a deployment with KANBAN_READ_AUTH off simply leaves the stream
 * open and this resolves null.
 */
/**
 * What the server will serve this browser with the credentials it holds now:
 * whether card details are open to it, and whether its stored unlock is still
 * valid. Null on any failure (the caller then falls back to the task data).
 */
export async function getDetailStatus(): Promise<DetailStatus | null> {
  try {
    const res = await fetch(`${API_BASE}/auth/details`, { headers: readHeaders() })
    if (!res.ok) return null
    const body = (await res.json()) as Partial<DetailStatus>
    if (typeof body?.details !== 'boolean' || typeof body?.unlock !== 'boolean') return null
    return { details: body.details, unlock: body.unlock }
  } catch {
    return null
  }
}

async function mintStreamTicket(project?: string): Promise<string | null> {
  const viaToken = readStoredToken() ? await mintTicketWith(mutationHeaders({ project }), project) : null
  if (viaToken) return viaToken
  // Master password: no usable token, but this browser is unlocked. The unlock
  // token is exchanged for a details-only ticket the same way (header in, a
  // single-use ticket out), so the unlock itself never appears in a URL.
  if (!readStoredUnlock()) return null
  return mintTicketWith({ 'Content-Type': 'application/json', ...unlockHeaders() }, project)
}

async function mintTicketWith(headers: Record<string, string>, project?: string): Promise<string | null> {
  try {
    const res = await fetch(`${API_BASE}/auth/stream-ticket`, {
      method: 'POST',
      headers,
      // The role travels in the body too (not just as X-Agent-Role): an unbound
      // credential's ticket role comes from the request, and older servers read
      // it from the body only. Bound credentials ignore it.
      body: JSON.stringify({ role: CLIENT_ROLE, ...(project ? { project } : {}) }),
    })
    if (!res.ok) return null
    const body = (await res.json()) as { ticket?: string }
    return body.ticket ?? null
  } catch {
    return null
  }
}

/** The per-task event kinds the server's diff stream can emit (§2.2). */
export const DIFF_KINDS = [
  'created', 'deleted', 'updated', 'removed', 'archived',
  'claimed', 'renewed', 'unblocked', 'reclaimed',
] as const

export type DiffKind = (typeof DIFF_KINDS)[number]

export interface DiffEvent {
  kind: DiffKind
  task: Task
  project: string
  /** The agent that caused the mutation, or 'system' for reaper/unlock/archive. */
  actor: string
  reason: string | null
  ts: number
}

/**
 * Subscribes to the server's per-task diff stream (§2.2, now the DEFAULT mode
 * via PERF-01), optionally scoped to one project, emitting:
 *   - `tasks`          priming snapshot on every (re)connect (?prime=1)
 *   - `task.<kind>`    per-task diffs thereafter (including 'deleted' since v3.10)
 *   - `settings`       board settings (optional)
 * Deep-review fixes:
 *   - the 60s single-use ticket is RE-MINTED on every reconnect — a network
 *     blip on a read-gated deployment 401s against the consumed ticket and the
 *     native EventSource retry then dies permanently.
 *   - reconnect uses backoff + jitter and re-primes via the stream (a GET done
 *     at another time can never clobber a newer diff).
 */
export function subscribeToDiffs(
  onEvent: (event: DiffEvent) => void,
  opts: {
    project?: string
    onSettings?: (settings: SettingsResponse) => void
    onTasks?: (tasks: Task[]) => void
    onError?: (reason: string) => void
    onConnectionChange?: (connected: boolean) => void
  } = {},
): () => void {
  let source: EventSource | null = null
  let cancelled = false
  let attached: Array<readonly [string, (evt: MessageEvent<string>) => void]> = []
  let retryTimer: ReturnType<typeof setTimeout> | null = null
  let retries = 0

  const listen = () => {
    attached = []
    if (!source) return
    if (opts.onTasks) {
      const h = (evt: MessageEvent<string>) => {
        try {
          opts.onTasks!(JSON.parse(evt.data) as Task[])
        } catch (err) {
          console.error('Failed to parse SSE tasks payload', err)
        }
      }
      source.addEventListener('tasks', h as EventListener)
      attached.push(['tasks', h] as const)
    }
    for (const kind of DIFF_KINDS) {
      const handler = (evt: MessageEvent<string>) => {
        try {
          onEvent(JSON.parse(evt.data) as DiffEvent)
        } catch (err) {
          console.error(`Failed to parse SSE task.${kind} payload`, err)
        }
      }
      source.addEventListener(`task.${kind}`, handler as EventListener)
      attached.push([`task.${kind}`, handler] as const)
    }
    if (opts.onSettings) {
      const settingsHandler = (evt: MessageEvent<string>) => {
        try {
          opts.onSettings!(JSON.parse(evt.data) as SettingsResponse)
        } catch (err) {
          console.error('Failed to parse SSE settings payload', err)
        }
      }
      source.addEventListener('settings', settingsHandler as EventListener)
      attached.push(['settings', settingsHandler] as const)
    }
  }

  const closeSource = () => {
    if (!source) return
    for (const [name, handler] of attached) {
      source.removeEventListener(name, handler as EventListener)
    }
    attached = []
    source.close()
    source = null
  }

  const connect = () => {
    if (cancelled) return
    mintStreamTicket(opts.project).then((ticket) => {
      if (cancelled) return
      closeSource()
      const params = new URLSearchParams({ mode: 'diff', prime: '1' })
      if (opts.project) params.set('project', opts.project)
      if (ticket) params.set('ticket', ticket)
      source = new EventSource(`${API_BASE}/events?${params.toString()}`)
      listen()
      source.addEventListener('open', () => {
        if (cancelled) return
        retries = 0
        opts.onConnectionChange?.(true)
      })
      source.onerror = () => {
        if (cancelled || !source) return
        // A clean close or a terminal 401 both surface here. Either way: drop
        // this source and re-mint a fresh ticket — never let EventSource retry
        // against the single-use ticket it already consumed.
        const delay = Math.min(30000, 1000 * 2 ** retries) + Math.floor(Math.random() * 500)
        retries += 1
        closeSource()
        opts.onConnectionChange?.(false)
        opts.onError?.('stream_disconnected')
        retryTimer = setTimeout(connect, delay)
      }
    }).catch((err) => {
      if (cancelled) return
      const delay = Math.min(30000, 1000 * 2 ** retries) + Math.floor(Math.random() * 500)
      retries += 1
      opts.onConnectionChange?.(false)
      opts.onError?.(err instanceof Error ? err.message : 'stream_ticket_failed')
      retryTimer = setTimeout(connect, delay)
    })
  }

  connect()

  return () => {
    cancelled = true
    if (retryTimer) clearTimeout(retryTimer)
    closeSource()
  }
}

/**
 * PERF-01 — one board stream for task diffs and settings. Each connection also
 * requests a fresh task snapshot (`prime=1`) delivered before later diffs.
 */
export function subscribeToBoard(
  onDiffEvent: (event: DiffEvent) => void,
  onSettings: (settings: SettingsResponse) => void,
  {
    project,
    onTasks,
    onConnectionChange,
    onError,
  }: {
    project?: string
    onTasks?: (tasks: Task[]) => void
    onConnectionChange?: (connected: boolean) => void
    onError?: (reason: string) => void
  } = {},
): () => void {
  return subscribeToDiffs(onDiffEvent, { project, onSettings, onTasks, onConnectionChange, onError })
}
