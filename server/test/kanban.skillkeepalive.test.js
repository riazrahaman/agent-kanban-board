import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// v3.29.0 doc guard: the orchestration skill must teach the keep-alive rule
// that replaced "Wake on Warning" (2026-12-19 progress_stalled incidents: a
// host wake was the only protection and it never arrived).

const read = (rel) => readFileSync(fileURLToPath(new URL(`../../${rel}`, import.meta.url)), 'utf8');

describe('skill: keep-alive before you yield', () => {
  for (const rel of ['skills/kanban/SKILL.md', 'skills/kanban/README.md']) {
    it(`${rel} names --keepalive, the wait field and the yield rule`, () => {
      const text = read(rel);
      assert.match(text, /Keep-alive before you yield \(MANDATORY\)/);
      assert.match(text, /never end a turn holding a `PLANNING` or `IN_PROGRESS` card unless an independent process that itself writes to the board/i);
      assert.match(text, /agent-watch\.mjs[^\n]*--keepalive[^\n]*--wait-reason/);
      assert.match(text, /--max-wait/);
      assert.match(text, /"wait":\{"reason":/, 'the declared-wait body');
      assert.match(text, /for_ms/);
      assert.match(text, /best-effort/, 'host wakes are not the only protection');
      assert.match(text, /READY_TO_SHIP/);
      assert.match(text, /IN_REVIEW/);
      assert.doesNotMatch(text, /Wake on [Ww]arning/, 'the old rule is gone');
      assert.doesNotMatch(text, /from v3\.28\.0 also emit `lease_warning`/, 'lease_warning shipped in v3.27.0');
    });
  }

  it('the "do not poll" wording cannot be read as forbidding a keep-alive', () => {
    const text = read('skills/kanban/SKILL.md');
    assert.doesNotMatch(text, /so do not poll for it/);
    assert.match(text, /never forbids a keep-alive/);
    assert.match(text, /Servers from v3\.27\.0 also emit `lease_warning`/);
  });
});
