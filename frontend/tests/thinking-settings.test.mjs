import assert from 'node:assert/strict'
import test from 'node:test'
import { thinkingSettings } from '../src/modules/llm-config/thinkingSettings.ts'

test('automatic depth only offers the current model’s own levels', () => {
  const available = thinkingSettings(null, ['low', 'high'], 'low')
  assert.deepEqual(available.levels, ['low', 'high'])
  assert.equal(available.thinking_depth, 'low')
  assert.equal(available.thinking_levels, null)
  const changed = thinkingSettings(null, [], 'low')
  assert.deepEqual(changed.levels, [])
  assert.equal(changed.thinking_depth, null)
})

test('explicit API levels replace presets, preserve spelling and support token budgets', () => {
  const draft = thinkingSettings('LOW， swift-fast, 2048   swift-fast,extra_high', ['high'], '2048')
  assert.deepEqual(draft.thinking_levels, ['LOW', 'swift-fast', '2048', 'extra_high'])
  assert.deepEqual(draft.levels, draft.thinking_levels)
  assert.equal(draft.thinking_depth, '2048')
  assert.equal(thinkingSettings('low, medium', ['high'], 'high').thinking_depth, null)
})

test('an empty API list disables controls and is distinct from automatic matching', () => {
  const draft = thinkingSettings('', ['high'], 'high')
  assert.deepEqual(draft.thinking_levels, [])
  assert.deepEqual(draft.levels, [])
  assert.equal(draft.thinking_depth, null)
  assert.equal(draft.invalid, false)
})

test('invalid and oversized API lists cannot yield a selectable depth', () => {
  for (const text of ['low,!bad', 'x'.repeat(33), Array.from({length: 33}, (_, i) => i).join(',')]) {
    const draft = thinkingSettings(text, [], 'low')
    assert.equal(draft.invalid, true)
    assert.deepEqual(draft.levels, [])
    assert.equal(draft.thinking_depth, null)
  }
})
