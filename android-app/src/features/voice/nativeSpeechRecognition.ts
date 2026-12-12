import type { Recognition, RecognitionConstructor } from './speechRecognition.ts'

export interface NativeSpeechBridge {
  speechStart(sessionId: string, language: string): void
  speechStop(sessionId: string): void
  speechAbort(sessionId: string): void
}

interface NativeSpeechEvent {
  sessionId: string
  type: 'start' | 'partial' | 'result' | 'error' | 'end'
  text?: string
  error?: string
}

export function nativeSpeechError(error: string): string {
  const messages: Record<string, string> = {
    'not-allowed': '麦克风权限未获允许。请在系统设置 → 应用 → 文脉工坊 → 权限中允许麦克风访问，然后重试。',
    'service-unavailable': '设备没有可用的语音识别服务。请在系统设置中启用语音识别服务，或使用输入法的语音输入。',
    'audio-capture': '无法使用麦克风，请检查系统麦克风开关，以及是否被通话或其他应用占用。',
    network: '无法连接系统语音识别服务，请检查网络后重试，或使用输入法的语音输入。',
    'no-speech': '没有识别到文字，请靠近麦克风后重试。',
    busy: '语音识别服务正忙，请稍后重试。',
    'language-not-supported': '系统语音服务不支持所选语言，请切换语言或更换系统语音服务。',
    'language-unavailable': '所选语言暂不可用，请在系统语音服务中安装对应语言后重试。',
    timeout: '语音识别超时，已停止使用麦克风，请重试。',
    aborted: '语音输入已停止。',
  }
  return messages[error] ?? '系统语音识别未完成，请稍后重试。'
}

/** Adapt one Android utterance to the same interface as browser recognition. */
export function createNativeRecognition(bridge: NativeSpeechBridge, events: EventTarget): RecognitionConstructor {
  return class NativeRecognition implements Recognition {
    lang = 'zh-CN'
    continuous = false
    interimResults = true
    maxAlternatives = 1
    onstart: Recognition['onstart'] = null
    onresult: Recognition['onresult'] = null
    onerror: Recognition['onerror'] = null
    onend: Recognition['onend'] = null
    private sessionId: string | null = null
    private finalReceived = false

    private receive = (event: Event) => {
      const detail = (event as CustomEvent<NativeSpeechEvent>).detail
      if (!detail || !this.sessionId || detail.sessionId !== this.sessionId) return
      if (detail.type === 'start') this.onstart?.()
      else if (detail.type === 'partial' || detail.type === 'result') {
        if (this.finalReceived || typeof detail.text !== 'string') return
        const isFinal = detail.type === 'result'
        if (isFinal) this.finalReceived = true
        if (isFinal || this.interimResults) this.onresult?.({ results: [{ isFinal, 0: { transcript: detail.text } }] })
      } else if (detail.type === 'error') {
        this.detach()
        const error = detail.error || 'unknown'
        this.onerror?.({ error, message: nativeSpeechError(error) })
      } else if (detail.type === 'end') {
        this.detach()
        this.onend?.()
      }
    }

    private detach() {
      events.removeEventListener('native-speech-result', this.receive)
      this.sessionId = null
    }

    start() {
      if (this.sessionId) return
      this.finalReceived = false
      this.sessionId = crypto.randomUUID()
      events.addEventListener('native-speech-result', this.receive)
      try { bridge.speechStart(this.sessionId, this.lang) }
      catch {
        this.detach()
        this.onerror?.({ error: 'service-unavailable', message: nativeSpeechError('service-unavailable') })
      }
    }

    stop() { if (this.sessionId) bridge.speechStop(this.sessionId) }

    abort() {
      const sessionId = this.sessionId
      this.detach()
      if (sessionId) bridge.speechAbort(sessionId)
    }
  }
}
