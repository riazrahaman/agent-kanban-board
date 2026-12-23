import type { ReactNode } from 'react'

/**
 * Pure React subset Markdown renderer for Ask-the-Board replies.
 *
 * Security: renders ONLY React elements and text nodes — never raw HTML — so
 * untrusted model output cannot inject markup or scripts.
 *
 * Supported blocks:
 *   - Fenced code blocks (```lang ... ```)
 *   - Headings (#, ##, ###)
 *   - Unordered lists (- or * item)
 *   - Ordered lists (1. item)
 *   - Paragraphs
 *
 * Supported inline formatting:
 *   - `inline code`
 *   - **bold**
 */

function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = []
  let i = 0
  let tokenIdx = 0

  while (i < text.length) {
    const codeStart = text.indexOf('`', i)
    const boldStart = text.indexOf('**', i)

    let nextIdx = -1
    let kind: 'code' | 'bold' | null = null

    if (codeStart !== -1 && (boldStart === -1 || codeStart < boldStart)) {
      nextIdx = codeStart
      kind = 'code'
    } else if (boldStart !== -1) {
      nextIdx = boldStart
      kind = 'bold'
    }

    if (nextIdx === -1 || kind === null) {
      nodes.push(text.slice(i))
      break
    }

    if (nextIdx > i) {
      nodes.push(text.slice(i, nextIdx))
    }

    if (kind === 'code') {
      const codeEnd = text.indexOf('`', nextIdx + 1)
      if (codeEnd === -1) {
        nodes.push(text.slice(nextIdx))
        break
      }
      nodes.push(
        <code
          key={`${keyPrefix}-c-${tokenIdx++}`}
          className="border border-line bg-muted-bg/60 px-1 py-0.5 font-mono text-[0.9em] text-ink"
        >
          {text.slice(nextIdx + 1, codeEnd)}
        </code>,
      )
      i = codeEnd + 1
    } else {
      const boldEnd = text.indexOf('**', nextIdx + 2)
      if (boldEnd === -1) {
        nodes.push(text.slice(nextIdx))
        break
      }
      nodes.push(
        <strong key={`${keyPrefix}-b-${tokenIdx++}`} className="font-semibold text-ink">
          {renderInline(text.slice(nextIdx + 2, boldEnd), `${keyPrefix}-bi-${tokenIdx}`)}
        </strong>,
      )
      i = boldEnd + 2
    }
  }

  return nodes
}

type Block =
  | { kind: 'code'; lang: string; text: string }
  | { kind: 'heading'; level: 1 | 2 | 3; text: string }
  | { kind: 'ul'; items: string[] }
  | { kind: 'ol'; items: string[] }
  | { kind: 'paragraph'; text: string }

function parseBlocks(markdown: string): Block[] {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n')
  const blocks: Block[] = []
  let i = 0

  while (i < lines.length) {
    const line = lines[i]
    const trimmed = line.trim()

    if (!trimmed) {
      i += 1
      continue
    }

    // Fenced code block
    if (trimmed.startsWith('```')) {
      const lang = trimmed.slice(3).trim()
      const codeLines: string[] = []
      i += 1
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i])
        i += 1
      }
      if (i < lines.length) i += 1 // consume closing fence
      blocks.push({ kind: 'code', lang, text: codeLines.join('\n') })
      continue
    }

    // Headings (#, ##, ###)
    const headingMatch = trimmed.match(/^(#{1,3})\s+(.+)$/)
    if (headingMatch) {
      const level = headingMatch[1].length as 1 | 2 | 3
      blocks.push({ kind: 'heading', level, text: headingMatch[2].trim() })
      i += 1
      continue
    }

    // Unordered list
    if (/^[-*]\s+/.test(trimmed)) {
      const items: string[] = []
      while (i < lines.length) {
        const t = lines[i].trim()
        const m = t.match(/^[-*]\s+(.*)$/)
        if (!m) break
        items.push(m[1])
        i += 1
      }
      blocks.push({ kind: 'ul', items })
      continue
    }

    // Ordered list
    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = []
      while (i < lines.length) {
        const t = lines[i].trim()
        const m = t.match(/^\d+\.\s+(.*)$/)
        if (!m) break
        items.push(m[1])
        i += 1
      }
      blocks.push({ kind: 'ol', items })
      continue
    }

    // Paragraph (join contiguous non-empty, non-block lines)
    const paraLines: string[] = [trimmed]
    i += 1
    while (i < lines.length) {
      const next = lines[i].trim()
      if (
        !next ||
        next.startsWith('```') ||
        /^#{1,3}\s+/.test(next) ||
        /^[-*]\s+/.test(next) ||
        /^\d+\.\s+/.test(next)
      ) {
        break
      }
      paraLines.push(next)
      i += 1
    }
    blocks.push({ kind: 'paragraph', text: paraLines.join(' ') })
  }

  return blocks
}

export default function SafeMarkdown({ content }: { content: string }) {
  const blocks = parseBlocks(content)

  return (
    <div className="space-y-2.5 text-[14.5px] leading-relaxed text-ink">
      {blocks.map((block, idx) => {
        if (block.kind === 'code') {
          return (
            <div key={idx} className="border border-line bg-muted-bg/40">
              {block.lang && (
                <div className="border-b border-line px-2.5 py-1 font-mono text-[10px] uppercase tracking-wider text-muted">
                  {block.lang}
                </div>
              )}
              <pre className="overflow-x-auto p-2.5 font-mono text-[12.5px] leading-relaxed text-ink">
                <code>{block.text}</code>
              </pre>
            </div>
          )
        }

        if (block.kind === 'heading') {
          const cls =
            block.level === 1
              ? 'font-serif text-lg text-ink'
              : block.level === 2
                ? 'font-sans text-[15px] font-semibold text-ink'
                : 'font-mono text-[12px] font-semibold uppercase tracking-wider text-muted'
          if (block.level === 1) {
            return (
              <h4 key={idx} className={cls}>
                {renderInline(block.text, `h-${idx}`)}
              </h4>
            )
          }
          if (block.level === 2) {
            return (
              <h5 key={idx} className={cls}>
                {renderInline(block.text, `h-${idx}`)}
              </h5>
            )
          }
          return (
            <h6 key={idx} className={cls}>
              {renderInline(block.text, `h-${idx}`)}
            </h6>
          )
        }

        if (block.kind === 'ul') {
          return (
            <ul key={idx} className="list-disc space-y-1 pl-5 text-ink">
              {block.items.map((item, j) => (
                <li key={j}>{renderInline(item, `ul-${idx}-${j}`)}</li>
              ))}
            </ul>
          )
        }

        if (block.kind === 'ol') {
          return (
            <ol key={idx} className="list-decimal space-y-1 pl-5 text-ink">
              {block.items.map((item, j) => (
                <li key={j}>{renderInline(item, `ol-${idx}-${j}`)}</li>
              ))}
            </ol>
          )
        }

        return (
          <p key={idx} className="break-words [overflow-wrap:anywhere]">
            {renderInline(block.text, `p-${idx}`)}
          </p>
        )
      })}
    </div>
  )
}
