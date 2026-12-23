export type TaskStatus =
  | 'BACKLOG'
  | 'READY'
  | 'PLANNING'
  | 'IN_PROGRESS'
  | 'IN_REVIEW'
  | 'VALIDATION'
  | 'READY_TO_SHIP'
  | 'DONE'
  | 'BLOCKED'
  | 'UNKNOWN'
  | 'ISSUES'
  | 'BUILDING'
  | 'IN_TEST'
  | 'backlog'
  | 'ready'
  | 'planning'
  | 'in_progress'
  | 'in_review'
  | 'validation'
  | 'ready_to_ship'
  | 'todo'
  | 'building'
  | 'in_test'
  | 'blocked'
  | 'done'

export type TaskPriority = 'low' | 'medium' | 'high'

export type AgentLog = {
  timestamp: string
  message: string
  agent_id: string
  /** v3.22.0: the writer's role and validated harness (absent on older entries). */
  role?: string | null
  harness?: string | null
}

/** v3.22.0: the most recent caller-attributed write on a card. */
export type LastActor = {
  agent_id: string | null
  role: string | null
  harness: string | null
}

/** v2.5.0 — a human/agent comment on a card's discussion thread. */
export type Comment = {
  timestamp: string
  message: string
  agent_id: string
  /** v3.22.1: the commenter's role and validated harness (absent on older entries). */
  role?: string | null
  harness?: string | null
}

export type Task = {
  id: string
  project: string
  workspace_id?: string        // input alias only; not persisted
  title: string
  description: string
  status: TaskStatus
  priority: TaskPriority
  assigned_agent: string | null
  stage_owners?: Record<string, string>
  /** v3.22.0: harness that entered each stage (absent on cards older than 3.22.0). */
  stage_harnesses?: Record<string, string>
  /** v3.22.0: who/which role/which harness last acted on the card. */
  last_actor?: LastActor | null
  agent_logs: AgentLog[]
  comments?: Comment[]         // v2.5.0: discussion thread (separate from agent_logs)
  branch?: string
  milestone?: string | null    // v2.11.0: optional grouping label (opt-milestones)
  depends_on?: string[]
  round?: number
  issues?: string[]
  created_at?: string
  completed_at?: string
  archived_at?: string
  updated?: string
  metadata: Record<string, unknown>
  version: number               // §2.6: monotonically increasing CAS guard, starts at 1
  expected_version?: number     // input guard only; supplied to mutations, never persisted
  claim_expires_at?: string | null  // §2.4: ISO-8601 lease deadline; null/absent = unclaimed
  claim_lease_ms?: number | null    // v2.12.0: this card's lease window (ms); null = server default
  last_progress_at?: string | null  // v2.12.1: last claim/log/PATCH on THIS card (distinct from lease renewal)
  reclaim_count?: number        // §2.4: reaper reclaim count, seeds 0
  stall_deadline_at?: string | null // v3.25.0: ISO-8601 time the stall reaper returns this card to READY; null outside IN_PROGRESS/PLANNING, absent on older servers
  stall_window_ms?: number | null   // v3.25.0: stall window (ms) behind stall_deadline_at; absent = server default (30 min)
  waiting_until?: string | null     // v3.29.0: ISO-8601 end of a holder-declared wait (null = none/ended); extends stall_deadline_at, never the lease
  waiting_reason?: string | null    // v3.29.0: the holder's wait reason (escaped); withheld from summary readers
  lease_window_ms?: number | null   // v3.29.0: effective lease window behind claim_expires_at (null when unleased)
  claim_id?: string | null          // v3.29.1: server-issued id of the current claim (fresh per claim/assign/hand-off; null when unheld)
  block_kind?: 'dependency' | 'needs_input' | 'capability' | 'transient' | 'scheduled' | null
  consecutive_reclaims?: number
  block_recurrences?: number
  block_escalated?: boolean
  max_retries?: number | null
  /**
   * Master password: true when the server withheld this card's details
   * (description, agent log, comments, metadata) from this reader. `activity`
   * then carries the who/when of the latest log entries, without their text.
   */
  details_locked?: boolean
  activity?: Array<{ timestamp: string | null; agent_id: string | null; role?: string | null; harness?: string | null }>
}

export type ProjectSummary = {
  project: string
  task_count: number
  done_count: number
  live_count: number
  archived_count: number
  updated?: string
}

/** §2.9 — per-project (or aggregate) observability figures. */
export type CycleTimeSummary = {
  count: number
  mean_ms: number | null
  median_ms: number | null
  p90_ms: number | null
  min_ms: number | null
  max_ms: number | null
}

export type ProjectMetrics = {
  /** null on the portfolio aggregate row. */
  project: string | null
  task_count: number
  live_count: number
  archived_count: number
  /** DONE on the live board — agrees with ProjectSummary.done_count. */
  done_count: number
  /** All work ever finished, archived rows included. */
  completed_count: number
  by_status: Record<string, number>
  cycle_time: CycleTimeSummary
  reclaim_count: number
  reclaimed_task_count: number
  active_agents: string[]
  active_agent_count: number
  /** `conflicts` is counted since `since` — it has no durable source. */
  claim_contention: { conflicts: number; since: string }
}

export type MetricsResponse = {
  generated_at: string
  scope: string | null
  projects: ProjectMetrics[]
  aggregate: ProjectMetrics & { project_count: number }
}

/** v2.11.0 (opt-milestones) — a per-goal rollup from GET /api/milestones. */
export type MilestoneSummary = {
  milestone: string
  project: string
  total: number
  done: number
  progress: number
  by_status: Record<string, number>
}
