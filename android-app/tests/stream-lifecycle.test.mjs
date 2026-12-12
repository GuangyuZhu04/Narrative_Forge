import { test } from 'node:test'
import assert from 'node:assert/strict'
import { trackResponse, isGenerationRequest, beginTask, updateAudiobookJobs } from '../src/mobile/backgroundTasks.ts'

test('a streaming request keeps its lease until its text has been consumed', async () => {
  let ended = 0
  const source = new Response('event: done\ndata: {}\n\n', { headers: { 'Content-Type': 'text/event-stream' } })
  const response = trackResponse(source, () => ended++)
  assert.equal(ended, 0)
  assert.match(await response.text(), /event: done/)
  assert.equal(ended, 1)
  assert.equal(source.body.locked, false)
})
test('cancelling or failing a stream releases the foreground task', async () => {
  let cancellations = 0
  const stream = new ReadableStream({ cancel() { cancellations++ } })
  const response = trackResponse(new Response(stream), () => cancellations++)
  await response.body.cancel()
  assert.equal(cancellations, 2)
  assert.equal(stream.locked, false)
  let failures = 0
  const broken = new ReadableStream({ pull(controller) { controller.error(new Error('offline')) } })
  await assert.rejects(trackResponse(new Response(broken), () => failures++).text(), /offline/)
  assert.equal(failures, 1)
})
test('HTTP errors release without consuming and ordinary reads do not start tasks', () => {
  let ended = 0
  trackResponse(new Response('bad', { status: 500 }), () => ended++)
  assert.equal(ended, 1)
  assert.equal(isGenerationRequest('/projects/a/novel-agent/chat', 'POST'), true)
  assert.equal(isGenerationRequest('/projects/a/chapters', 'GET'), false)
})

test('parallel generation keeps the service alive until the final lease ends', () => {
  const states = []
  globalThis.window = { AndroidBridge: { setKeepAlive: value => states.push(value) } }
  try {
    const first = beginTask()
    const second = beginTask()
    first()
    first()
    assert.deepEqual(states, [true])
    second()
    assert.deepEqual(states, [true, false])
  } finally { delete globalThis.window }
})

test('audiobook completion releases its service even after leaving the audiobook page', async t => {
  const states = []
  const originalFetch = globalThis.fetch
  globalThis.window = { AndroidBridge: { setKeepAlive: value => states.push(value) } }
  globalThis.fetch = async () => new Response(JSON.stringify({ data: [{ status: 'completed' }] }))
  t.mock.timers.enable({ apis: ['setTimeout'] })
  try {
    updateAudiobookJobs('/projects/test-book/audiobook/jobs', { status: 'pending' })
    assert.deepEqual(states, [true])
    t.mock.timers.tick(15_000)
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(states, [true, false])
  } finally { delete globalThis.window; globalThis.fetch = originalFetch; t.mock.timers.reset() }
})
