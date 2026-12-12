import assert from 'node:assert/strict'
import test from 'node:test'
import { readCacheUsage } from '../src/features/writing/cacheUsage.ts'

const payload = (usage) => ({ chat_state: { llm_usage: usage } })

test('cache ratio uses reported aggregate input, not average per-call ratios', () => {
  const usage = readCacheUsage(payload({
    input_tokens: 2000, cached_input_tokens: 300, cache_reported_input_tokens: 1000, cache_reported_cached_tokens: 300,
    cache_write_tokens: 200, output_tokens: 90,
    calls: [{ input_tokens: 100, cached_input_tokens: 100 }, { input_tokens: 900, cached_input_tokens: 200 }],
  }))
  assert.equal(usage.cacheHitRatio, 0.3)
  assert.equal(usage.cacheWriteTokens, 200)
  assert.equal(usage.inputTokens, 2000)
})

test('cache creation is not counted as a hit and reported zero is a real miss', () => {
  const usage = readCacheUsage(payload({ input_tokens: 1000, cache_reported_input_tokens: 1000, cache_reported_cached_tokens: 0, cached_input_tokens: 0, cache_write_tokens: 800, cache_usage_available: true }))
  assert.equal(usage.cacheHitRatio, 0)
  assert.equal(usage.cachedInputTokens, 0)
})

test('legacy zero defaults do not imply the API reported cache misses', () => {
  const usage = readCacheUsage(payload({ input_tokens: 1000, cached_input_tokens: 0 }))
  assert.equal(usage.cacheHitRatio, null)
  assert.equal(usage.cachedInputTokens, null)
  assert.equal(usage.cacheWriteTokens, null)
})

test('legacy positive counts remain visible without inventing reported-input coverage', () => {
  const usage = readCacheUsage(payload({ input_tokens: 1000, cached_input_tokens: 200 }))
  assert.equal(usage.cachedInputTokens, 200)
  assert.equal(usage.cacheHitRatio, null)
})

test('resuming a legacy session excludes its untracked cached tokens from the ratio', () => {
  const usage = readCacheUsage(payload({
    input_tokens: 11000, cached_input_tokens: 5700,
    cache_reported_input_tokens: 1000, cache_reported_cached_tokens: 700,
    cache_usage_available: true,
  }))
  assert.equal(usage.cachedInputTokens, 5700)
  assert.equal(usage.cacheReportedCachedTokens, 700)
  assert.equal(usage.cacheHitRatio, 0.7)
  assert.equal(readCacheUsage(payload({
    input_tokens: 11000, cached_input_tokens: 5700, cache_reported_input_tokens: 1000,
    cache_usage_available: true,
  })).cacheHitRatio, null)
})

test('missing usage and malformed or impossible counts do not produce misleading ratios', () => {
  assert.equal(readCacheUsage(null), null)
  assert.equal(readCacheUsage({ chat_state: {} }), null)
  assert.equal(readCacheUsage(payload({ input_tokens: 0, cached_input_tokens: 0, cache_usage_available: true })).cacheHitRatio, null)
  assert.equal(readCacheUsage(payload({ input_tokens: 100, cache_reported_input_tokens: 100, cache_reported_cached_tokens: 200, cached_input_tokens: 200, cache_usage_available: true })).cacheHitRatio, null)
  assert.equal(readCacheUsage(payload({ input_tokens: 100, cached_input_tokens: 0, cache_usage_available: true })).cacheHitRatio, null)
  const usage = readCacheUsage(payload({ input_tokens: -2, output_tokens: Infinity, cache_write_tokens: '42' }))
  assert.equal(usage.inputTokens, null)
  assert.equal(usage.outputTokens, null)
  assert.equal(usage.cacheWriteTokens, null)
})
