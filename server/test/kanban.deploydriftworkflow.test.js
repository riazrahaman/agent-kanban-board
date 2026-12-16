import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  loadWorkflow,
  ciWorkflowPath,
  workflowPath,
  driftSteps,
  stepById,
  runStep,
  bashSyntaxError,
  hasTool,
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

  it('keeps least-privilege permissions, the concurrency group and GITHUB_TOKEN only', () => {
    assert.deepEqual(wf.permissions, { contents: 'read', issues: 'write' });
    assert.equal(wf.concurrency.group, 'deploy-drift');
    assert.equal(wf.concurrency['cancel-in-progress'], false);
    const secrets = [...readFileSync(workflowPath, 'utf8').matchAll(/secrets\.([A-Za-z0-9_]+)/g)].map(
      (m) => m[1],
    );
    assert.ok(secrets.length > 0);
    assert.deepEqual([...new Set(secrets)], ['GITHUB_TOKEN'], 'no new secret');
    assert.equal(wf.jobs.check.env.DRIFT_LABEL, 'ops');
    assert.ok(wf.jobs.check['timeout-minutes'] >= 25, 'room for the ~20 min deploy wait');
  });

  it('has the failure, success and safety-net branches plus one open and one close step', () => {
    const ifs = driftSteps().map((s) => s.if || '');
    assert.equal(stepById('cifail').if, "steps.trigger.outputs.mode == 'ci_failure'");
    assert.equal(stepById('deploy').if, "steps.trigger.outputs.mode == 'ci_success'");
    assert.equal(stepById('health').if, "steps.trigger.outputs.mode == 'safety_net'");
    assert.equal(ifs.filter((c) => c.includes("env.DRIFT_ACTION == 'open'")).length, 1);
    assert.equal(ifs.filter((c) => c.includes("env.DRIFT_ACTION == 'close'")).length, 1);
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

  it('closes when the live version matches the version at head_sha', () => {
    const res = runStep('deploy', ev({ FAKE_HEALTH_BODY: health('3.23.0') }));
    assert.equal(res.status, 0, res.stderr);
    assert.equal(res.outputs.outcome, 'match');
    assert.equal(res.env.DRIFT_ACTION, 'close');
    assert.equal(res.env.DRIFT_REASON, 'match');
    assert.match(res.log, new RegExp(`contents/server/package.json\\?ref=${SHA}`));
  });

  it('closes when the live board is AHEAD (semver, not string order)', () => {
    const res = runStep('deploy', ev({ FAKE_PKG_VERSION: '3.9.0', FAKE_HEALTH_BODY: health('3.10.0') }));
    assert.equal(res.outputs.outcome, 'running_ahead');
    assert.equal(res.env.DRIFT_ACTION, 'close');
  });

  it('opens "deploy slow or failed on Railway" when still behind at the deadline', () => {
    const res = runStep('deploy', ev({ FAKE_HEALTH_BODY: health('3.22.1') }));
    assert.equal(res.status, 0, res.stderr);
    assert.equal(res.outputs.outcome, 'timeout');
    assert.equal(res.env.DRIFT_ACTION, 'open');
    assert.match(res.files['drift-title'], /^Deploy drift: v3\.23\.0 not live .*deploy slow or failed on Railway/);
    assert.ok(res.files['drift-body'].includes(SHA));
    assert.equal((res.log.match(/^curl /gm) || []).length, 3, 'polled POLL_ATTEMPTS times');
  });

  it('an unreachable board is a warning only - never a close, never an issue', () => {
    const res = runStep('deploy', ev({ FAKE_HEALTH_BODY: undefined }));
    assert.equal(res.status, 0, res.stderr);
    assert.equal(res.outputs.outcome, 'unreachable');
    assert.equal(res.env.DRIFT_ACTION, undefined);
    assert.match(res.stdout, /::warning::/);
  });

  it('stops without a verdict when main moves on while waiting (superseded)', () => {
    const res = runStep('deploy', ev({ FAKE_MAIN_SHA: OTHER_SHA, FAKE_HEALTH_BODY: health('3.22.1') }));
    assert.equal(res.outputs.outcome, 'superseded');
    assert.equal(res.env.DRIFT_ACTION, undefined);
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

  it('an unreachable board or an unknown verdict files nothing', () => {
    assert.equal(runStep('health', { FAKE_HEALTH_BODY: undefined }).outputs.status, 'unavailable');
    const res = runStep('health', { FAKE_HEALTH_BODY: body({ status: 'unknown', reason: 'check_failed' }) });
    assert.equal(res.status, 0);
    assert.equal(res.env.DRIFT_ACTION, undefined);
  });

  it('fails loudly on a status it does not understand', () => {
    const res = runStep('health', { FAKE_HEALTH_BODY: body({ status: 'weird' }) });
    assert.notEqual(res.status, 0);
  });
});
