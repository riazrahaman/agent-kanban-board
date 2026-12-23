import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  inlineToTelegramHtml,
  isBalancedTelegramHtml,
  markdownToTelegramHtml,
} from '../telegramMarkdown.js';
import { handleAskCommand } from '../routes/telegramAsk.js';

describe('telegramMarkdown: Markdown -> Telegram HTML', () => {
  it('converts bold, italic, strike and inline code', () => {
    assert.equal(
      inlineToTelegramHtml('**bold** and *it* and ~~old~~ and `code`'),
      '<b>bold</b> and <i>it</i> and <s>old</s> and <code>code</code>',
    );
  });

  it('keeps code spans inside bold and never formats inside code', () => {
    assert.equal(
      inlineToTelegramHtml('**all in the `journalling` project**, by `@a_b_c` and `**x**`'),
      '<b>all in the <code>journalling</code> project</b>, by <code>@a_b_c</code> and <code>**x**</code>',
    );
  });

  it('leaves snake_case identifiers and lone asterisks alone', () => {
    assert.equal(inlineToTelegramHtml('READY_TO_SHIP and a_b_c, 2 * 3 * 4'), 'READY_TO_SHIP and a_b_c, 2 * 3 * 4');
  });

  it('escapes HTML in the input so no foreign tag survives', () => {
    const html = markdownToTelegramHtml('**<script>x</script>** & `<b>` <a href="x">y</a>');
    assert.equal(
      html,
      '<b>&lt;script&gt;x&lt;/script&gt;</b> &amp; <code>&lt;b&gt;</code> &lt;a href="x"&gt;y&lt;/a&gt;',
    );
  });

  it('turns http(s) links into anchors and leaves other schemes as text', () => {
    assert.equal(
      inlineToTelegramHtml('[board](https://example.com/?a=1&b="2") [bad](javascript:alert(1))'),
      '<a href="https://example.com/?a=1&amp;b=&quot;2&quot;">board</a> [bad](javascript:alert(1))',
    );
  });

  it('never emits crossed tags for overlapping markers', () => {
    const html = markdownToTelegramHtml('**a *b** c* and *x **y* z**');
    assert.equal(isBalancedTelegramHtml(html), true);
  });

  it('renders headings as bold lines without nesting bold', () => {
    assert.equal(markdownToTelegramHtml('## **Summary** of `kanbann`'), '<b>Summary of <code>kanbann</code></b>');
  });

  it('renders bullet, nested, numbered and task lists', () => {
    assert.equal(
      markdownToTelegramHtml('- one\n  - two\n* three\n1. first\n2) second\n- [x] done\n- [ ] todo'),
      '• one\n  ◦ two\n• three\n1. first\n2. second\n☑ done\n☐ todo',
    );
  });

  it('renders a pipe table as one line per body row, dropping header and separator', () => {
    const md = [
      '| Card | Title | State |',
      '|---|---|---|',
      '| CCA-58 | Tutor gate fixes | IN_PROGRESS |',
      '| **CCA-59** | Correct the `exam` format | IN_PROGRESS |',
    ].join('\n');
    assert.equal(
      markdownToTelegramHtml(md),
      '• <b>CCA-58</b> · Tutor gate fixes · IN_PROGRESS\n' +
        '• <b>CCA-59</b> · Correct the <code>exam</code> format · IN_PROGRESS',
    );
  });

  it('keeps a header-only table and aligned separators', () => {
    assert.equal(markdownToTelegramHtml('| A | B |\n| :--- | ---: |'), '• <b>A</b> · B');
  });

  it('renders fenced code as <pre> with escaped, unformatted content', () => {
    assert.equal(
      markdownToTelegramHtml('Run:\n```bash\ncurl -H "a: <b>" **x**\n```\ndone'),
      'Run:\n<pre>curl -H "a: &lt;b&gt;" **x**</pre>\ndone',
    );
  });

  it('closes an unterminated code fence', () => {
    const html = markdownToTelegramHtml('```\nopen');
    assert.equal(html, '<pre>open</pre>');
  });

  it('renders blockquotes and drops horizontal rules', () => {
    assert.equal(
      markdownToTelegramHtml('> quoted **text**\n> more\n\n---\n\nafter'),
      '<blockquote>quoted <b>text</b>\nmore</blockquote>\n\nafter',
    );
  });

  it('returns balanced HTML for the reported production answer', () => {
    const md = [
      '**Currently in progress: 3 cards, all in the `journalling` project**, each held by `@claude-builder-cca`:',
      '',
      '| Card | Title | State |',
      '|---|---|---|',
      '| CCA-58 | Tutor gate fixes (G5 over-decline, REG-002, REG-018 template) | IN_PROGRESS |',
      '',
      '**The 10 BLOCKED cards** (not being worked):',
      '- rAgents (5): `ag-clone-q-open-questions`, `ag-clone-q-ghostty`',
    ].join('\n');
    const html = markdownToTelegramHtml(md);
    assert.equal(isBalancedTelegramHtml(html), true);
    assert.doesNotMatch(html, /\*\*|`|\|/);
    assert.match(html, /^<b>Currently in progress: 3 cards, all in the <code>journalling<\/code> project<\/b>/);
    assert.match(html, /• <b>CCA-58<\/b> · Tutor gate fixes .* · IN_PROGRESS/);
  });

  it('handles empty and non-string input', () => {
    assert.equal(markdownToTelegramHtml(''), '');
    assert.equal(markdownToTelegramHtml(null), '');
    assert.equal(markdownToTelegramHtml(42), '42');
  });

  it('isBalancedTelegramHtml rejects crossed and unclosed tags', () => {
    assert.equal(isBalancedTelegramHtml('<b>a <i>b</i></b>'), true);
    assert.equal(isBalancedTelegramHtml('<b>a <i>b</b></i>'), false);
    assert.equal(isBalancedTelegramHtml('<b>a'), false);
  });
});

describe('telegram /ask: answer is sent as Telegram HTML', () => {
  it('converts the model Markdown answer before sending', async () => {
    const sent = [];
    const result = await handleAskCommand({
      argsText: 'which cards are in progress?',
      send: async (text) => { sent.push(text); },
      store: {},
      env: { KANBAN_ASK_OPENROUTER_API_KEY: 'sk-test-key-1234567890' },
      warn: () => {},
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          choices: [{ message: { content: '**1 card** in `kanbann`:\n\n| Card | State |\n|---|---|\n| K-1 | IN_PROGRESS |\n\n<i>raw</i>' } }],
        }),
      }),
    });
    assert.equal(result.ok, true);
    assert.equal(sent.length, 1);
    assert.equal(
      sent[0],
      '<b>Answer</b>\n<b>1 card</b> in <code>kanbann</code>:\n\n• <b>K-1</b> · IN_PROGRESS\n\n&lt;i&gt;raw&lt;/i&gt;',
    );
  });
});
