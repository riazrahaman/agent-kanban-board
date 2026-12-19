// Design hybrid R2, narrow variant: a small monochrome mark for the two
// terminal-ish stages ONLY (BLOCKED and DONE). Every other stage stays text
// only. The text label always remains, so the mark is decorative: aria-hidden,
// not focusable, and it inherits the label colour via currentColor.
import { normalizeStatus } from '../status.js'

/** The only stages that get an icon. Pinned by lib/designHybrid.test.mjs. */
export const STAGE_ICON_STATUSES = ['BLOCKED', 'DONE'] as const

type Props = { status: string; className?: string }

export default function StageIcon({ status, className = '' }: Props) {
  const normalized = normalizeStatus(status)
  if (normalized !== 'BLOCKED' && normalized !== 'DONE') return null
  return (
    <svg
      data-testid={`stage-icon-${normalized.toLowerCase()}`}
      aria-hidden="true"
      focusable="false"
      viewBox="0 0 12 12"
      width="10"
      height="10"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="square"
      strokeLinejoin="miter"
      className={`shrink-0 ${className}`}
    >
      {normalized === 'BLOCKED' ? (
        // Stop octagon with a bar: "halted".
        <>
          <path d="M4 1h4l3 3v4l-3 3H4L1 8V4z" />
          <path d="M3.75 6h4.5" />
        </>
      ) : (
        // A plain check: "done".
        <path d="M2 6.5l2.5 2.5L10 3.5" />
      )}
    </svg>
  )
}
