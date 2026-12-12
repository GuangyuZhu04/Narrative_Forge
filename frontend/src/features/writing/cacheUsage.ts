type UsageRecord = Record<string, unknown>

function record(value: unknown): UsageRecord | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as UsageRecord : null
}

function tokenCount(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}

export function readCacheUsage(requestPayload: unknown) {
  const usage = record(record(record(requestPayload)?.chat_state)?.llm_usage)
  if (!usage) return null
  const inputTokens = tokenCount(usage.input_tokens)
  const outputTokens = tokenCount(usage.output_tokens)
  const reportedInput = tokenCount(usage.cache_reported_input_tokens)
  const reportedCached = tokenCount(usage.cache_reported_cached_tokens)
  const available = usage.cache_usage_available === true || (reportedInput !== null && reportedInput > 0)
  const cached = tokenCount(usage.cached_input_tokens)
  const written = tokenCount(usage.cache_write_tokens)
  // Legacy sessions defaulted unsupported counters to zero. Do not present those as real misses.
  const cachedInputTokens = available || (cached !== null && cached > 0) ? cached : null
  const cacheWriteTokens = available || (written !== null && written > 0) ? written : null
  const cacheReportedInputTokens = available ? reportedInput : null
  const cacheReportedCachedTokens = available ? reportedCached : null
  const cacheHitRatio = cacheReportedCachedTokens !== null && cacheReportedInputTokens !== null
    && cacheReportedInputTokens > 0 && cacheReportedCachedTokens <= cacheReportedInputTokens
    ? cacheReportedCachedTokens / cacheReportedInputTokens : null
  return { inputTokens, outputTokens, cachedInputTokens, cacheWriteTokens, cacheReportedInputTokens, cacheReportedCachedTokens, cacheHitRatio }
}
