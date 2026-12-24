/**
 * Deterministic, in-process fast-path for unambiguous live board queries.
 *
 * Answers exact status/counts, blocked-card list, and board health/version
 * questions directly from in-process accessors (store.js, version.js,
 * deployDrift.js) with zero LLM call and zero HTTP self-calls.
 *
 * Deliberately conservative: any nuanced, analytical, comparative, or
 * follow-up question returns `null` so it goes to the LLM normally.
 */

import { gatherSnapshot } from './askKnowledge.js';
import { APP_VERSION } from './version.js';
import { deployDriftStatus } from './deployDrift.js';
import * as storeModule from './store.js';

const MAX_FAST_PATH_CHARS = 100;
const MAX_BLOCKED_LIST = 20;

/**
 * Words/phrases that signal the caller wants reasoning, history, code search,
 * or a follow-up rather than a deterministic live fact lookup.
 */
const EXCLUSION_RE = new RegExp(
  [
    '\\bwhy\\b',
    '\\bexplain\\b',
    '\\bcompare\\b',
    '\\bdifference\\b',
    '\\bbetween\\b',
    '\\bhow (?:does|do|is|are|can|could|should|would)\\b',
    '\\bshould\\b',
    '\\brecommend\\b',
    '\\bsuggest\\b',
    '\\bhistory\\b',
    '\\blogged\\b',
    '\\blogs?\\b',
    '\\bcomments?\\b',
    '\\bdetails?\\b',
    '\\bsummary\\b',
    '\\bwhat changed\\b',
    '\\bwhat happened\\b',
    '\\bwho\\b',
    '\\bwhen\\b',
    '\\bwhere\\b',
    '\\binstead\\b',
    '\\balso\\b',
    '\\bfollow[ -]?up\\b',
    '\\btell me more\\b',
    '\\belaborate\\b',
    '\\bprevious\\b',
    '\\bearlier\\b',
    '\\bthat card\\b',
    '\\bthis card\\b',
    '\\bcode\\b',
    '\\bfiles?\\b',
    '\\bsource\\b',
    '\\bfunctions?\\b',
    '\\broutes?\\b',
    '\\bendpoints?\\b',
    '\\bbugs?\\b',
    '\\bfix\\b',
    '\\bimplement\\b',
    '\\brefactor\\b',
    '\\bleases?\\b',
    '\\btokens?\\b',
    '\\bauth\\b',
    '\\bwebhooks?\\b',
    '\\bsse\\b',
    '\\bmilestones?\\b',
    '\\baudit\\b',
    '\\bbackups?\\b',
    '\\barchive\\b',
    '\\btrash\\b',
    '\\bplan\\b',
    '\\babout\\b',
    '\\bfor project\\b',
    '\\bin project\\b',
  ].join('|'),
  'i',
);

const STATUS_ALIASES = {
  backlog: 'BACKLOG',
  ready: 'READY',
  planning: 'PLANNING',
  'in progress': 'IN_PROGRESS',
  in_progress: 'IN_PROGRESS',
  'in review': 'IN_REVIEW',
  in_review: 'IN_REVIEW',
  validation: 'VALIDATION',
  'ready to ship': 'READY_TO_SHIP',
  ready_to_ship: 'READY_TO_SHIP',
  done: 'DONE',
  blocked: 'BLOCKED',
};

const BLOCKED_LIST_RE = /^(?:(?:what|which)(?: is)?(?: currently)? blocked|(?:what|which) (?:cards|tasks) are(?: currently)? blocked|list(?: all| the)? blocked(?: cards| tasks)?|show(?: all| the)? blocked(?: cards| tasks)?|blocked(?: cards| tasks| list)?|(?:are )?(?:there )?any blocked(?: cards| tasks)?|(?:are )?any (?:cards|tasks) blocked)$/;

const HEALTH_RE = /^(?:board health|health|health check|health status|is the board healthy|what is the(?: current)? board health(?: and (?:running |current )?version)?|what is the(?: current| running)? version(?: and (?:board )?health)?|what version is(?: currently)? (?:running|live)|running version|board version|current version|version|deploy drift|is there deploy drift|drift status|check deploy drift|reaper status|is the reaper running)$/;

const BOARD_STATUS_RE = /^(?:status|board status|current status|what is the(?: current)?(?: board)? status(?: of the board)?|show(?: the)?(?: current)?(?: board)? status|column counts|card counts|task counts|how many (?:total |active )?(?:cards|tasks)(?: are there| are on the board| are in each (?:status column|status|column)| total)?|(?:give me a )?(?:quick )?count of (?:all |active |live )?(?:cards|tasks)(?: on the board)?)$/;

const COLUMN_COUNT_RE = /^how many (?:cards|tasks)(?: are| are currently| are in)? (backlog|ready to ship|ready_to_ship|ready|planning|in progress|in_progress|in review|in_review|validation|done|blocked)(?: cards| tasks)?$/;

const STATUS_DISPLAY_ORDER = [
  'BACKLOG',
  'READY',
  'PLANNING',
  'IN_PROGRESS',
  'IN_REVIEW',
  'VALIDATION',
  'READY_TO_SHIP',
  'DONE',
  'BLOCKED',
];

/**
 * Trailing "of|in|for project <name>" scope, as the AskDrawer quick-action
 * buttons phrase it ("What is the status of project X?", "Which cards are
 * blocked in project X?"). Peeled off BEFORE the exclusion check so the
 * project name itself can never trip (or dodge) an exclusion word.
 */
const PROJECT_SUFFIX_RE = /\s+(?:of|in|for)\s+(?:the\s+)?project\s+(\S+?)[?!.]*$/i;

function splitProjectScope(question) {
  if (typeof question !== 'string') return { text: question, project: null };
  const trimmed = question.trim();
  const m = trimmed.match(PROJECT_SUFFIX_RE);
  if (!m) return { text: trimmed, project: null };
  return { text: trimmed.slice(0, m.index), project: m[1] };
}

/**
 * Resolve a named project against the projects that actually have cards inside
 * the allow-list scope (case-insensitive). Unknown or out-of-scope names
 * return null so the question falls through to the LLM instead of being
 * answered with a confident "0 cards".
 */
function resolveProject(store, projects, name) {
  const tasks = scopeTasks(store, projects);
  if (tasks === null) return null;
  const wanted = name.toLowerCase();
  for (const t of tasks) {
    const project = (t && t.project) || 'default';
    if (project.toLowerCase() === wanted) return project;
  }
  return null;
}

function normalizeQuestion(question) {
  if (typeof question !== 'string') return null;
  const trimmed = question.trim();
  if (!trimmed || trimmed.length > MAX_FAST_PATH_CHARS) return null;
  // Multi-sentence inputs are usually nuanced or follow-up questions.
  if (/[?!.]\s+\S/.test(trimmed)) return null;
  if (EXCLUSION_RE.test(trimmed)) return null;
  return trimmed
    .toLowerCase()
    .replace(/whats\b/g, 'what is')
    .replace(/what['’]s\b/g, 'what is')
    .replace(/[?!.,;:()]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\s+(?:right now|currently|at the moment|today)$/, '')
    .trim();
}

function scopeTasks(store, projects) {
  if (!store || typeof store.getTasks !== 'function') return null;
  const allowed = Array.isArray(projects) && projects.length > 0 ? new Set(projects) : null;
  const all = store.getTasks() || [];
  return allowed ? all.filter((t) => allowed.has((t && t.project) || 'default')) : all;
}

function formatScopeSuffix(projects) {
  return Array.isArray(projects) && projects.length > 0
    ? ` (scope: ${projects.join(', ')})`
    : '';
}

function answerBlockedList(store, projects) {
  const tasks = scopeTasks(store, projects);
  if (tasks === null) return null;
  const blocked = tasks.filter((t) => t && t.status === 'BLOCKED');
  const scope = formatScopeSuffix(projects);
  if (blocked.length === 0) {
    return {
      answer: `There are currently no blocked cards on the board${scope}.`,
      sources: ['store:tasks'],
      fast_path: true,
      kind: 'blocked',
    };
  }
  const shown = blocked.slice(0, MAX_BLOCKED_LIST);
  const lines = [`Blocked cards${scope}: ${blocked.length}`];
  for (const t of shown) {
    const project = t.project || 'default';
    const title = typeof t.title === 'string' && t.title.trim() ? t.title.trim() : '(no title)';
    const agent = t.assigned_agent ? ` (@${t.assigned_agent})` : '';
    lines.push(`- [${project}] ${t.id}: ${title}${agent}`);
  }
  if (blocked.length > shown.length) {
    lines.push(`- ...and ${blocked.length - shown.length} more.`);
  }
  return {
    answer: lines.join('\n'),
    sources: ['store:tasks'],
    fast_path: true,
    kind: 'blocked',
  };
}

function answerHealth(store) {
  const lines = [`Board health: running v${APP_VERSION}.`];
  if (store && typeof store.isStoreLoaded === 'function') {
    try {
      lines.push(`- store loaded: ${Boolean(store.isStoreLoaded())}`);
    } catch {
      // ignore accessor error
    }
  }
  if (store && typeof store.isReaperEnabled === 'function' && typeof store.isReaperRunning === 'function') {
    try {
      lines.push(`- reaper: enabled=${Boolean(store.isReaperEnabled())}, running=${Boolean(store.isReaperRunning())}`);
    } catch {
      // ignore accessor error
    }
  }
  let drift = null;
  try {
    drift = deployDriftStatus();
  } catch {
    drift = null;
  }
  if (drift && typeof drift === 'object') {
    const parts = [`status=${drift.status || 'unknown'}`];
    if (drift.reason) parts.push(`reason=${drift.reason}`);
    if (drift.latest_tag) parts.push(`latest=v${drift.latest_tag}`);
    if (drift.checked_at) parts.push(`checked_at=${drift.checked_at}`);
    lines.push(`- deploy drift: ${parts.join(', ')}`);
  }
  return {
    answer: lines.join('\n'),
    sources: ['version', 'deployDrift', 'store:health'],
    fast_path: true,
    kind: 'health',
  };
}

function answerBoardStatus(store, projects, targetStatus = null) {
  const snapshot = gatherSnapshot(store, { projects });
  if (!snapshot || snapshot.available === false) return null;
  const scope = formatScopeSuffix(projects);
  const byStatus = snapshot.by_status || {};

  if (targetStatus) {
    const count = Number(byStatus[targetStatus]) || 0;
    return {
      answer: `There ${count === 1 ? 'is' : 'are'} currently ${count} ${targetStatus} ${count === 1 ? 'card' : 'cards'}${scope} (out of ${snapshot.tasks_total} total).`,
      sources: ['store:snapshot'],
      fast_path: true,
      kind: 'status',
    };
  }

  const lines = [`Board status${scope} (v${snapshot.version}): ${snapshot.tasks_total} total cards.`];
  const orderedKeys = [
    ...STATUS_DISPLAY_ORDER.filter((k) => (byStatus[k] || 0) > 0),
    ...Object.keys(byStatus).filter((k) => !STATUS_DISPLAY_ORDER.includes(k) && (byStatus[k] || 0) > 0).sort(),
  ];
  if (orderedKeys.length > 0) {
    lines.push(`- by status: ${orderedKeys.map((k) => `${k}=${byStatus[k]}`).join(', ')}`);
  }
  const projectEntries = Object.entries(snapshot.by_project || {});
  if (projectEntries.length > 0) {
    const projText = projectEntries
      .sort((a, b) => b[1].total - a[1].total || a[0].localeCompare(b[0]))
      .slice(0, 10)
      .map(([name, info]) => `${name} (${info.total} total, ${info.done} done, ${info.active} active${info.blocked ? `, ${info.blocked} blocked` : ''})`)
      .join('; ');
    lines.push(`- by project: ${projText}`);
  }
  return {
    answer: lines.join('\n'),
    sources: ['store:snapshot'],
    fast_path: true,
    kind: 'status',
  };
}

/**
 * Attempt to answer an unambiguous live board query deterministically.
 *
 * @param {string} question
 * @param {object} [opts]
 * @param {object} [opts.store] - store module (defaults to server/store.js)
 * @param {string[]|null} [opts.projects] - optional KANBAN_ASK_SNAPSHOT_PROJECTS allow-list
 * @param {() => number} [opts.now] - optional clock
 * @returns {{ answer: string, sources: string[], fast_path: true, kind: 'status'|'blocked'|'health' } | null}
 */
export function tryAskFastPath(question, { store = storeModule, projects = null, now: _now = Date.now } = {}) {
  if (typeof question !== 'string' || question.trim().length > MAX_FAST_PATH_CHARS) return null;
  const { text, project } = splitProjectScope(question);
  const normalized = normalizeQuestion(text);
  if (!normalized) return null;

  if (project) {
    // A project-scoped question only has a deterministic answer for the two
    // per-project facts: its status counts and its blocked list.
    const resolved = resolveProject(store, projects, project);
    if (!resolved) return null;
    if (BLOCKED_LIST_RE.test(normalized)) return answerBlockedList(store, [resolved]);
    if (BOARD_STATUS_RE.test(normalized)) return answerBoardStatus(store, [resolved], null);
    return null;
  }

  if (BLOCKED_LIST_RE.test(normalized)) {
    return answerBlockedList(store, projects);
  }

  if (HEALTH_RE.test(normalized)) {
    return answerHealth(store);
  }

  const colMatch = normalized.match(COLUMN_COUNT_RE);
  if (colMatch) {
    const canonical = STATUS_ALIASES[colMatch[1]];
    if (canonical) {
      return answerBoardStatus(store, projects, canonical);
    }
  }

  if (BOARD_STATUS_RE.test(normalized)) {
    return answerBoardStatus(store, projects, null);
  }

  return null;
}
