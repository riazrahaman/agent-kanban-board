import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Task } from '../types'
import { addComment, appendLog, assignTask, ConflictError, unblockTask } from '../api'
import { readStoredToken } from '../lib/authToken'
import { normalizeStatus } from '../status.js'
import { normalizePriority, PRIORITY_BADGE } from '../priority'
import { formatStageOwners } from '../lib/stageOwners'
import { decodeStored } from '../sanitize'
import { useModalDialog } from '../lib/useModalDialog'
import StatusBadge from './StatusBadge'

type Props = {
  task: Task | null
  onClose: () => void
}

/** How long after opening the backdrop ignores clicks (the rest of a double-click). */
export const BACKDROP_GUARD_MS = 400

function formatTimestamp(ts: string): string {
  const date = new Date(ts)
  if (Number.isNaN(date.getTime())) return ts
  return date.toISOString().replace('T', ' ').slice(0, 19) + 'Z'
}

export default function TaskSheet({ task, onClose }: Props) {
  const [agentId, setAgentId] = useState('Human')
  const [message, setMessage] = useState('')
  const [commentText, setCommentText] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [commenting, setCommenting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [commentError, setCommentError] = useState<string | null>(null)
  const [assigning, setAssigning] = useState(false)
  const [assignError, setAssignError] = useState<string | null>(null)
  const [unblocking, setUnblocking] = useState(false)
  const [unblockError, setUnblockError] = useState<string | null>(null)

  const open = !!task
  const isBlocked = !!task && normalizeStatus(task.status) === 'BLOCKED'
  const hasStoredToken = readStoredToken().trim().length > 0
  const canUnblock = isBlocked && hasStoredToken
  const BLOCK_KIND_LABELS: Record<string, string> = {
    dependency: 'dependency',
    needs_input: 'needs input',
    capability: 'capability',
    transient: 'transient',
    scheduled: 'scheduled',
  }
  const blockKindLabel = isBlocked && task?.block_kind
    ? (BLOCK_KIND_LABELS[task.block_kind] ?? task.block_kind.replace(/_/g, ' '))
    : null
  const blockRecurrences = task?.block_recurrences ?? 0
  const consecutiveReclaims = task?.consecutive_reclaims ?? 0
  const isBlockEscalated = isBlocked && (task?.block_escalated === true || blockRecurrences >= 2)

  // A double-click on a card opens the sheet with its FIRST click, and the
  // second click then lands on this backdrop, which used to close the sheet
  // again at once. The backdrop therefore ignores the tail of a multi-click
  // (`detail > 1`) and anything within a short moment of the sheet opening
  // (a touch double-tap reports `detail` 1). A deliberate click still closes.
  // For the same moment the sheet itself takes no pointer input either: it
  // slides in over the board (and over the signal rail), so the second click
  // could otherwise land on one of its buttons (Close; and Assign / Release
  // when that hidden block is restored).
  const openedAt = useRef(0)
  const [guarding, setGuarding] = useState(false)
  const taskKey = task ? `${task.project}/${task.id}` : null
  useEffect(() => {
    if (!taskKey) return
    openedAt.current = Date.now()
    setGuarding(true)
    const timer = setTimeout(() => setGuarding(false), BACKDROP_GUARD_MS)
    return () => clearTimeout(timer)
  }, [taskKey])
  const guardStyle = guarding ? ({ pointerEvents: 'none' } as const) : undefined
  const handleBackdropClick = (e: React.MouseEvent) => {
    if (e.detail > 1) return
    if (Date.now() - openedAt.current < BACKDROP_GUARD_MS) return
    onClose()
  }

  // MOB-6: the sheet scrolls on short viewports (see the panel below), so it
  // would otherwise keep its scroll offset when the operator opens a different
  // card — landing mid-panel on content they did not scroll to. Reset to the
  // top whenever the open card changes. useLayoutEffect (not useEffect) so the
  // old offset is never painted for a frame.
  const sheetRef = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    const el = sheetRef.current
    if (el) el.scrollTop = 0
  }, [task?.id])

  // Modal behaviour (Escape, focus in and back out); App makes the page behind
  // it inert. The last card's id finds a stand-in when the element that opened
  // the sheet is gone, e.g. a live update moved the card to another column.
  const closeRef = useRef<HTMLButtonElement | null>(null)
  const lastTaskId = useRef<string | null>(null)
  useEffect(() => {
    if (task) lastTaskId.current = task.id
    setUnblockError(null)
  }, [task?.id, task?.status])
  useModalDialog({
    open,
    panelRef: sheetRef,
    initialFocusRef: closeRef,
    onClose,
    fallbackFocus: () =>
      lastTaskId.current === null
        ? null
        : document.querySelector<HTMLElement>(`[data-id="${CSS.escape(lastTaskId.current)}"]`),
  })

  async function handleUnblock() {
    if (!task) return
    setUnblocking(true)
    setUnblockError(null)
    try {
      await unblockTask(task.project, task.id, task.version)
    } catch (err) {
      if (err instanceof ConflictError) {
        setUnblockError(`Conflict: card advanced to v${err.currentVersion}. Refresh and try again.`)
      } else {
        setUnblockError(err instanceof Error ? err.message : 'Failed to unblock card')
      }
    } finally {
      setUnblocking(false)
    }
  }

  // v2.11.0 (opt-operator-assignment): a privileged token can assign a card to a
  // named agent (or release it). Reuses the sheet's Agent ID field as the target.
  async function handleAssign(release: boolean) {
    if (!task) return
    setAssigning(true)
    setAssignError(null)
    try {
      const target = release ? null : agentId.trim() || 'Human'
      await assignTask(task.id, target, { project: task.project, expected_version: task.version })
    } catch (err) {
      setAssignError(err instanceof Error ? err.message : 'Failed to assign')
    } finally {
      setAssigning(false)
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (!task || !message.trim()) return

    setSubmitting(true)
    setError(null)
    try {
      await appendLog(task.id, agentId.trim() || 'Human', message.trim(), { project: task.project })
      setMessage('')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to submit log')
    } finally {
      setSubmitting(false)
    }
  }

  // v2.5.0: the discussion composer shares the sheet's single Agent ID field.
  async function handleComment(e: React.FormEvent) {
    e.preventDefault()
    if (!task || !commentText.trim()) return

    setCommenting(true)
    setCommentError(null)
    try {
      await addComment(task.id, agentId.trim() || 'Human', commentText.trim(), { project: task.project })
      setCommentText('')
    } catch (err) {
      setCommentError(err instanceof Error ? err.message : 'Failed to post comment')
    } finally {
      setCommenting(false)
    }
  }

  // The comment composer, the log composer (with its Agent ID field) and the
  // Assignment block are hidden at the owner's request ("Hidden completely"):
  // agents write comments and logs through the API, and in a browser without a
  // token these forms only produced 401s. Their JSX is commented out below, not
  // deleted; the handlers, state and api.ts calls are kept so restoring them is
  // only an un-comment. While hidden, `void` keeps what only the JSX read
  // referenced (noUnusedLocals); drop these lines when restoring.
  void handleAssign
  void handleSubmit
  void handleComment
  void setAgentId
  void submitting
  void commenting
  void error
  void commentError
  void assigning
  void assignError

  return (
    <>
      <div
        className={[
          'fixed inset-0 z-40 bg-black/40 dark:bg-black/60 transition-opacity',
          open ? 'opacity-100 pointer-events-auto' : 'pointer-events-none opacity-0',
        ].join(' ')}
        data-testid="task-sheet-backdrop"
        onClick={handleBackdropClick}
      />

      {/* pt safe-area (v3.2.4): the shell can now sit behind the status bar
          (viewport-fit=cover), so this top-0 sheet keeps its header clear. */}
      <aside
        ref={sheetRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="task-sheet-id task-sheet-title"
        // Closed: out of the tab order and the a11y tree at once, as in
        // BugReportDialog.
        inert={!open ? true : undefined}
        className={[
          'fixed right-0 top-0 z-50 flex h-screen w-full max-w-md flex-col pt-[env(safe-area-inset-top,0px)]',
          'border-l border-line bg-surface transition-transform duration-200',
          'overflow-y-auto overscroll-contain',
          open ? 'translate-x-0' : 'translate-x-full',
        ].join(' ')}
        style={guardStyle}
      >
        {task && (
          <>
            <div className="flex shrink-0 items-start justify-between gap-3 border-b border-line p-4">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 mb-1.5">
                  {/* Identifier, not prose — one line, ellipsised, full value in
                      the tooltip. Same reasoning as TaskCard's header id. */}
                  <span
                    id="task-sheet-id"
                    className="min-w-0 truncate font-mono text-xs tabular-nums text-ink tracking-wider"
                    title={task.id}
                  >
                    {task.id}
                  </span>
                </div>
                <h2 id="task-sheet-title" className="text-base font-semibold leading-snug text-ink break-words [overflow-wrap:anywhere]">
                  {decodeStored(task.title)}
                </h2>
                <div className="mt-2.5 flex flex-wrap items-center gap-1.5 text-[10px]">
                  <span
                    className={`border px-1.5 py-0.5 font-mono uppercase tracking-wider ${PRIORITY_BADGE[normalizePriority(task.priority)]}`}
                  >
                    {task.priority}
                  </span>
                  <StatusBadge status={task.status} />
                  {task.project && (
                    <span
                      className="min-w-0 max-w-[12rem] truncate border border-line bg-muted-bg px-1.5 py-0.5 font-sans text-[11px] leading-4 text-muted"
                      title={`Project: ${task.project}`}
                    >
                      {task.project}
                    </span>
                  )}
                  {task.milestone && (
                    <span
                      className="min-w-0 max-w-[12rem] truncate border border-live bg-live-bg px-1.5 py-0.5 font-sans text-[11px] leading-4 text-live"
                      title={`Milestone: ${task.milestone}`}
                    >
                      ◇ {task.milestone}
                    </span>
                  )}
                  {task.assigned_agent && (
                    <span
                      className="min-w-0 max-w-[14rem] truncate border border-line bg-muted-bg px-1.5 py-0.5 font-sans text-[11px] leading-4 text-ink tabular-nums"
                      title={task.assigned_agent}
                    >
                      {task.assigned_agent}
                    </span>
                  )}
                </div>
              </div>
              <button
                ref={closeRef}
                onClick={onClose}
                aria-label="Close"
                className="p-1 font-mono text-xs text-muted hover:text-ink transition-colors pointer-coarse:min-h-11 pointer-coarse:min-w-11 pointer-coarse:flex pointer-coarse:items-center pointer-coarse:justify-center"
              >
                ✕
              </button>
            </div>

            {/* With the composers hidden this region is the sheet's lowest element,
                so it carries the safe-area bottom padding the log composer had
                (v3.2.3, GH #103) to clear iOS Safari's floating toolbar. */}
            <div className="min-h-[160px] flex-1 overflow-y-auto p-4 pb-[calc(1rem_+_env(safe-area-inset-bottom))] space-y-4">
              <section>
                <h3 className="font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-muted">
                  Description
                </h3>
                <p className="mt-1.5 whitespace-pre-wrap text-sm leading-relaxed text-ink break-words [overflow-wrap:anywhere]">
                  {decodeStored(task.description) || 'No description provided.'}
                </p>
              </section>

              {isBlocked && (
                <section data-testid="blocked-breaker-section" className="border border-line bg-muted-bg/50 p-3 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-muted">
                      Blocked State
                    </h3>
                    {blockKindLabel && (
                      <span
                        data-testid="sheet-block-kind-badge"
                        className={`border px-1.5 py-0.5 font-sans text-[11px] leading-4 ${isBlockEscalated ? 'border-fail bg-fail-bg text-fail' : 'border-warn bg-warn-bg text-warn'}`}
                      >
                        {blockKindLabel}
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-x-4 gap-y-1 font-mono text-[11px] tabular-nums text-muted">
                    <span>consecutive reclaims: <span className="text-ink">{consecutiveReclaims}</span></span>
                    <span>recurrences: <span className="text-ink">{blockRecurrences}</span></span>
                    {task.max_retries != null && (
                      <span>max retries: <span className="text-ink">{task.max_retries}</span></span>
                    )}
                  </div>
                  {isBlockEscalated && (
                    <p
                      data-testid="block-escalated-notice"
                      className="border border-fail bg-fail-bg px-2 py-1 font-sans text-[11px] leading-snug text-fail"
                    >
                      Escalated after repeated blocks or reclaims. Operator review recommended before retrying.
                    </p>
                  )}
                  {canUnblock && (
                    <div className="pt-1">
                      <button
                        type="button"
                        data-testid="unblock-button"
                        onClick={handleUnblock}
                        disabled={unblocking}
                        className="border border-line bg-surface px-2.5 py-1 font-mono text-[11px] uppercase tracking-wider text-ink transition-colors hover:bg-muted-bg active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40 pointer-coarse:min-h-11"
                      >
                        {unblocking ? 'Unblocking…' : 'Unblock → Ready'}
                      </button>
                      {unblockError && (
                        <p className="mt-1.5 font-mono text-[11px] text-fail break-words [overflow-wrap:anywhere]">
                          {unblockError}
                        </p>
                      )}
                    </div>
                  )}
                </section>
              )}

              {task.stage_owners && Object.keys(task.stage_owners).length > 0 && (
                <section>
                  <h3 className="font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-muted">
                    Stage Owners
                  </h3>
                  <p
                    className="mt-1.5 min-w-0 truncate font-mono text-[11px] text-muted"
                    title={formatStageOwners(task.stage_owners)}
                  >
                    {formatStageOwners(task.stage_owners)}
                  </p>
                </section>
              )}

              {/* Assignment block hidden at the owner's request ("Hidden
                  completely"), on every viewport and for every browser: it is a
                  human write control like the composers, and its target is the
                  Agent ID field in the (also hidden) log composer. Kept, not
                  deleted; handleAssign and assignTask stay. To restore,
                  un-comment this section together with the composers below and
                  drop the `void` lines above the return.
                  v2.11.0 (opt-operator-assignment): operator assignment. The
                  target agent is the sheet's single Agent ID field below.
              <section>
                <h3 className="font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-muted">
                  Assignment
                </h3>
                <p className="mt-1.5 text-[11px] leading-snug text-muted">
                  A privileged token can assign this card to the Agent ID below, or release it.
                </p>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => handleAssign(false)}
                    disabled={assigning}
                    className="border border-line bg-muted-bg px-2.5 py-1 font-mono text-[11px] uppercase tracking-wider text-ink transition-colors hover:bg-line/40 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40 pointer-coarse:min-h-11"
                  >
                    {assigning ? 'Assigning…' : 'Assign'}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleAssign(true)}
                    disabled={assigning || !task.assigned_agent}
                    className="border border-line bg-surface px-2.5 py-1 font-mono text-[11px] uppercase tracking-wider text-muted transition-colors hover:text-ink active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40 pointer-coarse:min-h-11"
                  >
                    Release
                  </button>
                </div>
                {assignError && (
                  <p className="mt-1.5 font-mono text-[11px] text-fail break-words [overflow-wrap:anywhere]">
                    {assignError}
                  </p>
                )}
              </section>
              */}

              {task.metadata && Object.keys(task.metadata).length > 0 && (
                <section>
                  <h3 className="font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-muted">
                    Metadata
                  </h3>
                  <pre className="mt-1.5 max-h-48 overflow-auto border border-line bg-muted-bg p-2.5 font-mono text-xs tabular-nums text-ink">
                    {JSON.stringify(task.metadata, null, 2)}
                  </pre>
                </section>
              )}

              {/* v2.5.0: discussion thread — human conversation, kept separate
                  from the machine audit trail below. Oldest first, like the log. */}
              <section>
                <div className="flex items-center justify-between">
                  <h3 className="font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-muted">
                    Comments
                  </h3>
                  <span className="font-mono text-[10px] tabular-nums text-muted">
                    {(task.comments?.length ?? 0)} {(task.comments?.length ?? 0) === 1 ? 'comment' : 'comments'}
                  </span>
                </div>
                <div className="mt-2 space-y-2">
                  {[...(task.comments ?? [])]
                    .sort(
                      (a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime(),
                    )
                    .map((comment, i) => (
                      <div
                        key={`${comment.timestamp}-${i}`}
                        className="border border-line bg-muted-bg/50 p-2.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span
                            data-testid="comment-actor"
                            className="min-w-0 truncate border border-line bg-surface px-1.5 py-0.5 font-sans text-[11px] leading-4 text-ink"
                            title={comment.agent_id}
                          >
                            {comment.agent_id}
                          </span>
                          <span className="shrink-0 font-mono text-[10px] tabular-nums text-ink">
                            {formatTimestamp(comment.timestamp)}
                          </span>
                        </div>
                        <p className="mt-1.5 text-xs leading-relaxed text-ink whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
                          {decodeStored(comment.message)}
                        </p>
                      </div>
                    ))}
                  {(task.comments?.length ?? 0) === 0 && (
                    <p className="font-mono text-xs text-muted py-2">No comments yet.</p>
                  )}
                </div>
              </section>

              <section>
                <div className="flex items-center justify-between">
                  <h3 className="font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-muted">
                    Agent Log
                  </h3>
                  <span className="font-mono text-[10px] tabular-nums text-muted">
                    {task.agent_logs.length} {task.agent_logs.length === 1 ? 'entry' : 'entries'}
                  </span>
                </div>
                <div className="mt-2 space-y-2">
                  {/* Oldest first — the log is a narrative; entries are appended
                      chronologically, so reading order matches writing order. */}
                  {[...task.agent_logs]
                    .sort(
                      (a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime(),
                    )
                    .map((log, i) => (
                      <div
                        key={`${log.timestamp}-${i}`}
                        className="border border-line bg-surface p-2.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          {/* Same flex-squash hazard: an identifier in a
                              justify-between row. min-w-0 + truncate keeps it one
                              line; the timestamp is pinned so it can't be squeezed. */}
                          <span
                            data-testid="log-actor"
                            className="min-w-0 truncate border border-line bg-muted-bg px-1.5 py-0.5 font-sans text-[11px] leading-4 text-ink"
                            title={log.agent_id}
                          >
                            {log.agent_id}
                          </span>
                          <span className="shrink-0 font-mono text-[10px] tabular-nums text-ink">
                            {formatTimestamp(log.timestamp)}
                          </span>
                        </div>
                        <p className="mt-1.5 text-xs leading-relaxed text-ink whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
                          {decodeStored(log.message)}
                        </p>
                      </div>
                    ))}
                  {task.agent_logs.length === 0 && (
                    <p className="font-mono text-xs text-muted py-2">No log entries yet.</p>
                  )}
                </div>
              </section>
            </div>

            {/* Comment composer and log composer hidden at the owner's request
                ("Hidden completely"), on every viewport and for every browser:
                agents post comments and log entries through the API. Kept, not
                deleted; handleComment / handleSubmit and the api.ts calls stay.
                To restore, un-comment both forms (and the Assignment section
                above), drop the `void` lines above the return, and move the
                safe-area bottom padding back from the content region to the log
                composer.
                v2.5.0: discussion composer. Shares the sheet's single Agent ID
                input (one "who am I" field for both composers).
            <form
              onSubmit={handleComment}
              className="shrink-0 space-y-2 border-t border-line bg-surface p-4 pb-2"
            >
              <textarea
                value={commentText}
                onChange={(e) => setCommentText(e.target.value)}
                placeholder="Add a comment..."
                rows={2}
                className="w-full resize-none border border-line bg-bg px-2.5 py-1.5 text-xs text-ink placeholder:text-muted focus:border-ink"
              />
              {commentError && <p className="font-mono text-xs text-fail break-words [overflow-wrap:anywhere]">{commentError}</p>}
              <button
                type="submit"
                disabled={commenting || !commentText.trim()}
                className="w-full border border-line bg-muted-bg px-3 py-1.5 font-mono text-xs font-medium uppercase tracking-wider text-ink transition-colors hover:bg-line/40 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40"
              >
                {commenting ? 'Posting…' : 'Post comment'}
              </button>
            </form>

            <form
              onSubmit={handleSubmit}
              // v3.2.3 (GH #103 follow-up, round 1): matches BugReportDialog's
              // pinned-footer safe-area padding — this is the sheet's lowest
              // fixed element, so it needs the same clearance above iOS
              // Safari's floating bottom toolbar.
              className="shrink-0 space-y-2 border-t border-line p-4 pb-[calc(1rem_+_env(safe-area-inset-bottom))] bg-surface"
            >
              <input
                type="text"
                value={agentId}
                onChange={(e) => setAgentId(e.target.value)}
                placeholder="Agent ID"
                title="Also the target for Assign / Release"
                className="w-full border border-line bg-bg px-2.5 py-1.5 font-mono text-xs text-ink placeholder:text-muted focus:border-ink"
              />
              <textarea
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                placeholder="Add a log message..."
                rows={3}
                className="w-full resize-none border border-line bg-bg px-2.5 py-1.5 text-xs text-ink placeholder:text-muted focus:border-ink"
              />
              {error && <p className="font-mono text-xs text-fail break-words [overflow-wrap:anywhere]">{error}</p>}
              <button
                type="submit"
                disabled={submitting || !message.trim()}
                className="w-full bg-ink text-bg px-3 py-2 font-mono text-xs font-medium uppercase tracking-wider transition-opacity hover:opacity-85 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40"
              >
                {submitting ? 'Submitting…' : 'Add log entry'}
              </button>
            </form>
            */}
          </>
        )}
      </aside>
    </>
  )
}
