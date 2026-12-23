/**
 * PR Completion Contract — gates READY_TO_SHIP -> DONE on exact-head GitHub CI
 * when a card declares a non-local `completion_contract`.
 *
 * Pure validation helpers + `verifyPrCompletionContract()` with injectable
 * `fetchImpl` so tests run completely offline without touching api.github.com.
 *
 * Security invariants:
 * - Optional literal `process.env.KANBAN_GITHUB_TOKEN` for private repos.
 * - Tokens and raw upstream response bodies are NEVER logged or returned in
 *   receipts/errors.
 * - Every outbound header value is pure ASCII.
 * - Fails closed on missing/pending/failing/cancelled/stale checks, auth
 *   errors, 404/5xx, pagination overflow, or network/parse errors.
 */

export const LOCAL_ONLY_CONTRACT = 'local-only';

const PR_URL_RE = /^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/pull\/([1-9][0-9]*)$/;
const OWNER_REPO_RE = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/;

const DEFAULT_API_BASE = 'https://api.github.com';
const DEFAULT_MAX_PAGES = 20;
const DEFAULT_TIMEOUT_MS = 15000;

function isValidSegment(seg) {
  return typeof seg === 'string' && seg.length > 0 && seg !== '.' && seg !== '..';
}

/**
 * Parses an exact GitHub PR URL (`https://github.com/<owner>/<repo>/pull/<num>`).
 * Returns `{ owner, repo, fullRepo, prNumber, url }` or `null`.
 */
export function parsePrUrl(val) {
  if (typeof val !== 'string') return null;
  const trimmed = val.trim();
  const m = PR_URL_RE.exec(trimmed);
  if (!m) return null;
  const [, owner, repo, numStr] = m;
  if (!isValidSegment(owner) || !isValidSegment(repo)) return null;
  const prNumber = Number(numStr);
  if (!Number.isSafeInteger(prNumber) || prNumber < 1) return null;
  return {
    owner,
    repo,
    fullRepo: `${owner}/${repo}`,
    prNumber,
    url: trimmed,
  };
}

/**
 * Parses a completion contract value.
 * Returns:
 * - `{ kind: 'local-only' }` for null/undefined/''/'local-only'
 * - `{ kind: 'repo', owner, repo, fullRepo }` for 'OWNER/REPO'
 * - `{ kind: 'pr', owner, repo, fullRepo, prNumber, url }` for exact PR URL
 * - `null` if invalid.
 */
export function parseCompletionContract(val) {
  if (val === undefined || val === null) return { kind: LOCAL_ONLY_CONTRACT };
  if (typeof val !== 'string') return null;
  const trimmed = val.trim();
  if (trimmed === '' || trimmed === LOCAL_ONLY_CONTRACT) {
    return { kind: LOCAL_ONLY_CONTRACT };
  }
  const pr = parsePrUrl(trimmed);
  if (pr) return { kind: 'pr', ...pr };
  const m = OWNER_REPO_RE.exec(trimmed);
  if (m) {
    const [, owner, repo] = m;
    if (isValidSegment(owner) && isValidSegment(repo)) {
      return { kind: 'repo', owner, repo, fullRepo: `${owner}/${repo}` };
    }
  }
  return null;
}

/**
 * Validates `completion_contract`: accepts null/undefined/'local-only',
 * 'OWNER/REPO', or exact GitHub PR URL. Returns an error message or null.
 */
export function validateCompletionContract(val) {
  if (val === undefined || val === null) return null;
  if (typeof val !== 'string') {
    return "completion_contract must be 'local-only', 'OWNER/REPO', or an exact GitHub PR URL";
  }
  const parsed = parseCompletionContract(val);
  if (!parsed) {
    return "completion_contract must be 'local-only', 'OWNER/REPO', or an exact GitHub PR URL (https://github.com/<owner>/<repo>/pull/<number>)";
  }
  return null;
}

/**
 * Validates `published_pr`: accepts null/undefined or exact GitHub PR URL.
 * Returns an error message or null.
 */
export function validatePublishedPr(val) {
  if (val === undefined || val === null) return null;
  if (typeof val !== 'string') {
    return 'published_pr must be an exact GitHub PR URL or null';
  }
  const trimmed = val.trim();
  if (trimmed === '') return null;
  if (!parsePrUrl(trimmed)) {
    return 'published_pr must be an exact GitHub PR URL (https://github.com/<owner>/<repo>/pull/<number>) or null';
  }
  return null;
}

/**
 * Normalizes `completion_contract` for storage.
 */
export function normalizeCompletionContract(val) {
  if (val === undefined || val === null) return LOCAL_ONLY_CONTRACT;
  const trimmed = String(val).trim();
  return trimmed === '' ? LOCAL_ONLY_CONTRACT : trimmed;
}

/**
 * Normalizes `published_pr` for storage.
 */
export function normalizePublishedPr(val) {
  if (val === undefined || val === null) return null;
  const trimmed = String(val).trim();
  return trimmed === '' ? null : trimmed;
}

/**
 * Removes any occurrence of `token` and GitHub token-like strings from text.
 */
export function scrubToken(text, token) {
  let out = String(text ?? '');
  if (typeof token === 'string' && token.length > 0) {
    out = out.split(token).join('[redacted]');
  }
  out = out.replace(/\b(gh[pousr]_[A-Za-z0-9_]{8,}|github_pat_[A-Za-z0-9_]{8,})\b/g, '[redacted]');
  out = out.replace(/(Bearer\s+)\S+/gi, '$1[redacted]');
  return out;
}

/**
 * Parses the `rel="next"` URL from an HTTP `Link` header.
 */
export function parseNextLink(linkHeader) {
  if (!linkHeader || typeof linkHeader !== 'string') return null;
  const parts = linkHeader.split(',');
  for (const part of parts) {
    const match = /<([^>]+)>\s*;\s*rel\s*=\s*"?next"?/i.exec(part.trim());
    if (match) return match[1].trim();
  }
  return null;
}

function buildHeaders(token) {
  const headers = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'agent-kanban-board',
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

function classifyHttpStatus(status) {
  if (status === 401 || status === 403) return 'auth_error';
  if (status === 404) return 'not_found';
  if (status >= 500) return 'upstream_error';
  return 'http_error';
}

function getHeader(res, name) {
  if (!res || !res.headers) return null;
  if (typeof res.headers.get === 'function') return res.headers.get(name);
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(res.headers)) {
    if (k.toLowerCase() === lower) return v;
  }
  return null;
}

async function fetchJson(url, { fetchImpl, headers, timeoutMs, token }) {
  let timer;
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  try {
    const opts = { method: 'GET', headers };
    if (controller && timeoutMs > 0) {
      opts.signal = controller.signal;
      timer = setTimeout(() => controller.abort(), timeoutMs);
    }
    const res = await fetchImpl(url, opts);
    if (!res || typeof res.status !== 'number') {
      return { ok: false, code: 'network_error', reason: 'Invalid HTTP response object' };
    }
    if (res.status < 200 || res.status >= 300) {
      return {
        ok: false,
        status: res.status,
        code: classifyHttpStatus(res.status),
        reason: `GitHub API returned HTTP ${res.status}`,
      };
    }
    let data;
    try {
      data = await res.json();
    } catch (err) {
      return {
        ok: false,
        status: res.status,
        code: 'parse_error',
        reason: scrubToken(`Failed to parse GitHub API response: ${err?.message || 'invalid JSON'}`, token),
      };
    }
    return { ok: true, status: res.status, data, headers: res.headers, res };
  } catch (err) {
    const isAbort = err && (err.name === 'AbortError' || err.code === 'ABORT_ERR');
    return {
      ok: false,
      code: isAbort ? 'timeout' : 'network_error',
      reason: scrubToken(
        isAbort ? `GitHub API request timed out after ${timeoutMs}ms` : `GitHub API request failed: ${err?.message || 'network error'}`,
        token,
      ),
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function fetchAllPages(startUrl, { fetchImpl, headers, timeoutMs, token, maxPages = DEFAULT_MAX_PAGES, extractItems = (d) => d }) {
  const items = [];
  let url = startUrl;
  let pages = 0;

  while (url) {
    if (pages >= maxPages) {
      return {
        ok: false,
        code: 'pagination_limit',
        reason: `GitHub API pagination exceeded ${maxPages} pages`,
      };
    }
    pages += 1;
    const res = await fetchJson(url, { fetchImpl, headers, timeoutMs, token });
    if (!res.ok) return res;
    const pageItems = extractItems(res.data);
    if (!Array.isArray(pageItems)) {
      return {
        ok: false,
        code: 'parse_error',
        reason: 'Unexpected GitHub API pagination payload shape',
      };
    }
    items.push(...pageItems);
    url = parseNextLink(getHeader(res.res, 'link'));
  }

  return { ok: true, items, pages };
}

function compareTimestampAndId(a, b) {
  const ta = Date.parse(a?.completed_at || a?.updated_at || a?.started_at || a?.created_at || '') || 0;
  const tb = Date.parse(b?.completed_at || b?.updated_at || b?.started_at || b?.created_at || '') || 0;
  if (ta !== tb) return ta - tb;
  const ia = Number(a?.id) || 0;
  const ib = Number(b?.id) || 0;
  return ia - ib;
}

function pickLatestByKey(items, keyFn) {
  const latest = new Map();
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const key = keyFn(item);
    if (typeof key !== 'string' || !key) continue;
    const prev = latest.get(key);
    if (!prev || compareTimestampAndId(item, prev) >= 0) {
      latest.set(key, item);
    }
  }
  return latest;
}

function evaluateCheckRun(run) {
  const status = String(run?.status || '').toLowerCase();
  const conclusion = String(run?.conclusion || '').toLowerCase();
  if (status !== 'completed') {
    return { state: 'pending', detail: status || 'unknown' };
  }
  if (conclusion === 'success' || conclusion === 'neutral' || conclusion === 'skipped') {
    return { state: 'success', detail: conclusion };
  }
  return { state: 'failed', detail: conclusion || 'unknown' };
}

function evaluateCommitStatus(st) {
  const state = String(st?.state || '').toLowerCase();
  if (state === 'success') return { state: 'success', detail: 'success' };
  if (state === 'pending') return { state: 'pending', detail: 'pending' };
  return { state: 'failed', detail: state || 'unknown' };
}

function makeReceipt({ ok, repo = null, prNumber = null, headSha = null, checkedAt, requiredChecks = [], code, reason, currentHeadSha }) {
  const receipt = {
    ok,
    repo,
    pr_number: prNumber,
    head_sha: headSha,
    checked_at: checkedAt,
    required_checks: requiredChecks,
  };
  if (code !== undefined) receipt.code = code;
  if (reason !== undefined) receipt.reason = reason;
  if (currentHeadSha !== undefined) receipt.current_head_sha = currentHeadSha;
  return receipt;
}

/**
 * Verifies a PR completion contract against GitHub branch protection, rulesets,
 * check-runs, and commit statuses at the exact PR head SHA.
 *
 * Re-reads the PR head SHA after pagination to reject stale green checks.
 *
 * Returns a compact receipt object (no tokens, no raw response bodies).
 */
export async function verifyPrCompletionContract({
  contract,
  publishedPr,
  fetchImpl = globalThis.fetch,
  token,
  apiBase = DEFAULT_API_BASE,
  maxPages = DEFAULT_MAX_PAGES,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  now = () => new Date().toISOString(),
} = {}) {
  const checkedAt = now();
  const parsedContract = parseCompletionContract(contract);
  if (!parsedContract) {
    return makeReceipt({
      ok: false,
      checkedAt,
      code: 'invalid_contract',
      reason: 'Invalid completion_contract format',
    });
  }

  if (parsedContract.kind === LOCAL_ONLY_CONTRACT) {
    return { ok: true, skipped: true, reason: LOCAL_ONLY_CONTRACT };
  }

  const parsedPr = parsePrUrl(publishedPr);
  if (!parsedPr) {
    return makeReceipt({
      ok: false,
      repo: parsedContract.fullRepo,
      prNumber: parsedContract.prNumber ?? null,
      checkedAt,
      code: 'missing_published_pr',
      reason: 'A valid published_pr GitHub PR URL is required for this completion_contract',
    });
  }

  if (parsedContract.kind === 'repo') {
    if (parsedPr.fullRepo.toLowerCase() !== parsedContract.fullRepo.toLowerCase()) {
      return makeReceipt({
        ok: false,
        repo: parsedContract.fullRepo,
        prNumber: parsedPr.prNumber,
        checkedAt,
        code: 'contract_mismatch',
        reason: `published_pr repo (${parsedPr.fullRepo}) does not match completion_contract (${parsedContract.fullRepo})`,
      });
    }
  } else if (parsedContract.kind === 'pr') {
    if (
      parsedPr.fullRepo.toLowerCase() !== parsedContract.fullRepo.toLowerCase() ||
      parsedPr.prNumber !== parsedContract.prNumber
    ) {
      return makeReceipt({
        ok: false,
        repo: parsedContract.fullRepo,
        prNumber: parsedPr.prNumber,
        checkedAt,
        code: 'contract_mismatch',
        reason: `published_pr does not match required PR ${parsedContract.fullRepo}#${parsedContract.prNumber}`,
      });
    }
  }

  if (typeof fetchImpl !== 'function') {
    return makeReceipt({
      ok: false,
      repo: parsedPr.fullRepo,
      prNumber: parsedPr.prNumber,
      checkedAt,
      code: 'network_error',
      reason: 'No fetch implementation available',
    });
  }

  const envToken = String(process.env.KANBAN_GITHUB_TOKEN || '').trim();
  const effectiveToken = token !== undefined ? String(token || '').trim() : envToken;
  const headers = buildHeaders(effectiveToken);
  const base = String(apiBase || DEFAULT_API_BASE).replace(/\/+$/, '');
  const repoPath = `${base}/repos/${encodeURIComponent(parsedPr.owner)}/${encodeURIComponent(parsedPr.repo)}`;
  const prUrl = `${repoPath}/pulls/${parsedPr.prNumber}`;

  // 1. Read PR metadata to capture exact head SHA and base branch.
  const prRes = await fetchJson(prUrl, { fetchImpl, headers, timeoutMs, token: effectiveToken });
  if (!prRes.ok) {
    return makeReceipt({
      ok: false,
      repo: parsedPr.fullRepo,
      prNumber: parsedPr.prNumber,
      checkedAt,
      code: prRes.code,
      reason: scrubToken(prRes.reason, effectiveToken),
    });
  }

  const headSha = prRes.data?.head?.sha;
  const baseRef = prRes.data?.base?.ref;
  if (typeof headSha !== 'string' || !headSha.trim() || typeof baseRef !== 'string' || !baseRef.trim()) {
    return makeReceipt({
      ok: false,
      repo: parsedPr.fullRepo,
      prNumber: parsedPr.prNumber,
      checkedAt,
      code: 'parse_error',
      reason: 'PR response missing head.sha or base.ref',
    });
  }

  // 2. Collect required status checks from branch protection AND rulesets.
  const requiredSet = new Set();
  const encodedBase = encodeURIComponent(baseRef);

  const protectionRes = await fetchJson(
    `${repoPath}/branches/${encodedBase}/protection/required_status_checks`,
    { fetchImpl, headers, timeoutMs, token: effectiveToken },
  );
  if (protectionRes.ok) {
    const data = protectionRes.data;
    if (Array.isArray(data?.contexts)) {
      for (const ctx of data.contexts) {
        if (typeof ctx === 'string' && ctx.trim()) requiredSet.add(ctx.trim());
      }
    }
    if (Array.isArray(data?.checks)) {
      for (const chk of data.checks) {
        if (typeof chk?.context === 'string' && chk.context.trim()) requiredSet.add(chk.context.trim());
      }
    }
  } else if (protectionRes.code !== 'not_found') {
    return makeReceipt({
      ok: false,
      repo: parsedPr.fullRepo,
      prNumber: parsedPr.prNumber,
      headSha,
      checkedAt,
      code: protectionRes.code,
      reason: scrubToken(protectionRes.reason, effectiveToken),
    });
  }

  const rulesRes = await fetchAllPages(
    `${repoPath}/rules/branches/${encodedBase}?per_page=100`,
    { fetchImpl, headers, timeoutMs, token: effectiveToken, maxPages },
  );
  if (rulesRes.ok) {
    for (const rule of rulesRes.items) {
      if (rule?.type !== 'required_status_checks') continue;
      const checks = rule?.parameters?.required_status_checks;
      if (!Array.isArray(checks)) continue;
      for (const chk of checks) {
        if (typeof chk?.context === 'string' && chk.context.trim()) requiredSet.add(chk.context.trim());
      }
    }
  } else if (rulesRes.code !== 'not_found') {
    return makeReceipt({
      ok: false,
      repo: parsedPr.fullRepo,
      prNumber: parsedPr.prNumber,
      headSha,
      checkedAt,
      code: rulesRes.code,
      reason: scrubToken(rulesRes.reason, effectiveToken),
    });
  }

  const requiredChecks = [...requiredSet].sort();
  if (requiredChecks.length === 0) {
    return makeReceipt({
      ok: false,
      repo: parsedPr.fullRepo,
      prNumber: parsedPr.prNumber,
      headSha,
      checkedAt,
      requiredChecks: [],
      code: 'missing_required_checks',
      reason: `No required status checks found for branch ${baseRef}`,
    });
  }

  // 3. Fetch check-runs and commit statuses at exact head SHA (paginated).
  const checkRunsRes = await fetchAllPages(
    `${repoPath}/commits/${encodeURIComponent(headSha)}/check-runs?per_page=100`,
    {
      fetchImpl,
      headers,
      timeoutMs,
      token: effectiveToken,
      maxPages,
      extractItems: (d) => d?.check_runs,
    },
  );
  if (!checkRunsRes.ok) {
    return makeReceipt({
      ok: false,
      repo: parsedPr.fullRepo,
      prNumber: parsedPr.prNumber,
      headSha,
      checkedAt,
      requiredChecks,
      code: checkRunsRes.code,
      reason: scrubToken(checkRunsRes.reason, effectiveToken),
    });
  }

  const statusesRes = await fetchAllPages(
    `${repoPath}/commits/${encodeURIComponent(headSha)}/statuses?per_page=100`,
    {
      fetchImpl,
      headers,
      timeoutMs,
      token: effectiveToken,
      maxPages,
      extractItems: (d) => d,
    },
  );
  if (!statusesRes.ok) {
    return makeReceipt({
      ok: false,
      repo: parsedPr.fullRepo,
      prNumber: parsedPr.prNumber,
      headSha,
      checkedAt,
      requiredChecks,
      code: statusesRes.code,
      reason: scrubToken(statusesRes.reason, effectiveToken),
    });
  }

  // 4. Re-read PR head SHA after pagination to reject stale green checks.
  const rereadPrRes = await fetchJson(prUrl, { fetchImpl, headers, timeoutMs, token: effectiveToken });
  if (!rereadPrRes.ok) {
    return makeReceipt({
      ok: false,
      repo: parsedPr.fullRepo,
      prNumber: parsedPr.prNumber,
      headSha,
      checkedAt,
      requiredChecks,
      code: rereadPrRes.code,
      reason: scrubToken(rereadPrRes.reason, effectiveToken),
    });
  }
  const rereadHeadSha = rereadPrRes.data?.head?.sha;
  if (typeof rereadHeadSha !== 'string' || !rereadHeadSha.trim()) {
    return makeReceipt({
      ok: false,
      repo: parsedPr.fullRepo,
      prNumber: parsedPr.prNumber,
      headSha,
      checkedAt,
      requiredChecks,
      code: 'parse_error',
      reason: 'Re-read PR response missing head.sha',
    });
  }
  if (rereadHeadSha !== headSha) {
    return makeReceipt({
      ok: false,
      repo: parsedPr.fullRepo,
      prNumber: parsedPr.prNumber,
      headSha,
      currentHeadSha: rereadHeadSha,
      checkedAt,
      requiredChecks,
      code: 'stale_head',
      reason: `PR head SHA moved during verification (${headSha} -> ${rereadHeadSha})`,
    });
  }

  // 5. Evaluate every required check against latest check-run / commit status.
  const latestRuns = pickLatestByKey(checkRunsRes.items, (r) => r?.name);
  const latestStatuses = pickLatestByKey(statusesRes.items, (s) => s?.context);

  const missing = [];
  const pending = [];
  const failed = [];

  for (const name of requiredChecks) {
    const run = latestRuns.get(name);
    const st = latestStatuses.get(name);
    if (!run && !st) {
      missing.push(name);
      continue;
    }
    const evals = [];
    if (run) evals.push(evaluateCheckRun(run));
    if (st) evals.push(evaluateCommitStatus(st));

    const anyFailed = evals.find((e) => e.state === 'failed');
    const anyPending = evals.find((e) => e.state === 'pending');
    if (anyFailed) {
      failed.push(`${name} (${anyFailed.detail})`);
    } else if (anyPending) {
      pending.push(`${name} (${anyPending.detail})`);
    }
  }

  if (failed.length > 0) {
    return makeReceipt({
      ok: false,
      repo: parsedPr.fullRepo,
      prNumber: parsedPr.prNumber,
      headSha,
      checkedAt,
      requiredChecks,
      code: 'checks_failed',
      reason: `Required checks failed: ${failed.join(', ')}`,
    });
  }
  if (pending.length > 0) {
    return makeReceipt({
      ok: false,
      repo: parsedPr.fullRepo,
      prNumber: parsedPr.prNumber,
      headSha,
      checkedAt,
      requiredChecks,
      code: 'checks_pending',
      reason: `Required checks pending: ${pending.join(', ')}`,
    });
  }
  if (missing.length > 0) {
    return makeReceipt({
      ok: false,
      repo: parsedPr.fullRepo,
      prNumber: parsedPr.prNumber,
      headSha,
      checkedAt,
      requiredChecks,
      code: 'missing_required_check',
      reason: `Required checks missing at head ${headSha}: ${missing.join(', ')}`,
    });
  }

  return makeReceipt({
    ok: true,
    repo: parsedPr.fullRepo,
    prNumber: parsedPr.prNumber,
    headSha,
    checkedAt,
    requiredChecks,
  });
}
