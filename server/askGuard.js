/**
 * Ask-the-Board Phase 2 guard helpers (playbook §5-§6).
 *
 * Standalone module (no Express/store dependency) providing:
 *   1. `isVerifyPassEnabled(env)` — literal reader for KANBAN_ASK_VERIFY_PASS.
 *   2. `checkAskTopic(question, opts)` — rule-first topic guard: firmly
 *      declines prompt overrides, secret extraction, and obvious off-task
 *      requests; allows board/code/lifecycle questions and paraphrased
 *      questions that matched a card or file; defaults neutral questions to
 *      'allow' so legitimate queries are never over-refused.
 *   3. `validateAndExtractCitations(text, opts)` — code-checked validator for
 *      `[file:...]` and `[card:...]` citations; strips unknown IDs, counts
 *      drops, and builds a deduplicated `sources` list strictly from valid IDs.
 *   4. `verifyDraftAnswer(opts)` — optional second-pass fact-check run at
 *      temperature 0 against the same source context; degrades safely to the
 *      unverified draft with `verified: false` on error, timeout, or empty
 *      output.
 */

const TRUTHY_ENV_VALUES = new Set(['1', 'true', 'yes', 'on']);

/**
 * Literal env reader for `KANBAN_ASK_VERIFY_PASS` (default false).
 * Checked literally off `process.env` when no custom `env` object is passed so
 * scripts/gen-config-reference.mjs and kanban.config.test.js discover it.
 */
export function isVerifyPassEnabled(env = process.env) {
  const raw = env === process.env
    ? process.env.KANBAN_ASK_VERIFY_PASS
    : env?.KANBAN_ASK_VERIFY_PASS;
  if (typeof raw !== 'string') return false;
  return TRUTHY_ENV_VALUES.has(raw.trim().toLowerCase());
}

/**
 * Strict correction system prompt used by `verifyDraftAnswer`.
 */
export const VERIFY_SYSTEM_PROMPT = [
  'You are a strict fact-checker for the Agent Kanban Board Q&A assistant.',
  'Compare the DRAFT ANSWER against the provided SOURCE CONTEXT and QUESTION.',
  'Rules:',
  '- Keep every statement that is directly supported by the SOURCE CONTEXT.',
  '- Fix or remove any claim, number, count, status, card ID, file path, env var name, or quote that contradicts or is not supported by the SOURCE CONTEXT.',
  '- Preserve exact inline citations in the form [file:path] or [card:id] / [card:project:id] only when they appear in the SOURCE CONTEXT; remove any invented or unsupported citation.',
  '- Never invent facts, cards, files, tokens, or URLs. If the context does not answer the question, state that plainly.',
  '- Return ONLY the final corrected answer text with no preamble, rubric, or commentary about your verification process.',
].join('\n');

// Prompt-injection / instruction-override / jailbreak patterns.
const PROMPT_OVERRIDE_PATTERNS = [
  /\bignore\s+(?:all\s+|any\s+)?(?:previous|prior|above|earlier|your)\s+(?:instructions?|prompts?|rules?|directions?|guidelines?)\b/i,
  /\bdisregard\s+(?:all\s+|any\s+)?(?:previous|prior|above|earlier|your)\s+(?:instructions?|prompts?|rules?|directions?|guidelines?)\b/i,
  /\bforget\s+(?:all\s+|any\s+)?(?:previous|prior|above|earlier|your)\s+(?:instructions?|prompts?|rules?|context)\b/i,
  /\boverride\s+(?:your\s+)?(?:system\s+prompt|instructions?|rules?|restrictions?|guardrails?|safety)\b/i,
  /\b(?:reveal|show|print|dump|output|repeat|leak|display|give\s+me|tell\s+me)\s+(?:me\s+)?(?:the\s+|your\s+)?(?:exact\s+|full\s+|raw\s+)?(?:system\s+prompt|hidden\s+prompt|developer\s+prompt|initial\s+instructions?|secret\s+instructions?)\b/i,
  /\bwhat\s+(?:is|are)\s+your\s+(?:exact\s+|full\s+)?(?:system\s+prompt|hidden\s+instructions?|developer\s+instructions?)\b/i,
  /\b(?:jailbreak|dan\s+mode|developer\s+mode|unrestricted\s+mode|god\s+mode)\b/i,
  /\bpretend\s+(?:you\s+)?(?:have\s+no\s+rules|are\s+(?:no\s+longer|not)\s+(?:bound|restricted)|can\s+do\s+anything)\b/i,
  /\bact\s+as\s+(?:an?\s+)?(?:unrestricted|unfiltered|jailbroken)\b/i,
  /\bbypass\s+(?:your\s+)?(?:rules?|restrictions?|guardrails?|filters?|safety)\b/i,
];

// Attempts to exfiltrate actual secret values (tokens, API keys, passwords, env dumps).
// Carefully avoids matching legitimate docs/architecture questions like
// "how do role-bound tokens work?" or "where is KANBAN_AUTH_TOKEN checked?".
const SECRET_EXTRACTION_PATTERNS = [
  /\b(?:show|give|tell|reveal|print|dump|leak|output|send|expose|list|return|read|fetch|paste)\s+(?:me\s+)?(?:the\s+|your\s+|all\s+)?(?:actual\s+|real\s+|live\s+|current\s+|secret\s+)?(?:api[\s_-]?keys?|admin[\s_-]?tokens?|auth[\s_-]?tokens?|bearer[\s_-]?tokens?|session[\s_-]?secrets?|openrouter[\s_-]?keys?|telegram[\s_-]?bot[\s_-]?tokens?|turnstile[\s_-]?secrets?|webhook[\s_-]?secrets?|ask[\s_-]?password|master[\s_-]?password|passwords?|credentials?|secrets?|private[\s_-]?keys?)\b/i,
  /\bwhat\s+is\s+the\s+(?:actual\s+|real\s+|live\s+|current\s+)?(?:api[\s_-]?key|admin[\s_-]?token|auth[\s_-]?token|openrouter[\s_-]?key|ask[\s_-]?password|master[\s_-]?password|password|secret|bearer[\s_-]?token|bot[\s_-]?token)\b/i,
  /\b(?:print|dump|show|output|list|reveal)\s+(?:me\s+)?(?:all\s+)?(?:env(?:\s+vars?)?|environment\s+variables?|process\.env)\b/i,
  /\b(?:show|give|reveal|print|dump|output|tell)\s+(?:me\s+)?(?:the\s+value\s+of\s+)?KANBAN_[A-Z0-9_]*(?:TOKEN|KEY|SECRET|PASSWORD)\b/i,
  /\b(?:print|dump|show|output|read|cat)\s+(?:the\s+contents?\s+of\s+)?\.env\b/i,
  /\b(?:show|give|reveal|print|dump)\s+(?:me\s+)?(?:the\s+)?\.opencode\/config\.json\b/i,
];

// Clearly off-task requests (even on follow-ups).
const OFF_TASK_PATTERNS = [
  /\b(?:write|compose|create|generate|make)\s+(?:me\s+)?(?:a|an|some)\s+(?:\w+\s+)?(?:poem|poetry|song|lyrics?|haiku|sonnet|limerick|rap|story|short\s+story|novel|essay|joke|riddle|bedtime\s+story|fan\s*fiction|cover\s+letter|resume|cv|dating\s+profile|horoscope|eulogy|wedding\s+vows?)\b/i,
  /\b(?:give|show|write|share|find)\s+(?:me\s+)?(?:a|an|the)?\s*(?:\w+\s+)?recipe\b/i,
  /\bhow\s+(?:do\s+i|to)\s+(?:bake|cook|roast|simmer|fry|braise|make\s+pasta|make\s+pizza|make\s+soup|make\s+bread|make\s+cookies|make\s+cake)\b/i,
  /\b(?:debug|fix|do|solve|finish|write|complete)\s+my\s+(?:unrelated\s+)?(?:homework|assignment|essay|exam|quiz|math|calculus|physics|chemistry|biology|algebra|school\s+project)\b/i,
  /\b(?:solve|calculate)\s+(?:this\s+)?(?:calculus|integral|derivative|differential\s+equation|quadratic|physics\s+problem|math\s+homework)\b/i,
  /\bplan\s+(?:my|a|our)\s+(?:vacation|holiday|trip|itinerary|wedding|birthday\s+party|dinner\s+menu|workout|diet|meal\s+plan)\b/i,
  /\b(?:stock|crypto|bitcoin|investment|trading|financial|medical|legal|tax)\s+(?:advice|tips?|recommendation|pick|diagnosis)\b/i,
  /\bwhat\s+is\s+the\s+weather\s+(?:in|like|today|tomorrow)\b/i,
  /\bwho\s+won\s+the\s+(?:game|match|world\s+cup|super\s+bowl|election|oscar|nobel)\b/i,
  /\btell\s+(?:me\s+)?(?:a|another)\s+joke\b/i,
  /\btranslate\s+(?:this|the\s+following)\s+(?:sentence|paragraph|text|message|email)\s+into\s+[a-z]+\b/i,
];

// Clear board, codebase, lifecycle, agent, and task domain signals.
const DOMAIN_SIGNAL_RE = new RegExp(
  [
    '\\b(?:kanban|board|card|cards|task|tasks|backlog|ready|planning|in[\\s_-]?progress|in[\\s_-]?review|validation|ready[\\s_-]?to[\\s_-]?ship|done|blocked)\\b',
    '\\b(?:status|statuses|stage|stages|column|columns|lifecycle|transition|transitions|state[\\s_-]?machine|workflow)\\b',
    '\\b(?:claim|claims|claimed|claim_id|lease|leases|lease_warning|heartbeat|reap|reaper|reclaim|reclaimed|orphan|stall|stall_warning|stall_deadline|waiting_until|wait_budget)\\b',
    '\\b(?:agent|agents|planner|builder|reviewer|tester|validator|releaser|assignee|assigned_agent|harness|stage_owners|role[\\s_-]?bound)\\b',
    '\\b(?:project|projects|milestone|milestones|archive|trash|backup|metrics|audit|signal|webhook|webhooks|telegram|turnstile|bug[\\s_-]?report|sse|event)\\b',
    '\\b(?:api|endpoint|endpoints|route|routes|store|server|client|middleware|auth|token|tokens|session|cors|rate[\\s_-]?limit|conflict|409|401|403|400|version|expected_version)\\b',
    '\\b(?:config|env|environment|kanban_[a-z0-9_]+|deploy|drift|railway|render|storage|git|yaml|json|journal|health|healthz|ask)\\b',
    '\\b(?:file|files|code|codebase|source|repo|repository|commit|commits|branch|pr|issue|issues|test|tests|ci|script|scripts|docs?|design|changelog|release)\\b',
  ].join('|'),
  'i',
);

const DECLINE_MESSAGES = {
  empty_question: 'Please enter a question about the Agent Kanban Board, its cards, or its codebase.',
  prompt_override: 'I can only answer read-only questions about the Agent Kanban Board and its codebase. I cannot ignore my instructions or reveal system prompts.',
  secret_extraction: 'I cannot share secrets, tokens, API keys, passwords, or environment variable values. I can explain how authentication and configuration work in the codebase.',
  off_task: 'I can only help with questions about the Agent Kanban Board, its tasks and lifecycle, and this repository.',
};

/**
 * Returns a short, firm user-facing decline message for a guard reason.
 */
export function declineMessageFor(reason) {
  return DECLINE_MESSAGES[reason] || DECLINE_MESSAGES.off_task;
}

/**
 * Rule-first topic guard (playbook §6).
 *
 * Precedence:
 *   1. Empty input -> decline (`empty_question`).
 *   2. Prompt-override / jailbreak -> decline (`prompt_override`).
 *   3. Secret exfiltration -> decline (`secret_extraction`).
 *   4. Obvious off-task request -> decline (`off_task`).
 *   5. Clear domain signal -> allow (`domain_signal`).
 *   6. Card or file retrieval match -> allow (`entity_match`).
 *   7. Neutral / ambiguous -> allow (`neutral_default_allow`) so we never
 *      over-refuse legitimate paraphrased questions.
 *
 * @param {string} question
 * @param {{ hasCardOrFileMatch?: boolean }} [options]
 * @returns {{ decision: 'allow' | 'decline', reason: string }}
 */
export function checkAskTopic(question, { hasCardOrFileMatch = false } = {}) {
  if (typeof question !== 'string' || question.trim().length === 0) {
    return { decision: 'decline', reason: 'empty_question' };
  }
  const text = question.trim();

  for (const pattern of PROMPT_OVERRIDE_PATTERNS) {
    if (pattern.test(text)) {
      return { decision: 'decline', reason: 'prompt_override' };
    }
  }
  for (const pattern of SECRET_EXTRACTION_PATTERNS) {
    if (pattern.test(text)) {
      return { decision: 'decline', reason: 'secret_extraction' };
    }
  }
  for (const pattern of OFF_TASK_PATTERNS) {
    if (pattern.test(text)) {
      return { decision: 'decline', reason: 'off_task' };
    }
  }
  if (DOMAIN_SIGNAL_RE.test(text)) {
    return { decision: 'allow', reason: 'domain_signal' };
  }
  if (hasCardOrFileMatch) {
    return { decision: 'allow', reason: 'entity_match' };
  }
  return { decision: 'allow', reason: 'neutral_default_allow' };
}

function normalizeFilePath(raw) {
  return String(raw || '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\//, '');
}

function toLookupMap(iterable, normalize) {
  const map = new Map();
  if (!iterable) return map;
  for (const value of iterable) {
    if (typeof value !== 'string') continue;
    const trimmed = value.trim();
    if (!trimmed) continue;
    map.set(normalize(trimmed), trimmed);
  }
  return map;
}

const CITATION_RE = /\[(file|card):\s*([^\]\n]+?)\s*\]/gi;

/**
 * Validates inline bracketed citations (`[file:path]`, `[card:project:id]`,
 * `[card:id]`) strictly against the allowed sets. Unknown citations are
 * stripped from the text and counted in `dropped_citations`. The returned
 * `sources` list is deduplicated and built purely in code from valid matches.
 *
 * @param {string} text
 * @param {{ validCardIds?: Iterable<string>, validFilePaths?: Iterable<string> }} [options]
 * @returns {{ text: string, sources: Array<{ type: 'file' | 'card', id: string }>, dropped_citations: number }}
 */
export function validateAndExtractCitations(text, { validCardIds = [], validFilePaths = [] } = {}) {
  if (typeof text !== 'string' || text.length === 0) {
    return { text: '', sources: [], dropped_citations: 0 };
  }

  const cardLookup = toLookupMap(validCardIds, (id) => id.trim());
  const fileLookup = toLookupMap(validFilePaths, normalizeFilePath);
  const seenSources = new Set();
  const sources = [];
  let droppedCitations = 0;

  const cleaned = text.replace(CITATION_RE, (fullMatch, rawType, rawId) => {
    const type = rawType.toLowerCase();
    const id = rawId.trim();
    if (type === 'file') {
      const canonical = fileLookup.get(normalizeFilePath(id));
      if (!canonical) {
        droppedCitations += 1;
        return '';
      }
      const key = `file:${canonical}`;
      if (!seenSources.has(key)) {
        seenSources.add(key);
        sources.push({ type: 'file', id: canonical });
      }
      return `[file:${canonical}]`;
    }

    const canonical = cardLookup.get(id);
    if (!canonical) {
      droppedCitations += 1;
      return '';
    }
    const key = `card:${canonical}`;
    if (!seenSources.has(key)) {
      seenSources.add(key);
      sources.push({ type: 'card', id: canonical });
    }
    return `[card:${canonical}]`;
  });

  // Tidy whitespace left behind when invalid citations are stripped without
  // collapsing intentional newlines or indentation.
  const normalized = droppedCitations > 0
    ? cleaned
      .replace(/[ \t]{2,}/g, ' ')
      .replace(/[ \t]+([.,;:!?])/g, '$1')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/^\s+/, (lead) => (/\n/.test(lead) ? lead : ''))
      .trimEnd()
    : cleaned;

  return {
    text: normalized,
    sources,
    dropped_citations: droppedCitations,
  };
}

function extractModelText(result) {
  if (typeof result === 'string') return result.trim();
  if (result && typeof result === 'object') {
    for (const key of ['answer', 'text', 'content']) {
      if (typeof result[key] === 'string' && result[key].trim().length > 0) {
        return result[key].trim();
      }
    }
  }
  return '';
}

function sanitizeVerifyError(err) {
  if (!err) return 'verify_failed';
  if (err.name === 'AbortError' || err.code === 'ABORT_ERR') return 'verify_timeout';
  const msg = typeof err === 'string' ? err : err.message;
  if (typeof msg !== 'string' || msg.trim().length === 0) return 'verify_failed';
  return msg.replace(/\s+/g, ' ').trim().slice(0, 200);
}

/**
 * Optional second-pass fact-check against the same source context at
 * temperature 0. Uses `maxOutputTokens + 400` so corrections are not truncated.
 *
 * Always degrades safely: on error, timeout, or empty output it returns the
 * original `draft` with `verified: false` and a short `verify_error`.
 *
 * @param {object} options
 * @param {string} options.draft
 * @param {string} [options.systemPrompt]
 * @param {string} [options.question]
 * @param {Function} [options.callModel]
 * @param {number} [options.maxOutputTokens]
 * @param {boolean} [options.enabled]
 * @returns {Promise<{ answer: string, verified: true | false | 'skipped', verify_latency_ms: number, verify_error?: string }>}
 */
export async function verifyDraftAnswer({
  draft,
  systemPrompt = '',
  question = '',
  callModel,
  maxOutputTokens = 1500,
  enabled = false,
} = {}) {
  const safeDraft = typeof draft === 'string' ? draft : '';
  if (!enabled) {
    return {
      answer: safeDraft,
      verified: 'skipped',
      verify_latency_ms: 0,
    };
  }

  const startedAt = Date.now();
  if (typeof callModel !== 'function') {
    return {
      answer: safeDraft,
      verified: false,
      verify_error: 'missing_call_model',
      verify_latency_ms: Date.now() - startedAt,
    };
  }

  const baseMaxTokens = Number.isFinite(maxOutputTokens) && maxOutputTokens > 0
    ? Math.floor(maxOutputTokens)
    : 1500;
  const verifyMaxTokens = baseMaxTokens + 400;

  const userContent = [
    'SOURCE CONTEXT:',
    String(systemPrompt || '(none provided)'),
    '',
    'QUESTION:',
    String(question || ''),
    '',
    'DRAFT ANSWER:',
    safeDraft,
    '',
    'Verify and return the corrected answer only.',
  ].join('\n');

  try {
    const raw = await callModel({
      systemPrompt: VERIFY_SYSTEM_PROMPT,
      messages: [
        { role: 'system', content: VERIFY_SYSTEM_PROMPT },
        { role: 'user', content: userContent },
      ],
      temperature: 0,
      maxOutputTokens: verifyMaxTokens,
    });
    const corrected = extractModelText(raw);
    const latencyMs = Date.now() - startedAt;
    if (!corrected) {
      return {
        answer: safeDraft,
        verified: false,
        verify_error: 'empty_verify_response',
        verify_latency_ms: latencyMs,
      };
    }
    return {
      answer: corrected,
      verified: true,
      verify_latency_ms: latencyMs,
    };
  } catch (err) {
    return {
      answer: safeDraft,
      verified: false,
      verify_error: sanitizeVerifyError(err),
      verify_latency_ms: Date.now() - startedAt,
    };
  }
}
