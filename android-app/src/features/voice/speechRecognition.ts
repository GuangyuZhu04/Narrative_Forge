// The Web Speech recognition interfaces are not yet included in lib.dom.
export interface RecognitionResults {
  readonly length: number
  [index: number]: { readonly isFinal: boolean; [index: number]: { transcript: string } }
}

export interface Recognition {
  lang: string
  continuous: boolean
  interimResults: boolean
  maxAlternatives: number
  onstart: (() => void) | null
  onresult: ((event: { results: RecognitionResults }) => void) | null
  onerror: ((event: { error: string; message?: string }) => void) | null
  onend: (() => void) | null
  start(): void
  stop(): void
  abort(): void
}

export type RecognitionConstructor = new () => Recognition
export type SpeechPhase = 'idle' | 'starting' | 'listening' | 'stopping'
export interface SpeechState { phase: SpeechPhase; interim: string; message: string }
export const IDLE_SPEECH_STATE: SpeechState = { phase: 'idle', interim: '', message: '' }

export function getRecognitionSupport(environment: {
  isSecureContext: boolean
  SpeechRecognition?: RecognitionConstructor
  webkitSpeechRecognition?: RecognitionConstructor
}) {
  const constructor = environment.SpeechRecognition ?? environment.webkitSpeechRecognition
  if (!environment.isSecureContext) {
    return { constructor: undefined, reason: '语音输入需要 HTTPS 或 localhost，请使用安全地址打开页面。' }
  }
  if (!constructor) {
    return { constructor: undefined, reason: '当前浏览器不支持语音识别。请换用支持此功能的浏览器，或使用系统输入法的听写功能。' }
  }
  return { constructor, reason: '' }
}

export function recognitionErrorMessage(error: string): string {
  const messages: Record<string, string> = {
    'not-allowed': '麦克风权限未获允许。请在浏览器的网站设置和系统设置中允许麦克风访问，然后重试。',
    'service-not-allowed': '浏览器未允许使用语音识别服务，请检查浏览器设置或换用其他支持语音识别的浏览器。',
    'audio-capture': '无法使用麦克风。请检查设备是否已连接、权限是否开启，以及是否被其他应用占用。',
    network: '无法连接语音识别服务。请检查网络或使用系统输入法的听写功能。',
    'no-speech': '未检测到语音，请靠近麦克风后重试。',
    'language-not-supported': '当前识别服务不支持所选语言，请切换语言后重试。',
    aborted: '语音输入已停止。',
  }
  return messages[error] ?? '语音识别失败，请稍后重试。'
}

/** One explicit user gesture starts one session. Never restart the microphone automatically. */
export class SpeechSession {
  private recognition: Recognition | null = null
  private timer: ReturnType<typeof setTimeout> | undefined
  private state: SpeechState = IDLE_SPEECH_STATE
  private finalCount = 0
  private hasText = false
  private notify: (state: SpeechState) => void

  constructor(notify: (state: SpeechState) => void) {
    this.notify = notify
  }

  get active() { return this.recognition !== null }

  private update(next: Partial<SpeechState>) {
    this.state = { ...this.state, ...next }
    this.notify(this.state)
  }

  private release(abort: boolean) {
    clearTimeout(this.timer)
    this.timer = undefined
    const recognition = this.recognition
    this.recognition = null
    if (!recognition) return
    recognition.onstart = recognition.onresult = recognition.onerror = recognition.onend = null
    if (abort) {
      try { recognition.abort() } catch { /* Already ended by the browser. */ }
    }
  }

  start(RecognitionApi: RecognitionConstructor, language: string, insert: (text: string) => boolean) {
    if (this.active) return
    this.finalCount = 0
    this.hasText = false
    this.update({ phase: 'starting', interim: '', message: '' })
    try {
      const recognition = new RecognitionApi()
      this.recognition = recognition
      recognition.lang = language
      recognition.continuous = true
      recognition.interimResults = true
      recognition.maxAlternatives = 1
      recognition.onstart = () => {
        if (this.recognition !== recognition || this.state.phase !== 'starting') return
        clearTimeout(this.timer)
        this.update({ phase: 'listening' })
      }
      recognition.onresult = ({ results }) => {
        if (this.recognition !== recognition) return
        let committed = ''
        let interim = ''
        // results contains the whole session; interim hypotheses can change or disappear.
        for (let index = this.finalCount; index < results.length; index += 1) {
          if (results[index].isFinal) {
            committed += results[index][0].transcript
            this.finalCount = index + 1
          } else {
            interim += results[index][0].transcript
          }
        }
        try {
          if (committed) {
            this.hasText = true
            if (!insert(committed)) {
              this.cancel('已达到输入框字数上限，语音输入已停止。')
              return
            }
          }
          this.update({ interim })
        } catch (error) {
          this.cancel(error instanceof Error ? error.message : '输入位置已改变，请重新开始语音输入。')
        }
      }
      recognition.onerror = ({ error, message }) => {
        if (this.recognition === recognition) this.cancel(message || recognitionErrorMessage(error))
      }
      recognition.onend = () => {
        if (this.recognition !== recognition) return
        this.release(false)
        this.update({ phase: 'idle', interim: '', message: this.hasText ? '识别文字已填入，可继续编辑。' : '未识别到文字，请重试。' })
      }
      // Also release browsers that never answer a permission/start request.
      this.timer = setTimeout(() => this.cancel('语音识别启动超时，请检查麦克风权限后重试。'), 15000)
      recognition.start()
    } catch (error) {
      const name = error instanceof Error ? error.name : ''
      this.cancel(name === 'NotAllowedError' || name === 'SecurityError'
        ? recognitionErrorMessage('not-allowed')
        : '无法启动语音识别，请检查浏览器和麦克风后重试。')
    }
  }

  stop() {
    if (!this.recognition || this.state.phase === 'stopping') return
    clearTimeout(this.timer)
    this.update({ phase: 'stopping' })
    this.timer = setTimeout(() => this.cancel('语音输入已停止，未确认的语音未写入。'), 5000)
    try { this.recognition.stop() } catch { this.cancel('语音输入已停止。') }
  }

  cancel(message = '') {
    this.release(true)
    this.update({ phase: 'idle', interim: '', message })
  }

  dispose() {
    this.release(true)
  }
}
