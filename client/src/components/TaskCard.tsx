import { memo } from 'react'
import type { Task } from '../types'
import StatusBadge from './StatusBadge'
import SeverityDot from './SeverityDot'
import { statusStyle, normalizeStatus } from '../status.js'
import { formatStageOwners } from '../lib/stageOwners'
import { harnessChipLabel, harnessChipTitle } from '../lib/harness'
import { decodeStored } from '../sanitize'
import { normalizePriority, priorityBadgeClass, PRIORITY_HIGH_EDGE } from '../priority'
import { LOCKED_HINT, isDetailsLocked } from '../lib/detailLock'
import { reclaimBadge, stallCountdown, waitChip, type StallTone } from '../lib/stall'
import { useNow } from '../lib/useNow'

type Props = {
  task: Task
  onOpen: (project: string, id: string) => void
  /** Show the owning project — only meaningful on the unscoped "all projects" board. */
  showProject?: boolean
}

// A task's `version` bumps on every committed mutation (§2.6), so id+version
// is a sound identity for a card: unchanged version == unchanged card. This
// remains correct for `stage_owners`, which is only ever mutated by a persisted
// write that also bumps `version` — so id+version stays a sufficient key.
function areEqual(prev: Props, next: Props): boolean {
  return (
    prev.task.id === next.task.id &&
    prev.task.version === next.task.version &&
    // Master password: the same version can arrive with or without its details
    // (the stream re-primes on unlock/lock), and the card's click gate follows it.
    prev.task.details_locked === next.task.details_locked &&
    prev.onOpen === next.onOpen &&
    prev.showProject === next.showProject
  )
}

// Static class strings (the Tailwind JIT cannot see interpolated borders).
const STALL_TONE_CLASS: Record<StallTone, string> = {
  ok: 'border border-line bg-surface text-muted',
  warn: 'border border-warn bg-warn-bg text-warn',
  stalled: 'border border-fail bg-fail-bg text-fail',
}

/**
 * v3.25.0: "stalls in 12m" on IN_PROGRESS/PLANNING cards. Its own component so
 * only this chip subscribes to the shared coarse clock; the memoised card
 * still re-renders on version alone. Heartbeats do not move the deadline, so
 * it shows whether or not a lease is live.
 */
function StallChip({ task }: { task: Task }) {
  const now = useNow()
  const stall = stallCountdown(task, now)
  if (!stall) return null
  return (
    <span
      data-testid="stall-countdown"
      data-stall-tone={stall.tone}
      className={`shrink-0 px-1 py-0.5 font-sans text-[11px] leading-4 tabular-nums ${STALL_TONE_CLASS[stall.tone]}`}
      title={stall.title}
    >
      {stall.label}
    </span>
  )
}

/**
 * v3.29.0: "waiting: CI · until 14:05" while a holder-declared wait is in the
 * future. Quiet (line border, muted text) on purpose: a declared wait is the
 * normal, healthy way to hold a card across CI or an owner decision. Own
 * component for the same reason as StallChip: only it subscribes to the clock,
 * so it disappears by itself once the wait ends.
 */
function WaitChip({ task }: { task: Task }) {
  const now = useNow()
  const wait = waitChip(task, now, decodeStored)
  if (!wait) return null
  return (
    <span
      data-testid="wait-chip"
      className="max-w-full min-w-0 truncate border border-line bg-surface px-1 py-0.5 font-sans text-[11px] leading-4 text-muted"
      title={wait.title}
    >
      {wait.label}
    </span>
  )
}

// Human-readable labels for circuit-breaker block kinds (sentence case).
const BLOCK_KIND_LABELS: Record<string, string> = {
  dependency: 'dependency',
  needs_input: 'needs input',
  capability: 'capability',
  transient: 'transient',
  scheduled: 'scheduled',
}

function TaskCard({
  task,
  onOpen,
  showProject = false,
}: Props) {
  const stripe = statusStyle(task.status).stripe
  const isHigh = normalizePriority(task.priority) === 'high'
  const estimate = (task.metadata?.estimate ?? task.metadata?.points ?? task.metadata?.size) as string | number | undefined
  // Master password: a card whose details the server withheld does not open.
  const locked = isDetailsLocked(task)
  // v3.22.0: "codex · builder" from last_actor; null (no chip) on older cards.
  const harnessChip = harnessChipLabel(task)
  // v3.25.0: the reaper's reclaims, on the card (not only in Portfolio).
  const reclaim = reclaimBadge(task)
  const stallChecked = task.stall_deadline_at != null
  const isBlocked = normalizeStatus(task.status) === 'BLOCKED'
  const blockKindLabel = isBlocked && task.block_kind ? (BLOCK_KIND_LABELS[task.block_kind] ?? task.block_kind.replace(/_/g, ' ')) : null
  const isBlockEscalated = isBlocked && (task.block_escalated === true || (task.block_recurrences ?? 0) >= 2)

  return (
    <div
      data-id={task.id}
      data-details-locked={locked ? 'true' : undefined}
      // A card is a button: focusable, and Enter/Space opens it like a click.
      // A locked card stays focusable so its state is announced, but it is
      // aria-disabled and described, not just explained by a hover tooltip.
      role="button"
      tabIndex={0}
      aria-disabled={locked ? true : undefined}
      aria-description={locked ? LOCKED_HINT : undefined}
      onClick={locked ? undefined : () => onOpen(task.project, task.id)}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return
        if (e.key !== 'Enter' && e.key !== ' ') return
        e.preventDefault()
        if (!locked) onOpen(task.project, task.id)
      }}
      title={locked ? LOCKED_HINT : undefined}
      className={[
        'group border border-line bg-surface p-3 transition-colors',
        // Focus ring: the shared 2px solid ink ring (index.css `:focus-visible`),
        // drawn INSIDE the card so the scrolling column never clips it.
        'focus-visible:-outline-offset-2',
        locked ? 'cursor-default' : 'cursor-pointer',
        'hover:bg-muted-bg/50',
        'border-l-[3px]',
        stripe,
        isHigh ? PRIORITY_HIGH_EDGE : '',
      ].join(' ')}
    >
      <div className="mb-1.5 flex items-center gap-2">
        {/* The id is an identifier, not prose: it stays on ONE line and
            ellipsises, with the full value in the tooltip.
            v3.9.1 (option C): the header carries ONLY the id, priority, status
            and the severity dot. Project, milestone and estimate moved to the
            footer meta row. The old header put up to five fixed-width chips
            beside the id with `shrink-0 sm:flex-nowrap`, so a 10rem milestone
            chip made the row wider than the card: the id absorbed all the
            shrink (collapsing to `re…`) and the chips still overflowed and were
            clipped by the column. `min-w-[4ch]` keeps the id readable; the
            footer chips use `flex-wrap` + `max-w-full truncate`, so any length
            of milestone ellipsises inside the card instead of pushing its
            neighbours out. */}
        <span
          className="min-w-[4ch] flex-1 truncate font-mono text-xs tabular-nums text-ink tracking-wider"
          title={task.id}
        >
          {task.id}
        </span>
        <div className="flex shrink-0 items-center gap-1.5">
          <span
            className={`border px-1 py-0.5 font-mono text-[10px] uppercase tracking-wider ${priorityBadgeClass(task.priority)}`}
            title={`Priority: ${task.priority}`}
          >
            {task.priority}
          </span>
          <StatusBadge status={task.status} />
        </div>
        {/* Ownership/severity mark sits LAST in the header row: after the pinned
            badge group instead of beside the id — the 11px dot next to a
            truncated mono id read as part of the id chips and collided with
            project/priority/status on narrow columns (placement feedback,
            variant B: far-right of the header row). */}
        <SeverityDot task={task} />
      </div>

      {/* The title is display-only: a card is edited through the API, never
          inline (a double-click is just two clicks). */}
      <p className="text-sm font-medium leading-snug text-ink break-words [overflow-wrap:anywhere]">
        {decodeStored(task.title)}
      </p>

      <div className="mt-2.5 border-t border-line/60 pt-2">
        <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5 text-[11px]">
        {task.assigned_agent ? (
          /* Agent ids are identifiers: one line, ellipsised, full value in the
             tooltip. `inline-flex` + overflow-wrap let this wrap into a narrow
             column when the row was tight, so it is pinned the same way as the
             header id. */
          <span
            className="min-w-0 truncate font-sans text-ink tabular-nums"
            title={task.assigned_agent}
          >
            {task.assigned_agent}
          </span>
        ) : (
          /* Design hybrid R1: full-strength `text-muted`, not `/60` (which
             measured 2.44:1 light / 3.68:1 dark and failed WCAG AA). On the
             card surface it is 5.37:1 light / 7.69:1 dark, and 4.97 / 7.20
             on hover. Pinned by lib/designHybrid.test.mjs. */
          <span data-testid="unassigned-label" className="font-sans text-muted italic">unassigned</span>
        )}

        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          {stallChecked && <StallChip task={task} />}
          {task.waiting_until && <WaitChip task={task} />}
          {blockKindLabel && (
            <span
              data-testid="block-kind-badge"
              className={`shrink-0 border px-1 py-0.5 font-sans text-[11px] leading-4 ${isBlockEscalated ? 'border-fail bg-fail-bg text-fail' : 'border-warn bg-warn-bg text-warn'}`}
              title={`Blocked (${blockKindLabel})${isBlockEscalated ? ' — escalated' : ''}`}
            >
              {blockKindLabel}{isBlockEscalated ? ' · !' : ''}
            </span>
          )}
          {reclaim && (
            <span
              data-testid="reclaim-badge"
              className="shrink-0 border border-warn bg-warn-bg px-1 py-0.5 font-sans text-[11px] leading-4 tabular-nums text-warn"
              title={reclaim.title}
            >
              {reclaim.label}
            </span>
          )}
          {showProject && task.project && (
            <span
              className="max-w-full min-w-0 truncate border border-line bg-muted-bg px-1 py-0.5 font-sans text-[11px] leading-4 text-muted"
              title={`Project: ${task.project}`}
            >
              {task.project}
            </span>
          )}
          {harnessChip && (
            <span
              data-testid="harness-chip"
              className="max-w-full min-w-0 truncate border border-line bg-surface px-1 py-0.5 font-sans text-[11px] leading-4 text-ink"
              title={harnessChipTitle(task)}
            >
              {harnessChip}
            </span>
          )}
          {task.milestone && (
            <span
              className="max-w-full min-w-0 truncate border border-live bg-live-bg px-1 py-0.5 font-sans text-[11px] leading-4 text-live"
              title={`Milestone: ${task.milestone}`}
            >
              ◇ {task.milestone}
            </span>
          )}
          {estimate !== undefined && estimate !== '' && (
            <span
              className="border border-line bg-muted-bg px-1 py-0.5 font-sans text-[11px] leading-4 tabular-nums text-muted"
              title={`Estimate / Effort: ${estimate}`}
            >
              ⚡ {String(estimate)}
            </span>
          )}
          {task.issues && task.issues.length > 0 && (
            <span className="shrink-0 font-sans text-[11px] leading-4 tabular-nums text-warn px-1 py-0.5 bg-warn-bg border border-line">
              {task.issues.length} {task.issues.length === 1 ? 'issue' : 'issues'}
            </span>
          )}
        </div>
        </div>
      </div>

      {task.stage_owners && Object.keys(task.stage_owners).length > 0 && (
        <div
          className="mt-1 truncate font-mono text-[10px] text-muted"
          title={formatStageOwners(task.stage_owners)}
        >
          {formatStageOwners(task.stage_owners)}
        </div>
      )}
    </div>
  )
}

export default memo(TaskCard, areEqual)
