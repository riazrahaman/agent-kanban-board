/**
 * Ask-the-Board client surface (v3.5.0 About rebuild, v3.32.0 drawer chat).
 *
 * `POST /api/ask` is UNAUTHENTICATED by the board's token model and instead
 * gated by a shared password sent in the `x-ask-pass` header (see
 * `server/routes/ask.js`). This module is the browser side of that: it reads
 * the feature's on/off state and asks a question (optionally multi-turn).
 *
 * The password is held per-browser in localStorage — the same pragmatic trade
 * `lib/authToken.ts` makes for the write token: it is a secret the operator
 * already holds, readable by any XSS on this origin, and the reason it is an
 * explicit field rather than something the app acquires on its own. It is never
 * placed in a URL and only ever sent as a request header.
 */

// Same-origin `/api`, matching `api.ts`: the deployed server serves the client
// bundle AND the API on one origin, so a relative base works everywhere.
const API_BASE = (typeof import.meta !== 'undefined' && import.meta.env?.VITE_API_BASE) || '/api'

const ASK_PASS_KEY = 'kanban.askPass'

/** Maximum number of prior turns forwarded in `history[]`. */
export const MAX_ASK_HISTORY = 6

export type AskConfig = {
  enabled: boolean
  gated?: boolean
  provider?: 'openrouter' | 'ollama' | string
  model?: string
}

export type AskTurn = {
  role: 'user' | 'assistant'
  content: string
}

export type AskMode = 'short' | 'deep'

export type AskSource = {
  file?: string
  id?: string
  title?: string
  kind?: string
  label?: string
  [key: string]: unknown
}

export type AskOptions = {
  history?: AskTurn[]
  mode?: AskMode
}

export type AskAnswer = {
  answer: string
  provider?: 'openrouter' | 'ollama' | string
  model?: string
  fallback?: boolean
  fast_path?: boolean
  verified?: boolean
  sources?: Array<string | AskSource>
  dropped_citations?: string[] | number
}

/**
 * A failed `POST /api/ask`, carrying the HTTP status and the server's machine
 * `error` code (`invalid_pass`, `too_many_attempts`, `daily_cap_reached`,
 * `ip_limit_reached`, `ollama_offline`, `model_not_found`, `timeout`,
 * `empty_answer`, `upstream_auth_error`, `upstream_rate_limit`,
 * `topic_declined`, `gateway_error`, `invalid_question`) so the UI can render
 * a specific, honest message instead of a raw dump.
 */
export class AskError extends Error {
  readonly status: number
  readonly code: string

  constructor(status: number, code: string, message?: string) {
    super(message ?? `Ask failed (${status}): ${code}`)
    this.name = 'AskError'
    this.status = status
    this.code = code
  }
}

/**
 * Map a caught error from `askQuestion` or `getAskConfig` to a concise,
 * actionable user-facing message.
 */
export function formatAskError(err: unknown): string {
  if (err instanceof AskError) {
    if (err.code === 'daily_cap_reached') {
      return 'Daily question limit reached — please try again tomorrow.'
    }
    if (err.code === 'ip_limit_reached') {
      return 'Hourly limit reached for your network — please wait a moment.'
    }
    if (err.code === 'upstream_rate_limit') {
      return 'The model provider is rate-limiting requests — please wait a moment.'
    }
    if (err.code === 'ollama_offline') {
      return 'Local Ollama appears offline. Start Ollama or check the tunnel and try again.'
    }
    if (err.code === 'model_not_found') {
      return 'The configured model was not found on the provider.'
    }
    if (err.code === 'timeout') {
      return 'The assistant timed out before finishing. Try a shorter question or try again.'
    }
    if (err.code === 'empty_answer') {
      return 'The assistant returned an empty answer. Try rephrasing your question.'
    }
    if (err.code === 'upstream_auth_error') {
      return 'The assistant provider rejected its credentials. Check the server API key.'
    }
    if (err.code === 'topic_declined') {
      return 'I can only answer questions about this board and its live state.'
    }
    if (err.code === 'invalid_question') {
      return 'Ask a question between 3 and 500 characters.'
    }
    if (err.code === 'invalid_pass' || err.status === 401) return 'Wrong password.'
    if (err.code === 'too_many_attempts' || err.status === 429) {
      return 'Too many attempts — please wait a moment.'
    }
    if (err.status === 502 || err.status === 503) {
      return 'The assistant is temporarily unavailable.'
    }
    return `Something went wrong (${err.status}).`
  }
  return 'The assistant is temporarily unavailable.'
}

export function readStoredAskPass(): string {
  try {
    return localStorage.getItem(ASK_PASS_KEY) ?? ''
  } catch {
    // Private mode / blocked site data: behave as no password rather than throw.
    return ''
  }
}

export function writeStoredAskPass(password: string): void {
  try {
    const trimmed = password.trim()
    if (trimmed) localStorage.setItem(ASK_PASS_KEY, trimmed)
    else localStorage.removeItem(ASK_PASS_KEY)
  } catch {
    // Nothing useful to do; the request will simply go out unauthenticated.
  }
}

/**
 * Feature state for the Ask drawer. `enabled:false` means the operator has not
 * set it up. Without a valid password the server returns only
 * `{ enabled, gated }`; provider/model come back when `password` is valid.
 */
export async function getAskConfig(password?: string): Promise<AskConfig> {
  // A password the server already answered with the limited view is not sent
  // again this session: every send is a counted failed attempt after a rotation.
  const send = password && password !== rejectedConfigPassword ? password : undefined
  const res = await fetch(`${API_BASE}/ask/config`, send ? { headers: { 'x-ask-pass': send } } : undefined)
  if (!res.ok) throw new AskError(res.status, 'config_unavailable')
  const cfg = (await res.json()) as AskConfig
  if (send && cfg.enabled && cfg.provider === undefined) rejectedConfigPassword = send
  return cfg
}

// Session-scoped (module state, reset on page load). Test seam below.
let rejectedConfigPassword: string | null = null
export function resetAskSessionState(): void {
  rejectedConfigPassword = null
}

/**
 * Ask one question (optionally with bounded prior `history` and `mode`).
 * On a non-2xx response this throws an {@link AskError} whose `status` +
 * `code` {@link formatAskError} maps to a message; a successful answer's
 * metadata (`model`, `provider`, `fallback`, `fast_path`, `verified`,
 * `sources`, `dropped_citations`) is returned verbatim.
 */
export async function askQuestion(
  question: string,
  password: string,
  opts?: AskOptions,
): Promise<AskAnswer> {
  const payload: { question: string; history?: AskTurn[]; mode?: AskMode } = { question }
  if (opts?.history && opts.history.length > 0) {
    payload.history = opts.history.slice(-MAX_ASK_HISTORY)
  }
  if (opts?.mode === 'short' || opts?.mode === 'deep') {
    payload.mode = opts.mode
  }

  const res = await fetch(`${API_BASE}/ask`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-ask-pass': password,
    },
    body: JSON.stringify(payload),
  })

  if (!res.ok) {
    let code = 'error'
    try {
      const body = (await res.json()) as { error?: unknown }
      if (typeof body?.error === 'string' && body.error) code = body.error
    } catch {
      // Non-JSON error body: keep the generic code.
    }
    // The stored password is stale (e.g. rotated): drop it so later page loads
    // stop presenting it.
    if (res.status === 401 && code === 'invalid_pass') writeStoredAskPass('')
    throw new AskError(res.status, code)
  }

  return (await res.json()) as AskAnswer
}
