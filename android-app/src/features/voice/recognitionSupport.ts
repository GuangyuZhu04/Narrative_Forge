import { getRecognitionSupport } from './speechRecognition'
import { createNativeRecognition } from './nativeSpeechRecognition'

export function getInputRecognitionSupport() {
  const bridge = window.AndroidBridge
  if (bridge) {
    if (typeof bridge.speechStart === 'function' && typeof bridge.speechStop === 'function' && typeof bridge.speechAbort === 'function') {
      return { constructor: createNativeRecognition(bridge, window), reason: '' }
    }
    return { constructor: undefined, reason: '请更新 Android 应用后使用语音输入，或使用输入法的语音输入。' }
  }
  return getRecognitionSupport(window)
}
