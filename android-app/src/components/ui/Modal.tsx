import React, { useEffect, useId, useRef } from 'react'
import { createPortal } from 'react-dom'

interface ModalProps {
  open: boolean
  onClose: () => void
  title: string
  children: React.ReactNode
}

const openDialogs: HTMLDivElement[] = []

/** Touch friendly sheet on phones; centered, bounded dialog on tablets. */
export const Modal: React.FC<ModalProps> = ({ open, onClose, title, children }) => {
  const titleId = useId()
  const panelRef = useRef<HTMLDivElement>(null)
  const closeRef = useRef(onClose)
  closeRef.current = onClose

  useEffect(() => {
    if (!open || !panelRef.current) return
    const panel = panelRef.current
    const previousFocus = document.activeElement as HTMLElement | null
    openDialogs.push(panel)
    panel.focus()
    const isTop = () => openDialogs[openDialogs.length - 1] === panel
    const back = (event: Event) => {
      if (event.defaultPrevented || !isTop()) return
      event.preventDefault()
      closeRef.current()
    }
    const keydown = (event: KeyboardEvent) => {
      if (!isTop()) return
      if (event.key === 'Escape') {
        event.preventDefault()
        closeRef.current()
      }
      if (event.key !== 'Tab') return
      const controls = Array.from(panel.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), a[href], [tabindex="0"]',
      )).filter((control) => control.getClientRects().length > 0)
      const first = controls[0]
      const last = controls[controls.length - 1]
      if (!first) { event.preventDefault(); panel.focus(); return }
      if (event.shiftKey && (document.activeElement === first || document.activeElement === panel)) {
        event.preventDefault(); last.focus()
      } else if (!event.shiftKey && (document.activeElement === last || document.activeElement === panel)) {
        event.preventDefault(); first.focus()
      }
    }
    window.addEventListener('mobile-back', back, true)
    window.addEventListener('keydown', keydown, true)
    return () => {
      openDialogs.splice(openDialogs.indexOf(panel), 1)
      window.removeEventListener('mobile-back', back, true)
      window.removeEventListener('keydown', keydown, true)
      if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true })
    }
  }, [open])

  if (!open) return null
  return createPortal(
    <div className="mobile-modal" onClick={(event) => {
      if (event.target === event.currentTarget) onClose()
    }}>
      <div ref={panelRef} role="dialog" aria-modal="true" aria-labelledby={titleId}
        tabIndex={-1} className="mobile-modal-panel">
        <div className="mobile-modal-handle" aria-hidden="true" />
        <div className="mobile-modal-heading">
          <h3 id={titleId} className="text-lg font-semibold">{title}</h3>
          <button type="button" onClick={onClose} aria-label={`关闭${title}`}
            className="mobile-modal-close">✕</button>
        </div>
        <div className="mobile-modal-body">{children}</div>
      </div>
    </div>, document.body,
  )
}
