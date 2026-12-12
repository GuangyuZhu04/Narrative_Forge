import { thinkingLevelLabel } from '@/features/writing/thinkingDepth'
import type { useThinkingDepth } from '@/features/writing/useThinkingDepth'

interface Props {
  depth: ReturnType<typeof useThinkingDepth>
  disabled?: boolean
}

export function ThinkingDepthSelect({ depth, disabled }: Props) {
  const { config, levels, value, onChange } = depth
  if (!config) return null
  const saved = config.thinking_depth
  const hint = levels.length
    ? config.model_name + ' · 仅对当前功能生效，不修改模型设置'
    : '未获取到可用档位，可在模型设置中从 API 读取或按文档填写'
  return (
    <label className="inline-flex max-w-full items-center gap-2 text-sm text-gray-700" title={hint}>
      <span className="shrink-0">思考深度</span>
      <select
        aria-label="思考深度"
        className="min-w-24 max-w-44 rounded-md border border-gray-300 bg-white px-2 py-1.5 text-sm disabled:opacity-60"
        disabled={disabled || !levels.length}
        value={value}
        onChange={event => onChange(event.target.value)}
      >
        <option value="">{!levels.length ? '暂无档位' : saved ? '默认 · ' + thinkingLevelLabel(saved) : '自动'}</option>
        {levels.map(level => <option key={level} value={level}>{thinkingLevelLabel(level)}</option>)}
      </select>
    </label>
  )
}
