import { readCacheUsage } from '@/features/writing/cacheUsage'

const tokens = (value: number | null) => value === null ? '未提供' : value.toLocaleString('zh-CN')

export function LLMUsageCard({ requestPayload }: { requestPayload: unknown }) {
  const usage = readCacheUsage(requestPayload)
  if (!usage) return null
  const ratio = usage.cacheHitRatio === null ? '未提供' : `${(usage.cacheHitRatio * 100).toFixed(1)}%`
  return (
    <details className="mt-3 rounded-lg border border-gray-200 bg-white/70 px-3 py-2 text-xs text-gray-600">
      <summary className="cursor-pointer py-1 font-medium">模型用量与缓存{usage.cacheHitRatio !== null ? ` · 命中率 ${ratio}` : ''}</summary>
      <p className="mt-2">已记录规划与状态提取调用；不含正文生成、审校和打磨。</p>
      <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-3">
        <div><dt>输入 tokens</dt><dd className="font-medium text-gray-900">{tokens(usage.inputTokens)}</dd></div>
        <div><dt>输出 tokens</dt><dd className="font-medium text-gray-900">{tokens(usage.outputTokens)}</dd></div>
        <div><dt>缓存读取 tokens</dt><dd className="font-medium text-gray-900">{tokens(usage.cachedInputTokens)}</dd></div>
        <div><dt>缓存写入 tokens</dt><dd className="font-medium text-gray-900">{tokens(usage.cacheWriteTokens)}</dd></div>
        <div><dt>已上报缓存用量的输入</dt><dd className="font-medium text-gray-900">{tokens(usage.cacheReportedInputTokens)}</dd></div>
        <div><dt>参与命中率的缓存读取</dt><dd className="font-medium text-gray-900">{tokens(usage.cacheReportedCachedTokens)}</dd></div>
        <div><dt>缓存命中率</dt><dd className="font-medium text-gray-900">{ratio}</dd></div>
      </dl>
      <p className="mt-2 text-gray-500">依据 API 返回的用量计算；缓存写入不计为命中。缺少报告来源的历史计数保留展示，不参与比例。</p>
    </details>
  )
}
