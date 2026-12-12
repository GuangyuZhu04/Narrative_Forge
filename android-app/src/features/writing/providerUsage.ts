const COUNT_KEYS = [
  'request_count', 'usage_reported_calls', 'input_tokens', 'output_tokens',
  'cached_input_tokens', 'cache_write_tokens', 'cache_reported_input_tokens', 'cache_reported_cached_tokens',
] as const

export type UsageCounts = Record<typeof COUNT_KEYS[number], number> & { cache_usage_available: boolean }
export type ModelUsage = UsageCounts & { config_id: string; provider: string; model: string }
export type ProviderUsage = UsageCounts & { provider: string; models: ModelUsage[] }

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function counts(value: Record<string, unknown> = {}): UsageCounts {
  return {
    ...Object.fromEntries(COUNT_KEYS.map(key => {
      const count = value[key]
      return [key, typeof count === 'number' && Number.isFinite(count) && count >= 0 ? count : 0]
    })),
    cache_usage_available: value.cache_usage_available === true,
  } as UsageCounts
}

function addCounts(target: UsageCounts, source: UsageCounts) {
  for (const key of COUNT_KEYS) target[key] += source[key]
  target.cache_usage_available ||= source.cache_usage_available
}

export function usageCacheRatio(value: UsageCounts): number | null {
  return value.cache_usage_available && value.cache_reported_input_tokens > 0
    && value.cache_reported_cached_tokens <= value.cache_reported_input_tokens
    ? value.cache_reported_cached_tokens / value.cache_reported_input_tokens : null
}

export function summarizeProviderUsage(value: unknown) {
  const response = asRecord(value)
  if (response?.scope !== 'process' || !Array.isArray(response.groups)) {
    throw new Error('用量响应格式不正确，请更新后端后重试。')
  }
  const providers = new Map<string, ProviderUsage>()
  const totals = counts()
  for (const item of response.groups) {
    const group = asRecord(item)
    if (!group || typeof group.config_id !== 'string' || typeof group.provider !== 'string' || typeof group.model !== 'string') continue
    const model: ModelUsage = { ...counts(group), config_id: group.config_id, provider: group.provider, model: group.model }
    const provider = providers.get(model.provider) || { ...counts(), provider: model.provider, models: [] }
    provider.models.push(model)
    addCounts(provider, model)
    addCounts(totals, model)
    providers.set(model.provider, provider)
  }
  return {
    since: typeof response.since === 'string' ? response.since : null,
    totals,
    providers: [...providers.values()].sort((a, b) => a.provider.localeCompare(b.provider)).map(provider => ({
      ...provider,
      models: provider.models.sort((a, b) => a.config_id.localeCompare(b.config_id) || a.model.localeCompare(b.model)),
    })),
  }
}
