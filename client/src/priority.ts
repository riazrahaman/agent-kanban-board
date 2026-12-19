import type { TaskPriority } from './types'

// The backend issues priorities as the triage scheme (P0-critical, P1-high,
// P2-medium, P3-low) as well as the plain high/medium/low. A card whose priority
// is not in PRIORITY_STYLES would yield `undefined` and throw on `style.label`,
// unmounting the whole board. Normalize any value to a known key and fall back to
// 'medium' so an unmapped priority can never crash a render.
const PRIORITY_RANK: Record<string, TaskPriority> = {
  high: 'high',
  medium: 'medium',
  low: 'low',
  'P0-critical': 'high',
  P0: 'high',
  'P1-high': 'high',
  P1: 'high',
  'P2-medium': 'medium',
  P2: 'medium',
  'P3-low': 'low',
  P3: 'low',
}

export function normalizePriority(raw: string | null | undefined): TaskPriority {
  return (raw && PRIORITY_RANK[raw]) || 'medium'
}

// Design hybrid R2: the strong red (fail/down) is reserved for exceptions
// (BLOCKED, stalled, errors). HIGH is importance, so it takes the softer warm
// --prio accent and is the only warm priority; medium is a plain ink chip and
// low is muted. The card and the task sheet both read this one map.
export const PRIORITY_BADGE: Record<TaskPriority, string> = {
  high: 'bg-prio-bg text-prio border-prio/50 font-semibold',
  medium: 'bg-muted-bg text-ink border-line',
  low: 'bg-muted-bg text-muted border-line',
}

/** The card's right-edge mark for a HIGH card (non-text, >= 3:1). */
export const PRIORITY_HIGH_EDGE = 'border-r-2 border-r-prio'

export function priorityBadgeClass(priority: string | null | undefined): string {
  return PRIORITY_BADGE[normalizePriority(priority)]
}

export const PRIORITY_WEIGHT: Record<TaskPriority, number> = {
  high: 0,
  medium: 1,
  low: 2,
}
