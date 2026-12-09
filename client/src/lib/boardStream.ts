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
