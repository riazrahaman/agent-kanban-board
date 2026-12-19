import { useState } from 'react'
import ColumnColorsControl from './ColumnColorsControl'
import { SEVERITY_COLORS, type SeverityFilter, type SeverityColor } from '../lib/ownership'
import { readStoredMobileFiltersOpen, writeStoredMobileFiltersOpen } from '../lib/uiSettings'
import { isFilterActive } from '../lib/filterTasks'

/**
 * Design hybrid R1: every bubble carries a letter (G / A / R, the RAG initials
 * its tooltip already uses) so the filter is not colour-only, plus a short
 * accessible name. The letter is a fixed near-black: the bubble fills are
 * fixed hexes, not theme tokens, and #14130f measures 5.96:1 on green, 8.49:1
 * on amber and 4.61:1 on red (pinned by lib/designHybrid.test.mjs).
 */
export const SEVERITY_CUE_INK = '#14130f'

const SEVERITY_BUBBLES: Array<{ key: SeverityColor; letter: string; label: string; tooltip: string }> = [
  {
    key: 'green',
    letter: 'G',
    label: 'Green severity: separation held',
    tooltip: 'GREEN: separation held — active stages covered by 2+ different agents',
  },
  {
    key: 'amber',
    letter: 'A',
    label: 'Amber severity: solo-run',
    tooltip: 'AMBER: solo-run — one agent held 2–3 active stages of the same card',
  },
  {
    key: 'red',
    letter: 'R',
    label: 'Red severity: solo-run severe',
    tooltip: 'RED: solo-run severe — same agent walked 4+ active stages — built, reviewed, validated and/or closed its own work',
  },
]

type Props = {
  search: string
  onSearchChange: (search: string) => void
  priority: string
  onPriorityChange: (priority: string) => void
  assignee: string
  onAssigneeChange: (assignee: string) => void
  assignees: string[]
  totalCount: number
  filteredCount: number
  onReset: () => void
  onExport?: () => void
  sort: 'priority' | 'updated' | 'id'
  onSortChange: (sort: 'priority' | 'updated' | 'id') => void
  showMetrics?: boolean
  onToggleMetrics?: () => void
  /** v2.5.0: per-project column colors control. */
  columnColors?: import('../lib/columnColors').ColumnColors | null
  onColumnColorsChange?: (colors: import('../lib/columnColors').ColumnColors) => void
  onColumnColorsReset?: () => void
  /** Why the last colour save was not stored on the server, or null. */
  columnColorsSaveError?: string | null
  /** v2.18.0: active solo-run severity filter (multi-select; empty = show all). */
  severity: SeverityFilter[]
  onSeverityChange: (severity: SeverityFilter[]) => void
  /**
   * v3.22.0: harness filter. The select renders only when some card on the
   * board carries harness attribution (`harnesses` non-empty), so a board of
   * pre-3.22.0 cards keeps exactly the old header.
   */
  harness?: string
  onHarnessChange?: (harness: string) => void
  harnesses?: string[]
  /**
   * Desktop presentation: the row is portalled into the app header (App.tsx)
   * instead of sitting on top of the board. It drops its own strip (bottom
   * border, background, padding) and its task count (the header shows the one
   * count), narrows the search box and caps the selects so a long assignee
   * name cannot widen the header; from 117.5rem, where it shares row 1 with the
   * rest of the header, it shrinks instead of wrapping.
   */
  docked?: boolean
}

function SeverityFilterBubbles({
  severity,
  onChange,
}: {
  severity: SeverityFilter[]
  onChange: (severity: SeverityFilter[]) => void
}) {
  const toggle = (key: SeverityColor) => {
    if (severity.includes(key)) {
      onChange(severity.filter((s) => s !== key))
    } else {
      onChange([...severity, key])
    }
  }

  const clear = () => onChange([])

  return (
    <div role="group" aria-label="Filter by solo-run severity" className="flex items-center gap-1.5">
      {SEVERITY_BUBBLES.map(({ key, letter, label, tooltip }) => {
        const selected = severity.includes(key)
        return (
          <span key={key} className="inline-flex pointer-coarse:p-2.5 pointer-coarse:-m-2.5">
            <button
              type="button"
              onClick={() => toggle(key)}
              aria-pressed={selected}
              aria-label={label}
              data-severity-cue={letter}
              title={tooltip}
              className={[
                'flex h-4 w-4 items-center justify-center rounded-[50%] focus-visible:outline-offset-4 font-sans text-[9px] font-bold leading-none transition-transform active:scale-[0.92]',
                selected ? 'ring-2 ring-offset-1 ring-ink ring-offset-surface' : '',
              ].join(' ')}
              style={{ backgroundColor: SEVERITY_COLORS[key], color: SEVERITY_CUE_INK }}
            >
              <span aria-hidden="true">{letter}</span>
            </button>
          </span>
        )
      })}
      <span className="inline-flex pointer-coarse:p-2.5 pointer-coarse:-m-2.5">
        <button
          type="button"
          onClick={clear}
          aria-pressed={severity.length === 0}
          aria-label="Show all severities"
          title="Show all severities"
          className={[
            'flex h-4 w-4 items-center justify-center rounded-[50%] focus-visible:outline-offset-4 border border-line bg-muted-bg text-[9px] font-mono text-muted transition-transform active:scale-[0.92]',
            severity.length === 0 ? 'ring-2 ring-offset-1 ring-ink ring-offset-surface' : '',
          ].join(' ')}
        >
          <span aria-hidden="true">·</span>
        </button>
      </span>
    </div>
  )
}

export default function BoardFilters({
  search,
  onSearchChange,
  priority,
  onPriorityChange,
  assignee,
  onAssigneeChange,
  assignees,
  totalCount,
  filteredCount,
  onReset,
  onExport,
  sort,
  onSortChange,
  showMetrics,
  onToggleMetrics,
  columnColors,
  onColumnColorsChange,
  onColumnColorsReset,
  columnColorsSaveError,
  severity,
  onSeverityChange,
  harness = 'all',
  onHarnessChange,
  harnesses = [],
  docked = false,
}: Props) {
  const isFiltered = isFilterActive({ search, priority, assignee, severity, harness })
  // Export and Metrics are hidden at the owner's request: their buttons are
  // commented out below, not deleted. The props stay part of the contract (App
  // still passes the handlers) so restoring a button is only an un-comment.
  void onExport
  void showMetrics
  void onToggleMetrics
  // v2.9.1: below sm the priority/assignee/sort/export/colors/metrics controls
  // collapse behind a Filters disclosure. Left to free-wrap they stacked into
  // ~5 rows and squeezed the board to a sliver (mobile-rendering-issues.md
  // Issue 1). Search + the task count stay visible because they are the
  // highest-frequency controls.
  const [filtersOpen, setFiltersOpen] = useState<boolean>(() => readStoredMobileFiltersOpen())

  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-line bg-surface/40 px-3 py-2 sm:px-4 group/filters data-[docked=true]:border-b-0 data-[docked=true]:bg-transparent data-[docked=true]:p-0 min-[117.5rem]:data-[docked=true]:flex-nowrap" data-docked={docked ? 'true' : 'false'}>
      <div className={`relative flex flex-1 items-center ${docked ? 'min-w-[120px] max-w-[10rem]' : 'min-w-[180px] max-w-xs'}`}>
        <input
          type="text"
          value={search}
          onChange={(e) => onSearchChange(e.target.value)}
          placeholder="Filter tasks…"
          aria-label="Filter tasks by search term"
          className="w-full border border-line bg-surface px-2.5 py-1.5 pr-6 font-sans text-[11px] text-ink placeholder:text-muted sm:py-1 pointer-coarse:min-h-11 pointer-coarse:pr-11"
        />
        {search && (
          <button
            type="button"
            onClick={() => onSearchChange('')}
            aria-label="Clear search"
            className="absolute right-1.5 top-1/2 -translate-y-1/2 font-mono text-xs text-muted hover:text-ink pointer-coarse:right-0 pointer-coarse:flex pointer-coarse:min-h-11 pointer-coarse:min-w-11 pointer-coarse:items-center pointer-coarse:justify-center"
            title="Clear search"
          >
            ×
          </button>
        )}
      </div>

      {/* phone-only disclosure for the secondary filter/action controls */}
      <button
        type="button"
        onClick={() => {
          setFiltersOpen((v) => {
            const next = !v
            writeStoredMobileFiltersOpen(next)
            return next
          })
        }}
        aria-pressed={filtersOpen}
        aria-expanded={filtersOpen}
        aria-label="Toggle filters and actions"
        title="Show/hide filters and actions"
        className="border border-line bg-surface px-2.5 py-1.5 font-mono text-[11px] uppercase tracking-wider text-muted transition-colors hover:bg-muted-bg hover:text-ink active:scale-[0.98] pointer-coarse:min-h-11 sm:hidden"
      >
        {isFiltered ? 'Filters •' : 'Filters'}
      </button>

      {/* Docked selects are capped (`max-w-[10rem]`/`[12rem]`, `min-w-0`): a
          native select is as wide as its longest option, so one task claimed
          by a 70-character agent id used to make the assignee select ~500px
          wide and cost a whole header row. A capped select truncates. */}
      {/* Docked (desktop header): `display: contents` dissolves this group so
          its controls flow in the SAME wrapping row as the search box and the
          count. As one flex item the whole group would drop to its own line
          and then wrap again inside itself, costing an extra header row at
          tablet widths. The data-variant outranks `sm:flex` by specificity. */}
      <div
        data-testid="filter-controls"
        data-docked={docked ? 'true' : 'false'}
        className={`min-w-0 flex-wrap items-center gap-2 sm:flex ${
          filtersOpen ? 'flex w-full basis-full' : 'hidden'
        } data-[docked=true]:contents`}
      >
        <select
          value={priority}
          onChange={(e) => onPriorityChange(e.target.value)}
          aria-label="Filter tasks by priority"
          title="Filter by priority"
          className="max-w-full border border-line bg-surface px-2 py-1.5 font-sans text-[11px] text-ink sm:py-1 pointer-coarse:min-h-11 group-data-[docked=true]/filters:min-w-0 group-data-[docked=true]/filters:max-w-[10rem]"
        >
          <option value="all">All priorities</option>
          <option value="high">High (P0 / P1)</option>
          <option value="medium">Medium (P2)</option>
          <option value="low">Low (P3)</option>
        </select>

        <select
          value={assignee}
          onChange={(e) => onAssigneeChange(e.target.value)}
          aria-label="Filter tasks by assignee"
          title="Filter by assignee"
          className="max-w-full border border-line bg-surface px-2 py-1.5 font-sans text-[11px] text-ink sm:py-1 pointer-coarse:min-h-11 group-data-[docked=true]/filters:min-w-0 group-data-[docked=true]/filters:max-w-[10rem]"
        >
          <option value="all">All assignees</option>
          <option value="unassigned">Unassigned</option>
          {assignees.map((agent) => (
            <option key={agent} value={agent.toLowerCase()}>
              {agent}
            </option>
          ))}
        </select>

        {/* Docked below 56.25rem (900px) the header has no room for a fourth
            select: measured with scripts/check-header-layout.mjs it added a
            whole header row at 768-824px. It is hidden there (Reset still
            clears an active harness filter); undocked layouts always show it. */}
        {harnesses.length > 0 && onHarnessChange && (
          <select
            value={harness}
            onChange={(e) => onHarnessChange(e.target.value)}
            aria-label="Filter tasks by harness"
            title="Filter by agent harness (any stage or the last actor)"
            className="max-w-full border border-line bg-surface px-2 py-1.5 font-sans text-[11px] text-ink sm:py-1 pointer-coarse:min-h-11 group-data-[docked=true]/filters:min-w-0 group-data-[docked=true]/filters:max-w-[10rem] max-[56.25rem]:group-data-[docked=true]/filters:hidden"
          >
            <option value="all">All harnesses</option>
            {harnesses.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        )}

        <select
          value={sort}
          onChange={(e) => onSortChange(e.target.value as 'priority' | 'updated' | 'id')}
          aria-label="Sort tasks within columns"
          title="Column ordering (persisted for this browser)"
          className="max-w-full border border-line bg-surface px-2 py-1.5 font-sans text-[11px] text-ink sm:py-1 pointer-coarse:min-h-11 group-data-[docked=true]/filters:min-w-0 group-data-[docked=true]/filters:max-w-[12rem]"
        >
          <option value="priority">Sort: Priority</option>
          <option value="updated">Sort: Updated</option>
          <option value="id">Sort: Task ID</option>
        </select>

        <SeverityFilterBubbles severity={severity} onChange={onSeverityChange} />

        {isFiltered && (
          <button
            type="button"
            onClick={onReset}
            aria-label="Reset all filters"
            title="Clear all active filters"
            className="border border-line bg-surface px-2.5 py-1.5 font-mono text-[11px] uppercase tracking-wider text-muted transition-colors hover:bg-muted-bg hover:text-ink active:scale-[0.98] sm:py-1 pointer-coarse:min-h-11"
          >
            Reset
          </button>
        )}

        {/* Export button hidden at the owner's request ("it is a security
            issue for anyone to export the contents of the board"), on every
            viewport. Kept, not deleted — the handler is still passed in as
            `onExport`; un-comment to restore:
        {onExport && (
          <button
            type="button"
            onClick={onExport}
            aria-label="Export tasks as JSON"
            title="Export tasks to JSON"
            className="border border-line bg-surface px-2.5 py-1.5 font-mono text-[11px] uppercase tracking-wider text-muted transition-colors hover:bg-muted-bg hover:text-ink active:scale-[0.98] sm:py-1 pointer-coarse:min-h-11"
          >
            Export
          </button>
        )}
        */}

        {onColumnColorsChange && onColumnColorsReset && (
          <ColumnColorsControl
            colors={columnColors ?? null}
            onChange={onColumnColorsChange}
            onReset={onColumnColorsReset}
            saveError={columnColorsSaveError ?? null}
          />
        )}

        {/* Metrics toggle hidden at the owner's request ("don't find use of
            it"). Kept, not deleted; while hidden App also treats the
            dashboard as closed (METRICS_TOGGLE_HIDDEN in lib/uiSettings.ts).
            To restore, un-comment this and flip that constant:
        {onToggleMetrics && (
          <button
            type="button"
            onClick={onToggleMetrics}
            aria-pressed={showMetrics}
            aria-label="Toggle metrics dashboard"
            title="Toggle summary metrics dashboard"
            className={[
              'border px-2.5 py-1.5 font-mono text-[11px] uppercase tracking-wider transition-colors active:scale-[0.98] sm:py-1 pointer-coarse:min-h-11',
              showMetrics
                ? 'border-ink bg-muted-bg text-ink font-semibold'
                : 'border-line bg-surface text-muted hover:bg-muted-bg hover:text-ink',
            ].join(' ')}
          >
            Metrics
          </button>
        )}
        */}
      </div>

      {/* Docked, the header's own chip is the one (filter-aware) count. */}
      {!docked && (
        <div className="ml-auto shrink-0 text-right font-mono text-[10px] uppercase tracking-wider text-muted sm:w-auto">
          {isFiltered ? (
            <span>
              {filteredCount} of {totalCount} tasks
            </span>
          ) : (
            <span>{totalCount} tasks</span>
          )}
        </div>
      )}
    </div>
  )
}
