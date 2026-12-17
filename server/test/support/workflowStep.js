// Test support (no tests here): load .github/workflows/deploy-drift.yml and run
// one of its `run:` scripts under bash with FAKE `gh` and `curl` on PATH, so
// the workflow's decisions can be asserted without GitHub or the network.
//
// The fakes are driven by env vars the caller passes:
//   FAKE_MAIN_SHA        what `gh api repos/<r>/commits/main` prints
//   FAKE_PKG_VERSION     the version in server/package.json at any ref
//   FAKE_HEALTH_BODY     what `curl $HEALTH_URL` prints (unset = curl fails)
//   FAKE_CI_RUNS         JSON that `gh run list` prints (unset = that call fails)
//   FAKE_GH_FAIL         when set, every `gh` call fails (exit 1)
//   FAKE_GH_FAIL_ON      '|'-separated substrings: a `gh` call whose arguments
//                        contain one of them fails (exit 1); others behave
//   FAKE_ISSUES          JSON array of {number,title} that `gh issue list`
//                        returns; its `--jq` filter is applied with the real jq
//                        (unset = the list is empty)
// Every fake invocation is appended to $FAKE_LOG. The scripts cap `gh` with
// coreutils `timeout`; a host without it gets a pass-through shim.

import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, chmodSync, mkdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

const here = dirname(fileURLToPath(import.meta.url));
export const repoRoot = join(here, '..', '..', '..');
export const workflowPath = join(repoRoot, '.github', 'workflows', 'deploy-drift.yml');
export const ciWorkflowPath = join(repoRoot, '.github', 'workflows', 'ci.yml');

export function loadWorkflow(path = workflowPath) {
  return parse(readFileSync(path, 'utf8'));
}

export function driftSteps() {
  return loadWorkflow().jobs.check.steps;
}

export function stepById(id) {
  const step = driftSteps().find((s) => s.id === id);
  if (!step) throw new Error(`deploy-drift.yml has no step with id '${id}'`);
  return step;
}

export function hasTool(name) {
  return spawnSync('bash', ['-c', `command -v ${name}`]).status === 0;
}

const FAKE_GH = `#!/bin/bash
echo "gh $*" >> "$FAKE_LOG"
if [ -n "\${FAKE_GH_FAIL+x}" ]; then
  echo "gh: HTTP 502" >&2
  exit 1
fi
if [ -n "\${FAKE_GH_FAIL_ON:-}" ]; then
  IFS='|' read -r -a fail_on <<< "$FAKE_GH_FAIL_ON"
  for pat in "\${fail_on[@]}"; do
    case "$*" in
      *"$pat"*) echo "gh: HTTP 502 ($pat)" >&2; exit 1 ;;
    esac
  done
fi
case "$*" in
  "issue list"*)
    [ -n "\${FAKE_ISSUES+x}" ] || exit 0
    expr=""
    while [ $# -gt 0 ]; do
      if [ "$1" = "--jq" ]; then expr="$2"; break; fi
      shift
    done
    if [ -n "$expr" ]; then printf '%s' "$FAKE_ISSUES" | jq -r "$expr"; else printf '%s\n' "$FAKE_ISSUES"; fi ;;
  *commits/main*) printf '%s\\n' "$FAKE_MAIN_SHA" ;;
  *contents/server/package.json*) printf '{"version":"%s"}' "$FAKE_PKG_VERSION" | base64 ;;
  "run list"*)
    if [ -z "\${FAKE_CI_RUNS+x}" ]; then
      echo "gh: HTTP 403 Resource not accessible by integration" >&2
      exit 1
    fi
    printf '%s\n' "$FAKE_CI_RUNS" ;;
  *) exit 0 ;;
esac
`;

const FAKE_CURL = `#!/bin/bash
echo "curl $*" >> "$FAKE_LOG"
if [ -z "\${FAKE_HEALTH_BODY+x}" ]; then
  echo "curl: (7) Failed to connect" >&2
  exit 7
fi
printf '%s' "$FAKE_HEALTH_BODY"
`;

const TIMEOUT_SHIM = `#!/bin/bash
shift
exec "$@"
`;

/**
 * Parse a GITHUB_OUTPUT / GITHUB_ENV file STRICTLY, the way the Actions runner
 * does: every non-empty line is `key=value` (non-empty key) or opens a heredoc
 * `key<<DELIM` that a later line equal to DELIM closes. Anything else makes
 * the runner fail the step with "Invalid format" AFTER the script exited 0, so
 * it THROWS here rather than being silently dropped.
 */
export function parseFileCommands(text, name = 'file command') {
  const out = {};
  const lines = text.split('\n');
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  for (let n = 0; n < lines.length; n += 1) {
    const line = lines[n].replace(/\r$/, '');
    if (line === '') continue;
    const eq = line.indexOf('=');
    const hd = line.indexOf('<<');
    if (hd > 0 && (eq < 0 || hd < eq)) {
      const key = line.slice(0, hd);
      const delim = line.slice(hd + 2);
      if (!delim) throw new Error(`${name}: line ${n + 1} has an empty heredoc delimiter: ${JSON.stringify(line)}`);
      const body = [];
      n += 1;
      while (n < lines.length && lines[n].replace(/\r$/, '') !== delim) {
        body.push(lines[n]);
        n += 1;
      }
      if (n >= lines.length) throw new Error(`${name}: heredoc '${key}' is never closed by '${delim}'`);
      out[key] = body.join('\n');
      continue;
    }
    if (eq <= 0) throw new Error(`${name}: line ${n + 1} is not key=value (runner: Invalid format): ${JSON.stringify(line)}`);
    out[line.slice(0, eq)] = line.slice(eq + 1);
  }
  return out;
}

function readKv(path, name) {
  if (!existsSync(path)) return {};
  return parseFileCommands(readFileSync(path, 'utf8'), name);
}

/**
 * Run step `id`'s script. Returns { status, stdout, stderr, outputs, env, outputRaw, files, log }.
 * Throws if the step wrote a $GITHUB_OUTPUT / $GITHUB_ENV line the runner would reject.
 * `files` holds the drift-title / drift-body / drift-close files the step wrote.
 * `seed` pre-writes such files into $RUNNER_TEMP, as an earlier step would.
 */
export function runStep(id, env = {}, seed = {}) {
  const step = stepById(id);
  const dir = mkdtempSync(join(tmpdir(), 'kanban-drift-wf-'));
  const bin = join(dir, 'bin');
  const runnerTemp = join(dir, 'runner');
  mkdirSync(bin);
  mkdirSync(runnerTemp);
  for (const [name, content] of Object.entries(seed)) writeFileSync(join(runnerTemp, name), content);
  writeFileSync(join(bin, 'gh'), FAKE_GH);
  writeFileSync(join(bin, 'curl'), FAKE_CURL);
  chmodSync(join(bin, 'gh'), 0o755);
  chmodSync(join(bin, 'curl'), 0o755);
  if (!hasTool('timeout')) {
    writeFileSync(join(bin, 'timeout'), TIMEOUT_SHIM);
    chmodSync(join(bin, 'timeout'), 0o755);
  }
  const script = join(dir, 'step.sh');
  writeFileSync(script, step.run);
  const outputFile = join(dir, 'output');
  const envFile = join(dir, 'env');
  const logFile = join(dir, 'fake.log');
  writeFileSync(outputFile, '');
  writeFileSync(envFile, '');
  writeFileSync(logFile, '');

  const childEnv = {
    PATH: `${bin}:${process.env.PATH}`,
    HOME: dir,
    GITHUB_OUTPUT: outputFile,
    GITHUB_ENV: envFile,
    RUNNER_TEMP: runnerTemp,
    FAKE_LOG: logFile,
    GH_REPO: 'owner/repo',
    HEALTH_URL: 'https://board.example/api/health',
    DRIFT_LABEL: 'ops',
    GH_TIMEOUT_S: '30',
    ...env,
  };
  for (const [k, v] of Object.entries(childEnv)) {
    if (v === undefined) delete childEnv[k];
  }
  // GitHub Actions runs a `run:` step with no `shell:` as `bash -e {0}`
  // (plus --noprofile --norc), so errexit is ON before the script's first line.
  // Run it the same way, or a script that relies on `set +e` would pass here
  // and still fail on the runner.
  const res = spawnSync('bash', ['--noprofile', '--norc', '-e', script], { env: childEnv, encoding: 'utf8' });
  const files = {};
  for (const name of ['drift-title', 'drift-body', 'drift-close']) {
    const p = join(runnerTemp, name);
    if (existsSync(p)) files[name] = readFileSync(p, 'utf8');
  }
  return {
    status: res.status,
    stdout: res.stdout,
    stderr: res.stderr,
    outputs: readKv(outputFile, `step '${id}' $GITHUB_OUTPUT`),
    env: readKv(envFile, `step '${id}' $GITHUB_ENV`),
    outputRaw: readFileSync(outputFile, 'utf8'),
    files,
    log: readFileSync(logFile, 'utf8'),
  };
}

/**
 * Evaluate a step's `if:` expression the way the Actions runner would, for the
 * subset this workflow uses: `ctx.path.to.value`, single-quoted string
 * literals, `==` / `!=`, `!`, `&&`, `||` and parentheses. A missing context
 * value reads as '' (Actions coerces null and '' alike in `==`), and string
 * comparison is case-insensitive, as in Actions. Anything else (a function
 * call such as `success()`, a number, `${{ }}`) THROWS, so a future `if:`
 * outside this subset fails the test loudly instead of being misread.
 */
export function evalIf(expr, ctx = {}) {
  const tokens = [];
  const re = /\s*(?:(\|\||&&|==|!=|!|\(|\))|'((?:[^']|'')*)'|([A-Za-z_][A-Za-z0-9_-]*(?:\.[A-Za-z_][A-Za-z0-9_-]*)*))/y;
  let i = 0;
  const src = String(expr).trim();
  while (i < src.length) {
    re.lastIndex = i;
    const m = re.exec(src);
    if (!m) throw new Error(`evalIf: unsupported syntax at '${src.slice(i)}' in: ${src}`);
    if (m[1]) tokens.push({ op: m[1] });
    else if (m[2] !== undefined) tokens.push({ str: m[2].replace(/''/g, "'") });
    else tokens.push({ path: m[3] });
    i = re.lastIndex;
    while (i < src.length && /\s/.test(src[i])) i += 1;
  }
  let p = 0;
  const peek = () => tokens[p];
  const take = (op) => {
    if (peek()?.op !== op) throw new Error(`evalIf: expected '${op}' in: ${src}`);
    p += 1;
  };
  const lookup = (path) => {
    let v = ctx;
    for (const key of path.split('.')) v = v == null ? undefined : v[key];
    return v == null ? '' : String(v);
  };
  const truthy = (v) => v !== '' && v !== false;
  function primary() {
    const t = peek();
    if (!t) throw new Error(`evalIf: unexpected end of: ${src}`);
    if (t.op === '(') {
      p += 1;
      const v = or();
      take(')');
      return v;
    }
    if (t.op === '!') {
      p += 1;
      return !truthy(primary());
    }
    if (t.str !== undefined) { p += 1; return t.str; }
    if (t.path) {
      if (tokens[p + 1]?.op === '(') throw new Error(`evalIf: function '${t.path}()' is not supported`);
      p += 1;
      return lookup(t.path);
    }
    throw new Error(`evalIf: unexpected '${t.op}' in: ${src}`);
  }
  function cmp() {
    const left = primary();
    const t = peek();
    if (t?.op === '==' || t?.op === '!=') {
      p += 1;
      const right = primary();
      const eq = String(left).toLowerCase() === String(right).toLowerCase();
      return t.op === '==' ? eq : !eq;
    }
    return left;
  }
  function and() {
    let v = cmp();
    while (peek()?.op === '&&') { p += 1; const r = cmp(); v = truthy(v) && truthy(r); }
    return v;
  }
  function or() {
    let v = and();
    while (peek()?.op === '||') { p += 1; const r = and(); v = truthy(v) || truthy(r); }
    return v;
  }
  const result = or();
  if (p !== tokens.length) throw new Error(`evalIf: trailing tokens in: ${src}`);
  return truthy(result);
}

/** `bash -n` a script; returns null when it parses, else bash's message. */
export function bashSyntaxError(script) {
  try {
    execFileSync('bash', ['-n'], { input: script, stdio: ['pipe', 'pipe', 'pipe'] });
    return null;
  } catch (err) {
    return String(err.stderr || err.message);
  }
}
