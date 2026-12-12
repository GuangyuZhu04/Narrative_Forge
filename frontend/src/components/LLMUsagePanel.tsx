import { useEffect, useRef, useState } from 'react'
import { ChevronDown, ChevronUp, RefreshCw } from 'lucide-react'
import { llmConfigApi } from '@/services/api'
import { Button } from '@/components/ui/Button'
import { summarizeProviderUsage, usageCacheRatio } from '@/features/writing/providerUsage'
import type { UsageCounts } from '@/features/writing/providerUsage'

const number = (value: number) => value.toLocaleString('zh-CN')
const providerNames: Record<string, string> = { openai: 'OpenAI', deepseek: 'DeepSeek', anthropic: 'Anthropic', google: 'Google Gemini', openai_compatible: 'OpenAI Compatible' }

function UsageMetrics({ usage }: { usage: UsageCounts }) {
  const ratio = usageCacheRatio(usage)
  return <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-3 text-xs sm:grid-cols-3 lg:grid-cols-6">
    <div><dt className="text-gray-500">输入 tokens</dt><dd className="mt-1 font-semibold">{usage.usage_reported_calls || usage.input_tokens > 0 ? number(usage.input_tokens) : '未提供'}</dd></div>
    <div><dt className="text-gray-500">输出 tokens</dt><dd className="mt-1 font-semibold">{usage.usage_reported_calls || usage.output_tokens > 0 ? number(usage.output_tokens) : '未提供'}</dd></div>
    <div><dt className="text-gray-500">缓存读取 tokens</dt><dd className="mt-1 font-semibold">{usage.cache_usage_available ? number(usage.cached_input_tokens) : '未提供'}</dd></div>
    <div><dt className="text-gray-500">缓存写入 tokens</dt><dd className="mt-1 font-semibold">{usage.cache_usage_available ? number(usage.cache_write_tokens) : '未提供'}</dd></div>
    <div><dt className="text-gray-500">缓存命中率</dt><dd className="mt-1 font-semibold">{ratio === null ? '未提供' : `${(ratio * 100).toFixed(1)}%`}</dd></div>
    <div><dt className="text-gray-500">请求 / 完整用量报告</dt><dd className="mt-1 font-semibold">{number(usage.request_count)} / {number(usage.usage_reported_calls)}</dd></div>
  </dl>
}

export function LLMUsagePanel({ configs }: { configs: { id: string }[] }) {
  const [open, setOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [report, setReport] = useState<ReturnType<typeof summarizeProviderUsage> | null>(null)
  const mounted = useRef(true)
  const requestId = useRef(0)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false; requestId.current += 1 }
  }, [])

  const refresh = async () => {
    const request = ++requestId.current
    setLoading(true)
    setError('')
    try {
      const response = await llmConfigApi.usage()
      if (mounted.current && request === requestId.current) setReport(summarizeProviderUsage(response))
    } catch {
      if (mounted.current && request === requestId.current) setError('用量读取失败，请重试。已有数据为上次读取结果。')
    } finally {
      if (mounted.current && request === requestId.current) setLoading(false)
    }
  }
  const date = report?.since ? new Date(report.since) : null
  const since = date && Number.isFinite(date.getTime()) ? date.toLocaleString('zh-CN') : '未提供'

  return <section aria-label="服务商 Token 用量" className="mb-5 rounded-lg border border-gray-200 bg-white p-4 text-gray-800">
    <div className="flex items-center justify-between gap-2">
      <button type="button" aria-expanded={open} className="flex min-h-10 min-w-0 items-center gap-2 text-left text-sm font-semibold"
        onClick={() => { setOpen(!open); if (!open && !report && !loading) void refresh() }}>
        {open ? <ChevronUp className="h-4 w-4 shrink-0" /> : <ChevronDown className="h-4 w-4 shrink-0" />}服务商 Token 用量
      </button>
      {open && <Button variant="outline" size="sm" disabled={loading} onClick={() => void refresh()}>
        <RefreshCw className={`mr-1 h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />{loading ? '读取中…' : '刷新用量'}
      </Button>}
    </div>
    {open && <div className="mt-2" aria-busy={loading}>
      <p className="text-xs text-gray-500">本次后端启动以来的统计，重启后清零。涵盖此后端的规划、正文、辅助写作与审校等模型调用。</p>
      {error && <p role="alert" className="mt-3 text-sm text-red-600">{error}</p>}
      {loading && !report && <p role="status" className="mt-3 text-sm text-gray-500">正在读取用量…</p>}
      {report && <>
        <p className="mt-2 text-xs text-gray-500">统计开始：{since}</p>
        <div className="mt-3 rounded-md bg-gray-50 p-3"><h3 className="text-sm font-medium">全部服务商</h3><UsageMetrics usage={report.totals} /></div>
        {report.totals.usage_reported_calls < report.totals.request_count && <p className="mt-2 text-xs text-amber-700">部分调用未返回完整用量，当前仅汇总已收到的计数。</p>}
        {!report.providers.length && <p className="mt-3 text-sm text-gray-500">本次后端启动后暂无模型调用记录。</p>}
        <div className="mt-3 space-y-3">{report.providers.map(provider => <details key={provider.provider} className="rounded-md border border-gray-200 p-3">
          <summary className="cursor-pointer text-sm font-semibold">{providerNames[provider.provider] || provider.provider} · {number(provider.request_count)} 次请求</summary>
          <UsageMetrics usage={provider} />
          <p className="mt-3 text-xs text-gray-500">已上报缓存用量的输入：{number(provider.cache_reported_input_tokens)} / 总输入 {number(provider.input_tokens)} tokens</p>
          <div className="mt-3 space-y-3">{provider.models.map(model => <div key={`${model.config_id}:${model.model}`} className="rounded-md bg-gray-50 p-3">
            <h4 className="break-all text-sm font-medium">{model.model || '未指定模型'}</h4>
            <p className="mt-1 break-all text-xs text-gray-500">配置：{model.config_id}{configs.some(config => config.id === model.config_id) ? '' : '（历史配置）'}</p>
            <UsageMetrics usage={model} />
          </div>)}</div>
        </details>)}</div>
        <p className="mt-3 text-xs text-gray-500">命中率按已上报缓存用量的输入加权计算，缓存写入不计作命中。API 未返回的用量显示为未提供；此处不代表服务商账户账单。</p>
      </>}
    </div>}
  </section>
}
