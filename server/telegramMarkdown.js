/**
 * Markdown -> Telegram-HTML converter for model-written answers.
 *
 * The Ask assistant answers in GitHub-flavoured Markdown (bold, headings,
 * bullet lists, pipe tables, inline code). Telegram's HTML parse mode knows
 * none of that syntax, so an answer that is only HTML-escaped shows literal
 * `**`, backticks and `| --- |` rows. This module rewrites the common Markdown
 * constructs into the small tag set Telegram does support:
 *
 *   **bold** / __bold__      -> <b>
 *   *italic* / _italic_      -> <i>
 *   ~~strike~~               -> <s>
 *   `code`                   -> <code>
 *   ``` fenced block ```     -> <pre>
 *   [text](https://...)      -> <a href>
 *   # Heading                -> <b>Heading</b>
 *   - item / * item / + item -> "• item" (nesting kept as indentation)
 *   > quote                  -> <blockquote>
 *   | a | b | c | table      -> one "• <b>a</b> · b · c" line per body row
 *                               (Telegram has no tables, and a monospace grid
 *                               wraps unreadably on a phone)
 *
 * Safety: every piece of the input is HTML-escaped before any tag is added, so
 * the only tags in the output are the ones written here. Inline spans never
 * cross each other (a span may not contain `<` or `>`), and the result is
 * checked for balanced tags; if that check ever fails the caller gets the
 * plainly escaped text instead, because Telegram rejects a whole message on
 * one malformed entity.
 */

const PLACEHOLDER_OPEN = '\u0000';
const PLACEHOLDER_CLOSE = '\u0001';
const PLACEHOLDER_RE = /\u0000(\d+)\u0001/g;

function escapeText(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeAttr(value) {
  return escapeText(value).replace(/"/g, '&quot;');
}

/** Remove bold markers so a line that is wrapped in <b> never nests <b>. */
function stripBoldMarkers(text) {
  return text.replace(/\*\*(.+?)\*\*/g, '$1').replace(/__(.+?)__/g, '$1');
}

/**
 * Inline Markdown -> Telegram HTML for one line of raw (unescaped) text.
 */
export function inlineToTelegramHtml(raw) {
  const held = [];
  const hold = (html) => {
    held.push(html);
    return `${PLACEHOLDER_OPEN}${held.length - 1}${PLACEHOLDER_CLOSE}`;
  };

  // Control characters used as placeholders must not come from the input.
  let text = String(raw ?? '').replace(/[\u0000\u0001]/g, '');

  // Code spans first: their content is literal, never formatted further.
  text = text.replace(/(`+)([^`\n]+?)\1(?!`)/g, (_m, _ticks, code) =>
    hold(`<code>${escapeText(code.trim())}</code>`));

  // Links: only absolute http(s) targets become anchors.
  text = text.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, (_m, label, url) =>
    hold(`<a href="${escapeAttr(url)}">${escapeText(stripBoldMarkers(label))}</a>`));

  text = escapeText(text);

  // Bold may wrap held code/link spans; it cannot contain markup of its own yet.
  text = text.replace(/\*\*(?=\S)([^<>\n]+?)(?<=\S)\*\*/g, '<b>$1</b>');
  text = text.replace(/(?<![\w_])__(?=\S)([^<>\n]+?)(?<=\S)__(?![\w_])/g, '<b>$1</b>');
  text = text.replace(/~~(?=\S)([^<>\n]+?)(?<=\S)~~/g, '<s>$1</s>');
  // Italic: content excludes `<`/`>` so a span can never straddle a tag, and
  // `_` needs word boundaries so snake_case identifiers are left alone.
  text = text.replace(/(?<![\w*])\*(?=[^\s*])([^<>*\n]+?)(?<=[^\s*])\*(?![\w*])/g, '<i>$1</i>');
  text = text.replace(/(?<![\w_])_(?=[^\s_])([^<>_\n]+?)(?<=[^\s_])_(?![\w_])/g, '<i>$1</i>');

  return text.replace(PLACEHOLDER_RE, (_m, idx) => held[Number(idx)] ?? '');
}

function isTableRow(line) {
  return /^\s*\|.*\|\s*$/.test(line);
}

function isTableSeparator(line) {
  return /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line) && line.includes('-');
}

function splitTableRow(line) {
  const inner = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  // Split on unescaped pipes; keep `\|` as a literal pipe inside a cell.
  return inner
    .split(/(?<!\\)\|/)
    .map((cell) => cell.replace(/\\\|/g, '|').trim());
}

function renderTableRow(cells) {
  const filled = cells.filter((cell) => cell.length > 0);
  if (filled.length === 0) return null;
  const [first, ...rest] = filled;
  const head = `<b>${inlineToTelegramHtml(stripBoldMarkers(first))}</b>`;
  const tail = rest.map((cell) => inlineToTelegramHtml(cell));
  return `• ${[head, ...tail].join(' · ')}`;
}

function renderTable(rows) {
  // rows: raw lines of one contiguous table.
  const sepIdx = rows.findIndex(isTableSeparator);
  let body;
  if (sepIdx === 1) {
    // Header + separator + body: the header only labels columns, drop it
    // unless there is no body at all.
    body = rows.slice(2);
    if (body.length === 0) body = [rows[0]];
  } else {
    body = rows.filter((row) => !isTableSeparator(row));
  }
  return body
    .map((row) => renderTableRow(splitTableRow(row)))
    .filter((line) => line !== null);
}

/**
 * True when every Telegram tag in `html` is closed in strict LIFO order.
 */
export function isBalancedTelegramHtml(html) {
  const stack = [];
  const tagRe = /<(\/?)([a-z]+)(?:\s[^<>]*)?>/g;
  let match;
  while ((match = tagRe.exec(html)) !== null) {
    if (match[1]) {
      if (stack.pop() !== match[2]) return false;
    } else {
      stack.push(match[2]);
    }
  }
  return stack.length === 0;
}

/**
 * Convert a Markdown answer to Telegram-HTML. Never throws; falls back to the
 * HTML-escaped input when the converted text is not well formed.
 */
export function markdownToTelegramHtml(markdown) {
  const source = String(markdown ?? '').replace(/\r\n?/g, '\n');
  try {
    const lines = source.split('\n');
    const out = [];
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];

      // Fenced code block.
      const fence = line.match(/^\s*(```+|~~~+)/);
      if (fence) {
        const marker = fence[1];
        const block = [];
        i += 1;
        while (i < lines.length && !lines[i].trim().startsWith(marker)) {
          block.push(lines[i]);
          i += 1;
        }
        i += 1; // closing fence (or end of input)
        out.push(`<pre>${escapeText(block.join('\n'))}</pre>`);
        continue;
      }

      // Pipe table: two or more consecutive `| ... |` rows.
      if (isTableRow(line) && i + 1 < lines.length && isTableRow(lines[i + 1])) {
        const rows = [];
        while (i < lines.length && isTableRow(lines[i])) {
          rows.push(lines[i]);
          i += 1;
        }
        out.push(...renderTable(rows));
        continue;
      }

      // Blockquote run.
      if (/^\s*>/.test(line)) {
        const quoted = [];
        while (i < lines.length && /^\s*>/.test(lines[i])) {
          quoted.push(inlineToTelegramHtml(lines[i].replace(/^\s*>\s?/, '')));
          i += 1;
        }
        out.push(`<blockquote>${quoted.join('\n')}</blockquote>`);
        continue;
      }

      i += 1;

      // Horizontal rule: Telegram has none, keep the paragraph break only.
      if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
        out.push('');
        continue;
      }

      const heading = line.match(/^\s{0,3}#{1,6}\s+(.*?)\s*#*\s*$/);
      if (heading) {
        out.push(`<b>${inlineToTelegramHtml(stripBoldMarkers(heading[1]))}</b>`);
        continue;
      }

      const bullet = line.match(/^(\s*)[-*+]\s+(.*)$/);
      if (bullet) {
        const depth = Math.min(3, Math.floor(bullet[1].replace(/\t/g, '  ').length / 2));
        const task = bullet[2].match(/^\[([ xX])\]\s+(.*)$/);
        const mark = task ? (task[1] === ' ' ? '☐' : '☑') : depth > 0 ? '◦' : '•';
        const body = task ? task[2] : bullet[2];
        out.push(`${'  '.repeat(depth)}${mark} ${inlineToTelegramHtml(body)}`);
        continue;
      }

      const numbered = line.match(/^(\s*)(\d+)[.)]\s+(.*)$/);
      if (numbered) {
        const depth = Math.min(3, Math.floor(numbered[1].replace(/\t/g, '  ').length / 2));
        out.push(`${'  '.repeat(depth)}${numbered[2]}. ${inlineToTelegramHtml(numbered[3])}`);
        continue;
      }

      out.push(inlineToTelegramHtml(line.trimEnd()));
    }

    const html = out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
    if (!isBalancedTelegramHtml(html)) return escapeText(source).trim();
    return html;
  } catch {
    return escapeText(source).trim();
  }
}
