import type { Task } from '../types'
import { normalizePriority } from '../priority'
import { deriveOwnership, type SeverityFilter } from './ownership'

export type FilterCriteria = {
  search: string
  priority: string
  assignee: string
  severity: SeverityFilter[]
  /** v3.22.0: harness filter ('all' or absent = no filter). */
  harness?: string
}

/**
 * v3.22.0: does a card involve `harness`? Same rule as the server's
 * `GET /api/tasks?harness=`: any stage entered from it, or the last actor's.
 */
export function taskHasHarness(task: Task, harness: string): boolean {
  const wanted = harness.trim().toLowerCase()
  if (!wanted) return false
  if (task.last_actor?.harness === wanted) return true
  const map = task.stage_harnesses
  if (map && typeof map === 'object') {
    for (const value of Object.values(map)) {
      if (value === wanted) return true
    }
  }
  return false
}

/** Every harness named on any card, sorted (drives the harness select). */
export function collectHarnesses(tasks: Task[]): string[] {
  const set = new Set<string>()
  for (const task of tasks) {
    if (typeof task.last_actor?.harness === 'string' && task.last_actor.harness) set.add(task.last_actor.harness)
    const map = task.stage_harnesses
    if (map && typeof map === 'object') {
      for (const value of Object.values(map)) {
        if (typeof value === 'string' && value) set.add(value)
      }
    }
  }
  return Array.from(set).sort()
}

/** True when any filter narrows the board (drives Reset and "X of Y tasks"). */
export function isFilterActive(criteria: FilterCriteria): boolean {
  return (
    criteria.search.trim() !== '' ||
    criteria.priority !== 'all' ||
    criteria.assignee !== 'all' ||
    (criteria.severity ?? []).length > 0 ||
    (criteria.harness ?? 'all') !== 'all'
  )
}

export function filterTasks(tasks: Task[], criteria: FilterCriteria): Task[] {
  const searchLower = criteria.search.trim().toLowerCase()
  const priorityFilter = criteria.priority.trim().toLowerCase()
  const assigneeFilter = criteria.assignee.trim().toLowerCase()
  const severityFilter = criteria.severity ?? []
  const harnessFilter = (criteria.harness ?? 'all').trim().toLowerCase()
  const harnessActive = harnessFilter !== '' && harnessFilter !== 'all'

  if (!searchLower && !priorityFilter && !assigneeFilter && severityFilter.length === 0 && !harnessActive) {
    return tasks
  }

  return tasks.filter((task) => {
    // 1. Search filter: matches task id, title, description, branch, assigned_agent, or project
    if (searchLower) {
      const idMatch = task.id.toLowerCase().includes(searchLower)
      const projectMatch = (task.project || '').toLowerCase().includes(searchLower)
      const titleMatch = (task.title || '').toLowerCase().includes(searchLower)
      const descMatch = (task.description || '').toLowerCase().includes(searchLower)
      const branchMatch = (task.branch || '').toLowerCase().includes(searchLower)
      const agentMatch = (task.assigned_agent || '').toLowerCase().includes(searchLower)
      if (!idMatch && !titleMatch && !descMatch && !branchMatch && !agentMatch && !projectMatch) {
        return false
      }
    }

    // 2. Priority filter
    if (priorityFilter && priorityFilter !== 'all') {
      const taskPriority = normalizePriority(task.priority).toLowerCase()
      const rawPriority = (task.priority || '').toLowerCase()
      if (taskPriority !== priorityFilter && rawPriority !== priorityFilter) {
        return false
      }
    }

    // 3. Assignee filter
    if (assigneeFilter && assigneeFilter !== 'all') {
      if (assigneeFilter === 'unassigned') {
        if (task.assigned_agent) return false
      } else {
        if (!task.assigned_agent || task.assigned_agent.toLowerCase() !== assigneeFilter) {
          return false
        }
      }
    }

    // 4. Solo-run severity filter (multi-select; empty means show all)
    if (severityFilter.length > 0) {
      const taskSeverity = deriveOwnership(task.stage_owners).severity
      if (taskSeverity === 'none' || !severityFilter.includes(taskSeverity)) {
        return false
      }
    }

    // 5. v3.22.0 harness filter
    if (harnessActive && !taskHasHarness(task, harnessFilter)) {
      return false
    }

    return true
  })
}
