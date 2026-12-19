import { useMemo } from 'react'
import type { Task } from '../types'
import { computeSignalStats } from '../lib/signalStats'
import { decodeStored } from '../sanitize'
import { LOCKED_HINT, railActivity } from '../lib/detailLock'

type Props = {
  tasks: Task[]
  onOpen: (project: string, id: string) => void
}

function formatRelative(ts: string): string {
  const date = new Date(ts)
  const time = date.getTime()
  if (Number.isNaN(time)) return ts
  const diffMs = Math.max(0, Date.now() - time)
  const diffSec = Math.floor(diffMs / 1000)
  if (diffSec < 60) return `${diffSec}s`
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return `${diffMin}m`
  const diffHr = Math.floor(diffMin / 60)
  if (diffHr < 24) return `${diffHr}h`
  const diffDays = Math.floor(diffHr / 24)
  return `${diffDays}d`
}

export default function SignalRail({ tasks, onOpen }: Props) {
  const { active, blocked, done } = useMemo(() => computeSignalStats(tasks), [tasks])

  // Master password: a locked task contributes who/when only (see
  // lib/detailLock.ts); its row shows the card title in place of the log text.
  const activities = useMemo(() => railActivity(tasks), [tasks])

  return (
    <aside className="flex w-80 shrink-0 flex-col border-l border-line bg-surface/40">
      {/* Rollup Stats */}
      <div className="border-b border-line p-4">
        <h2 className="mb-3 font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-muted">
          Signal Overview
        </h2>
        <div className="grid grid-cols-3 gap-2">
          <div className="border border-line bg-surface p-2.5 text-center">
            <div className="font-mono text-xl font-medium tabular-nums text-ink">
              {active}
            </div>
            <div className="mt-0.5 font-mono text-[10px] uppercase tracking-wider text-muted">Active</div>
          </div>

          <div
            className={[
              'border p-2.5 text-center',
              blocked > 0
                ? 'border-fail bg-fail-bg'
                : 'border-line bg-surface',
            ].join(' ')}
          >
            <div
              className={[
                'font-mono text-xl font-medium tabular-nums',
                blocked > 0 ? 'text-fail' : 'text-ink',
              ].join(' ')}
            >
              {blocked}
            </div>
            <div
              className={[
                'mt-0.5 font-mono text-[10px] uppercase tracking-wider',
                blocked > 0 ? 'text-fail' : 'text-ink',
              ].join(' ')}
            >
              Blocked
            </div>
          </div>

            <div className="border border-line bg-surface p-2.5 text-center">
              <div className="font-mono text-xl font-medium tabular-nums text-ink">
                {done}
              </div>
              <div className="mt-0.5 font-mono text-[10px] uppercase tracking-wider text-muted">Done</div>
            </div>
        </div>
      </div>

      {/* Activity Feed */}
      <div className="flex flex-1 flex-col overflow-hidden">
        <div className="flex items-center justify-between border-b border-line px-4 py-2.5 bg-surface/50">
          <h2 className="font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-muted">
            Activity
          </h2>
          <span className="font-mono text-[10px] tabular-nums text-ink">
            {activities.length} recent
          </span>
        </div>

        <div className="flex-1 overflow-y-auto divide-y divide-line/40">
          {activities.length === 0 ? (
            <div className="py-8 text-center font-mono text-xs text-muted">
              No recent activity
            </div>
          ) : (
            activities.map((item, idx) => (
              <button
                key={`${item.taskId}-${item.timestamp}-${idx}`}
                onClick={() => onOpen(item.project, item.taskId)}
                type="button"
                className="group flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-muted-bg/50 transition-colors focus-visible:-outline-offset-2 pointer-coarse:min-h-11"
                data-details-locked={item.locked ? 'true' : undefined}
                aria-disabled={item.locked ? true : undefined}
                title={item.locked ? LOCKED_HINT : `${decodeStored(item.taskTitle)}: ${decodeStored(item.message)}`}
              >
                {/* Design hybrid R1: the actor is descriptive data, so it is
                    sentence-case proportional sans with no tracking. In 9px
                    tracked uppercase mono, `orchestrator` truncated to
                    `ORCHESTRA…` inside 70px; sans fits it whole in 7rem. */}
                <span
                  data-testid="activity-actor"
                  className="shrink-0 max-w-[7rem] truncate border border-line bg-muted-bg px-1 py-0.5 font-sans text-[11px] leading-4 text-ink"
                  title={item.agentId}
                >
                  {item.agentId}
                </span>
                <span className="flex-1 truncate text-xs text-ink/90 group-hover:text-ink">
                  {decodeStored(item.locked ? item.taskTitle : item.message)}
                </span>
                <span className="shrink-0 font-mono text-[10px] tabular-nums text-muted">
                  {formatRelative(item.timestamp)}
                </span>
              </button>
            ))
          )}
        </div>
      </div>
    </aside>
  )
}
