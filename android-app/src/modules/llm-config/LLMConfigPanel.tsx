import React, { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { llmConfigApi } from '@/services/api'
import { thinkingLevelLabel } from '@/features/writing/thinkingDepth'
import { ThinkingDepthEditor } from './ThinkingDepthEditor'
import type { ThinkingSettings } from './thinkingSettings'
import { Button } from '@/components/ui/Button'
import { LLMUsagePanel } from '@/components/LLMUsagePanel'
import { Input } from '@/components/ui/Input'
import { Modal } from '@/components/ui/Modal'
import { Select } from '@/components/ui/Select'
import { SystemPromptSettings } from '@/modules/system-settings/SystemPromptSettings'
import { AudiobookSystemSettings } from '@/modules/system-settings/AudiobookSystemSettings'
import { WallpaperSettings } from '@/modules/system-settings/WallpaperSettings'
import { TypographySettings } from '@/modules/system-settings/TypographySettings'
import {
  Plus,
  Trash2,
  XCircle,
  Settings,
  ArrowLeft,
  Zap,
  SlidersHorizontal,
  Headphones,
  Palette,
} from 'lucide-react'
import type { LLMConfig } from '@/types'

const ACTIVE_LLM_KEY = 'nwa_active_llm_config_id'

const PROVIDER_PRESETS = {
  deepseek: {
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com',
    models: ['deepseek-flash', 'deepseek-v4-pro', 'deepseek-v4-flash'],
    messageFormat:
      'Responses API（deepseek-flash 为最新版，兼容旧名 deepseek-v4-flash；可通过 Agent 开关或 default_params.api_mode 回退 Chat Completions）',
  },
  openai: {
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    models: ['gpt-6-astra', 'gpt-6.1-sol', 'gpt-6.1-terra', 'gpt-6-luna', 'gpt-5.5'],
    messageFormat: 'Responses API（支持 GPT-6 系列；推理模式下温度不生效）',
  },
  anthropic: {
    label: 'Anthropic',
    baseUrl: 'https://api.anthropic.com/v1',
    models: ['claude-sonnet-4-6', 'claude-opus-4-8', 'claude-haiku-4-5'],
    messageFormat: 'Messages API: system + messages[]',
  },
  google: {
    label: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    models: [
      'gemini-3.5-flash',
      'gemini-3.5-flash-lite-preview',
      'gemini-3.1-pro',
      'gemini-3.0-flash',
      'gemini-3.1-flash-lite',
    ],
    messageFormat: 'Gemini API: systemInstruction + contents[]',
  },
  openai_compatible: {
    label: 'OpenAI Compatible',
    baseUrl: 'https://api.openai.com/v1',
    models: ['deepseek-v4-pro', 'gpt-5.6'],
    messageFormat: 'OpenAI Chat Completions: messages[]',
  },
}

type ProviderKey = keyof typeof PROVIDER_PRESETS

const providerOptions = Object.entries(PROVIDER_PRESETS).map(([value, preset]) => ({
  value,
  label: preset.label,
}))

const getProviderPreset = (provider: string) =>
  PROVIDER_PRESETS[provider as ProviderKey] || PROVIDER_PRESETS.openai_compatible

export const LLMConfigPanel: React.FC = () => {
  const navigate = useNavigate()
  const [configs, setConfigs] = useState<LLMConfig[]>([])
  const [activeId, setActiveId] = useState<string | null>(
    localStorage.getItem(ACTIVE_LLM_KEY)
  )
  const [showCreate, setShowCreate] = useState(false)
  const [editingDepth, setEditingDepth] = useState<LLMConfig | null>(null)
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState<string | null>(null)
  const [activeTab, setActiveTab] = useState<
    'llm' | 'prompts' | 'audiobook' | 'appearance'
  >('llm')
  const [newConfig, setNewConfig] = useState({
    provider: 'deepseek',
    api_key: '',
    base_url: 'https://api.deepseek.com',
    model_name: 'deepseek-flash',
  })
  const selectedPreset = getProviderPreset(newConfig.provider)
  const modelDatalistId = 'llm-model-presets'

  const loadConfigs = useCallback(async () => {
    const result = (await llmConfigApi.list()) as unknown as {
      data: LLMConfig[]
    }
    setConfigs(result.data || [])
  }, [])

  useEffect(() => {
    let cancelled = false
    void llmConfigApi.list().then((result) => {
      if (cancelled) return
      const response = result as unknown as { data: LLMConfig[] }
      setConfigs(response.data || [])
    })
    return () => {
      cancelled = true
    }
  }, [])

  const handleSave = async (settings: ThinkingSettings) => {
    setSaving(true)
    try {
      if (editingDepth) {
        const updated = await llmConfigApi.update(editingDepth.id, settings) as unknown as LLMConfig
        setConfigs(current => current.map(c => c.id === updated.id ? updated : c))
        setEditingDepth(null)
      } else {
        const created = await llmConfigApi.create({ ...newConfig, ...settings }) as unknown as LLMConfig
        setConfigs(current => [...current, created])
        setNewConfig({
          provider: 'deepseek',
          api_key: '',
          base_url: 'https://api.deepseek.com',
          model_name: 'deepseek-flash',
        })
        setShowCreate(false)
        if (created.id) handleSetActive(created.id)
      }
    } finally {
      setSaving(false)
    }
  }

  const handleProviderChange = (provider: string) => {
    const preset = getProviderPreset(provider)
    setNewConfig({
      ...newConfig,
      provider,
      base_url: preset.baseUrl,
      model_name: preset.models[0],
    })
  }

  const handleSetActive = (id: string) => {
    localStorage.setItem(ACTIVE_LLM_KEY, id)
    setActiveId(id)
  }

  const handleTest = async (id: string) => {
    setTesting(id)
    try {
      const result = (await llmConfigApi.test(id)) as unknown as {
        success: boolean
        message: string
      }
      alert(result.success ? '连接成功！' : `连接失败：${result.message}`)
    } finally {
      setTesting(null)
    }
  }

  const handleDelete = async (id: string) => {
    await llmConfigApi.delete(id)
    if (activeId === id) {
      localStorage.removeItem(ACTIVE_LLM_KEY)
      setActiveId(null)
    }
    loadConfigs()
  }

  return (
    <div className="app-wallpaper-root flex h-screen flex-col bg-gray-50">
      <header className="app-wallpaper-surface flex items-center justify-between border-b bg-white px-6 py-4">
        <div className="flex items-center gap-3">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => navigate('/')}
          >
            <ArrowLeft className="mr-1 h-4 w-4" /> 返回
          </Button>
          <h1 className="text-xl font-bold text-gray-800">系统设置</h1>
        </div>
        {activeTab === 'llm' && (
          <Button onClick={() => setShowCreate(true)}>
            <Plus className="mr-2 h-4 w-4" /> 添加配置
          </Button>
        )}
      </header>

      <main className="flex-1 overflow-auto p-6">
        <div className="mb-5 flex flex-wrap gap-2">
          <Button
            variant={activeTab === 'llm' ? 'default' : 'outline'}
            size="sm"
            onClick={() => setActiveTab('llm')}
          >
            <Settings className="mr-1 h-4 w-4" /> 模型配置
          </Button>
          <Button
            variant={activeTab === 'prompts' ? 'default' : 'outline'}
            size="sm"
            onClick={() => setActiveTab('prompts')}
          >
            <SlidersHorizontal className="mr-1 h-4 w-4" /> 系统 Prompt
          </Button>
          <Button
            variant={activeTab === 'audiobook' ? 'default' : 'outline'}
            size="sm"
            onClick={() => setActiveTab('audiobook')}
          >
            <Headphones className="mr-1 h-4 w-4" /> 有声书设置
          </Button>
          <Button
            variant={activeTab === 'appearance' ? 'default' : 'outline'}
            size="sm"
            onClick={() => setActiveTab('appearance')}
          >
            <Palette className="mr-1 h-4 w-4" /> 外观
          </Button>
        </div>

        {activeTab === 'llm' && <LLMUsagePanel configs={configs} />}
        {activeTab === 'appearance' ? (
          <div className="space-y-5">
            <TypographySettings />
            <WallpaperSettings />
          </div>
        ) : activeTab === 'audiobook' ? (
          <AudiobookSystemSettings />
        ) : activeTab === 'prompts' ? (
          <SystemPromptSettings />
        ) : configs.length === 0 ? (
          <div className="flex h-full items-center justify-center">
            <div className="text-center">
              <Settings className="mx-auto mb-4 h-16 w-16 text-gray-300" />
              <p className="mb-4 text-gray-500">暂无 LLM 配置</p>
              <Button onClick={() => setShowCreate(true)}>
                <Plus className="mr-2 h-4 w-4" /> 添加第一个配置
              </Button>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            {configs.map((c) => {
              const isActive = activeId === c.id
              return (
                <div
                  key={c.id}
                  className={`flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-white p-4 shadow-sm transition-all ${
                    isActive ? 'border-blue-300 ring-2 ring-blue-100' : ''
                  }`}
                >
                  <div className="flex min-w-0 flex-wrap items-center gap-3">
                    <Settings className="h-5 w-5 shrink-0 text-gray-400" />
                    <div className="min-w-0 break-all">
                      <h3 className="font-semibold">{c.model_name}</h3>
                      <p className="text-sm text-gray-500">
                        {c.provider} · {c.base_url}
                      </p>
                    </div>
                    {isActive ? (
                      <span className="flex items-center gap-1 rounded-full bg-blue-100 px-2 py-0.5 text-xs font-medium text-blue-700">
                        <Zap className="h-3 w-3" /> 使用中
                      </span>
                    ) : (
                      <span className="flex items-center gap-1 rounded-full bg-gray-100 px-2 py-0.5 text-xs text-gray-500">
                        <XCircle className="h-3 w-3" /> 未启用
                      </span>
                    )}
                  </div>
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      className="max-w-full"
                      onClick={() => setEditingDepth(c)}
                    >
                      <SlidersHorizontal className="mr-1 h-3 w-3 shrink-0" />
                      <span className="break-all">
                        思考深度 · {c.thinking_depth ? thinkingLevelLabel(c.thinking_depth) : '自动'}
                      </span>
                    </Button>
                    {!isActive && (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => handleSetActive(c.id)}
                      >
                        <Zap className="mr-1 h-3 w-3" /> 设为活跃
                      </Button>
                    )}
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => handleTest(c.id)}
                      disabled={testing === c.id}
                    >
                      {testing === c.id ? '测试中...' : '测试连接'}
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => handleDelete(c.id)}
                    >
                      <Trash2 className="h-4 w-4 text-red-400" />
                    </Button>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </main>

      <Modal
        open={!!editingDepth}
        onClose={() => { if (!saving) setEditingDepth(null) }}
        title="设置思考深度"
      >
        {editingDepth && (
          <div className="space-y-4">
            <p className="break-all text-sm text-gray-600">
              {editingDepth.provider} · {editingDepth.model_name}
            </p>
            <ThinkingDepthEditor
              model={editingDepth}
              onSave={handleSave}
              onCancel={() => setEditingDepth(null)}
              saving={saving}
            />
          </div>
        )}
      </Modal>
      <Modal
        open={showCreate}
        onClose={() => { if (!saving) setShowCreate(false) }}
        title="添加 LLM 配置"
      >
        <fieldset disabled={saving} className="min-w-0 space-y-4">
          <Select
            label="服务商"
            value={newConfig.provider}
            onChange={(e) => handleProviderChange(e.target.value)}
            options={providerOptions}
          />
          <div className="rounded-md border border-gray-200 bg-gray-50 px-3 py-2 text-xs text-gray-600">
            <p>消息格式：{selectedPreset.messageFormat}</p>
            <p className="mt-1">
              推荐模型：{selectedPreset.models.join(' / ')}
            </p>
          </div>
          <Input
            label="API 密钥"
            type="password"
            value={newConfig.api_key}
            onChange={(e) =>
              setNewConfig({ ...newConfig, api_key: e.target.value })
            }
            placeholder="sk-..."
          />
          <Input
            label="Base URL"
            value={newConfig.base_url}
            onChange={(e) =>
              setNewConfig({ ...newConfig, base_url: e.target.value })
            }
          />
          <Input
            label="模型名称"
            value={newConfig.model_name}
            onChange={(e) =>
              setNewConfig({ ...newConfig, model_name: e.target.value })
            }
            list={modelDatalistId}
          />
          <datalist id={modelDatalistId}>
            {selectedPreset.models.map((model) => (
              <option key={model} value={model} />
            ))}
          </datalist>
          <ThinkingDepthEditor
            key={JSON.stringify([newConfig.provider, newConfig.model_name, newConfig.base_url])}
            model={newConfig}
            onSave={handleSave}
            onCancel={() => setShowCreate(false)}
            disabled={!newConfig.api_key.trim()}
            saving={saving}
          />
        </fieldset>
      </Modal>
    </div>
  )
}
