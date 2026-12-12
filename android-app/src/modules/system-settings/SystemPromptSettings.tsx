import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, ChevronRight, RotateCcw, Save, Search, SlidersHorizontal } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { clearDeviceDraft, readDeviceDraft, saveDeviceDraft, useModuleBack } from '@/components/ui/ModuleNavigation'
import { systemSettingsApi } from '@/services/api'
import type { SystemPromptSetting } from '@/types'
import './system-prompts.css'

type PromptResponse = { data: SystemPromptSetting[] }
type Notice = { key: string; text: string; error?: boolean }
const draftKey = (key: string) => `system-prompt-draft:${key}`

function failureMessage(error: unknown, fallback: string) {
  const detail = (error as { response?: { data?: { detail?: unknown } } })?.response?.data?.detail
  return typeof detail === 'string' ? `${fallback}：${detail}` : fallback
}

export function SystemPromptSettings() {
  const [settings, setSettings] = useState<SystemPromptSetting[]>([])
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [query, setQuery] = useState('')
  const [pane, setPane] = useState('list')
  const panelRef = useModuleBack(pane === 'editor', () => setPane('list'))
  const editorRef = useRef<HTMLElement>(null)
  const loadSequence = useRef(0)

  const loadSettings = useCallback(async () => {
    const request = ++loadSequence.current
    setLoading(true)
    setLoadError('')
    try {
      const response = await systemSettingsApi.listPrompts() as unknown as PromptResponse
      if (request !== loadSequence.current) return
      const data = response.data || []
      setSettings(data)
      setSelectedKey(current => data.some(item => item.key === current) ? current : data[0]?.key || null)
      setDrafts(current => {
        const restored = { ...current }
        for (const item of data) {
          const saved = readDeviceDraft(draftKey(item.key))
          if (!(item.key in restored) && saved !== null) restored[item.key] = saved
        }
        return restored
      })
    } catch (error) {
      if (request === loadSequence.current) setLoadError(failureMessage(error, '提示词加载失败，请重试'))
    } finally {
      if (request === loadSequence.current) setLoading(false)
    }
  }, [])

  useEffect(() => { void loadSettings(); return () => { loadSequence.current += 1 } }, [loadSettings])

  const grouped = useMemo(() => settings.filter(item => `${item.category} ${item.title} ${item.key}`.toLowerCase().includes(query.trim().toLowerCase())).reduce<Record<string, SystemPromptSetting[]>>((groups, item) => {
    ;(groups[item.category] ||= []).push(item)
    return groups
  }, {}), [settings, query])
  const selected = settings.find(item => item.key === selectedKey)
  const draft = selected ? drafts[selected.key] ?? selected.value : ''
  const dirty = Boolean(selected && draft !== selected.value)
  const isNumber = selected?.value_type === 'number'

  const selectSetting = (item: SystemPromptSetting) => {
    setSelectedKey(item.key)
    setPane('editor')
    setNotice(null)
    requestAnimationFrame(() => {
      if (window.matchMedia('(max-width: 767px)').matches) editorRef.current?.scrollIntoView({ block: 'start' })
    })
  }

  const updateDraft = (value: string) => {
    if (!selected) return
    setDrafts(current => ({ ...current, [selected.key]: value }))
    setNotice(saveDeviceDraft(draftKey(selected.key), value) ? null : { key: selected.key, text: '草稿暂时无法写入本机，请点击保存修改。', error: true })
  }

  const save = async (reset = false) => {
    if (!selected || saving) return
    const key = selected.key
    const submitted = draft
    if (!reset && isNumber) {
      const value = Number(submitted)
      if (!submitted.trim() || !Number.isFinite(value) || (selected.min_value != null && value < selected.min_value) || (selected.max_value != null && value > selected.max_value) || (selected.integer_only && !Number.isInteger(value))) {
        setNotice({ key, text: '请输入允许范围内的有效数值。', error: true })
        return
      }
    }
    setSaving(true)
    setNotice(null)
    try {
      const updated = await (reset ? systemSettingsApi.resetPrompt(key) : systemSettingsApi.updatePrompt(key, submitted)) as unknown as SystemPromptSetting
      setSettings(current => current.map(item => item.key === key ? updated : item))
      // Saving another stage, or finishing an older save, must not erase newer input.
      setDrafts(current => {
        if (current[key] !== submitted) return current
        const next = { ...current }
        delete next[key]
        return next
      })
      clearDeviceDraft(draftKey(key), submitted)
      setNotice({ key, text: reset ? '已恢复默认提示词' : '已保存，后续该阶段的 AI 请求将使用此配置。' })
    } catch (error) {
      setNotice({ key, text: failureMessage(error, '保存失败，修改内容仍保留，请重试'), error: true })
    } finally { setSaving(false) }
  }

  if (loading) return <div className="prompt-loading" role="status">正在加载各阶段提示词…</div>
  if (loadError) return <div className="prompt-load-error" role="alert"><p>{loadError}</p><Button onClick={() => void loadSettings()}>重新加载</Button></div>

  return <div ref={panelRef} className="prompt-settings" data-pane={pane}>
    <aside className="prompt-catalog" aria-label="系统提示词阶段列表">
      <div className="prompt-catalog-intro"><h2>阶段与提示词</h2><p>选择要调整的阶段，再编辑并保存。</p></div>
      <label className="prompt-search"><Search size={17} /><input type="search" aria-label="搜索阶段或提示词" placeholder="搜索阶段或提示词" value={query} onChange={event => setQuery(event.target.value)} /></label>
      <div className="prompt-stage-groups">
        {Object.entries(grouped).map(([category, items]) => <section key={category} className="prompt-stage-group"><h3>{category}</h3><div>{items.map(item => {
          const changed = item.key in drafts && drafts[item.key] !== item.value
          return <button key={item.key} type="button" className={`prompt-stage ${item.key === selectedKey ? 'is-active' : ''}`} aria-current={item.key === selectedKey ? 'true' : undefined} onClick={() => selectSetting(item)}>
            <SlidersHorizontal size={17} /><span className="prompt-stage-copy"><strong>{item.title}</strong><small>{item.value_type === 'number' ? '生成参数' : '系统提示词'}{changed ? ' · 未保存修改' : item.is_custom ? ' · 已自定义' : ''}</small></span><ChevronRight size={16} />
          </button>
        })}</div></section>)}
        {!Object.keys(grouped).length && <p className="prompt-empty">没有匹配的阶段。</p>}
      </div>
    </aside>
    <section ref={editorRef} className="prompt-editor" aria-label="系统提示词编辑">
      {selected ? <>
        <button className="prompt-back" type="button" onClick={() => setPane('list')}><ArrowLeft size={18} />返回阶段列表</button>
        <div className="prompt-editor-heading"><span className="eyebrow">{selected.category}</span><h2>{selected.title}</h2><p>{selected.description}</p></div>
        <div className="prompt-editor-actions"><span className={`prompt-state ${dirty ? 'is-dirty' : ''}`}>{dirty ? '未保存修改' : selected.is_custom ? '已自定义' : '默认配置'}</span><Button variant="outline" size="sm" onClick={() => void save(true)} disabled={saving || (!selected.is_custom && !dirty)}><RotateCcw size={16} className="mr-1" />恢复默认</Button><Button size="sm" onClick={() => void save()} disabled={saving || !dirty}><Save size={16} className="mr-1" />{saving ? '正在保存…' : '保存修改'}</Button></div>
        {notice?.key === selected.key && <p className={`prompt-notice ${notice.error ? 'is-error' : ''}`} role={notice.error ? 'alert' : 'status'}>{notice.text}</p>}
        {isNumber ? <div className="prompt-number"><label htmlFor="system-prompt-value">当前值</label><input id="system-prompt-value" type="number" value={draft} min={selected.min_value ?? undefined} max={selected.max_value ?? undefined} step={selected.step ?? undefined} onChange={event => updateDraft(event.target.value)} /><p>{selected.min_value != null && selected.max_value != null ? `允许范围：${selected.min_value} ～ ${selected.max_value}` : '允许范围：未限制'}{selected.integer_only ? '，须为整数。' : '。'}</p></div> : <label className="prompt-text-label">提示词内容<textarea aria-label="提示词内容" value={draft} spellCheck={false} onChange={event => updateDraft(event.target.value)} /></label>}
        <details className="prompt-default"><summary>查看默认内容</summary><pre>{selected.default_value}</pre></details>
      </> : <p className="prompt-empty">暂无系统提示词配置。</p>}
    </section>
  </div>
}
