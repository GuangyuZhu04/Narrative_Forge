import assert from 'node:assert/strict'
import test from 'node:test'
import { summarizeProviderUsage, usageCacheRatio } from '../src/features/writing/providerUsage.ts'

const group = (patch = {}) => ({ config_id: 'config-1', provider: 'deepseek', model: 'model-a', request_count: 1, usage_reported_calls: 1, input_tokens: 100, output_tokens: 20, cached_input_tokens: 80, cache_write_tokens: 0, cache_usage_available: true, cache_reported_input_tokens: 100, cache_reported_cached_tokens: 80, ...patch })
const response = (groups) => ({ scope: 'process', since: '2026-11-11T00:00:00Z', groups })

test('groups providers and keeps model changes within one configuration separate', () => {
  const report = summarizeProviderUsage(response([group(), group({ model: 'model-b', input_tokens: 900, cached_input_tokens: 90, cache_reported_input_tokens: 900, cache_reported_cached_tokens: 90 }), group({ config_id: 'config-2', provider: 'anthropic' })]))
  assert.equal(report.providers.length, 2)
  const deepseek = report.providers.find(item => item.provider === 'deepseek')
  assert.equal(deepseek.models.length, 2)
  assert.equal(deepseek.input_tokens, 1000)
  assert.equal(usageCacheRatio(deepseek), 0.17)
  assert.equal(report.totals.request_count, 3)
})

test('calls without cache reports contribute token totals but not the cache denominator', () => {
  const report = summarizeProviderUsage(response([group(), group({ input_tokens: 900, cached_input_tokens: 0, cache_usage_available: false, cache_reported_input_tokens: 0, cache_reported_cached_tokens: 0 })]))
  assert.equal(report.totals.input_tokens, 1000)
  assert.equal(report.totals.cache_reported_input_tokens, 100)
  assert.equal(usageCacheRatio(report.totals), 0.8)
})

test('missing usage is distinguishable from zero cache hits and cache writes do not count as hits', () => {
  const missing = summarizeProviderUsage(response([group({ usage_reported_calls: 0, input_tokens: 0, output_tokens: 0, cached_input_tokens: 0, cache_usage_available: false, cache_reported_input_tokens: 0, cache_reported_cached_tokens: 0 })]))
  assert.equal(missing.totals.request_count, 1)
  assert.equal(missing.totals.usage_reported_calls, 0)
  assert.equal(usageCacheRatio(missing.totals), null)
  const miss = summarizeProviderUsage(response([group({ cached_input_tokens: 0, cache_reported_cached_tokens: 0, cache_write_tokens: 80 })]))
  assert.equal(usageCacheRatio(miss.totals), 0)
})

test('process restart or empty snapshots do not retain previous totals', () => {
  summarizeProviderUsage(response([group()]))
  const fresh = summarizeProviderUsage({ ...response([]), since: '2026-11-12T00:00:00Z' })
  assert.equal(fresh.providers.length, 0)
  assert.equal(fresh.totals.request_count, 0)
  assert.equal(fresh.since, '2026-11-12T00:00:00Z')
  assert.throws(() => summarizeProviderUsage({ scope: 'account', groups: [] }), /用量响应格式/)
})
