import { useEffect, useState } from 'react'
import { useLLMConfigStore } from '@/stores/llmConfigStore'
import type { LLMConfig } from '@/types'

// Workspace tabs stay mounted in the background. Fetch the active model once
// and keep them in sync when the writer switches models in Agent chat.
export function useWorkspaceModels() {
  useEffect(() => {
    const refresh = () => {
      void useLLMConfigStore.getState().fetchConfigs().catch(() => {
        useLLMConfigStore.setState({ configs: [], activeConfigId: null })
      })
    }
    const onStorage = (event: StorageEvent) => {
      if (event.key === 'nwa_active_llm_config_id') refresh()
    }
    refresh()
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [])
}

export function useThinkingDepth(model?: LLMConfig | null) {
  const configs = useLLMConfigStore(state => state.configs)
  const activeId = useLLMConfigStore(state => state.activeConfigId)
  const config = model === undefined ? configs.find(item => item.id === activeId) : model
  const [choice, setChoice] = useState({ id: '', value: '' })
  const levels = config?.thinking_levels ?? []
  const value = config?.id === choice.id && levels.includes(choice.value) ? choice.value : ''
  return {
    config,
    levels,
    value,
    onChange: (value: string) => setChoice({ id: config?.id ?? '', value }),
  }
}

// Confirming a previously saved plan uses its original model, which may no
// longer be the active one. In that case offer that model's own levels.
export function useAgentThinkingDepth(planModelId: unknown) {
  const depth = useThinkingDepth()
  const planModel = useLLMConfigStore(state => state.configs.find(c => c.id === planModelId))
  const planDepth = useThinkingDepth(planModel ?? null)
  return { depth, executionDepth: planModelId === depth.config?.id ? depth : planDepth }
}
