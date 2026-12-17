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
