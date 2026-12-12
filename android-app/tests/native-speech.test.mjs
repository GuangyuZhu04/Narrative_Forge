import test from 'node:test'
import assert from 'node:assert/strict'
import { createNativeRecognition } from '../src/features/voice/nativeSpeechRecognition.ts'
import { SpeechSession } from '../src/features/voice/speechRecognition.ts'

function fixture(t) {
  const events = new EventTarget()
  const calls = [], states = [], text = []
  const bridge = {
    speechStart: (id, language) => calls.push(['start', id, language]),
    speechStop: id => calls.push(['stop', id]),
    speechAbort: id => calls.push(['abort', id]),
  }
  const Api = createNativeRecognition(bridge, events)
  const session = new SpeechSession(state => states.push(state))
  const emit = (id, type, detail = {}) => events.dispatchEvent(new CustomEvent('native-speech-result', { detail: { sessionId: id, type, ...detail } }))
  const start = () => {
    session.start(Api, 'zh-CN', value => { text.push(value); return true })
    return calls.filter(call => call[0] === 'start').at(-1)[1]
  }
  t.after(() => session.dispose())
  return { events, calls, states, text, bridge, Api, session, start, emit }
}

test('native microphone is requested only by start, preserving the selected language', t => {
  const { Api, calls } = fixture(t)
  const recognition = new Api()
  assert.deepEqual(calls, [])
  recognition.lang = 'en-US'
  recognition.start()
  recognition.start()
  assert.equal(calls.length, 1)
  assert.equal(calls[0][2], 'en-US')
  recognition.abort()
})

test('Android partial hypotheses replace the preview and its single final result is inserted once', t => {
  const { start, emit, states, text } = fixture(t)
  const id = start()
  emit(id, 'start')
  assert.equal(states.at(-1).phase, 'listening')
  emit(id, 'partial', { text: '长按' })
  emit(id, 'partial', { text: '长安' })
  assert.deepEqual(text, [])
  assert.equal(states.at(-1).interim, '长安')
  emit(id, 'result', { text: '长安来信。' })
  emit(id, 'partial', { text: '迟到的预览' })
  emit(id, 'result', { text: '长安来信。' })
  emit(id, 'end')
  assert.deepEqual(text, ['长安来信。'])
  assert.equal(states.at(-1).phase, 'idle')
})

test('native stop waits for the final result instead of dropping the last utterance', t => {
  const { start, emit, session, calls, states, text } = fixture(t)
  const id = start()
  emit(id, 'start')
  session.stop()
  assert.deepEqual(calls.at(-1), ['stop', id])
  assert.equal(states.at(-1).phase, 'stopping')
  emit(id, 'result', { text: '最后一句。' })
  emit(id, 'end')
  assert.deepEqual(text, ['最后一句。'])
  assert.equal(calls.filter(call => call[0] === 'abort').length, 0)
})

test('aborting a pending permission request prevents delayed start or results from reaching a new field', t => {
  const { start, emit, session, calls, states, text } = fixture(t)
  const first = start()
  session.cancel()
  assert.deepEqual(calls.at(-1), ['abort', first])
  const next = start()
  assert.notEqual(first, next)
  emit(first, 'start')
  emit(first, 'result', { text: '旧字段' })
  emit(first, 'end')
  assert.equal(states.at(-1).phase, 'starting')
  assert.deepEqual(text, [])
  emit(next, 'start')
  emit(next, 'result', { text: '新字段' })
  emit(next, 'end')
  assert.deepEqual(text, ['新字段'])
})

test('native permission, service, language and network errors show Android-specific guidance', t => {
  const { start, emit, states, session } = fixture(t)
  for (const [error, message] of [
    ['not-allowed', /系统设置.*文脉工坊/],
    ['service-unavailable', /没有可用的语音识别服务/],
    ['language-unavailable', /安装对应语言/],
    ['network', /检查网络/],
    ['busy', /正忙/],
  ]) {
    const id = start()
    emit(id, 'error', { error })
    assert.equal(session.active, false)
    assert.match(states.at(-1).message, message)
    const count = states.length
    emit(id, 'start')
    emit(id, 'result', { text: '不应写入' })
    assert.equal(states.length, count)
  }
})

test('missing lifecycle callbacks time out and tell native code to release the microphone', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { start, emit, session, calls, states } = fixture(t)
  const id = start()
  t.mock.timers.tick(15000)
  assert.deepEqual(calls.at(-1), ['abort', id])
  const next = start()
  emit(next, 'start')
  session.stop()
  t.mock.timers.tick(5000)
  assert.deepEqual(calls.at(-1), ['abort', next])
  assert.equal(states.at(-1).phase, 'idle')
})

test('unmount and repeated cleanup do not leak listeners or issue duplicate native aborts', t => {
  const { start, emit, session, calls, states, text } = fixture(t)
  const id = start()
  emit(id, 'start')
  const count = states.length
  session.dispose()
  session.dispose()
  emit(id, 'result', { text: '卸载后的文字' })
  emit(id, 'end')
  assert.deepEqual(text, [])
  assert.equal(states.length, count)
  assert.equal(calls.filter(call => call[0] === 'abort').length, 1)
})

test('bridge exceptions recover cleanly and a later user gesture can retry', t => {
  const { bridge, start, states, session } = fixture(t)
  const working = bridge.speechStart
  bridge.speechStart = () => { throw new Error('Bridge unavailable') }
  session.start(createNativeRecognition(bridge, new EventTarget()), 'zh-CN', () => true)
  assert.equal(session.active, false)
  assert.match(states.at(-1).message, /语音识别服务/)
  bridge.speechStart = working
  start()
  assert.equal(session.active, true)
})
