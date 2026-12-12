import { test } from 'node:test'
import assert from 'node:assert/strict'
import { trackChapterWrite, waitForChapterWrites } from '../src/modules/chapter/chapterSynchronization.ts'

function deferred() {
  let resolve, reject
  const promise = new Promise((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}

test('returning editor reads after a cached editor finishes its route-exit save', async () => {
  let database = 'old chapter'
  const finishing = deferred()
  const write = finishing.promise.then(() => { database = 'latest chapter' })
  const refresh = waitForChapterWrites('book', 'chapter').then(() => database)
  trackChapterWrite('book', 'chapter', write)
  finishing.resolve()
  assert.equal(await refresh, 'latest chapter')
})

test('navigation waits for every queued write but ignores unrelated chapters', async () => {
  const first = deferred(), second = deferred(), unrelated = deferred()
  trackChapterWrite('book', 'one', first.promise)
  trackChapterWrite('book', 'one', second.promise)
  trackChapterWrite('book', 'two', unrelated.promise)
  let refreshed = false
  const refresh = waitForChapterWrites('book', 'one').then(() => { refreshed = true })
  first.resolve()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(refreshed, false)
  second.resolve()
  await refresh
  assert.equal(refreshed, true)
  unrelated.resolve()
})

test('failed writes retain their failure for save callers without blocking future reads', async () => {
  const failing = deferred()
  const save = trackChapterWrite('book', 'failure', failing.promise)
  const checkedFailure = assert.rejects(save, /disk full/)
  const refresh = waitForChapterWrites('book', 'failure')
  failing.reject(new Error('disk full'))
  await checkedFailure
  await refresh
  await waitForChapterWrites('book', 'failure')
})
