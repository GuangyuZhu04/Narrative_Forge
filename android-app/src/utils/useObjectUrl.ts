import { useMemo, useSyncExternalStore } from 'react'

function createObjectUrlStore(blob: Blob | null) {
  let url: string | null = null
  return {
    getSnapshot: () => url,
    subscribe: (changed: () => void) => {
      if (!blob) return () => {}
      const currentUrl = URL.createObjectURL(blob)
      url = currentUrl
      changed()
      return () => {
        URL.revokeObjectURL(currentUrl)
        url = null
      }
    },
  }
}

/** Each committed blob owns one URL, including during StrictMode effect replays. */
export function useObjectUrl(blob: Blob | null) {
  const resource = useMemo(() => createObjectUrlStore(blob), [blob])
  return useSyncExternalStore(resource.subscribe, resource.getSnapshot)
}
