import type { Task } from '../types'

/**
 * v3.22.0: the card chip for harness attribution, e.g. "codex · builder".
 * Built from `last_actor` (the most recent caller-attributed write). Returns
 * null when the card carries no harness — cards older than 3.22.0 have no
 * `last_actor` at all, and a write from a caller that declared no harness
 * leaves `last_actor.harness` null — so those cards render no chip.
 */
export function harnessChipLabel(task: Pick<Task, 'last_actor'>): string | null {
  const actor = task.last_actor
  if (!actor || typeof actor !== 'object') return null
  const harness = typeof actor.harness === 'string' ? actor.harness.trim() : ''
  if (!harness) return null
  const role = typeof actor.role === 'string' ? actor.role.trim() : ''
  return role ? `${harness} · ${role}` : harness
}

/** Tooltip for the chip: who, in which role, from which harness. */
export function harnessChipTitle(task: Pick<Task, 'last_actor'>): string {
  const actor = task.last_actor
  if (!actor) return ''
  const parts = [`Last actor: ${actor.agent_id || 'unknown'}`]
  if (actor.role) parts.push(`role ${actor.role}`)
  if (actor.harness) parts.push(`harness ${actor.harness}`)
  return parts.join(', ')
}
