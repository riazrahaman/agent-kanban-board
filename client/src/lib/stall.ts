/**
 * Stall countdown + reclaim badge for board cards (pure helpers).
 *
 * The server reaps an IN_PROGRESS / PLANNING card that sees no claim, PATCH or
 * log for its stall window (default 30 min) and drops it back into READY. Each
 * task carries `stall_deadline_at` (ISO-8601, null outside a stall-checked
 * status) and optionally `stall_window_ms`. Older servers send neither, so
 * every helper here tolerates both being absent or null.
 *
 * Lease heartbeats do NOT move the deadline (only real progress does), so the
 * countdown is shown whether or not a lease is live.
 */
import { normalizeStatus } from '../status.js'

/** Server default stall window, used when the task does not say. */
export const DEFAULT_STALL_WINDOW_MS = 30 * 60 * 1000
/** Warn in the last 20% of the window. */
export const STALL_WARN_FRACTION = 0.2
/** Re-render cadence for the countdown: coarse, never per frame. */
export const STALL_TICK_MS = 30 * 1000
/** Statuses the server's stall reaper checks. */
export const STALL_CHECKED_STATUSES: readonly string[] = ['IN_PROGRESS', 'PLANNING']
/** Reason the reaper records on a stall reclaim (shown as the badge tooltip). */
export const STALL_RECLAIM_REASON = 'progress_stalled'

export type StallTone = 'ok' | 'warn' | 'stalled'

export type StallCountdown = {
  tone: StallTone
  remainingMs: number
  label: string
  title: string
}

type StallFields = {
  status?: unknown
  stall_deadline_at?: string | null
  stall_window_ms?: number | null
}

/** "45s" is noise at a 30s tick: under a minute reads "<1m". */
export function formatStallRemaining(ms: number): string {
  if (!Number.isFinite(ms) || ms < 60_000) return '<1m'
  const totalMin = Math.floor(ms / 60_000)
  if (totalMin < 60) return `${totalMin}m`
  const h = Math.floor(totalMin / 60)
  const m = totalMin % 60
  return m === 0 ? `${h}h` : `${h}h ${m}m`
}

/** The window to measure the warn threshold against (falls back to 30 min). */
export function stallWindowMs(task: StallFields): number {
  const w = task.stall_window_ms
  return typeof w === 'number' && Number.isFinite(w) && w > 0 ? w : DEFAULT_STALL_WINDOW_MS
}

export function stallTone(remainingMs: number, windowMs: number): StallTone {
  if (remainingMs <= 0) return 'stalled'
  if (remainingMs <= windowMs * STALL_WARN_FRACTION) return 'warn'
  return 'ok'
}

/**
 * The countdown for a card, or null when there is nothing to show: not a
 * stall-checked status, no deadline (older server / null), or an unparsable
 * deadline.
 */
export function stallCountdown(task: StallFields, nowMs: number): StallCountdown | null {
  if (!STALL_CHECKED_STATUSES.includes(normalizeStatus(task.status))) return null
  const raw = task.stall_deadline_at
  if (typeof raw !== 'string' || raw === '') return null
  const deadline = Date.parse(raw)
  if (Number.isNaN(deadline)) return null
  const remainingMs = deadline - nowMs
  const tone = stallTone(remainingMs, stallWindowMs(task))
  const label = tone === 'stalled' ? 'stalled' : `stalls in ${formatStallRemaining(remainingMs)}`
  const title =
    tone === 'stalled'
      ? `No progress since the stall deadline (${raw}); the reaper will return this card to READY`
      : `Returns to READY at ${raw} unless an agent claims, PATCHes or logs (heartbeats do not count)`
  return { tone, remainingMs, label, title }
}

/** "reclaimed ×N" for a card the reaper has taken back at least once. */
export function reclaimBadge(task: { reclaim_count?: number | null }): { label: string; title: string } | null {
  const n = task.reclaim_count
  if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) return null
  return { label: `reclaimed ×${Math.floor(n)}`, title: `reclaimed by ${STALL_RECLAIM_REASON}` }
}

/**
 * v3.29.0: the holder-declared wait chip, "waiting: CI · until 14:05", or null
 * when the card carries no wait or it has already ended. The server sends
 * `waiting_until` (ISO-8601) and `waiting_reason` (escaped prose; withheld from
 * summary readers, in which case the chip reads "waiting · until 14:05").
 * `decode` turns the stored, escaped reason back into display text.
 */
export function waitChip(
  task: { waiting_until?: string | null; waiting_reason?: string | null },
  nowMs: number,
  decode: (s: string) => string = (s) => s,
): { label: string; title: string } | null {
  const raw = task.waiting_until
  if (typeof raw !== 'string' || raw === '') return null
  const until = Date.parse(raw)
  if (Number.isNaN(until) || until <= nowMs) return null
  const d = new Date(until)
  const hhmm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  const reason = typeof task.waiting_reason === 'string' && task.waiting_reason.trim() !== '' ? decode(task.waiting_reason) : ''
  const label = reason ? `waiting: ${reason} · until ${hhmm}` : `waiting · until ${hhmm}`
  const title = `The holder declared a bounded wait until ${raw}; the stall reaper waits for it, the lease does not`
  return { label, title }
}
