import React, { useEffect, useId, useRef } from 'react'
import { X } from 'lucide-react'

interface ModalProps {
  open: boolean
  onClose: () => void
  title: string
  children: React.ReactNode
}

export const Modal: React.FC<ModalProps> = ({
  open,
  onClose,
  title,
  children,
}) => {
  const dialog = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  useEffect(() => {
    const node = dialog.current
    if (!open || !node) return
    node.showModal()
    return () => node.close()
  }, [open])

  if (!open) return null

  return (
    <dialog ref={dialog} className="study-dialog" aria-labelledby={titleId}
      onCancel={event => { event.preventDefault(); onClose() }}
      onClick={event => { if (event.target === event.currentTarget) onClose() }}>
      <div className="dialog-paper">
        <div className="dialog-heading">
          <h3 id={titleId}>{title}</h3>
          <button type="button" aria-label="关闭弹窗" onClick={onClose}><X size={18} /></button>
        </div>
        {children}
      </div>
    </dialog>
  )
}
