import { useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { WifiOff, CheckCircle2, AlertCircle } from 'lucide-react'

declare global {
  interface Window {
    AndroidBridge?: {
      saveBase64: (name: string, mime: string, data: string) => void
      saveProjectArchive: (projectId: string, name: string, requestBody: string) => void
      openExternal: (url: string) => void
      setKeepAlive: (enabled: boolean) => void
      isAndroid: () => boolean
      storageGet: (key: string) => string | null
      storageSet: (key: string, value: string) => void
      storageRemove: (key: string) => void
      storageKeys: () => string
      downloadUrl: (url: string, name: string, mime: string) => void
      speechStart: (sessionId: string, language: string) => void
      speechStop: (sessionId: string) => void
      speechAbort: (sessionId: string) => void
    }
    __nwaBack?: () => boolean
  }
}

export function NativeLifecycle() {
  const { pathname } = useLocation()
  const navigate = useNavigate()
  const [offline, setOffline] = useState(!navigator.onLine)
  const [notice, setNotice] = useState<{ message: string; success: boolean } | null>(null)
  useEffect(() => {
    window.__nwaBack = () => {
      if (!window.dispatchEvent(new Event('mobile-back', { cancelable: true }))) return true
      if (pathname !== '/') {
        if ((window.history.state?.idx || 0) > 0) navigate(-1)
        else navigate('/')
        return true
      }
      return false
    }
    return () => { delete window.__nwaBack }
  }, [pathname, navigate])
  useEffect(() => {
    const online = () => setOffline(false)
    const offline = () => setOffline(true)
    const saved = (event: Event) => setNotice((event as CustomEvent).detail)
    window.addEventListener('online', online)
    window.addEventListener('offline', offline)
    window.addEventListener('native-save-result', saved)
    return () => { window.removeEventListener('online', online); window.removeEventListener('offline', offline); window.removeEventListener('native-save-result', saved) }
  }, [])
  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(null), 4500)
    return () => window.clearTimeout(timer)
  }, [notice])
  return <>{offline && <div className="offline-indicator" role="status"><WifiOff size={14} />离线写作 · AI 需要联网</div>}{notice && <div className="native-toast" role="status">{notice.success ? <CheckCircle2 size={18} /> : <AlertCircle size={18} />}{notice.message}</div>}</>
}
