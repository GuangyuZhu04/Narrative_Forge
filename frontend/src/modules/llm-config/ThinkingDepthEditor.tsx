import { useEffect, useState } from 'react'
import { isAxiosError } from 'axios'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Select } from '@/components/ui/Select'
import { thinkingLevelLabel } from '@/features/writing/thinkingDepth'
import { llmConfigApi } from '@/services/api'
import type { LLMConfig } from '@/types'
import { thinkingSettings, type ThinkingSettings } from './thinkingSettings'

interface Props {
  model: Pick<LLMConfig, 'provider' | 'model_name' | 'base_url'> & Partial<LLMConfig>
  onSave: (settings: ThinkingSettings) => Promise<void>
  onCancel: () => void
  disabled?: boolean
  saving: boolean
}

function validationMessage(error: unknown, fallback: string) {
  const data = isAxiosError(error) && error.response?.data
  return data?.error_code === 'VALIDATION_ERROR' && typeof data.detail === 'string'
    ? data.detail
    : fallback
}

export function ThinkingDepthEditor({ model, onSave, onCancel, disabled, saving }: Props) {
  const { provider, model_name, base_url, id } = model
  const hasOverrides = Array.isArray(model.default_params?._thinking_levels)
  const initialText = hasOverrides ? (model.thinking_levels ?? []).join(', ') : null
  const [customText, setCustomText] = useState(initialText)
  const [selected, setSelected] = useState(model.thinking_depth ?? '')
  const [preview, setPreview] = useState<string[] | null>(
    id && !hasOverrides ? model.thinking_levels ?? [] : null
  )
  const [previewFailed, setPreviewFailed] = useState(false)
  const [reading, setReading] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const loading = customText === null && preview === null && !!model_name.trim()
  const { levels, invalid, thinking_depth, thinking_levels } = thinkingSettings(
    customText, preview ?? [], selected
  )

  // The parent remounts this editor when the provider, model or URL changes.
  useEffect(() => {
    if (!loading) return
    let cancelled = false
    const timer = window.setTimeout(async () => {
      try {
        const result = await llmConfigApi.thinkingLevels(provider, model_name, base_url)
        if (!cancelled) setPreview(result.levels)
      } catch {
        if (!cancelled) {
          setPreviewFailed(true)
          setPreview([])
        }
      }
    }, 200)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [loading, provider, model_name, base_url])

  const editLevels = (text: string | null) => {
    setCustomText(text)
    setError('')
    setNotice('')
  }

  const discover = async () => {
    if (!id) return
    setReading(true)
    setError('')
    setNotice('')
    try {
      const { levels } = await llmConfigApi.discoverThinkingLevels(id)
      setCustomText(levels.join(', '))
      setNotice(levels.length ? `已读取 ${levels.length} 个档位，保存后生效。` : 'API 显示该模型不支持调节思考深度。')
    } catch (error) {
      setError(validationMessage(error, '未能从 API 读取档位，可按服务商文档手动填写。') + ' 当前设置已保留。')
    } finally {
      setReading(false)
    }
  }

  const save = async () => {
    setError('')
    try {
      await onSave({
        thinking_depth,
        ...(customText !== initialText && { thinking_levels }),
      })
    } catch (error) {
      setError(validationMessage(error, '保存失败，请检查模型、API 档位及服务连接后重试。'))
    }
  }

  return (
    <div className="space-y-4">
      <fieldset className="min-w-0 space-y-2" disabled={reading || saving}>
        <Select
          label="默认思考深度"
          aria-label="默认思考深度"
          disabled={!levels.length}
          value={thinking_depth ?? ''}
          onChange={e => setSelected(e.target.value)}
          options={[
            { value: '', label: loading ? '正在匹配模型…' : '自动（沿用原设置）' },
            ...levels.map(value => ({ value, label: thinkingLevelLabel(value) })),
          ]}
        />
        {!loading && customText === null && (
          <p className="text-xs leading-relaxed text-gray-600">
            {previewFailed ? '暂时无法读取内置档位。'
              : levels.length ? '已匹配内置档位。所有使用此配置的 AI 功能默认采用所选深度。'
              : id ? '未匹配到内置档位。请从 API 读取或按服务商文档填写。'
              : '未匹配到内置档位。可按 API 文档填写，或在保存配置后从 API 读取。'}
          </p>
        )}
        {customText !== null && (
          <div className="space-y-1">
            <Input
              label="API 支持的档位"
              value={customText}
              onChange={e => editLevels(e.target.value)}
              autoCapitalize="off"
              spellCheck={false}
              error={invalid ? '最多 32 档，每档限 1 至 32 个英文字母、数字、下划线或短横线。' : undefined}
            />
            <p className="text-xs leading-relaxed text-gray-600">
              请按 API 文档填写参数值，用逗号分隔。留空表示不支持调节。
            </p>
          </div>
        )}
        <div className="flex flex-wrap gap-2">
          {id && (
            <Button size="sm" variant="outline" onClick={discover}>
              {reading ? '正在读取…' : '从 API 读取档位'}
            </Button>
          )}
          <Button
            size="sm"
            variant="outline"
            onClick={() => editLevels(customText === null ? levels.join(', ') : null)}
          >
            {customText === null ? '手动填写档位' : '恢复自动匹配'}
          </Button>
        </div>
        {notice && <p role="status" className="text-xs text-gray-600">{notice}</p>}
        {selected && !thinking_depth && !invalid && !loading && (
          <p role="status" className="text-xs text-amber-700">原选项已不在档位列表中，保存时将恢复为自动。</p>
        )}
        {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
      </fieldset>
      <div className="flex justify-end gap-2">
        <Button variant="outline" disabled={saving} onClick={onCancel}>取消</Button>
        <Button onClick={save} disabled={disabled || invalid || loading || reading || saving}>
          {saving ? '保存中…' : id ? '保存' : '创建'}
        </Button>
      </div>
    </div>
  )
}
