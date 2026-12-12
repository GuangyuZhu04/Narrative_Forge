import test from 'node:test'
import assert from 'node:assert/strict'
import { SpeechSession, getRecognitionSupport } from '../src/features/voice/speechRecognition.ts'
import { insertDictation } from '../src/features/voice/voiceTargets.ts'

function setup(t, { startError, insert } = {}) {
  const states = []
  const texts = []
  let recognizer
  class MockRecognition {
    stopped = 0
    aborted = 0
    constructor() { recognizer = this }
    start() { if (startError) throw startError }
    stop() { this.stopped += 1 }
    abort() { this.aborted += 1 }
    result(...entries) {
      this.onresult?.({ results: entries.map(([transcript, isFinal]) => ({ 0: { transcript }, isFinal })) })
    }
  }
  const session = new SpeechSession(state => states.push(state))
  const start = () => session.start(MockRecognition, 'zh-CN', text => {
    texts.push(text)
    return insert ? insert(text) : true
  })
  t.after(() => session.dispose())
  start()
  return { session, states, texts, start, get recognizer() { return recognizer } }
}

test('feature detection supports prefixed browsers and rejects insecure or unsupported contexts', () => {
  const api = class {}
  assert.equal(getRecognitionSupport({ isSecureContext: true, webkitSpeechRecognition: api }).constructor, api)
  assert.equal(getRecognitionSupport({ isSecureContext: true, SpeechRecognition: api }).constructor, api)
  assert.match(getRecognitionSupport({ isSecureContext: false, SpeechRecognition: api }).reason, /HTTPS/)
  assert.match(getRecognitionSupport({ isSecureContext: true }).reason, /不支持/)
})

test('changing interim results never changes input; cumulative final results are inserted once', t => {
  const { recognizer, states, texts } = setup(t)
  assert.equal(recognizer.lang, 'zh-CN')
  assert.equal(recognizer.continuous, true)
  assert.equal(recognizer.interimResults, true)
  recognizer.onstart()
  recognizer.result(['长按', false])
  recognizer.result(['长安', false])
  assert.deepEqual(texts, [])
  assert.equal(states.at(-1).interim, '长安')
  recognizer.result(['长安。', true], ['雨', false])
  recognizer.result(['长安。', true], ['雨停了。', true])
  recognizer.result(['长安。', true], ['雨停了。', true])
  assert.deepEqual(texts, ['长安。', '雨停了。'])
  recognizer.onend()
  assert.equal(states.at(-1).phase, 'idle')
})

test('interim hypotheses can disappear without leaving stale preview text', t => {
  const { recognizer, states, texts } = setup(t)
  recognizer.result(['撤回', false])
  recognizer.result()
  assert.equal(states.at(-1).interim, '')
  assert.deepEqual(texts, [])
})

test('stop waits for the last final result and does not start another session', t => {
  const { recognizer, session, states, texts, start } = setup(t)
  recognizer.onstart()
  session.stop()
  start()
  session.stop()
  assert.equal(recognizer.stopped, 1)
  assert.equal(states.at(-1).phase, 'stopping')
  recognizer.result(['最后一句。', true])
  recognizer.onend()
  assert.deepEqual(texts, ['最后一句。'])
  assert.equal(recognizer.aborted, 0)
  assert.equal(session.active, false)
})

test('late results from a cancelled session cannot enter a new input', t => {
  const fixture = setup(t)
  const staleResult = fixture.recognizer.onresult
  fixture.session.cancel()
  assert.equal(fixture.recognizer.aborted, 1)
  fixture.start()
  staleResult({ results: [{ 0: { transcript: '旧输入' }, isFinal: true }] })
  assert.deepEqual(fixture.texts, [])
  fixture.recognizer.result(['新输入', true])
  assert.deepEqual(fixture.texts, ['新输入'])
})

test('permission and network errors release the microphone and allow an explicit retry', t => {
  const fixture = setup(t)
  fixture.recognizer.onerror({ error: 'not-allowed' })
  assert.equal(fixture.recognizer.aborted, 1)
  assert.match(fixture.states.at(-1).message, /权限/)
  fixture.start()
  fixture.recognizer.onerror({ error: 'network' })
  assert.equal(fixture.session.active, false)
  assert.match(fixture.states.at(-1).message, /网络/)
})

test('synchronous start errors and unavailable audio are actionable', t => {
  const error = new Error('Permission denied')
  error.name = 'NotAllowedError'
  const { session, states } = setup(t, { startError: error })
  assert.equal(session.active, false)
  assert.match(states.at(-1).message, /权限/)
})

test('start and stop timeouts release a recognizer that fails to send lifecycle events', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const fixture = setup(t)
  t.mock.timers.tick(15000)
  assert.equal(fixture.session.active, false)
  assert.match(fixture.states.at(-1).message, /启动超时/)
  fixture.start()
  fixture.recognizer.onstart()
  fixture.session.stop()
  t.mock.timers.tick(5000)
  assert.equal(fixture.session.active, false)
  assert.match(fixture.states.at(-1).message, /未确认/)
})

test('reaching maxlength or invalidating the target aborts and retains committed text', t => {
  const fixture = setup(t, { insert: () => false })
  fixture.recognizer.result(['字数上限', true])
  assert.equal(fixture.session.active, false)
  assert.match(fixture.states.at(-1).message, /字数上限/)
  const changed = setup(t, { insert: () => { throw new Error('输入框已改变') } })
  changed.recognizer.result(['迟到的文字', true])
  assert.equal(changed.session.active, false)
  assert.equal(changed.states.at(-1).message, '输入框已改变')
})

test('disposing on unmount aborts the mic, detaches callbacks and never updates React', t => {
  const { session, recognizer, states } = setup(t)
  const count = states.length
  session.dispose()
  assert.equal(recognizer.aborted, 1)
  assert.equal(recognizer.onresult, null)
  assert.equal(recognizer.onend, null)
  assert.equal(states.length, count)
})

test('dictation inserts at the cursor, replaces a selection and preserves surrounding manuscript', () => {
  assert.equal(insertDictation('前文后文', 2, 2, '新故事').value, '前文新故事后文')
  const replaced = insertDictation('前文旧段落后文', 2, 5, '新段落')
  assert.equal(replaced.value, '前文新段落后文')
  assert.equal(replaced.caret, 5)
  assert.equal(insertDictation('前文\n后文', 3, 3, '新的一段\n').value, '前文\n新的一段\n后文')
})

test('maxlength counts replaced text, keeps the suffix, and never splits emoji', () => {
  const result = insertDictation('前文后文', 2, 2, '🌙夜色', 7)
  assert.equal(result.value, '前文🌙夜后文')
  assert.equal(result.complete, false)
  assert.equal(result.caret, 5)
  assert.equal(insertDictation('前文后文', 2, 2, '🌙', 5).value, '前文后文')
  assert.equal(insertDictation('前文后文', 0, 2, '新', 4).value, '新后文')
  assert.equal(insertDictation('原始文字', 0, 4, '').value, '原始文字')
})
