import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react'

/**
 * Behaviour of a modal sheet that React keeps mounted while closed (TaskSheet):
 * focus moves in on open and back to the opener on close, and Escape closes it.
 * Focus containment is not done here: App makes the page behind the sheet
 * `inert`, so nothing outside it can be focused, clicked or announced.
 */

type EscapeEvent = Pick<
  KeyboardEvent,
  'key' | 'defaultPrevented' | 'isComposing' | 'preventDefault'
>
type Panel = Pick<HTMLElement, 'closest'>

/** The last open `aria-modal` dialog in the document is the one on top. */
export function isTopmostModal(panel: Panel, doc: Pick<Document, 'querySelectorAll'> = document): boolean {
  const open = [...doc.querySelectorAll('[role="dialog"][aria-modal="true"]')].filter((d) => !d.closest('[inert]'))
  return open[open.length - 1] === panel
}

/**
 * Should this key press close the panel? Not when something else already used
 * it, not while an IME composition owns it (Escape cancels the composition),
 * and not while another dialog is open on top.
 */
export function escapeCloses(e: EscapeEvent, panel: Panel, doc?: Pick<Document, 'querySelectorAll'>): boolean {
  return e.key === 'Escape' && !e.defaultPrevented && !e.isComposing && isTopmostModal(panel, doc)
}

type Options = {
  open: boolean
  panelRef: RefObject<HTMLElement | null>
  /** Receives focus when the panel opens. */
  initialFocusRef: RefObject<HTMLElement | null>
  onClose: () => void
  /** Where focus goes if the opener is gone (a live update moved its card). */
  fallbackFocus?: () => HTMLElement | null
}

export function useModalDialog({ open, panelRef, initialFocusRef, onClose, fallbackFocus }: Options): void {
  const openerRef = useRef<HTMLElement | null>(null)
  const fallbackRef = useRef(fallbackFocus)
  useEffect(() => {
    fallbackRef.current = fallbackFocus
  })

  // Keyed on `open` alone: `onClose` and the task change on every live update,
  // and re-running this would keep pulling focus back to the initial element.
  useLayoutEffect(() => {
    if (!open) return
    openerRef.current = document.activeElement as HTMLElement | null
    initialFocusRef.current?.focus({ preventScroll: true })
  }, [open, initialFocusRef])

  // The restore is a passive cleanup on purpose: it runs after React has taken
  // `inert` off the page, and focusing an inert element does nothing.
  useEffect(() => {
    if (!open) return
    return () => {
      const opener = openerRef.current
      openerRef.current = null
      const target = opener?.isConnected && opener !== document.body ? opener : fallbackRef.current?.()
      target?.focus({ preventScroll: true })
    }
  }, [open])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (!panelRef.current || !escapeCloses(e, panelRef.current)) return
      e.preventDefault() // one press closes one layer
      onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open, onClose, panelRef])
}
