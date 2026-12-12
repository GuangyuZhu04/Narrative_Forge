import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createDeviceStorage } from '../src/mobile/nativeStorage.ts'

test('drafts survive creating another WebView origin and retain Storage behavior', () => {
  const database = new Map()
  const bridge = {
    storageGet: key => database.get(key) ?? null,
    storageSet: (key, value) => database.set(key, value),
    storageRemove: key => database.delete(key),
    storageKeys: () => JSON.stringify([...database.keys()]),
  }
  const firstLaunch = createDeviceStorage(bridge)
  firstLaunch.setItem('chapter:draft', '雨落在城门前。')
  firstLaunch.setItem('model', 123)
  const restarted = createDeviceStorage(bridge)
  assert.equal(restarted.getItem('chapter:draft'), '雨落在城门前。')
  assert.equal(restarted.getItem('model'), '123')
  assert.equal(restarted.getItem('missing'), null)
  assert.equal(restarted.length, 2)
  assert.equal(restarted.key(99), null)
  restarted.removeItem('model')
  assert.equal(restarted.length, 1)
  restarted.clear()
  assert.equal(firstLaunch.length, 0)
})

test('native write failures reach the editor so it can show a save warning', () => {
  const bridge = { storageGet: () => null, storageSet: () => { throw new Error('Disk full') }, storageRemove() {}, storageKeys: () => '[]' }
  assert.throws(() => createDeviceStorage(bridge).setItem('draft', 'important text'), /Disk full/)
})
