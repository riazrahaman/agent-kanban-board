import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { ProjectSummary, Task } from './types'
import { getBugReportConfig, getDetailStatus, getHealth, getProjects, getSettings, requestUnlock, saveSettings, SettingsSaveError, subscribeToBoard } from './api'
import { driftChip } from './lib/deployDrift'
import type { DeployDrift } from './lib/deployDrift'
import type { DiffEvent } from './api'
import type { ColumnColors } from './lib/columnColors'
import { readStoredColumnColors, writeStoredColumnColors } from './lib/columnColors'
import {
  readStoredFilters,
  writeStoredFilters,
  resetStoredFilters,
  readStoredShowMetrics,
  writeStoredShowMetrics,
  readStoredView,
  resolveVisibleView,
  writeStoredView,
  readStoredRailOpen,
  writeStoredRailOpen,
  readStoredHeaderOpen,
  writeStoredHeaderOpen,
  DESKTOP_HEADER_QUERY,
  METRICS_TOGGLE_HIDDEN,
} from './lib/uiSettings'
import {
  isDark,
  modeLabel,
  nextMode,
  parseStoredMode,
  resolveMode,
  themeToggleTitle,
  THEME_STORAGE_KEY,
  type ThemeMode,
} from './lib/theme'
import Board from './components/Board'
import BrandMark from './components/BrandMark'
import BoardFilters from './components/BoardFilters'
import About from './components/About'
import Portfolio from './components/Portfolio'
import MetricsDashboard from './components/MetricsDashboard'
import ProjectPicker from './components/ProjectPicker'
import SignalRail from './components/SignalRail'
import TaskSheet from './components/TaskSheet'
import BugReportDialog from './components/BugReportDialog'
import AskDrawer from './components/AskDrawer'
import HeaderHelp from './components/HeaderHelp'
import ErrorBoundary from './components/ErrorBoundary'
import { getAskConfig, readStoredAskPass, type AskConfig } from './lib/ask'
import { useClaimCoordinator } from './lib/useClaimCoordinator'
import {
  coordinatorStreamFlags,
  createBoardStreamHandlers,
  formatClaimHeaderSummary,
  type BoardStreamSnapshot,
} from './lib/boardStream'
import { useVisitCount } from './lib/useVisitCount'
import { agentBindingLabels, bindableAgentId, canonicalAgentId, readStoredToken, writeStoredToken } from './lib/authToken'
import { boardDetailsLocked, colourRefusedMessage, isDetailsLocked, lockIndicator, openKeyFor, readStoredUnlock, UNRECOGNISED_NOTE, writeStoredUnlock, type DetailStatus, type StoredUnlock } from './lib/detailLock'
import { filterTasks, isFilterActive, collectHarnesses } from './lib/filterTasks'
import type { SeverityFilter } from './lib/ownership'
import { useDocumentScrollLock } from './lib/scrollLock'
import { useMediaQuery } from './lib/useMediaQuery'
import { readStoredSort, sortTasks, writeStoredSort, type BoardSort } from './lib/boardSort'

/** Sentinel for "every project" in the switcher; '' is not a valid project id. */
const ALL_PROJECTS = ''

/**
 * Deep-link support: a `?project=<id>` query (as sent in reclaim alert links)
 * wins over the last-used scope, so opening an alert lands on the board already
 * scoped to that task's project. Falls back to the persisted scope, then to
 * "all projects". The stale-scope recovery below still runs, so a link to a
 * project that no longer exists resets cleanly instead of showing an empty board.
 */
function initialProject(): string {
  if (typeof window === 'undefined') return ALL_PROJECTS
  try {
    const fromUrl = new URLSearchParams(window.location.search).get('project')
    if (fromUrl) return fromUrl
  } catch {
    // Malformed/unavailable URL — fall through to the persisted scope.
  }
  return localStorage.getItem('kanban.project') ?? ALL_PROJECTS
}

export default function App() {
   const [tasks, setTasks] = useState<Task[]>([])
    const [openTaskId, setOpenTaskId] = useState<string | null>(null)
    const [loading, setLoading] = useState(true)
    const [error, setError] = useState<string | null>(null)
    const [streamSnapshot, setStreamSnapshot] = useState<BoardStreamSnapshot | null>(null)
    const [streamError, setStreamError] = useState<string | null>(null)

     // §2.10: which board is shown, and whether we are on the portfolio view.
    const [project, setProject] = useState<string>(initialProject)
    // The Portfolio tab is hidden (see the tab group below), so a browser whose
    // stored/deep-linked view is 'portfolio' is coerced to the board instead of
    // being stranded on a view with no tab.
    const [view, setView] = useState<'board' | 'portfolio' | 'about'>(() => resolveVisibleView(readStoredView()))
    const [projects, setProjects] = useState<ProjectSummary[]>([])
    // True once the (unscoped) project list has settled, so the stale-scope
    // recovery below never fires against an empty, not-yet-loaded list.
    const [projectsLoaded, setProjectsLoaded] = useState(false)
    // Phones hide the signal rail to leave room for the board; this control
    // lets it slide in as an overlay on demand. Desktop ignores it (rail is
    // always docked from md up).
    const [railOpen, setRailOpen] = useState<boolean>(() => readStoredRailOpen())
  // v2.9.1: on phones the header's secondary controls collapse behind a "⋯"
  // disclosure. Left expanded they wrapped to ~8 rows and ate most of the
  // viewport, squeezing the board to an unusable sliver (see
  // mobile-rendering-issues.md Issue 1). Persisted in localStorage (v3.2.2).
  const [headerOpen, setHeaderOpen] = useState<boolean>(() => readStoredHeaderOpen())
    // Deployed server version, shown in the header so operators can tell at a
    // glance which build is live. Sourced from /api/health (server/package.json).
    const [version, setVersion] = useState<string | null>(null)
    // v3.9.5: is that version the newest release? Polled with the version (the
    // header chip renders ONLY when something is wrong — see driftChip()).
    const [deployDrift, setDeployDrift] = useState<DeployDrift | null>(null)
    // Visit counter runs at the app shell, not inside About: it must count every
    // site load (a board-first visitor may never open the About tab), and the
    // footer label ("Visit count so far") promises site traffic. Passed down to
    // About as props.
    const visit = useVisitCount()

    const selectProject = (next: string) => {
      setProject(next)
      setOpenTaskId(null) // a task sheet from the old scope would be orphaned
      if (typeof window !== 'undefined') {
        if (next) localStorage.setItem('kanban.project', next)
        else localStorage.removeItem('kanban.project')
         }
       }

     // Phase 2.2: an operator can bind this browser to an agent id so the board
    // actively heartbeats + auto-claims on its behalf. Empty = monitor-only.
    // The binding is COMMITTED explicitly (blur or Enter), never per keystroke.
    // Driving the coordinator straight off the input meant typing "builder-1"
    // fired nine auto-claims, eight of them under partial ids ("b", "bu", ...),
    // each one moving a real task to BUILDING with a bogus owner and a live
    // lease. `agentDraft` is what the field shows; `agentId` is what claims.
    // Bound ids are the header-safe form the server sees (an id stored before
    // that is cleaned on load); `agentNote` says when the typed id was changed.
    const initialAgent = canonicalAgentId(
      typeof window === 'undefined' ? '' : localStorage.getItem('kanban.agentId'),
    )
    const [agentId, setAgentId] = useState<string>(initialAgent)
    const [agentDraft, setAgentDraft] = useState<string>(initialAgent)
    const [agentNote, setAgentNote] = useState<string | null>(null)

     // The server rejects every mutation without a token, so the operator supplies
    // one here. Deliberately not a build-time env var: Vite inlines those into the
    // published bundle, which would ship the shared write secret to every visitor.
    const [tokenDraft, setTokenDraft] = useState<string>(() => readStoredToken())
    const [tokenSaved, setTokenSaved] = useState<boolean>(() => readStoredToken() !== '')
    // Master password. The same box takes either an API token or the master
    // password, and the browser does not guess which: on commit it asks the
    // server once (POST /api/auth/unlock). The master password is exchanged for
    // a 12-hour unlock token, which is all this browser keeps (localStorage,
    // `kanban.unlock`); the password itself is never stored and the box goes
    // back to showing the API token. A valid board credential is stored as the
    // API token. A value the server recognises as NEITHER (a typo of either one)
    // is not stored at all: the box keeps what was typed and says so.
    const [unlock, setUnlock] = useState<StoredUnlock | null>(() => readStoredUnlock())
    // Bumped whenever the stored credentials change, so the board stream is
    // re-opened (and re-primed) with them: details appear on unlock and go
    // away on lock without a reload.
    const [authEpoch, setAuthEpoch] = useState(0)
    // A short note on the box when the value could not be classified (too many
    // attempts, network). Nothing is stored in that case.
    const [tokenNote, setTokenNote] = useState<string | null>(null)
    const tokenCommitting = useRef(false)
    // The value the server just answered "not recognised" for. The box keeps
    // it so it can be corrected, and the blur that follows Enter must not ask
    // again: every unrecognised value is a strike against the unlock lockout.
    // Cleared as soon as the value is edited.
    const rejectedValue = useRef<string | null>(null)
    const commitToken = async () => {
      const value = tokenDraft.trim()
      if (tokenCommitting.current) return
      if (value !== '' && value === rejectedValue.current) return
      // Unchanged (blur after Enter, or a click away without typing): nothing
      // to verify, and no reason to spend an unlock attempt.
      if (value === readStoredToken()) return
      if (value === '') {
        writeStoredToken('')
        setTokenSaved(false)
        setTokenNote(null)
        setAuthEpoch((n) => n + 1)
        return
      }
      tokenCommitting.current = true
      try {
        const outcome = await requestUnlock(value)
        if (outcome.kind === 'unlocked') {
          writeStoredUnlock(outcome.unlock)
          setUnlock(outcome.unlock)
          setTokenDraft(readStoredToken())
          setTokenNote(null)
          setAuthEpoch((n) => n + 1)
        } else if (outcome.kind === 'token') {
          writeStoredToken(value)
          setTokenSaved(true)
          setTokenNote(null)
          setAuthEpoch((n) => n + 1)
        } else if (outcome.kind === 'unrecognised') {
          // Neither the master password nor a credential this board accepts
          // (most likely a typo). Nothing is stored and nothing is sent as a
          // bearer token; the typed value stays in the box to be corrected.
          rejectedValue.current = value
          setTokenNote(UNRECOGNISED_NOTE)
        } else {
          // Not stored: the value may be the master password, which must never
          // be kept in this browser or sent as a bearer token.
          setTokenNote(
            outcome.kind === 'throttled'
              ? `Too many attempts. Try again in ${Math.max(1, Math.ceil(outcome.retryAfterMs / 1000))}s; nothing was saved.`
              : 'Could not check this value with the server; nothing was saved. Try again.',
          )
        }
      } finally {
        tokenCommitting.current = false
      }
    }
    // A token stored by an earlier build may be one the server never accepted
    // (for example a mistyped master password). Ask once per load: a value the
    // server does not recognise is removed instead of being sent as a bearer
    // token on every request; a stored master password is turned into an
    // unlock. On a throttle or a network failure the stored value is left alone.
    useEffect(() => {
      const stored = readStoredToken()
      if (!stored) return
      let cancelled = false
      requestUnlock(stored).then((outcome) => {
        if (cancelled || readStoredToken() !== stored) return
        if (outcome.kind !== 'unrecognised' && outcome.kind !== 'unlocked') return
        writeStoredToken('')
        setTokenSaved(false)
        setTokenDraft((draft) => (draft.trim() === stored ? '' : draft))
        if (outcome.kind === 'unlocked') {
          writeStoredUnlock(outcome.unlock)
          setUnlock(outcome.unlock)
        } else {
          setTokenNote('The saved token is not recognised by this board and was removed from this browser.')
        }
        setAuthEpoch((n) => n + 1)
      })
      return () => {
        cancelled = true
      }
    }, [])
    // What the SERVER says this browser may read with what it holds now. The
    // lock indicator follows this, not localStorage: an unlock the server no
    // longer honours (password rotated, secret replaced) is dropped here.
    const [detailStatus, setDetailStatus] = useState<DetailStatus | null>(null)
    useEffect(() => {
      let cancelled = false
      getDetailStatus().then((status) => {
        if (cancelled) return
        setDetailStatus(status)
        if (status && !status.unlock && readStoredUnlock()) {
          writeStoredUnlock(null)
          setUnlock(null)
        }
      })
      return () => {
        cancelled = true
      }
    }, [authEpoch])
    const lockDetails = useCallback(() => {
      writeStoredUnlock(null)
      setUnlock(null)
      setOpenTaskId(null)
      setAuthEpoch((n) => n + 1)
    }, [])
    // The unlock is short-lived: when it expires this browser locks itself.
    useEffect(() => {
      if (!unlock) return
      const timer = setTimeout(lockDetails, Math.min(Math.max(0, unlock.exp - Date.now()), 2 ** 31 - 1))
      return () => clearTimeout(timer)
    }, [unlock, lockDetails])
    const commitAgent = () => {
      const { id: next, note } = bindableAgentId(agentDraft)
      setAgentNote(note)
      // Nothing bindable (no printable ASCII): keep the current binding.
      if (note && !next) return
      if (next !== agentDraft.trim()) setAgentDraft(next)
      if (next === agentId) return
      setAgentId(next)
      if (typeof window !== 'undefined') {
        if (next) localStorage.setItem('kanban.agentId', next)
        else localStorage.removeItem('kanban.agentId')
         }
       }

     // Drive lease heartbeats + auto-claim for the bound agent off the live
    // task stream. Pure decisions live in lib/claimCoordinator.ts.
    // Scoped to the visible board: an agent bound while viewing one project
    // should claim from that project, not from the whole portfolio.
    const streamFlags = coordinatorStreamFlags(loading, streamSnapshot, project, authEpoch)
    const agentLabels = agentBindingLabels(agentDraft, agentId, agentNote)
    const coordinator = useClaimCoordinator({
      agentId: agentId || null,
      tasks,
      ready: streamFlags.ready,
      authEpoch,
      projects: project ? [project] : undefined,
      streamUp: streamFlags.streamUp,
       })

    // v2.17.0 (theme-auto): tri-state — 'auto' follows the OS preference and
    // is the default for a visitor with no stored choice; 'light'/'dark' are
    // explicit and win outright. `themeMode` is what is stored; `theme` is
    // the resolved value actually applied to the DOM.
    const [themeMode, setThemeMode] = useState<ThemeMode>(() => {
      if (typeof window === 'undefined') return 'auto'
      return parseStoredMode(localStorage.getItem(THEME_STORAGE_KEY))
    })
    // Live OS preference, kept current by the matchMedia listener below so
    // Auto mode re-paints the instant the OS setting changes — no reload
    // needed. Only read when themeMode is 'auto'; an explicit light/dark
    // choice ignores it entirely.
    const [prefersDark, setPrefersDark] = useState<boolean>(() =>
      typeof window === 'undefined'
        ? true
        : window.matchMedia('(prefers-color-scheme: dark)').matches,
    )
    const theme = resolveMode(themeMode, prefersDark)

    // Apply the class before paint so the first frame already matches the
    // resolved theme (no light flash for dark users, no dark flash for light).
    useLayoutEffect(() => {
    const root = document.documentElement
    root.classList.toggle('dark', isDark(theme))
    // Stored explicitly in all three modes, including 'auto' — see
    // lib/theme.ts's doc comment for why that is simpler than removing the
    // key, and client/index.html's pre-paint script for the matching read.
    localStorage.setItem(THEME_STORAGE_KEY, themeMode)
     }, [theme, themeMode])

    // Auto mode must live-update when the OS setting changes (not just on
    // next load). `change` fires on this MediaQueryList whenever
    // `prefers-color-scheme` flips while the page is open.
    useEffect(() => {
      if (typeof window === 'undefined') return
      const mq = window.matchMedia('(prefers-color-scheme: dark)')
      const onChange = (e: MediaQueryListEvent) => setPrefersDark(e.matches)
      mq.addEventListener('change', onChange)
      return () => mq.removeEventListener('change', onChange)
    }, [])

     // Re-runs on project change: the fetch AND the SSE subscription are both
    // scoped server-side (§2.2), so a scoped board never receives another
    // project's tasks in the first place.
    // PERF-01: the SSE stream is now diff+settings combined (ONE EventSource).
    // Priming arrives on the stream itself (`?prime=1`): state-at-connect and
    // every later diff travel on ONE ordered channel, so a slow parallel GET can
    // never clobber a newer diff (deep-review). Reconnects re-prime the same way.
    useEffect(() => {
    let cancelled = false
    const scope = project || undefined
    setLoading(true)
    setError(null)
    setStreamSnapshot(null)
    setStreamError(null)

    // Apply a single diff event to the local tasks array by upsert.
    // Match on project + id; on removed/archived, drop it.
    const applyDiff = (evt: DiffEvent) => {
      if (cancelled) return
      setTasks((prev) => {
        const kind = evt.kind
        if (kind === 'removed' || kind === 'archived' || kind === 'deleted') {
          return prev.filter(
            (t) => !(t.id === evt.task.id && (t.project ?? '') === (evt.project ?? '')),
          )
        }
        // Upsert: replace if present (match project + id), else append.
        const idx = prev.findIndex(
          (t) => t.id === evt.task.id && (t.project ?? '') === (evt.project ?? ''),
        )
        if (idx >= 0) {
          const next = prev.slice()
          next[idx] = evt.task
          return next
        }
        return [...prev, evt.task]
      })
    }

    const applySettings = (s: { column_colors: Record<string, string> }) => {
      if (!cancelled && s?.column_colors) applyServerColors(s.column_colors as ColumnColors)
    }

    const { onTasks, onConnectionChange, onError } = createBoardStreamHandlers({
      project,
      authEpoch,
      isCancelled: () => cancelled,
      setTasks,
      setLoading,
      setStreamSnapshot,
      setStreamError,
    })

    const unsubscribe = subscribeToBoard(applyDiff, applySettings, {
      project: scope,
      onTasks,
      onConnectionChange,
      onError,
    })

    return () => {
      cancelled = true
      unsubscribe()
      }
     // authEpoch: re-open the stream when the stored token or unlock changes.
     }, [project, authEpoch])

     // The switcher needs every project, so this stays unscoped. Refreshed off
    // the live task stream rather than a timer.
    useEffect(() => {
    let cancelled = false
    getProjects()
      .then((data) => {
        if (!cancelled) setProjects(data)
        })
      .catch(() => {/* the switcher degrades to the current scope */})
      .finally(() => {
        if (!cancelled) setProjectsLoaded(true)
        })
    return () => {
      cancelled = true
      }
     }, [tasks.length])

     // Stale-scope auto-recovery (§client bugfix): a persisted project id that
    // no longer exists on this board (e.g. `test-kanbann` from an older
    // deployment) would scope both the fetch and the SSE stream to nothing, so
    // the board showed 0 tasks with no explanation. Once the project list has
    // loaded, reset the scope to "all projects" (which also clears the stale
    // localStorage key via selectProject).
    useEffect(() => {
      if (!projectsLoaded) return
      if (project && !projects.some((p) => p.project === project)) {
        selectProject(ALL_PROJECTS)
      }
      }, [projectsLoaded, project, projects])

  // Persist a deep-linked `?project=` scope and drop the query param, so a
  // later reload keeps the operator's choice without re-applying a stale link.
  // Runs once on mount.
  useEffect(() => {
    if (typeof window === 'undefined') return
    const fromUrl = new URLSearchParams(window.location.search).get('project')
    if (!fromUrl) return
    selectProject(fromUrl)
    window.history.replaceState(null, '', window.location.pathname)
  }, [])


  // Fetch the deployed version once on mount, then re-check every 10 minutes
  // (v3.9.5): a redeploy changes the version, and a skipped deploy changes the
  // drift verdict, without this tab reloading. Failure just hides the chips.
  useEffect(() => {
    let cancelled = false
    const load = () => {
      getHealth()
        .then((h) => {
          if (cancelled) return
          setVersion(h.version)
          setDeployDrift(h.deploy_drift ?? null)
        })
        .catch(() => {/* the header simply omits the version/drift chips */})
    }
    load()
    const timer = setInterval(load, 10 * 60 * 1000)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [])

  const drift = driftChip(deployDrift)

  // v2.16.0 (opt-public-bug-reports): fetch once on mount, fail quiet. The
  // entry point (header + About CTA) only renders when the operator has
  // configured the feature; the dialog itself needs the public site key.
  const [bugReportEnabled, setBugReportEnabled] = useState(false)
  const [bugReportSiteKey, setBugReportSiteKey] = useState<string | null>(null)
  const [bugReportOpen, setBugReportOpen] = useState(false)
  useEffect(() => {
    let cancelled = false
    getBugReportConfig()
      .then((cfg) => {
        if (cancelled) return
        setBugReportEnabled(cfg.enabled)
        setBugReportSiteKey(cfg.siteKey ?? null)
      })
      .catch(() => {/* stays disabled; the entry point simply never appears */})
    return () => {
      cancelled = true
    }
  }, [])

  // v3.32.0: Ask-the-Board drawer config, fetched once on mount (fail quiet).
  const [askConfig, setAskConfig] = useState<AskConfig | null>(null)
  const [askOpen, setAskOpen] = useState(false)
  useEffect(() => {
    let cancelled = false
    getAskConfig(readStoredAskPass() || undefined)
      .then((cfg) => {
        if (!cancelled) setAskConfig(cfg)
      })
      .catch(() => {
        if (!cancelled) setAskConfig({ enabled: false })
      })
    return () => {
      cancelled = true
    }
  }, [])

  const initialFilters = useMemo(() => readStoredFilters(), [])
  const [searchQuery, setSearchQuery] = useState(initialFilters.search)
  const [priorityFilter, setPriorityFilter] = useState(initialFilters.priority)
  const [assigneeFilter, setAssigneeFilter] = useState(initialFilters.assignee)
  // v2.18.0: solo-run severity filter (multi-select; empty = show all).
  const [severityFilter, setSeverityFilter] = useState<SeverityFilter[]>(
    initialFilters.severity as SeverityFilter[],
  )
  // Column ordering is an explicit, persisted control (default: priority).
  // Unlike the removed local reorder buttons, the choice survives SSE
  // snapshots and reloads, because it re-applies on every new tasks array.
  const [boardSort, setBoardSort] = useState<BoardSort>(readStoredSort)

  // v3.22.0: harness filter. Session-only (not persisted), and it only applies
  // while the board actually names that harness: switching to a project with
  // no such cards hides the select, and a filter the user can no longer see
  // must not silently empty the board.
  const [harnessFilterRaw, setHarnessFilter] = useState('all')
  const harnesses = useMemo(() => collectHarnesses(tasks), [tasks])
  const harnessFilter = harnesses.includes(harnessFilterRaw) ? harnessFilterRaw : 'all'

  const projectNames = useMemo(() => projects.map((p) => p.project), [projects])

  const assignees = useMemo(() => {
    const set = new Set<string>()
    for (const t of tasks) {
      if (t.assigned_agent) set.add(t.assigned_agent)
    }
    return Array.from(set).sort()
  }, [tasks])

  const filteredTasks = useMemo(() => {
    const list = filterTasks(tasks, {
      search: searchQuery,
      priority: priorityFilter,
      assignee: assigneeFilter,
      severity: severityFilter,
      harness: harnessFilter,
    })
    return sortTasks(list, boardSort)
  }, [tasks, searchQuery, priorityFilter, assigneeFilter, severityFilter, harnessFilter, boardSort])

  const handleSearchChange = useCallback((next: string) => {
    setSearchQuery(next)
    writeStoredFilters({ search: next })
  }, [])

  const handlePriorityChange = useCallback((next: string) => {
    setPriorityFilter(next)
    writeStoredFilters({ priority: next })
  }, [])

  const handleAssigneeChange = useCallback((next: string) => {
    setAssigneeFilter(next)
    writeStoredFilters({ assignee: next })
  }, [])

  const handleSeverityChange = useCallback((next: SeverityFilter[]) => {
    setSeverityFilter(next)
    writeStoredFilters({ severity: next })
  }, [])

  const handleSortChange = useCallback((next: BoardSort) => {
    setBoardSort(next)
    writeStoredSort(next)
  }, [])

  const resetFilters = useCallback(() => {
    setSearchQuery('')
    setPriorityFilter('all')
    setAssigneeFilter('all')
    setSeverityFilter([])
    setHarnessFilter('all')
    resetStoredFilters()
  }, [])

  const handleExport = useCallback(() => {
    const dataStr = 'data:text/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(tasks, null, 2))
    const downloadAnchor = document.createElement('a')
    downloadAnchor.setAttribute('href', dataStr)
    downloadAnchor.setAttribute(
      'download',
      `kanban-export-${project || 'all'}-${new Date().toISOString().slice(0, 10)}.json`,
    )
    document.body.appendChild(downloadAnchor)
    downloadAnchor.click()
    downloadAnchor.remove()
  }, [tasks, project])

  // Master password: a task whose details the server withheld never opens,
  // and an open sheet closes if its task becomes locked (the unlock expired).
  const openTask = useMemo(() => {
    const found = tasks.find((t) => `${t.project}/${t.id}` === openTaskId) ?? null
    return found && !isDetailsLocked(found) ? found : null
  }, [tasks, openTaskId])
  const detailsLocked = useMemo(() => boardDetailsLocked(tasks), [tasks])
  // The indicator is what the SERVER says (GET /api/auth/details plus the task
  // data), never just what is stored: a stale stored unlock is not "unlocked",
  // on an empty board either.
  const lockState = lockIndicator(detailStatus, unlock !== null, detailsLocked)
  const unlocked = lockState === 'unlocked'
  const lockedOut = lockState === 'locked'

  // v3.2.4 phone layout: the document scrolls, so freeze it (preserving the
  // scroll position) while a full-height overlay is open — TaskSheet,
  // BugReportDialog, or the phone Signal Rail drawer (rendered under exactly
  // the board-ready condition below). No-op outside the phone layout.
  // v3.2.4 phone layout: publish the sticky header's height for the sticky
  // column bar below it (index.css `.column-indicator`). 0 while the ⋯
  // controls are open, because the header is not sticky then.
  const headerRef = useRef<HTMLElement>(null)
  useEffect(() => {
    const header = headerRef.current
    if (!header) return
    const root = document.documentElement
    const publish = () => root.style.setProperty('--app-header-h', headerOpen ? '0px' : `${header.offsetHeight}px`)
    publish()
    const ro = new ResizeObserver(publish)
    ro.observe(header)
    return () => ro.disconnect()
  }, [headerOpen])

  // The board pane (columns + inline filters) renders under exactly this.
  const boardReady = view === 'board' && !loading && !error && tasks.length > 0
  const railDrawerShown = railOpen && boardReady

  // DESKTOP HEADER. One row, three groups, left to right:
  //   what you are looking at : brand, Board/About tabs, project picker
  //   narrowing it down       : the board filters (docked BoardFilters)
  //   who you are (right)     : task count, agent id, token, help, bug + theme
  // The tabs and the picker come straight after the brand, so their position
  // depends on nothing that follows them: they sit in the same place whether
  // or not the filters are showing (Board vs About, loading, empty board).
  //
  // The single BoardFilters instance is portalled into the header slot. From
  // 117.5rem (1880px) up the slot sits inline in row 1 between the picker and
  // the identity group and can only SHRINK (never wrap, never push anything);
  // below that it is always its own full-width second header row. Neither
  // mode is content-driven, so a long assignee/project name or a "claim:"
  // chip cannot reshuffle the row.
  //
  // "Desktop" is md and up with a fine pointer, or lg and up with any pointer:
  // a landscape phone / portrait tablet (coarse, under 1024px) keeps the
  // undocked header, where 44px touch targets would make a docked one huge.
  // Everything else (phones included) renders the header exactly as before,
  // with the filters inline in the board pane.
  const isDesktop = useMediaQuery(DESKTOP_HEADER_QUERY)
  // Not gated on `loading`: a project switch reloads with the previous tasks
  // still in state, and dropping the slot for that moment made the header
  // flash to a different height and back.
  const wantsDockedFilters = isDesktop && view === 'board' && !error && tasks.length > 0
  const [filterSlot, setFilterSlot] = useState<HTMLDivElement | null>(null)
  const filtersDocked = wantsDockedFilters && filterSlot !== null

  // v3.2.4 (tester finding): the phone rail drawer used to trap itself — its
  // only toggle lives in the ⋯ header controls, which the open drawer covers,
  // and the drawer had no close control or Escape. It now has a CLOSE button
  // (focused on open), Escape and the backdrop all close it, and focus goes
  // back to the toggle.
  const railToggleRef = useRef<HTMLButtonElement>(null)
  const railCloseRef = useRef<HTMLButtonElement>(null)
  const closeRail = useCallback(() => {
    setRailOpen(false)
    writeStoredRailOpen(false)
    railToggleRef.current?.focus({ preventScroll: true })
  }, [])
  useEffect(() => {
    if (!railDrawerShown) return
    if (!window.matchMedia?.('(min-width: 48rem)').matches) railCloseRef.current?.focus({ preventScroll: true })
    const onKey = (e: KeyboardEvent) => {
      // A task sheet opened from the drawer sits on top of it and makes it
      // inert: that Escape belongs to the sheet, not to the drawer below.
      if (e.defaultPrevented || railCloseRef.current?.closest('[inert]')) return
      if (e.key === 'Escape') closeRail()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [railDrawerShown, closeRail])
  useDocumentScrollLock(openTask !== null || bugReportOpen || railDrawerShown || askOpen)

  const [showMetrics, setShowMetrics] = useState<boolean>(() => readStoredShowMetrics())
  const handleToggleMetrics = useCallback(() => {
    setShowMetrics((v) => {
      const next = !v
      writeStoredShowMetrics(next)
      return next
    })
  }, [])
  const handleCloseMetrics = useCallback(() => {
    setShowMetrics(false)
    writeStoredShowMetrics(false)
  }, [])

  // Column colours. The SERVER is the source of truth: a project's own palette,
  // or (all-projects view) the board-wide one, both stored through
  // PUT /api/settings and pushed live on the combined SSE stream. localStorage
  // only caches the server's last answer so the first paint has colours; it is
  // never written back to the server, and a pick the server refuses is reverted
  // and reported in the Columns popover instead of living on in this browser.
  const [columnColors, setColumnColors] = useState<ColumnColors | null>(() =>
    readStoredColumnColors(initialProject()),
  )
  // Why the last save failed; the text is derived at render time so a refusal
  // names the credential the server says this deployment has (see
  // colourRefusedMessage), and corrects itself when that status arrives late.
  const [columnColorsSaveFailure, setColumnColorsSaveFailure] = useState<'rejected' | 'network' | null>(null)
  const columnColorsSaveError =
    columnColorsSaveFailure === 'rejected'
      ? colourRefusedMessage(detailStatus)
      : columnColorsSaveFailure === 'network'
        ? 'Not saved: the server could not be reached. Try again.'
        : null
  // The palette the server last confirmed for the current scope (what a
  // refused save reverts to), and a counter so a slow answer to an older pick
  // never overrides a newer one.
  const serverColors = useRef<ColumnColors | null>(null)
  const colorSaveSeq = useRef(0)
  const applyServerColors = useCallback((colors: ColumnColors) => {
    serverColors.current = colors
    setColumnColors(colors)
    writeStoredColumnColors(project || undefined, colors)
  }, [project])
  useEffect(() => {
    let cancelled = false
    serverColors.current = null
    setColumnColorsSaveFailure(null)
    setColumnColors(readStoredColumnColors(project || undefined))

    getSettings(project || undefined)
      .then((s) => {
        if (!cancelled && s?.column_colors) applyServerColors(s.column_colors as ColumnColors)
      })
      .catch(() => {
        // Display-only: keep the cached palette (or stock) on failure.
      })
    return () => {
      cancelled = true
    }
  }, [project, applyServerColors])
  const saveColumnColors = useCallback((colors: ColumnColors, payload: ColumnColors) => {
    const seq = ++colorSaveSeq.current
    setColumnColors(colors) // optimistic
    setColumnColorsSaveFailure(null)
    saveSettings(project || undefined, payload)
      .then(() => {
        // The server's own `settings` event carries the resolved palette back
        // (and to every other open browser); nothing more to do here.
      })
      .catch((err: unknown) => {
        if (seq !== colorSaveSeq.current) return
        setColumnColors(serverColors.current)
        setColumnColorsSaveFailure(err instanceof SettingsSaveError && err.rejected ? 'rejected' : 'network')
      })
  }, [project])
  const handleColumnColorsChange = useCallback((colors: ColumnColors) => {
    saveColumnColors(colors, colors)
  }, [saveColumnColors])
  const handleColumnColorsReset = useCallback(() => {
    saveColumnColors({}, {})
  }, [saveColumnColors])

  // Cards and the signal rail call onOpen(project, id). The sheet is keyed by
  // "project/id" because ids repeat across projects; a locked task (details
  // withheld by the server) does not open.
  const tasksRef = useRef(tasks)
  tasksRef.current = tasks
  const handleOpen = useCallback((taskProject: string, id: string) => {
    const key = openKeyFor(tasksRef.current, taskProject, id)
    if (key) setOpenTaskId(key)
  }, [])

  // v2.17.0 round 3 (tester-caught WebKit header-wrap defect — see the
  // icon+theme wrapper's JSX comment below for the full mechanism): the bug
  // icon's own footprint (27px mouse / 44px coarse pointer) has to come
  // from somewhere in the header-controls row or that row wraps one line
  // earlier with the icon on than off. CSS flex line-breaking decides wraps
  // using each item's unshrunk basis (its width property), so a min-width
  // floor on an already-shrinkable item changes nothing about WHERE the row
  // wraps (verified empirically with a fine-grained Chromium + WebKit width
  // sweep — a min-width floor never moved a wrap point in either engine).
  // Only an actual reduction of the specified width moves it, so the token
  // input (short placeholder, lots of slack vs its sm:w-36 box) absorbs it
  // instead of the agent id input (sm:w-64 is sized tight to its own
  // longer placeholder — responsive.test.mjs pins it for that reason).
  // Applies from md up with NO reset at xl: until the filter row was docked
  // into the header the row had slack again from 1280px, so the reduction was
  // dropped there. With the filters docked the header competes for width at
  // every desktop size, and a 27px wider right-hand group with the icon ON
  // would wrap one row earlier than OFF near the one-row threshold. Keeping
  // the clawback at every md+ width makes the group's width identical ON vs
  // OFF by construction.
  const tokenInputBugIconClawback = bugReportEnabled
    ? 'md:w-[calc(9rem-27px)] md:pointer-coarse:w-[calc(9rem-44px)]'
    : ''

  // Owner request: the Metrics toggle is hidden (see BoardFilters), so a
  // browser that stored the dashboard as shown must not be stuck with it open.
  const metricsShown = METRICS_TOGGLE_HIDDEN ? false : showMetrics
  const filtersActive = isFilterActive({
    search: searchQuery,
    priority: priorityFilter,
    assignee: assigneeFilter,
    severity: severityFilter,
    harness: harnessFilter,
  })

  // ONE BoardFilters instance, rendered either inline in the board pane (off
  // desktop) or portalled into the header slot (desktop) — never both, and
  // never one then the other on first load.
  const boardFilters = (
    <BoardFilters
      docked={filtersDocked}
      search={searchQuery}
      onSearchChange={handleSearchChange}
      priority={priorityFilter}
      onPriorityChange={handlePriorityChange}
      assignee={assigneeFilter}
      onAssigneeChange={handleAssigneeChange}
      assignees={assignees}
      totalCount={tasks.length}
      filteredCount={filteredTasks.length}
      onReset={resetFilters}
      onExport={handleExport}
      sort={boardSort}
      onSortChange={handleSortChange}
      showMetrics={metricsShown}
      onToggleMetrics={handleToggleMetrics}
      columnColors={columnColors}
      onColumnColorsChange={handleColumnColorsChange}
      onColumnColorsReset={handleColumnColorsReset}
      columnColorsSaveError={columnColorsSaveError}
      severity={severityFilter}
      onSeverityChange={handleSeverityChange}
      harness={harnessFilter}
      onHarnessChange={setHarnessFilter}
      harnesses={harnesses}
    />
  )

  // The view tabs and the project picker are each ONE element placed in one
  // of two spots: on desktop straight after the brand (the "what you are
  // looking at" group), otherwise where they have always been — the tabs on
  // the phone header's second row, the picker behind the phone's controls
  // disclosure. Never both, so there is no duplicated control or label.
  const viewTabs = (
    <div
      role="group"
      aria-label="Switch between the board and the about page"
      className="flex items-stretch border border-line bg-surface"
    >
      {([
        ['board', 'Board', 'Show the task board'],
        // Portfolio tab hidden at the owner's request (redundant with
        // the board). The view, its component and its libs are all
        // kept: to restore it, un-comment the next line and empty
        // HIDDEN_VIEWS in lib/uiSettings.ts.
        // ['portfolio', 'Portfolio', 'Show the cross-project portfolio'],
        ['about', 'About', 'About this project'],
      ] as const).map(([value, label, hint]) => (
        <button
          key={value}
          type="button"
          onClick={() => {
            setView(value)
            writeStoredView(value)
          }}
          aria-pressed={view === value}
          title={hint}
          className={`px-2.5 py-1.5 font-mono text-[11px] uppercase tracking-wider transition-colors active:scale-[0.98] sm:py-1 pointer-coarse:min-h-11 ${
            view === value ? 'bg-muted-bg text-ink' : 'text-muted hover:bg-muted-bg hover:text-ink'
          }`}
        >
          {label}
        </button>
      ))}
    </div>
  )
  const projectPicker = <ProjectPicker value={project} projects={projects} onChange={selectProject} />

  return (
     // v3.2.4 (GH #103 follow-up): two layouts, switched purely in CSS
     // (index.css "PHONE LAYOUT"). Desktop/tablet/mouse: this `h-screen`
     // (100dvh) flex shell with internal scrolling. Touch phone below `md`:
     // the document scrolls (so iOS Safari renders the page behind its
     // floating toolbar) and `.app-header` is sticky. The `app-*`/`board-*`
     // class names are the hooks that block targets. The header's top
     // padding adds env(safe-area-inset-top) (0 on desktop, so header height
     // there is unchanged) so it can sit under the status bar.
     <div className="app-shell flex h-screen flex-col bg-bg text-ink">
        {/* While the task sheet is open, the header and <main> are inert:
            the sheet is a modal dialog and focus must stay inside it. */}
        <header
          ref={headerRef}
          inert={openTask ? true : undefined}
          data-controls-open={headerOpen ? 'true' : 'false'}
          className="app-header flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-line bg-surface px-3 pb-2 pt-[calc(0.5rem+env(safe-area-inset-top,0px))] sm:px-4 sm:pb-2.5 sm:pt-[calc(0.625rem+env(safe-area-inset-top,0px))]">
          <div className="flex shrink-0 items-center gap-3">
            <BrandMark />
            <div className="flex items-baseline gap-2">
             {/* The title is one self-contained element (`data-testid="app-title"`):
                 restyle it here; nothing else in the header reads its classes. */}
             <h1 data-testid="app-title" className="whitespace-nowrap font-serif text-base font-normal tracking-tight text-ink sm:text-lg">
               Agent Kanban Board
             </h1>
             {version && (
               <span
                 className="font-mono text-[10px] text-muted"
                 title={`Deployed server version (${version})`}
               >
                 v{version}
               </span>
             )}
             {/* v3.9.5: rendered only on a bad day (drift or a failed check), so
                 a healthy board shows nothing extra. Compact + truncated on a
                 phone so it can never push the header into another row. */}
             {drift && (
               <span
                 className={`max-w-[9rem] truncate font-mono text-[10px] sm:max-w-none ${
                   drift.tone === 'warn' ? 'text-warn' : 'text-muted'
                 }`}
                 title={drift.title}
                 role="status"
               >
                 {drift.label}
               </span>
             )}
            </div>
          </div>
          {isDesktop && viewTabs}
          {isDesktop && projectPicker}
          {/* Desktop filter dock: BoardFilters is portalled in here (see
              `boardFilters`). Below 117.5rem the slot is `order-last
              basis-full`: always its own full-width header row under row 1.
              From 117.5rem it is `flex-1 basis-0 min-w-0` in row 1: a zero
              basis means it can never make the identity group wrap, and its
              controls shrink (capped, truncating selects) instead of
              wrapping. Rendered only while the filters are docked into it,
              and always AFTER the tabs and the picker so it cannot move
              them. */}
          {wantsDockedFilters && (
            <div
              ref={setFilterSlot}
              role="group"
              aria-label="Board filters"
              data-testid="header-filter-slot"
              className="order-last min-w-0 basis-full min-[117.5rem]:order-none min-[117.5rem]:flex-1 min-[117.5rem]:basis-0"
            />
          )}
          {/* v2.9.1: phone-only disclosure. Collapses the header's secondary
              controls so they cannot wrap the board into a sliver. The view
              switcher below stays visible because navigation is primary. */}
          <button
            type="button"
            onClick={() => {
              setHeaderOpen((v) => {
                const next = !v
                writeStoredHeaderOpen(next)
                return next
              })
            }}
            aria-pressed={headerOpen}
            aria-expanded={headerOpen}
            aria-label="Toggle board controls"
            title="Show/hide the board controls (project, identity, theme, bug report)"
            className="ml-auto border border-line bg-surface px-2.5 py-1.5 font-mono text-[11px] uppercase tracking-wider text-ink transition-colors hover:bg-muted-bg active:scale-[0.98] sm:py-1 pointer-coarse:min-h-11 pointer-coarse:min-w-11 md:hidden"
          >
            {headerOpen ? 'Close' : '⋯'}
          </button>
          <div className="order-last flex w-full min-w-0 flex-wrap items-center gap-2 md:order-none md:ml-auto md:w-auto md:flex-nowrap md:gap-3 xl:gap-2">
            {!isDesktop && viewTabs}
            <div
              data-testid="header-controls"
              className={`min-w-0 flex-wrap items-center gap-2 md:flex md:gap-3 xl:gap-2 ${
                headerOpen ? 'flex w-full basis-full' : 'hidden'
              }`}
            >
             {!isDesktop && projectPicker}
            <input
             type="text"
             value={agentDraft}
             onChange={(e) => {
               setAgentDraft(e.target.value)
               // A note describes the last commit; an edit makes it stale.
               if (agentNote) setAgentNote(null)
             }}
             onBlur={commitAgent}
             onKeyDown={(e) => {
               if (e.key === 'Enter') commitAgent()
               }}
             placeholder="agent id"
             aria-label="Bind this board to an agent id for auto-claim"
             title={agentNote ?? 'Bind this browser to an agent id to heartbeat + auto-claim its tasks. Press Enter or click away to bind. Empty = monitor only.'}
             aria-invalid={agentNote && agentDraft.trim() !== agentId ? true : undefined}
             // v3.2.3 (GH #103 follow-up): was `flex-1` (zero flex-basis)
             // below sm, so this got 0 share of the row's shrink deficit and
             // was squeezed to ~76px ("ag") on a real 390px phone while its
             // fixed-basis siblings kept full width. `flex-initial` gives it
             // the same real basis as them — verified via Playwright WebKit
             // computed getBoundingClientRect (144px), not just a className
             // read. Guarded by responsive.test.mjs so it cannot regress.
             // From md up the field is a fixed 144px (it was 256/208px): the
             // header now also carries the tabs, the picker and the docked
             // filters in one row, and the width must NOT depend on whether
             // the filters are showing or row 1 would shift between views.
             className="w-36 min-w-0 flex-initial border border-line bg-surface px-2 py-1.5 font-mono text-[11px] text-ink placeholder:text-muted sm:w-64 md:w-36 sm:py-1 pointer-coarse:min-h-11"
            />
            {/* The wrapper is the flex item and carries the width (so the header
                footprint is exactly the input's own, as before); the lock mark
                sits INSIDE the box and costs no width in any state. */}
            <span className={`relative w-28 min-w-0 sm:w-36 ${tokenInputBugIconClawback}`}>
            <input
             type="password"
             value={tokenDraft}
             onChange={(e) => {
               setTokenDraft(e.target.value)
               rejectedValue.current = null
               if (tokenNote) setTokenNote(null)
             }}
             onBlur={() => { void commitToken() }}
             onKeyDown={(e) => {
               if (e.key === 'Enter') void commitToken()
               }}
             // v2.17.0 round 4 (tester-caught clip, coarse pointer, 768-1100px,
             // feature ON): "api token" (16px mono, needs ~86-89px) was
             // clipped by 2-5px against this input's ~84px inner width once
             // the bug-icon clawback above shrinks it to 100px. Shortened to
             // "token" for BOTH feature on and off — not gated on
             // bugReportEnabled — so the placeholder's own width is never a
             // second, feature-dependent variable in the ON==OFF header
             // invariant this input already carries (see
             // tokenInputBugIconClawback above). aria-label (the accessible/
             // descriptive name) is unchanged.
             placeholder="token"
             data-token-saved={tokenSaved ? 'true' : 'false'}
             data-detail-state={tokenNote ? 'unverified' : unlocked ? 'unlocked' : lockedOut ? 'locked' : 'open'}
             aria-label="API token for mutating requests"
             aria-description="Also accepts the master password, which unlocks card details"
             aria-invalid={tokenNote ? true : undefined}
             title={tokenNote ?? (unlocked
               ? 'Card details are unlocked in this browser (12 hours; lock again from the "i" help). An API token can still be entered here for claim, heartbeat and log writes.'
               : 'API token: required for claim, heartbeat and log writes; stored in this browser only and sent as an Authorization header, never in a URL. Master password: type it here to view card details; it is checked by the server and never stored.')}
             autoComplete="off"
             spellCheck={false}
             className={`w-full min-w-0 border bg-surface py-1.5 pl-2 pr-6 font-mono text-[11px] text-ink placeholder:text-muted sm:py-1 pointer-coarse:min-h-11 ${
               tokenNote ? 'border-warn' : 'border-line'
             }`}
            />
            {/* The cue for a value that was not saved: the warn border, the
                warn lock mark and its tooltip, and this live region for screen
                readers. None of them takes any width, so the header row is the
                same in every state. */}
            <span className="sr-only" role="status" aria-live="polite" data-testid="token-note">
              {tokenNote ?? ''}
            </span>
            {(unlocked || lockedOut || tokenNote) && (
              <span
                data-testid="detail-lock-mark"
                role="img"
                aria-label={tokenNote ? 'Not saved' : unlocked ? 'Card details unlocked' : 'Card details locked'}
                title={tokenNote ?? (unlocked ? 'Card details unlocked' : 'Card details locked: enter the master password')}
                className={`pointer-events-none absolute right-1.5 top-1/2 flex -translate-y-1/2 items-center ${
                  tokenNote ? 'text-warn' : unlocked ? 'text-pass' : 'text-muted'
                }`}
              >
                <svg
                  viewBox="0 0 16 16"
                  width="12"
                  height="12"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.4"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <rect x="3" y="7.2" width="10" height="6.6" />
                  {unlocked && !tokenNote
                    ? <path d="M5.4 7.2V5a2.6 2.6 0 0 1 5-1" />
                    : <path d="M5.4 7.2V5a2.6 2.6 0 0 1 5.2 0v2.2" />}
                </svg>
              </span>
            )}
            </span>
            <HeaderHelp unlocked={unlocked} detailsLocked={lockedOut} onLock={lockDetails} />
            {/* "read-only" chip hidden at the owner's request ("do we need
                to mention READ-ONLY"). Kept, not deleted: un-comment to
                restore. The help popover still explains read-only mode.
            {!tokenSaved && (
             <span
              className="hidden font-mono text-[10px] uppercase tracking-wider text-muted sm:inline"
              title="Reads work without a token; claim, heartbeat and log writes will return 401."
             >
              read-only
             </span>
            )}
            */}
           {agentLabels.note && (
             <span role="status" className="hidden max-w-[12rem] truncate font-mono text-[10px] uppercase tracking-wider text-warn lg:inline" title={agentLabels.note}>
              {agentLabels.note}
             </span>
           )}
           {agentLabels.unbound && (
             <span className="hidden font-mono text-[10px] uppercase tracking-wider text-muted lg:inline">
              unbound · press enter
             </span>
           )}
           {agentLabels.bound && (() => {
             const claimSummary = formatClaimHeaderSummary(coordinator, streamError)
             return (
               <span
                 className="hidden max-w-[12rem] truncate font-mono text-[10px] uppercase tracking-wider text-muted lg:inline"
                 title={`claim: ${claimSummary}`}
               >
                 claim: {claimSummary}
               </span>
             )
           })()}
           {/* The ONE task count on desktop, first in the identity group. It
               is filter-aware ("X of Y tasks") and reads the same on every
               view, so row 1 does not shift between Board and About; the
               docked BoardFilters renders no count of its own. Off desktop
               it stays the plain total, beside the inline filters' count. */}
           <span className="hidden font-mono text-xs tabular-nums text-ink px-2 py-0.5 border border-line bg-muted-bg sm:inline md:order-first">
             {isDesktop && filtersActive ? `${filteredTasks.length} of ${tasks.length} tasks` : `${tasks.length} tasks`}
           </span>
           <button
            ref={railToggleRef}
            type="button"
            onClick={() => {
              setRailOpen((v) => {
                const next = !v
                writeStoredRailOpen(next)
                return next
              })
            }}
            aria-pressed={railOpen}
            aria-label="Toggle signal rail"
            title="Show/hide the signal overview + activity rail"
            className="border border-line bg-surface px-2.5 py-1.5 font-mono text-[11px] uppercase tracking-wider text-ink transition-colors hover:bg-muted-bg active:scale-[0.98] sm:py-1 pointer-coarse:min-h-11 md:hidden"
           >
             Signal
           </button>
           {/* v2.17.0: the bug icon sits immediately beside the theme toggle
               in one nowrap flex group (shrink-0) so the two are always
               adjacent and never split apart by the row's own wrapping —
               and so the pair's combined width is the ONE thing that has to
               clear scripts/check-header-layout.mjs's header-height guard,
               not two independently-wrapping controls. No gap and a shared
               border (the icon's own `border-r-0` butts flush against the
               theme button's left border) instead of two separately
               bordered-and-gapped boxes. The wrapper itself carries no
               border/padding of its own, so with the icon absent (flag off)
               the theme button renders exactly as it did before this
               feature existed — zero layout change.

               Tester-caught regression (v2.17.0 round 2): a plain `-ml-2`
               margin trick here only clawed back 8px — less than the
               icon's own footprint (27px mouse / 44px coarse, the latter
               from `pointer-coarse:min-w-11`) — so the header-controls row
               (data-testid="header-controls", a `flex-wrap` row) wrapped
               one row earlier with the icon ON than OFF in a real browser,
               in narrow bands invisible to check-header-layout.mjs's
               coarse-grained width list and to headless-Chrome-only
               verification (confirmed with Playwright WebKit iPhone
               emulation AND a fine Chromium width sweep — both engines, not
               WebKit-only). A margin claw-back that size would have to dig
               into the PRECEDING sibling's own box, not just the row gap,
               so it was dropped. The real fix is on the api-token input
               below: its width is cut by exactly this icon's footprint
               (pointer-type-aware) at every width from md up (see
               tokenInputBugIconClawback above) so the two headers
               stay byte-for-byte identical in height at every width. */}
           <div className="flex shrink-0 items-stretch">
             {bugReportEnabled && (
               <button
                 type="button"
                 onClick={() => setBugReportOpen(true)}
                 aria-label="Report a Bug/Request a feature"
                 title="Report a Bug/Request a feature"
                 className="flex items-center justify-center border border-r-0 border-line bg-surface px-1.5 py-1.5 text-muted transition-colors hover:bg-muted-bg hover:text-ink active:scale-[0.98] sm:py-1 pointer-coarse:min-h-11 pointer-coarse:min-w-11"
               >
                 <svg
                   viewBox="0 0 16 16"
                   width="14"
                   height="14"
                   fill="none"
                   stroke="currentColor"
                   strokeWidth="1.3"
                   strokeLinecap="round"
                   strokeLinejoin="round"
                   aria-hidden="true"
                 >
                   <ellipse cx="8" cy="9.2" rx="3.4" ry="4.1" />
                   <path d="M8 5.1V3.2M5.6 4.4 4.4 3.1M10.4 4.4 11.6 3.1" />
                   <path d="M4.6 7.3h-2M4.6 9.6h-1.8M4.6 12h-2" />
                   <path d="M11.4 7.3h2M11.4 9.6h1.8M11.4 12h2" />
                   <path d="M5.2 6.3a2.9 2.9 0 0 1 5.6 0" />
                 </svg>
               </button>
             )}
             <button
               type="button"
               onClick={() => setThemeMode(nextMode)}
               className="w-16 shrink-0 border border-line bg-surface py-1.5 text-center font-mono text-[11px] uppercase tracking-wider text-ink transition-colors hover:bg-muted-bg active:scale-[0.98] sm:py-1 pointer-coarse:min-h-11"
               aria-label="Toggle theme"
               title={themeToggleTitle(themeMode)}
             >
               {modeLabel(themeMode)}
             </button>
           </div>
            </div>
          </div>
        </header>

        {/* Desktop: the one BoardFilters instance, portalled into the header
            slot. Outside <main> on purpose, so it stays mounted while the
            board pane is swapped for "Loading tasks…" on a project switch. */}
        {filtersDocked && filterSlot ? createPortal(boardFilters, filterSlot) : null}

        <main className="app-main flex flex-1 overflow-hidden" inert={openTask ? true : undefined}>
          <ErrorBoundary>
            {view === 'about' && (
              <About version={version} visit={visit}
                bugReportEnabled={bugReportEnabled}
                onReportBug={() => setBugReportOpen(true)}
                askEnabled={askConfig?.enabled}
                onOpenAsk={() => setAskOpen(true)}
              />
            )}
            {view === 'portfolio' && (
             <Portfolio
               refreshKey={tasks.length}
               onSelectProject={(next) => {
                 selectProject(next)
                 setView('board')
                 writeStoredView('board')
                 }}
             />
           )}
           {view === 'board' && loading && (
             <div className="flex h-full flex-1 items-center justify-center font-mono text-xs text-muted">
              Loading tasks…
             </div>
           )}
           {view === 'board' && !loading && error && (
             <div className="flex h-full flex-1 items-center justify-center font-mono text-xs text-fail">
               {error}
             </div>
           )}
            {view === 'board' && !loading && !error && tasks.length === 0 && (
              <div className="flex h-full flex-1 flex-col items-center justify-center gap-1 font-mono text-xs text-muted">
                {project ? (
                  <>
                    <span>No tasks in “{project}”.</span>
                    <span>Pick “all projects” from the switcher, or add a task via the API.</span>
                  </>
                ) : (
                  <>
                    <span>No tasks yet.</span>
                    <span>Add one via the API (see ONBOARDING.md), or bind an agent id to auto-claim.</span>
                  </>
                )}
              </div>
            )}
            {boardReady && (
              <>
                <div className="board-pane flex min-w-0 flex-1 flex-col overflow-hidden">
                  {/* Inline filters: everywhere the header does not dock
                      them (phones, coarse tablets). On desktop they are
                      portalled into the header instead — see below. */}
                  {!isDesktop && boardFilters}
                  {metricsShown && (
                    <MetricsDashboard
                      tasks={tasks}
                      onClose={handleCloseMetrics}
                    />
                  )}
                  <div className="board-frame flex h-full min-w-0 flex-1 flex-col overflow-hidden">
                    {/* Keyed by project so per-column state (the phone
                        "Show N more" expansion, the snapped column) resets
                        when the scope changes instead of leaking across. */}
                    <Board
                      key={project || 'all-projects'}
                      tasks={filteredTasks}
                      onOpen={handleOpen}
                      showProject={!project}
                      columnColors={columnColors}
                    />
                  </div>
                </div>
                {/* Desktop: docked rail. Mobile: it would eat the whole board,
                    so it becomes an on-demand overlay toggled from the header. */}
                <div className="hidden md:flex">
                  <SignalRail tasks={tasks} onOpen={handleOpen} />
                </div>
                {railOpen && (
                  <>
                    <div
                      data-testid="rail-backdrop"
                      className="fixed inset-0 z-30 bg-black/40 dark:bg-black/60 md:hidden"
                      onClick={closeRail}
                      aria-hidden="true"
                    />
                    {/* z-30/z-40 sit above the header (z-20) in every state —
                        sticky or, with ⋯ open, relative — so the drawer's own
                        CLOSE (not the covered header toggle) is the way out. */}
                    <div
                      role="dialog"
                      aria-modal="true"
                      aria-label="Signal rail"
                      data-testid="rail-drawer"
                      className="fixed right-0 top-0 z-40 flex h-full max-w-[100vw] flex-col border-l border-line bg-surface pt-[env(safe-area-inset-top,0px)] pb-[env(safe-area-inset-bottom,0px)] md:hidden"
                    >
                      <div className="flex shrink-0 items-center justify-between border-b border-line px-4 py-1.5">
                        <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-muted">
                          Signal
                        </span>
                        <button
                          ref={railCloseRef}
                          type="button"
                          onClick={closeRail}
                          aria-label="Close signal rail"
                          className="border border-line bg-surface px-2.5 py-1 font-mono text-[11px] uppercase tracking-wider text-ink transition-colors hover:bg-muted-bg active:scale-[0.98] pointer-coarse:min-h-11 pointer-coarse:min-w-11"
                        >
                          Close
                        </button>
                      </div>
                      <div className="flex min-h-0 flex-1">
                        <SignalRail tasks={tasks} onOpen={handleOpen} />
                      </div>
                    </div>
                  </>
                )}
             </>
           )}
         </ErrorBoundary>
       </main>

       {askConfig?.enabled && (
         <button
           type="button"
           onClick={() => setAskOpen((prev) => !prev)}
           aria-label={askOpen ? 'Close Ask the Board chat' : 'Open Ask the Board chat'}
           aria-expanded={askOpen}
           data-testid="ask-dock-button"
           className={`fixed right-4 z-30 inline-flex items-center gap-2 border border-ink bg-surface px-3.5 py-2 font-mono text-[11px] font-medium uppercase tracking-wider text-ink transition-colors hover:bg-muted-bg pointer-coarse:min-h-11 ${
             askOpen ? 'hidden sm:inline-flex ' : ''
           }${
             view === 'about'
               ? 'bottom-16 max-md:pointer-coarse:bottom-[calc(9rem+env(safe-area-inset-bottom,0px))]'
               : 'bottom-4 max-md:pointer-coarse:bottom-[calc(5.5rem+env(safe-area-inset-bottom,0px))]'
           }`}
         >
           <span className="inline-block h-2 w-2 bg-live" aria-hidden="true" />
           {askOpen ? 'Close' : 'Ask'}
         </button>
       )}

       <TaskSheet task={openTask} onClose={() => setOpenTaskId(null)} />
       <BugReportDialog
         open={bugReportOpen}
         siteKey={bugReportSiteKey}
         onClose={() => setBugReportOpen(false)}
       />
       <AskDrawer
         open={askOpen}
         onClose={() => setAskOpen(false)}
         config={askConfig}
         onConfigChange={setAskConfig}
         projects={projectNames}
       />
     </div>
   )
}
