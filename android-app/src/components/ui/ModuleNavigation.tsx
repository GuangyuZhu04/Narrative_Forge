import React, { useEffect, useRef } from 'react'

export const ModuleTabs: React.FC<{
  value: string
  onChange: (value: string) => void
  items: Array<{ value: string; label: string }>
  label: string
}> = ({ value, onChange, items, label }) => (
  <nav className="module-tabs" aria-label={label}>
    {items.map((item) => (
      <button key={item.value} type="button" aria-pressed={value === item.value}
        className={value === item.value ? 'is-active' : ''}
        onClick={() => onChange(item.value)}>{item.label}</button>
    ))}
  </nav>
)

/** Cached workspaces must only handle Back while their own view is visible. */
export function useModuleBack(open: boolean, onBack: () => void) {
  const containerRef = useRef<HTMLDivElement>(null)
  const callback = useRef(onBack)
  callback.current = onBack
  useEffect(() => {
    if (!open) return
    const handle = (event: Event) => {
      if (event.defaultPrevented || !window.matchMedia('(max-width: 767px)').matches) return
      if (!containerRef.current?.getClientRects().length) return
      event.preventDefault()
      callback.current()
    }
    window.addEventListener('mobile-back', handle)
    return () => window.removeEventListener('mobile-back', handle)
  }, [open])
  return containerRef
}

export function readDeviceDraft(key: string): string | null {
  try { return localStorage.getItem(key) } catch { return null }
}

export function saveDeviceDraft(key: string, value: string): boolean {
  try { localStorage.setItem(key, value); return true } catch { return false }
}

export function clearDeviceDraft(key: string, savedValue: string) {
  try {
    // An earlier network save must never erase a newer edit.
    if (localStorage.getItem(key) === savedValue) localStorage.removeItem(key)
  } catch { /* The primary save has succeeded. */ }
}
