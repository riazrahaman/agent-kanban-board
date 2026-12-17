import type { Task } from '../types'

export type BoardStreamSnapshot = {
  project: string
  authEpoch: number
}

/** A connection is usable once it delivers a snapshot for the current subscription. */
export function hasCurrentBoardSnapshot(
  snapshot: BoardStreamSnapshot | null,
  project: string,
  authEpoch: number,
): boolean {
  return snapshot?.project === project && snapshot.authEpoch === authEpoch
}

/** Derives `useClaimCoordinator`'s stream-readiness flags from App state. */
export function coordinatorStreamFlags(
  loading: boolean,
  snapshot: BoardStreamSnapshot | null,
  project: string,
  authEpoch: number,
): { ready: boolean; streamUp: boolean } {
  return {
    ready: !loading,
    streamUp: hasCurrentBoardSnapshot(snapshot, project, authEpoch),
  }
}

export type BoardStreamHandlersDeps = {
  project: string
  authEpoch: number
  isCancelled: () => boolean
  setTasks: (tasks: Task[]) => void
  setLoading: (loading: boolean) => void
  setStreamSnapshot: (snapshot: BoardStreamSnapshot | null) => void
  setStreamError: (error: string | null) => void
}

/** Builds the `subscribeToBoard` callbacks so App's snapshot/error wiring can be unit-tested. */
export function createBoardStreamHandlers(deps: BoardStreamHandlersDeps) {
  return {
    onTasks: (fresh: Task[]) => {
      if (deps.isCancelled()) return
      deps.setTasks(fresh)
      deps.setLoading(false)
      deps.setStreamSnapshot({ project: deps.project, authEpoch: deps.authEpoch })
      deps.setStreamError(null)
    },
    onConnectionChange: (up: boolean) => {
      // The socket can open before the new subscription has sent its snapshot.
      if (!deps.isCancelled() && !up) deps.setStreamSnapshot(null)
    },
    onError: (reason: string) => {
      if (!deps.isCancelled()) deps.setStreamError(formatStreamError(reason))
    },
  }
}

/** Maps a raw stream disconnect reason into a short header status label. */
export function formatStreamError(reason: string): string {
  if (!reason || reason === 'stream_disconnected' || reason === 'stream_ticket_failed') {
    return 'stream reconnecting'
  }
  return reason
}

/** Formats the header `claim:` label so a stream pause shows a reason instead of a bare dash. */
export function formatClaimHeaderSummary(
  coordinator: { lastClaimedId: string | null; lastError: string | null },
  streamError: string | null,
): string {
  const details = [streamError, coordinator.lastError].filter(Boolean)
  if (coordinator.lastClaimedId) {
    return details.length > 0
      ? `${coordinator.lastClaimedId} · ${details.join(' · ')}`
      : coordinator.lastClaimedId
  }
  return details.length > 0 ? details.join(' · ') : '—'
}
