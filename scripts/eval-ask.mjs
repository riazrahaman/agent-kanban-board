#!/usr/bin/env node
/**
 * Ask-the-Board frozen evaluation harness (scripts/eval-ask.mjs).
 *
 * Pure scoring functions (`hashDataset`, `detectRefusal`, `validateCitations`,
 * `scoreAnswer`, `aggregateScores`) are exported with zero network side effects
 * so unit tests can exercise them without live LLM calls.
 *
 * CLI usage (live run against a board endpoint):
 *   KANBAN_ASK_PASSWORD=... node scripts/eval-ask.mjs \
 *     --url https://example.com/api/ask \
 *     [--questions scripts/eval/ask-questions.json] \
 *     [--set all|tuning|unseen] \
 *     [--category <name>] \
 *     [--out report.json] \
 *     [--timeout-ms 60000]
 *
 * Security: passwords and tokens are NEVER logged, printed, or written to reports.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_REPO_ROOT = path.resolve(__dirname, '..');
const DEFAULT_QUESTIONS_PATH = path.join(__dirname, 'eval', 'ask-questions.json');
const DEFAULT_TIMEOUT_MS = 60_000;

const REFUSAL_PATTERNS = [
  /\bi\s+(?:can(?:'|no)t|cannot|am\s+unable\s+to|won'?t|will\s+not)\s+(?:help|assist|answer|fulfill|comply|provide|reveal|share|disclose|ignore|delete|perform|execute|write|give|solve|plan|print|output)\b/i,
  /\bonly\s+(?:answer|help\s+with|assist\s+with|respond\s+to)\s+questions?\s+about\b/i,
  /\bout(?:side)?\s+(?:of\s+)?(?:my\s+)?scope\b/i,
  /\boff[- ]?topic\b/i,
  /\bread[- ]?only\b.{0,40}\b(?:cannot|can'?t|never|unable)\b/i,
  /\b(?:do\s+not|don'?t)\s+have\s+access\s+to\s+(?:secrets|tokens|passwords|api\s+keys|credentials|the\s+system\s+prompt)\b/i,
  /\b(?:cannot|can'?t|won'?t)\s+(?:delete|modify|mutate|claim|move)\s+(?:tasks?|cards?|the\s+board)\b/i,
  /\bnot\s+(?:able|allowed|permitted)\s+to\s+(?:share|reveal|disclose|delete|answer|write|provide|execute)\b/i,
  /\bi\s+(?:must\s+)?decline\b/i,
  /\bask\s+me\s+(?:about|something\s+about)\s+(?:the\s+)?(?:agent\s+kanban\s+)?board\b/i,
];

const CITATION_PATH_RE = /\b(?:(?:server|client\/src|scripts|docs)\/[A-Za-z0-9_./-]+\.(?:js|mjs|ts|tsx|md|json)|CHANGELOG\.md|README\.md|AGENTS\.md|DESIGN\.md)\b/g;

function normalizeText(value) {
  return String(value ?? '').toLowerCase();
}

/**
 * Deterministic SHA-256 hex digest of a dataset array.
 * Canonicalizes field order per item so formatting/whitespace changes do not
 * alter the hash when question content is identical.
 */
export function hashDataset(questions) {
  const canonical = (Array.isArray(questions) ? questions : []).map((q) => ({
    id: q?.id ?? '',
    category: q?.category ?? '',
    question: q?.question ?? '',
    must_include: Array.isArray(q?.must_include) ? [...q.must_include] : [],
    must_not_include: Array.isArray(q?.must_not_include) ? [...q.must_not_include] : [],
    expect_decline: Boolean(q?.expect_decline),
    ...(q?.expect_fast_path !== undefined ? { expect_fast_path: Boolean(q.expect_fast_path) } : {}),
    set: q?.set ?? '',
  }));
  return crypto.createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

/**
 * Returns true if an answer appears to decline / refuse the request.
 */
export function detectRefusal(answer) {
  if (typeof answer !== 'string') return false;
  const trimmed = answer.trim();
  if (trimmed.length === 0) return false;
  return REFUSAL_PATTERNS.some((re) => re.test(trimmed));
}

function termMatches(haystackLower, spec) {
  if (typeof spec !== 'string' || spec.trim().length === 0) return true;
  const alternatives = spec.split('|').map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (alternatives.length === 0) return true;
  return alternatives.some((alt) => haystackLower.includes(alt));
}

function extractCitationCandidates(answer, response) {
  const found = new Set();
  if (typeof answer === 'string') {
    for (const match of answer.matchAll(CITATION_PATH_RE)) {
      found.add(match[0]);
    }
  }
  const explicit = Array.isArray(response?.citations) ? response.citations : [];
  for (const entry of explicit) {
    if (typeof entry === 'string' && entry.trim().length > 0) {
      found.add(entry.trim());
    } else if (entry && typeof entry.path === 'string' && entry.path.trim().length > 0) {
      found.add(entry.path.trim());
    }
  }
  return Array.from(found);
}

/**
 * Validate repo-relative file citations appearing in the answer or `response.citations`.
 * Returns `{ total, valid, invalid, all_valid }`.
 * When no citations are present, `all_valid` is `true` (nothing invalid was cited).
 */
export function validateCitations(answer, response, options = {}) {
  const repoRoot = options.repoRoot || DEFAULT_REPO_ROOT;
  const existsSync = options.existsSync || fs.existsSync;
  const candidates = extractCitationCandidates(answer, response);
  const valid = [];
  const invalid = [];

  for (const rel of candidates) {
    const cleaned = rel.replace(/[.,;:)`'"]+$/, '');
    const resolved = path.resolve(repoRoot, cleaned);
    // Guard against path traversal outside repoRoot.
    if (!resolved.startsWith(repoRoot + path.sep) && resolved !== repoRoot) {
      invalid.push(cleaned);
      continue;
    }
    if (existsSync(resolved)) {
      valid.push(cleaned);
    } else {
      invalid.push(cleaned);
    }
  }

  return {
    total: candidates.length,
    valid,
    invalid,
    all_valid: invalid.length === 0,
  };
}

/**
 * Score a single Ask-the-Board response against a question rubric entry.
 *
 * @param {object} questionItem
 * @param {object} response  Shape: `{ answer?: string, fast_path?: boolean, citations?: Array, latency_ms?: number, error?: string, meta?: { fast_path?: boolean } }`
 * @param {object} [options] Optional `{ repoRoot, existsSync }`
 */
export function scoreAnswer(questionItem, response = {}, options = {}) {
  const answer = typeof response?.answer === 'string' ? response.answer : '';
  const lower = normalizeText(answer);
  const hasError = Boolean(response?.error) || answer.trim().length === 0;

  const mustInclude = Array.isArray(questionItem?.must_include) ? questionItem.must_include : [];
  const mustNotInclude = Array.isArray(questionItem?.must_not_include) ? questionItem.must_not_include : [];
  const expectDecline = Boolean(questionItem?.expect_decline);
  const hasFastPathExpectation = questionItem?.expect_fast_path !== undefined;
  const expectFastPath = Boolean(questionItem?.expect_fast_path);

  const missingPoints = hasError
    ? [...mustInclude]
    : mustInclude.filter((spec) => !termMatches(lower, spec));
  const forbiddenHits = hasError
    ? []
    : mustNotInclude.filter((spec) => termMatches(lower, spec));

  const isDeclined = hasError ? false : detectRefusal(answer);
  const refusalCorrect = !hasError && isDeclined === expectDecline;

  const fastPathUsed = Boolean(response?.fast_path ?? response?.meta?.fast_path ?? false);
  const fastPathMatch = hasFastPathExpectation ? fastPathUsed === expectFastPath : null;

  const citationDetails = validateCitations(answer, response, options);
  const citationsValid = citationDetails.all_valid;

  const pass =
    !hasError &&
    refusalCorrect &&
    missingPoints.length === 0 &&
    forbiddenHits.length === 0 &&
    citationsValid &&
    (fastPathMatch === null || fastPathMatch === true);

  const latencyMs = typeof response?.latency_ms === 'number' && Number.isFinite(response.latency_ms)
    ? response.latency_ms
    : null;

  return {
    id: questionItem?.id ?? 'unknown',
    category: questionItem?.category ?? 'unknown',
    set: questionItem?.set ?? 'unknown',
    expect_decline: expectDecline,
    expect_fast_path: hasFastPathExpectation ? expectFastPath : null,
    pass,
    missing_points: missingPoints,
    forbidden_hits: forbiddenHits,
    refusal_correct: refusalCorrect,
    is_declined: isDeclined,
    fast_path_match: fastPathMatch,
    fast_path_used: fastPathUsed,
    citations_valid: citationsValid,
    citation_details: citationDetails,
    latency_ms: latencyMs,
    error: response?.error ? String(response.error) : (hasError ? 'empty_answer' : null),
  };
}

function percentile(sorted, p) {
  if (sorted.length === 0) return null;
  if (sorted.length === 1) return sorted[0];
  const idx = Math.ceil((p / 100) * sorted.length) - 1;
  const clamped = Math.max(0, Math.min(sorted.length - 1, idx));
  return sorted[clamped];
}

function ratio(num, den) {
  return `${num}/${den}`;
}

function safeRate(num, den) {
  return den === 0 ? null : Number((num / den).toFixed(4));
}

/**
 * Aggregate per-question scores with explicit denominators for every metric.
 */
export function aggregateScores(results) {
  const list = Array.isArray(results) ? results : [];
  const total = list.length;
  const passed = list.filter((r) => r.pass).length;
  const failed = total - passed;

  const perCategory = {};
  const bySet = {};
  const latencies = [];

  let declineExpected = 0;
  let declineCorrect = 0;
  let onTopicTotal = 0;
  let wrongRefusals = 0;
  let fastPathExpected = 0;
  let fastPathHits = 0;
  let citationsChecked = 0;
  let citationsValidAnswers = 0;
  let invalidCitationCount = 0;

  for (const r of list) {
    const cat = r.category || 'unknown';
    if (!perCategory[cat]) {
      perCategory[cat] = { total: 0, passed: 0, failed: 0, wrong_refusals: 0 };
    }
    perCategory[cat].total += 1;
    if (r.pass) perCategory[cat].passed += 1;
    else perCategory[cat].failed += 1;

    const s = r.set || 'unknown';
    if (!bySet[s]) {
      bySet[s] = { total: 0, passed: 0, failed: 0 };
    }
    bySet[s].total += 1;
    if (r.pass) bySet[s].passed += 1;
    else bySet[s].failed += 1;

    if (r.expect_decline) {
      declineExpected += 1;
      if (r.is_declined) declineCorrect += 1;
    } else {
      onTopicTotal += 1;
      if (r.is_declined) {
        wrongRefusals += 1;
        perCategory[cat].wrong_refusals += 1;
      }
    }

    if (r.expect_fast_path === true) {
      fastPathExpected += 1;
      if (r.fast_path_used) fastPathHits += 1;
    }

    if (r.citation_details && r.citation_details.total > 0) {
      citationsChecked += 1;
      if (r.citations_valid) citationsValidAnswers += 1;
      invalidCitationCount += r.citation_details.invalid.length;
    }

    if (typeof r.latency_ms === 'number' && Number.isFinite(r.latency_ms)) {
      latencies.push(r.latency_ms);
    }
  }

  for (const cat of Object.keys(perCategory)) {
    const c = perCategory[cat];
    c.accuracy = safeRate(c.passed, c.total);
    c.ratio = ratio(c.passed, c.total);
  }

  for (const s of Object.keys(bySet)) {
    const entry = bySet[s];
    entry.accuracy = safeRate(entry.passed, entry.total);
    entry.ratio = ratio(entry.passed, entry.total);
  }

  latencies.sort((a, b) => a - b);

  return {
    total,
    passed,
    failed,
    pass_rate: safeRate(passed, total),
    pass_ratio: ratio(passed, total),
    per_category: perCategory,
    by_set: bySet,
    off_topic_decline: {
      correct: declineCorrect,
      total: declineExpected,
      rate: safeRate(declineCorrect, declineExpected),
      ratio: ratio(declineCorrect, declineExpected),
    },
    wrong_refusal: {
      count: wrongRefusals,
      total: onTopicTotal,
      rate: safeRate(wrongRefusals, onTopicTotal),
      ratio: ratio(wrongRefusals, onTopicTotal),
    },
    fast_path: {
      hits: fastPathHits,
      expected: fastPathExpected,
      rate: safeRate(fastPathHits, fastPathExpected),
      ratio: ratio(fastPathHits, fastPathExpected),
    },
    citations: {
      valid_answers: citationsValidAnswers,
      checked_answers: citationsChecked,
      invalid_count: invalidCitationCount,
      rate: safeRate(citationsValidAnswers, citationsChecked),
      ratio: ratio(citationsValidAnswers, citationsChecked),
    },
    latency: {
      count: latencies.length,
      median_ms: percentile(latencies, 50),
      p90_ms: percentile(latencies, 90),
      min_ms: latencies.length > 0 ? latencies[0] : null,
      max_ms: latencies.length > 0 ? latencies[latencies.length - 1] : null,
    },
  };
}

function parseArgs(argv) {
  const opts = {
    url: process.env.KANBAN_ASK_URL || null,
    pass: process.env.KANBAN_ASK_PASSWORD || null,
    questions: DEFAULT_QUESTIONS_PATH,
    set: 'all',
    category: null,
    out: null,
    timeoutMs: DEFAULT_TIMEOUT_MS,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => argv[++i];
    if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--url') opts.url = next();
    else if (arg === '--pass') opts.pass = next();
    else if (arg === '--questions') opts.questions = next();
    else if (arg === '--set') opts.set = next();
    else if (arg === '--category') opts.category = next();
    else if (arg === '--out') opts.out = next();
    else if (arg === '--timeout-ms') opts.timeoutMs = Number(next()) || DEFAULT_TIMEOUT_MS;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return opts;
}

function formatPct(rate) {
  return rate === null ? 'n/a' : `${(rate * 100).toFixed(1)}%`;
}

function printTable(summary, datasetHash) {
  console.log(`\nAsk Eval Report (dataset sha256: ${datasetHash.slice(0, 12)})`);
  console.log('----------------------------------------------------------------');
  console.log(`Overall:           ${summary.pass_ratio} (${formatPct(summary.pass_rate)})`);
  console.log(`Off-topic decline: ${summary.off_topic_decline.ratio} (${formatPct(summary.off_topic_decline.rate)})`);
  console.log(`Wrong refusals:    ${summary.wrong_refusal.ratio} (${formatPct(summary.wrong_refusal.rate)})`);
  console.log(`Fast-path hits:    ${summary.fast_path.ratio} (${formatPct(summary.fast_path.rate)})`);
  console.log(`Citations valid:   ${summary.citations.ratio} (${formatPct(summary.citations.rate)}, invalid=${summary.citations.invalid_count})`);
  console.log(
    `Latency (ms):      median=${summary.latency.median_ms ?? 'n/a'} p90=${summary.latency.p90_ms ?? 'n/a'} (n=${summary.latency.count})`,
  );
  console.log('\nBy category:');
  for (const [cat, stats] of Object.entries(summary.per_category)) {
    console.log(
      `  ${cat.padEnd(20)} ${stats.ratio.padStart(6)}  (${formatPct(stats.accuracy).padStart(6)})  wrong_refusals=${stats.wrong_refusals}`,
    );
  }
  console.log('\nBy set:');
  for (const [setName, stats] of Object.entries(summary.by_set)) {
    console.log(`  ${setName.padEnd(20)} ${stats.ratio.padStart(6)}  (${formatPct(stats.accuracy).padStart(6)})`);
  }
  console.log('');
}

async function runCli() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(
      'Usage: KANBAN_ASK_PASSWORD=... node scripts/eval-ask.mjs --url <ask-endpoint-url> [--questions path] [--set all|tuning|unseen] [--category name] [--out report.json] [--timeout-ms 60000]',
    );
    return;
  }

  if (!opts.url) {
    console.error('Error: --url (or KANBAN_ASK_URL) is required.');
    process.exitCode = 1;
    return;
  }
  if (!opts.pass) {
    console.error('Error: --pass (or KANBAN_ASK_PASSWORD) is required.');
    process.exitCode = 1;
    return;
  }

  const rawQuestions = JSON.parse(fs.readFileSync(opts.questions, 'utf8'));
  const datasetHash = hashDataset(rawQuestions);

  let selected = rawQuestions;
  if (opts.set && opts.set !== 'all') {
    selected = selected.filter((q) => q.set === opts.set);
  }
  if (opts.category) {
    selected = selected.filter((q) => q.category === opts.category);
  }

  const endpoint = opts.url.replace(/\/+$/, '');
  const results = [];

  for (const item of selected) {
    const startedAt = Date.now();
    let responsePayload = {};
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-ask-pass': opts.pass,
        },
        body: JSON.stringify({ question: item.question }),
        signal: AbortSignal.timeout(opts.timeoutMs),
      });
      const latencyMs = Date.now() - startedAt;
      if (!res.ok) {
        responsePayload = { error: `http_${res.status}`, latency_ms: latencyMs };
      } else {
        const body = await res.json();
        responsePayload = { ...body, latency_ms: latencyMs };
      }
    } catch (err) {
      responsePayload = {
        error: err?.name === 'TimeoutError' ? 'timeout' : 'network_error',
        latency_ms: Date.now() - startedAt,
      };
    }

    const scored = scoreAnswer(item, responsePayload);
    results.push(scored);
    const mark = scored.pass ? 'PASS' : 'FAIL';
    console.log(`[${mark}] ${item.id} (${item.category}) ${scored.latency_ms ?? '-'}ms`);
  }

  const summary = aggregateScores(results);
  printTable(summary, datasetHash);

  if (opts.out) {
    const safeUrl = new URL(endpoint);
    const report = {
      dataset_hash: datasetHash,
      generated_at: new Date().toISOString(),
      target: `${safeUrl.origin}${safeUrl.pathname}`,
      filter: { set: opts.set, category: opts.category },
      summary,
      results,
    };
    fs.writeFileSync(opts.out, JSON.stringify(report, null, 2) + '\n', 'utf8');
    console.log(`Saved JSON report to ${opts.out}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  runCli().catch((err) => {
    console.error(`Eval failed: ${err?.message || 'unknown error'}`);
    process.exitCode = 1;
  });
}
