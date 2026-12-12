import { useEffect, useRef } from 'react'

/** Keep streams alive across cached tool switches and close them when their owner unmounts. */
export function usePageStreams() {
  const streams = useRef<AbortController | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    streams.current = controller
    return () => controller.abort()
  }, [])
  return streams
}
