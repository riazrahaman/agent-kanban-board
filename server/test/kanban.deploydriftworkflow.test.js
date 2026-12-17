import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  loadWorkflow,
  ciWorkflowPath,
  workflowPath,
  driftSteps,
  stepById,
  runStep,
  bashSyntaxError,
  hasTool,
  parseFileCommands,
} from './support/workflowStep.js';

// v3.23.0 - .github/workflows/deploy-drift.yml is EVENT-DRIVEN.
//
// Railway's `checkSuites: true` SKIPS a deploy when CI on main is red, and the
// old build keeps serving a healthy /api/health. The workflow used to poll a
// cached verdict every 30 minutes; it now runs when CI on main completes, with
// a daily cron as the safety net. These tests pin that contract (triggers, the
// name coupling to ci.yml, the failure / success / safety-net branches) and run
// the branch scripts under bash with fake `gh` / `curl`, since actionlint is not
// part of the toolchain.
//
// Railway (`checkSuites: true`) holds a deploy until EVERY check suite on the
// commit has finished, and this workflow's own run is one of them (it attaches
// to main's tip == head_sha). So the CI-success branch must not wait for the
// deploy: one immediate look, close-only, never a non-zero exit.

const wf = loadWorkflow();
const SHA = 'a'.repeat(40);
const OTHER_SHA = 'b'.repeat(40);
const canRunScripts = hasTool('jq') && hasTool('base64');

describe('deploy-drift workflow: trigger contract', () => {
  it('runs on completion of the CI workflow on main (workflow_run)', () => {
    const run = wf.on.workflow_run;
    assert.ok(run, 'workflow_run trigger is present');
    assert.deepEqual(run.workflows, ['CI']);
    assert.deepEqual(run.types, ['completed']);
    assert.deepEqual(run.branches, ['main']);
  });

  it('is coupled to ci.yml by NAME: ci.yml must stay `name: CI` and run on push to main', () => {
    const ci = loadWorkflow(ciWorkflowPath);
    assert.equal(ci.name, 'CI', 'renaming ci.yml silently disables the workflow_run trigger');
    assert.ok(wf.on.workflow_run.workflows.includes(ci.name));
    assert.deepEqual(ci.on.push.branches, ['main']);
    assert.match(readFileSync(workflowPath, 'utf8'), /COUPLING:[^\n]*`name: CI` in\s*\n\s*# \.github\/workflows\/ci\.yml/, 'the coupling is documented');
  });

  it('keeps a slow daily safety-net cron and no */30 poll', () => {
    const crons = (wf.on.schedule || []).map((s) => s.cron);
    assert.equal(crons.length, 1, 'exactly one safety-net schedule');
    for (const cron of crons) {
      assert.doesNotMatch(cron, /\*\/30/, 'the 30-minute poll is gone');
      const [minute, hour, dom, month, dow] = cron.trim().split(/\s+/);
      assert.match(minute, /^\d+$/, 'fixed minute');
      assert.match(hour, /^\d+$/, 'fixed hour: at most once a day');
      assert.deepEqual([dom, month, dow], ['*', '*', '*'], 'daily');
    }
    assert.ok('workflow_dispatch' in wf.on, 'manual dispatch is kept');
    assert.ok(!('push' in wf.on) && !('pull_request' in wf.on));
  });

  it('keeps least-privilege permissions, a per-event concurrency group and GITHUB_TOKEN only', () => {
    assert.deepEqual(wf.permissions, { contents: 'read', issues: 'write', actions: 'read' });
    assert.match(
      wf.concurrency.group,
      /^deploy-drift-\$\{\{ github\.event_name \}\}$/,
      'a pending CI-failure run must not be replaced by a schedule/dispatch run',
    );
    assert.equal(wf.concurrency['cancel-in-progress'], false);
    const secrets = [...readFileSync(workflowPath, 'utf8').matchAll(/secrets\.([A-Za-z0-9_]+)/g)].map(
      (m) => m[1],
    );
    assert.ok(secrets.length > 0);
    assert.deepEqual([...new Set(secrets)], ['GITHUB_TOKEN'], 'no new secret');
    assert.equal(wf.jobs.check.env.DRIFT_LABEL, 'ops');
    const limit = wf.jobs.check['timeout-minutes'];
    assert.ok(limit >= 5 && limit <= 15, `no step waits for a deploy, so a short bound (got ${limit})`);
  });

  it('caps every gh call with timeout and every curl with --max-time', () => {
    for (const step of driftSteps()) {
      for (const line of step.run.split('\n')) {
        const code = line.replace(/#.*$/, '');
        if (/(^|[\s(|])gh\s/.test(code)) {
          assert.match(code, /timeout "\$GH_TIMEOUT_S" gh\s/, `uncapped gh in '${step.name}': ${line.trim()}`);
        }
        if (/(^|[\s(|])curl\s/.test(code)) {
          assert.match(code, /--max-time \d+/, `uncapped curl in '${step.name}': ${line.trim()}`);
          assert.match(code, /--connect-timeout \d+/, `curl without connect timeout in '${step.name}'`);
        }
      }
    }
    assert.ok(Number(wf.jobs.check.env.GH_TIMEOUT_S) > 0);
  });

  it('the CI-success step never polls, sleeps or files a "slow deploy" issue', () => {
    const run = stepById('deploy').run;
    assert.doesNotMatch(run, /\bsleep\b/);
    assert.doesNotMatch(run, /\bwhile\b|\buntil\b|\bfor attempt\b/);
    assert.doesNotMatch(run, /POLL_/);
    assert.doesNotMatch(run, /drift-title|DRIFT_ACTION=open/, 'success never opens an issue');
    assert.doesNotMatch(run, /exit 1/, 'never red because of deploy state');
    assert.doesNotMatch(readFileSync(workflowPath, 'utf8'), /POLL_ATTEMPTS|deploy slow or failed/);
  });

  it('the close step is non-fatal (it runs inside the check suite Railway waits on)', () => {
    const close = driftSteps().find((s) => (s.if || '').includes("env.DRIFT_ACTION == 'close'"));
    assert.doesNotMatch(close.run, /set -e/);
    assert.match(close.run, /exit 0\s*$/);
  });

  it('has the failure, success and safety-net branches plus one open and one close step', () => {
    const ifs = driftSteps().map((s) => s.if || '');
    assert.equal(stepById('cifail').if, "steps.trigger.outputs.mode == 'ci_failure'");
    assert.equal(stepById('deploy').if, "steps.trigger.outputs.mode == 'ci_success'");
    assert.equal(stepById('health').if, "steps.trigger.outputs.mode == 'safety_net'");
    assert.equal(ifs.filter((c) => c.includes("env.DRIFT_ACTION == 'open'")).length, 1);
    assert.equal(ifs.filter((c) => c.includes("env.DRIFT_ACTION == 'close'")).length, 1);
  });

  it('the test harness rejects $GITHUB_OUTPUT / $GITHUB_ENV lines the runner would reject', () => {
    assert.deepEqual(parseFileCommands('a=1\nb=x=y\n\nc<<EOF\nline 1\nline 2\nEOF\nd=\n'), {
      a: '1',
      b: 'x=y',
      c: 'line 1\nline 2',
      d: '',
    });
    for (const bad of ['status=in_sync\n::add-mask::x\n', 'status={\n  "a": 1\n}\n', '=x\n', 'c<<EOF\nnever closed\n', 'c<<\n']) {
      assert.throws(() => parseFileCommands(bad), /Invalid format|heredoc/, JSON.stringify(bad));
    }
  });

  it('never interpolates ${{ }} inside a script, and every script parses under bash -n', () => {
    for (const step of driftSteps()) {
      assert.ok(!step.run.includes('${{'), `step '${step.name}' must read event data from env`);
      assert.equal(bashSyntaxError(step.run), null, `step '${step.name}' has a bash syntax error`);
    }
  });
});

describe('deploy-drift workflow: classify the trigger', { skip: !canRunScripts && 'needs jq' }, () => {
  const ev = (over = {}) => ({
    EVENT_NAME: 'workflow_run',
    CI_EVENT: 'push',
    CI_CONCLUSION: 'success',
    HEAD_SHA: SHA,
    FAKE_MAIN_SHA: SHA,
    ...over,
  });

  it('schedule and dispatch take the safety-net path', () => {
    for (const name of ['schedule', 'workflow_dispatch']) {
      assert.equal(runStep('trigger', { EVENT_NAME: name }).outputs.mode, 'safety_net');
    }
  });

  it('a green CI push on the main tip -> ci_success; red -> ci_failure', () => {
    assert.equal(runStep('trigger', ev()).outputs.mode, 'ci_success');
    assert.equal(runStep('trigger', ev({ CI_CONCLUSION: 'failure' })).outputs.mode, 'ci_failure');
    assert.equal(runStep('trigger', ev({ CI_CONCLUSION: 'timed_out' })).outputs.mode, 'ci_failure');
  });

  it('a superseded commit, a pull_request run or a cancelled run gives no verdict', () => {
    assert.equal(runStep('trigger', ev({ FAKE_MAIN_SHA: OTHER_SHA })).outputs.mode, 'skip');
    assert.equal(runStep('trigger', ev({ CI_EVENT: 'pull_request' })).outputs.mode, 'skip');
    assert.equal(runStep('trigger', ev({ CI_CONCLUSION: 'cancelled' })).outputs.mode, 'skip');
  });
});

describe('deploy-drift workflow: CI failed on main', { skip: !canRunScripts && 'needs jq' }, () => {
  it('opens the drift issue immediately, naming the commit and the CI run', () => {
    const res = runStep('cifail', {
      HEAD_SHA: SHA,
      CI_CONCLUSION: 'failure',
      CI_RUN_URL: 'https://github.com/owner/repo/actions/runs/1',
    });
    assert.equal(res.status, 0, res.stderr);
    assert.equal(res.env.DRIFT_ACTION, 'open');
    assert.match(res.files['drift-title'], /^Deploy drift: /, 'single-issue lookup keys on this prefix');
    assert.ok(res.files['drift-body'].includes(SHA));
    assert.ok(res.files['drift-body'].includes('https://github.com/owner/repo/actions/runs/1'));
    assert.equal(res.log, '', 'no grace window and no network read');
  });
});

describe('deploy-drift workflow: CI passed on main', { skip: !canRunScripts && 'needs jq' }, () => {
  const ev = (over = {}) => ({
    HEAD_SHA: SHA,
    FAKE_MAIN_SHA: SHA,
    FAKE_PKG_VERSION: '3.23.0',
    CI_CONCLUSION: 'success',
    CI_RUN_URL: 'https://github.com/owner/repo/actions/runs/2',
    ...over,
  });
  const health = (version) => JSON.stringify({ ok: true, version });
  const curls = (res) => (res.log.match(/^curl /gm) || []).length;

  it('closes when the live version matches the version at head_sha (one look)', () => {
    const res = runStep('deploy', ev({ FAKE_HEALTH_BODY: health('3.23.0') }));
    assert.equal(res.status, 0, res.stderr);
    assert.equal(res.outputs.outcome, 'match');
    assert.equal(res.env.DRIFT_ACTION, 'close');
    assert.equal(res.env.DRIFT_REASON, 'match');
    assert.match(res.log, new RegExp(`contents/server/package.json\\?ref=${SHA}`));
    assert.equal(curls(res), 1);
    assert.equal(res.files['drift-title'], undefined, 'success never opens an issue');
  });

  it('closes when the live board is AHEAD (semver, not string order)', () => {
    const res = runStep('deploy', ev({ FAKE_PKG_VERSION: '3.9.0', FAKE_HEALTH_BODY: health('3.10.0') }));
    assert.equal(res.outputs.outcome, 'running_ahead');
    assert.equal(res.env.DRIFT_ACTION, 'close');
    const minor = runStep('deploy', ev({ FAKE_PKG_VERSION: '3.23.9', FAKE_HEALTH_BODY: health('4.0.0') }));
    assert.equal(minor.outputs.outcome, 'running_ahead');
  });

  it('behind is expected (Railway waits for this run): no issue, no close, exit 0, ONE curl', () => {
    for (const live of ['3.22.1', '3.10.0', '3.23.0-rc.1']) {
      const res = runStep('deploy', ev({ FAKE_HEALTH_BODY: health(live) }));
      assert.equal(res.status, 0, res.stderr);
      assert.equal(res.outputs.outcome, 'pending', live);
      assert.equal(res.env.DRIFT_ACTION, undefined, `${live} must not close`);
      assert.deepEqual(res.files, {}, 'nothing filed');
      assert.equal(curls(res), 1, 'no poll');
    }
  });

  it('an unreachable board is a warning only - never a close, never an issue, exit 0', () => {
    const res = runStep('deploy', ev({ FAKE_HEALTH_BODY: undefined }));
    assert.equal(res.status, 0, res.stderr);
    assert.equal(res.outputs.outcome, 'unreachable');
    assert.equal(res.env.DRIFT_ACTION, undefined);
    assert.match(res.stdout, /::warning::/);
  });

  it('an unreadable version or a failing gh is never a red run and never a close', () => {
    for (const over of [{ FAKE_PKG_VERSION: 'not-a-version' }, { FAKE_GH_FAIL: '1' }]) {
      const res = runStep('deploy', ev({ ...over, FAKE_HEALTH_BODY: health('3.23.0') }));
      assert.equal(res.status, 0, res.stderr);
      assert.equal(res.outputs.outcome, 'no_expected');
      assert.equal(res.env.DRIFT_ACTION, undefined);
      assert.equal(curls(res), 0);
    }
  });

  it('a live payload without a version is no close', () => {
    const res = runStep('deploy', ev({ FAKE_HEALTH_BODY: JSON.stringify({ ok: true }) }));
    assert.equal(res.status, 0, res.stderr);
    assert.equal(res.env.DRIFT_ACTION, undefined);
  });

  // This step runs inside the check suite Railway waits on: a multi-line or
  // non-string `.version` must not write a line the runner rejects (which
  // would fail the step after the script exited 0).
  it('a hostile or non-JSON live payload writes only safe outputs and never closes', () => {
    const bodies = {
      'object version': JSON.stringify({ version: { major: 3 } }),
      'multi-line version': JSON.stringify({ version: '3.23.0\n::add-mask::x' }),
      'percent-encoded newline': JSON.stringify({ version: '3.23.0%0A::set-output name=x::y' }),
      'html page': '<html><body>502 Bad Gateway</body></html>',
    };
    for (const [name, body] of Object.entries(bodies)) {
      const res = runStep('deploy', ev({ FAKE_HEALTH_BODY: body }));
      assert.equal(res.status, 0, `${name}: ${res.stderr}`);
      assert.match(res.outputs.running, /^[A-Za-z0-9_.:+-]{0,64}$/, name);
      assert.equal(res.env.DRIFT_ACTION, undefined, `${name} must not close`);
      assert.doesNotMatch(res.stdout, /^::(add-mask|set-output)/m, name);
    }
  });
});

describe('deploy-drift workflow: daily safety net', { skip: !canRunScripts && 'needs jq' }, () => {
  const body = (deploy_drift) => JSON.stringify({ version: '3.22.1', deploy_drift });

  it('opens the issue on deploy_drift.status == drift', () => {
    const res = runStep('health', {
      FAKE_HEALTH_BODY: body({ status: 'drift', reason: 'behind', running: '3.22.1', latest_tag: '3.23.0' }),
    });
    assert.equal(res.status, 0, res.stderr);
    assert.equal(res.outputs.status, 'drift');
    assert.equal(res.env.DRIFT_ACTION, 'open');
    assert.equal(res.files['drift-title'], 'Deploy drift: live v3.22.1, latest tag v3.23.0');
  });

  const synced = (reason, running) =>
    body({ status: 'in_sync', reason, running, latest_tag: '3.22.1' });

  const ciRuns = (headSha, conclusion) => JSON.stringify([{ headSha, conclusion }]);
  const caughtUp = (over = {}) => ({
    FAKE_MAIN_SHA: OTHER_SHA,
    FAKE_PKG_VERSION: '3.22.1',
    FAKE_CI_RUNS: ciRuns(OTHER_SHA, 'success'),
    FAKE_HEALTH_BODY: synced('match', '3.22.1'),
    ...over,
  });

  it('closes on match only when live >= server/package.json at the tip of main AND its CI is green', () => {
    const res = runStep('health', caughtUp());
    assert.equal(res.status, 0, res.stderr);
    assert.equal(res.env.DRIFT_ACTION, 'close');
    assert.equal(res.env.DRIFT_REASON, 'match');
    assert.equal(res.outputs.main_version, '3.22.1');
    assert.equal(res.outputs.ci_sha, OTHER_SHA);
    assert.equal(res.outputs.ci_conclusion, 'success');
    assert.match(res.log, new RegExp(`contents/server/package.json\\?ref=${OTHER_SHA}`), 'read at the main tip');
    assert.match(res.log, /^gh run list --workflow CI --branch main --event push --limit 1 --json conclusion,headSha$/m);
    const ahead = runStep('health', caughtUp({ FAKE_HEALTH_BODY: synced('running_ahead', '3.23.0') }));
    assert.equal(ahead.env.DRIFT_ACTION, 'close');
    assert.equal(ahead.env.DRIFT_REASON, 'running_ahead');
  });

  it('a red, pending or unreadable CI on the main tip leaves the issue open (exit 0)', () => {
    const cases = {
      red: { FAKE_CI_RUNS: ciRuns(OTHER_SHA, 'failure') },
      cancelled: { FAKE_CI_RUNS: ciRuns(OTHER_SHA, 'cancelled') },
      pending: { FAKE_CI_RUNS: ciRuns(OTHER_SHA, '') },
      'pending (null)': { FAKE_CI_RUNS: JSON.stringify([{ headSha: OTHER_SHA, conclusion: null }]) },
      'no runs': { FAKE_CI_RUNS: '[]' },
      'gh run list fails': { FAKE_CI_RUNS: undefined },
      'not json': { FAKE_CI_RUNS: '<html>' },
      'latest run is for an older commit': { FAKE_CI_RUNS: ciRuns(SHA, 'success') },
    };
    for (const [name, over] of Object.entries(cases)) {
      const res = runStep('health', caughtUp(over));
      assert.equal(res.status, 0, `${name}: ${res.stderr}`);
      assert.equal(res.env.DRIFT_ACTION, undefined, `${name} must leave the issue open`);
      assert.equal(res.files['drift-close'], undefined, name);
      assert.match(res.stdout, /::notice::/, name);
    }
  });

  it('a red push that bumps no version (live == main version, match) never closes', () => {
    const res = runStep('health', caughtUp({ FAKE_CI_RUNS: ciRuns(OTHER_SHA, 'failure') }));
    assert.equal(res.outputs.main_version, '3.22.1');
    assert.equal(res.outputs.ci_conclusion, 'failure');
    assert.equal(res.env.DRIFT_ACTION, undefined);
  });

  it('a red main with an unbumped tag (match, but main ships a newer version) never closes', () => {
    for (const reason of ['match', 'running_ahead']) {
      const res = runStep('health', {
        FAKE_MAIN_SHA: OTHER_SHA,
        FAKE_PKG_VERSION: '3.23.0',
        FAKE_HEALTH_BODY: synced(reason, '3.22.1'),
      });
      assert.equal(res.status, 0, res.stderr);
      assert.equal(res.env.DRIFT_ACTION, undefined, `${reason} with live behind main must leave the issue open`);
      assert.equal(res.files['drift-close'], undefined);
    }
  });

  it('a prerelease live build is not >= the same release on main', () => {
    const res = runStep('health', {
      FAKE_MAIN_SHA: OTHER_SHA,
      FAKE_PKG_VERSION: '3.23.0',
      FAKE_HEALTH_BODY: synced('running_ahead', '3.23.0-rc.1'),
    });
    assert.equal(res.env.DRIFT_ACTION, undefined);
  });

  it('fails closed: an unreadable main version leaves the issue open (exit 0)', () => {
    for (const over of [{ FAKE_GH_FAIL: '1' }, { FAKE_MAIN_SHA: '' }, { FAKE_MAIN_SHA: OTHER_SHA, FAKE_PKG_VERSION: '' }]) {
      const res = runStep('health', { ...over, FAKE_HEALTH_BODY: synced('match', '3.22.1') });
      assert.equal(res.status, 0, res.stderr);
      assert.equal(res.env.DRIFT_ACTION, undefined, JSON.stringify(over));
    }
  });

  it('an unreachable board or an unknown verdict files nothing', () => {
    assert.equal(runStep('health', { FAKE_HEALTH_BODY: undefined }).outputs.status, 'unavailable');
    const res = runStep('health', { FAKE_HEALTH_BODY: body({ status: 'unknown', reason: 'check_failed' }) });
    assert.equal(res.status, 0);
    assert.equal(res.env.DRIFT_ACTION, undefined);
  });

  // An unrecognised status is a broken server contract: LOUD (::error::), but
  // exit 0, because a red safety-net run sits on main's tip and could make
  // Railway skip a waiting deploy. It files and closes nothing.
  it('an unrecognised status is an ::error:: annotation, but exit 0 and files nothing', () => {
    for (const status of ['weird', 'DRIFT', '']) {
      const res = runStep('health', {
        FAKE_HEALTH_BODY: body({ status, reason: 'match', running: '3.22.1', latest_tag: '3.22.1' }),
      });
      assert.equal(res.status, 0, `'${status}': ${res.stderr}`);
      assert.equal(res.outputs.status, status);
      assert.match(res.stdout, new RegExp(`^::error::unexpected deploy_drift\\.status '${status}'$`, 'm'));
      assert.equal(res.env.DRIFT_ACTION, undefined, `'${status}' must neither open nor close`);
      assert.deepEqual(res.files, {}, `'${status}' writes no drift-title/body/close`);
      assert.doesNotMatch(res.log, /^gh /m, `'${status}' makes no gh call`);
    }
  });

  it('an unrecognised status is also written to the run summary when one is available', () => {
    const dir = mkdtempSync(join(tmpdir(), 'kanban-drift-summary-'));
    const summary = join(dir, 'summary.md');
    writeFileSync(summary, '');
    const res = runStep('health', { GITHUB_STEP_SUMMARY: summary, FAKE_HEALTH_BODY: body({ status: 'weird' }) });
    assert.equal(res.status, 0, res.stderr);
    const text = readFileSync(summary, 'utf8');
    assert.match(text, /unexpected `deploy_drift\.status`/);
    assert.match(text, /`weird`/);
    assert.match(text, /No issue was filed or closed/);
    // Without a summary file (unset, as in the other tests) it still exits 0.
    assert.equal(runStep('health', { FAKE_HEALTH_BODY: body({ status: 'weird' }) }).status, 0);
  });

  const summaryFile = () => {
    const path = join(mkdtempSync(join(tmpdir(), 'kanban-drift-summary-')), 'summary.md');
    writeFileSync(path, '');
    return path;
  };
  const SAFE_TOKEN = /^[A-Za-z0-9_.:+-]{0,64}$/;

  // A status the server should never send must not break out of the single
  // `key=value` line in $GITHUB_OUTPUT (the runner would fail the step AFTER
  // the script exited 0), inject a workflow command, or break the summary.
  // runStep's strict parser throws on any line the runner would reject.
  it('a hostile status (object, newline, %0A, ::cmd, markdown, oversize) is one safe token, exit 0, nothing filed', () => {
    const statuses = {
      object: { a: 1, b: [1, 2] },
      newline: 'in_sync\n::add-mask::secret',
      'percent-encoded newline': 'x%0A::add-mask::y',
      'workflow command': '::set-output name=status::drift',
      markdown: '`](https://evil.example) **bold** <b>x</b>',
      oversize: 'a'.repeat(200),
    };
    for (const [name, status] of Object.entries(statuses)) {
      const summary = summaryFile();
      const res = runStep('health', {
        GITHUB_STEP_SUMMARY: summary,
        FAKE_HEALTH_BODY: body({ status, reason: 'match', running: '3.22.1', latest_tag: '3.22.1' }),
      });
      assert.equal(res.status, 0, `${name}: ${res.stderr}`);
      for (const line of res.outputRaw.split('\n').filter(Boolean)) {
        assert.match(line, /^[a-z_]+=[A-Za-z0-9_.:+-]*$/, `${name}: bad $GITHUB_OUTPUT line ${JSON.stringify(line)}`);
      }
      assert.match(res.outputs.status, SAFE_TOKEN, name);
      assert.doesNotMatch(res.stdout, /^::(add-mask|set-output)/m, `${name} must not inject a workflow command`);
      const errors = res.stdout.split('\n').filter((l) => l.startsWith('::error::'));
      assert.deepEqual(errors, [`::error::unexpected deploy_drift.status '${res.outputs.status}'`], name);
      assert.doesNotMatch(errors[0], /%/, `${name}: the runner decodes %0A in annotations`);
      assert.equal(res.env.DRIFT_ACTION, undefined, name);
      assert.deepEqual(res.files, {}, name);
      assert.doesNotMatch(res.log, /^gh /m, name);
      const text = readFileSync(summary, 'utf8');
      assert.ok(text.includes(`\`${res.outputs.status}\``), `${name}: the status sits inside one code span`);
      assert.doesNotMatch(text, /evil\.example\)|\*\*bold\*\*|<b>|add-mask::secret\n/, name);
    }
    assert.equal(
      runStep('health', { FAKE_HEALTH_BODY: body({ status: statuses.oversize }) }).outputs.status.length,
      64,
      'capped at 64 characters',
    );
  });

  it('hostile running/latest/since values cannot break the drift issue title or the outputs', () => {
    const res = runStep('health', {
      FAKE_HEALTH_BODY: body({
        status: 'drift',
        running: '3.22.1\n::add-mask::x',
        latest_tag: '`v9`](https://evil.example)',
        drift_since: { at: 1 },
        checked_at: 'x%0Ay',
      }),
    });
    assert.equal(res.status, 0, res.stderr);
    assert.equal(res.env.DRIFT_ACTION, 'open');
    assert.match(res.files['drift-title'], /^Deploy drift: live v[A-Za-z0-9_.:+-]+, latest tag v[A-Za-z0-9_.:+-]+$/);
    for (const key of ['running', 'latest', 'since', 'checked']) assert.match(res.outputs[key], SAFE_TOKEN, key);
    assert.doesNotMatch(res.stdout, /^::add-mask/m);
  });

  // A 200 whose body is not a JSON object (an edge/proxy HTML page, an empty
  // body) used to fail jq under `set -euo pipefail` and turn the safety-net
  // run red. It is LOUD but exit 0, the body is never echoed, nothing is filed.
  it('a 200 that is not a JSON object is an ::error::, exit 0, files nothing, and is never echoed', () => {
    const bodies = {
      html: '<html><body>502 Bad Gateway SECRETBODY</body></html>',
      empty: '',
      truncated: '{"deploy_drift": {"status": "dri',
      array: '[1,2]',
      string: '"in_sync"',
      null: 'null',
    };
    for (const [name, raw] of Object.entries(bodies)) {
      const summary = summaryFile();
      const res = runStep('health', { GITHUB_STEP_SUMMARY: summary, FAKE_HEALTH_BODY: raw });
      assert.equal(res.status, 0, `${name}: ${res.stderr}`);
      assert.equal(res.outputs.status, 'unparseable', name);
      assert.match(res.stdout, /^::error::\S+ answered, but not with a JSON object; no drift verdict this run$/m, name);
      assert.doesNotMatch(res.stdout + res.stderr, /SECRETBODY/, `${name}: the body is never echoed`);
      assert.equal(res.env.DRIFT_ACTION, undefined, name);
      assert.deepEqual(res.files, {}, name);
      assert.doesNotMatch(res.log, /^gh /m, name);
      assert.match(readFileSync(summary, 'utf8'), /unparseable `\/api\/health` response/, name);
    }
    // An object of the wrong shape is not unparseable: its fields read as unknown.
    const shape = runStep('health', { FAKE_HEALTH_BODY: JSON.stringify({ deploy_drift: 'broken' }) });
    assert.equal(shape.status, 0, shape.stderr);
    assert.equal(shape.outputs.status, 'unknown');
    assert.equal(shape.env.DRIFT_ACTION, undefined);
  });
});

// The open step is FATAL only on the CI-failure path. A scheduled or
// dispatched (safety_net) run attaches its check suite to main's tip, which a
// Railway deploy may be waiting on, so a gh failure there must not turn the
// run red. The close step closes EVERY open `Deploy drift:` issue.
describe('deploy-drift workflow: open and close steps', { skip: !canRunScripts && 'needs jq' }, () => {
  const seed = {
    'drift-title': 'Deploy drift: CI failure on main at aaaaaaa, deploy skipped',
    'drift-body': 'body',
  };
  const issues = (...list) => JSON.stringify(list.map(([number, title]) => ({ number, title })));
  const ghCalls = (res, verb) => res.log.split('\n').filter((l) => l.startsWith(`gh issue ${verb} `));
  // Each way the filing can fail: [name, env]. `issue list` failing must never
  // fall through to `issue create`.
  const failures = [
    ['every gh call', { FAKE_GH_FAIL: '1' }],
    ['label lookup and create', { FAKE_GH_FAIL_ON: 'api repos/owner/repo/labels/|label create' }],
    ['issue list', { FAKE_GH_FAIL_ON: 'issue list' }],
    ['issue create', { FAKE_GH_FAIL_ON: 'issue create' }],
    ['issue comment', { FAKE_GH_FAIL_ON: 'issue comment', FAKE_ISSUES: issues([7, 'Deploy drift: old']) }],
    ['issue edit', { FAKE_GH_FAIL_ON: 'issue edit', FAKE_ISSUES: issues([7, 'Deploy drift: old']) }],
  ];

  it('the open step reads the trigger mode from env and has no ${{ }} in its script', () => {
    const open = stepById('open');
    assert.equal(open.if, "env.DRIFT_ACTION == 'open'");
    assert.equal(open.env.DRIFT_MODE, '${{ steps.trigger.outputs.mode }}');
    assert.ok(!open.run.includes('${{'));
  });

  it('opens a new issue, or comments on and retitles the existing one (both modes)', () => {
    for (const mode of ['safety_net', 'ci_failure']) {
      const fresh = runStep('open', { DRIFT_MODE: mode }, seed);
      assert.equal(fresh.status, 0, fresh.stderr);
      assert.equal(ghCalls(fresh, 'create').length, 1, mode);
      const update = runStep('open', { DRIFT_MODE: mode, FAKE_ISSUES: issues([7, 'Deploy drift: old'], [9, 'other']) }, seed);
      assert.equal(update.status, 0, update.stderr);
      assert.equal(ghCalls(update, 'create').length, 0, mode);
      assert.deepEqual(ghCalls(update, 'comment').map((l) => l.split(' ')[3]), ['7']);
      assert.deepEqual(ghCalls(update, 'edit').map((l) => l.split(' ')[3]), ['7']);
    }
  });

  it('safety_net: any gh failure while filing is a warning and exit 0, and files no issue', () => {
    for (const [name, env] of failures) {
      const res = runStep('open', { DRIFT_MODE: 'safety_net', ...env }, seed);
      assert.equal(res.status, 0, `${name}: ${res.stderr}`);
      assert.match(res.stdout, /::warning::could not open or update the drift issue/, name);
      assert.doesNotMatch(res.stdout, /::error::/, name);
      if (name === 'issue list' || name.startsWith('label')) {
        assert.equal(ghCalls(res, 'create').length, 0, `${name} must not fall through to filing`);
      }
    }
  });

  it('ci_failure: any gh failure while filing stays FATAL (non-zero, ::error::)', () => {
    for (const [name, env] of failures) {
      const res = runStep('open', { DRIFT_MODE: 'ci_failure', ...env }, seed);
      assert.notEqual(res.status, 0, name);
      assert.match(res.stdout, /::error::could not open or update the drift issue/, name);
      if (name === 'issue list' || name.startsWith('label')) {
        assert.equal(ghCalls(res, 'create').length, 0, `${name} must not fall through to filing`);
      }
    }
  });

  it('an unknown or missing mode is fatal, not silently swallowed', () => {
    for (const mode of [undefined, '', 'ci_success']) {
      const res = runStep('open', { DRIFT_MODE: mode, FAKE_GH_FAIL: '1' }, seed);
      assert.notEqual(res.status, 0, String(mode));
    }
  });

  it('closes EVERY open "Deploy drift:" issue, commenting on each, and nothing else', () => {
    // Lookalikes must survive: the match is a case-SENSITIVE prefix that
    // INCLUDES the colon. #14 would be closed by a case-insensitive substring
    // match, #15 by a prefix without the colon.
    const res = runStep(
      'close',
      {
        FAKE_ISSUES: issues(
          [11, 'Deploy drift: live v3.22.1, latest tag v3.23.0'],
          [12, 'unrelated ops issue'],
          [13, 'Deploy drift: CI failure on main at aaaaaaa, deploy skipped'],
          [14, 'Fix deploy drift: docs'],
          [15, 'Deploy drift'],
        ),
      },
      { 'drift-close': 'back in sync' },
    );
    assert.equal(res.status, 0, res.stderr);
    const commented = ghCalls(res, 'comment').map((l) => l.split(' ')[3]);
    const closed = ghCalls(res, 'close').map((l) => l.split(' ')[3]);
    assert.deepEqual(commented, ['11', '13']);
    assert.deepEqual(closed, ['11', '13']);
    for (const lookalike of ['12', '14', '15']) {
      assert.ok(!commented.includes(lookalike), `issue #${lookalike} must not be commented on`);
      assert.ok(!closed.includes(lookalike), `issue #${lookalike} must not be closed`);
    }
    for (const line of ghCalls(res, 'close')) assert.match(line, /--reason completed$/);
  });

  it('the close step exits 0 when gh fails, and one failed close does not stop the next', () => {
    const two = issues([21, 'Deploy drift: a'], [22, 'Deploy drift: b']);
    const all = runStep('close', { FAKE_GH_FAIL: '1', FAKE_ISSUES: two }, { 'drift-close': 'x' });
    assert.equal(all.status, 0, all.stderr);
    assert.match(all.stdout, /::warning::could not list open drift issues/);

    const partial = runStep(
      'close',
      { FAKE_GH_FAIL_ON: 'issue comment 21|issue close 21', FAKE_ISSUES: two },
      { 'drift-close': 'x' },
    );
    assert.equal(partial.status, 0, partial.stderr);
    assert.match(partial.stdout, /::warning::could not comment on drift issue #21/);
    assert.match(partial.stdout, /::warning::could not close drift issue #21/);
    assert.deepEqual(ghCalls(partial, 'close').map((l) => l.split(' ')[3]), ['21', '22']);

    const none = runStep('close', { FAKE_ISSUES: '[]' }, { 'drift-close': 'x' });
    assert.equal(none.status, 0);
    assert.equal(ghCalls(none, 'close').length, 0);
  });
});
