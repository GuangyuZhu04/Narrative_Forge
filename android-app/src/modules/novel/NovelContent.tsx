import { ThinkingDepthSelect } from '@/components/ThinkingDepthSelect'
import { thinkingHeaders } from '@/features/writing/thinkingDepth'
import { useThinkingDepth } from '@/features/writing/useThinkingDepth'
import { readJsonSse } from '@/utils/jsonSse'
import { usePageStreams } from '@/utils/usePageStreams'
import React, { useEffect, useState, useCallback, useRef } from 'react'
import { useLocation, useParams } from 'react-router-dom'
import {
  analysisApi,
  outlineApi,
  chapterApi,
  getActiveLLMConfigId,
} from '@/services/api'
import {
  refreshProjectOutlineData,
  useOutlineStore,
} from '@/stores/outlineStore'
import {
  CHAPTER_CONTENT_UPDATED_EVENT,
  CHAPTERS_CHANGED_EVENT,
  type ChapterContentUpdatedDetail,
  type ChaptersChangedDetail,
} from '@/events/chapterEvents'
import { Button } from '@/components/ui/Button'
import { Modal } from '@/components/ui/Modal'
import { Input } from '@/components/ui/Input'
import { trackChapterWrite, waitForChapterWrites } from '@/modules/chapter/chapterSynchronization'
import { ModuleTabs, useModuleBack, readDeviceDraft, saveDeviceDraft, clearDeviceDraft } from '@/components/ui/ModuleNavigation'
import {
  Sparkles,
  ChevronRight,
  ChevronDown,
  Loader2,
  Save,
  RefreshCw,
  BookOpen,
  FileText,
  Plus,
} from 'lucide-react'
import type { OutlineNode } from '@/types'
import { HighlightedTextarea } from '@/features/reading/HighlightedTextarea'
import { ReaderLauncher } from '@/features/reading/ReaderLauncher'
import { PrerequisiteChapterPicker, type PrerequisiteChapter } from './PrerequisiteChapterPicker'

interface ChapterItem {
  id: string
  title: string
  content: string | null
  summary: string | null
  outline_node_id: string | null
  sort_order: number
  status: string
  word_count: number
}

type ToastType = 'success' | 'error'

interface Toast {
  id: number
  type: ToastType
  message: string
}

interface NovelWriteContext {
  chapter_id: string
  outline_id: string | null
  outline_title: string | null
  outline_context: string
  volume_node_id: string | null
  volume_title: string | null
  volume_context: string
  chapter_title: string
  outline_node_id: string | null
  outline_node_title: string | null
  chapter_summary: string
  character_definitions: string
  characters?: NovelWriteCharacter[]
  character_count: number
  scene_context: string
  scenes?: NovelWriteScene[]
  scene_count: number
  previous_chapter_title: string | null
  previous_context: string
  previous_chapter_content: string
  prerequisite_chapters: PrerequisiteChapter[]
  prerequisite_chapter_ids: string[]
  style_requirements: string
}

interface NovelWriteCharacter {
  id: string
  name: string
  aliases: string[]
  definition: string
  selected: boolean
}

interface NovelWriteScene {
  id: string
  name: string
  definition: string
  selected: boolean
}

interface SceneOrderUpdatedDetail {
  projectId: string
  scenes: Array<{ id: string; sort_order: number }>
}

interface AnalysisReportItem {
  analysis_type: string
  issues: unknown[] | null
  suggestions: unknown[] | null
  score: number | null
}

type EditableNovelWriteContextKey =
  | 'outline_context'
  | 'volume_context'
  | 'chapter_title'
  | 'chapter_summary'
  | 'character_definitions'
  | 'scene_context'
  | 'previous_context'
  | 'previous_chapter_content'
  | 'style_requirements'

const ANALYSIS_TYPE_LABELS: Record<string, string> = {
  character_personality: '人物性格',
  plot_consistency: '剧情一致性',
  plot_continuity: '剧情连贯性',
  content_consistency: '内容一致性',
}

const SEVERITY_LABELS: Record<string, string> = {
  low: '轻微',
  medium: '中等',
  high: '严重',
}

const getTextField = (
  value: Record<string, unknown>,
  key: string
): string | null => {
  const field = value[key]
  if (typeof field === 'string' && field.trim()) return field
  if (typeof field === 'number' || typeof field === 'boolean') {
    return String(field)
  }
  return null
}

const formatUnknownItem = (value: unknown): string => {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value)
  }
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>
    return (
      getTextField(record, 'description') ||
      getTextField(record, 'suggestion') ||
      getTextField(record, 'content') ||
      JSON.stringify(record)
    )
  }
  return ''
}

const formatAnalysisReportsForPolish = (
  reports: AnalysisReportItem[]
): string => {
  return reports
    .map((report) => {
      const label =
        ANALYSIS_TYPE_LABELS[report.analysis_type] || report.analysis_type
      const lines = [`【${label}】`]
      if (typeof report.score === 'number') {
        lines.push(`评分：${report.score.toFixed(1)}`)
      }

      const issues = report.issues || []
      if (issues.length > 0) {
        lines.push('问题：')
        issues.forEach((issue, index) => {
          if (issue && typeof issue === 'object') {
            const record = issue as Record<string, unknown>
            const severity = getTextField(record, 'severity')
            const location = getTextField(record, 'location')
            const characterName = getTextField(record, 'character_name')
            const description =
              getTextField(record, 'description') || formatUnknownItem(issue)
            const suggestion = getTextField(record, 'suggestion')
            const parts = [`${index + 1}. ${description}`]
            if (severity) {
              parts.push(`严重程度：${SEVERITY_LABELS[severity] || severity}`)
            }
            if (location) parts.push(`位置：${location}`)
            if (characterName) parts.push(`人物：${characterName}`)
            if (suggestion) parts.push(`建议：${suggestion}`)
            lines.push(parts.join('；'))
          } else {
            lines.push(`${index + 1}. ${formatUnknownItem(issue)}`)
          }
        })
      }

      const suggestions = report.suggestions || []
      if (suggestions.length > 0) {
        lines.push('整体建议：')
        suggestions.forEach((suggestion, index) => {
          lines.push(`${index + 1}. ${formatUnknownItem(suggestion)}`)
        })
      }

      return lines.length > 1 ? lines.join('\n') : ''
    })
    .filter(Boolean)
    .join('\n\n')
}

const buildCharacterDefinitions = (characters: NovelWriteCharacter[]) => {
  const selected = characters.filter((character) => character.selected)
  return selected.length > 0
    ? selected.map((character) => character.definition).join('\n\n')
    : '暂无人物定义'
}

const buildSceneContext = (scenes: NovelWriteScene[]) => {
  const selected = scenes.filter((scene) => scene.selected)
  return selected.length > 0
    ? selected.map((scene) => scene.definition).join('\n\n')
    : '暂无场景信息'
}

const SCENE_ORDER_UPDATED_EVENT = 'scene-order-updated'

let toastId = 0
const lastOutlineKey = (projectId: string) => `novel-last-outline:${projectId}`
const lastChapterKey = (projectId: string, outlineId: string) => `novel-last-chapter:${projectId}:${outlineId}`
const containsOutlineNode = (node: OutlineNode, nodeId: string): boolean =>
  node.id === nodeId || (node.children || []).some((child) => containsOutlineNode(child, nodeId))

const findOutlineNodePath = (nodes: OutlineNode[], nodeId: string): OutlineNode[] => {
  for (const node of nodes) {
    if (node.id === nodeId) return [node]
    const childPath = findOutlineNodePath(node.children || [], nodeId)
    if (childPath.length) return [node, ...childPath]
  }
  return []
}

export const NovelContent: React.FC = () => {
  const depth = useThinkingDepth()
  const { projectId } = useParams<{ projectId: string }>()
  const pageStreams = usePageStreams()
  const location = useLocation()
  const [mobilePane, setMobilePane] = useState('directory')
  const [showNewChapter, setShowNewChapter] = useState(false)
  const [newChapterTitle, setNewChapterTitle] = useState('')
  const [newChapterVolumeId, setNewChapterVolumeId] = useState('')
  const [creatingChapter, setCreatingChapter] = useState(false)
  const [createChapterError, setCreateChapterError] = useState('')
  const panelRef = useModuleBack(mobilePane === 'editor', () => setMobilePane('directory'))
  const [saveError, setSaveError] = useState('')
  const pendingSave = useRef<{ projectId: string; chapterId: string; content: string } | null>(null)
  const saveQueue = useRef<Promise<void>>(Promise.resolve())
  const selectionRequest = useRef(0)
  const restoreAttempt = useRef('')
  const [initialDataReady, setInitialDataReady] = useState(false)
  const {
    outlines,
    currentOutline,
    currentTree: outlineTree,
    fetchTree,
  } = useOutlineStore()
  const loadedOutlineIdRef = useRef<string | null>(null)
  const [chapters, setChapters] = useState<ChapterItem[]>([])
  const [selectedChapter, setSelectedChapter] = useState<ChapterItem | null>(
    null
  )
  const [editContent, setEditContent] = useState('')
  const [generating, setGenerating] = useState(false)
  const [saving, setSaving] = useState(false)
  const [writeContext, setWriteContext] = useState<NovelWriteContext | null>(
    null
  )
  const [showWriteContext, setShowWriteContext] = useState(false)
  const [showPolishModal, setShowPolishModal] = useState(false)
  const [polishSuggestions, setPolishSuggestions] = useState('')
  const [includePreviousChapterInPolish, setIncludePreviousChapterInPolish] =
    useState(false)
  const [includeNextChapterInPolish, setIncludeNextChapterInPolish] =
    useState(false)
  const [contextLoading, setContextLoading] = useState(false)
  const [polishing, setPolishing] = useState(false)
  const liveEditor = useRef({ content: editContent, chapterId: selectedChapter?.id, generating, polishing })
  liveEditor.current = { content: editContent, chapterId: selectedChapter?.id, generating, polishing }
  const [importingPolishSuggestions, setImportingPolishSuggestions] =
    useState(false)
  const [summarizingPreviousContext, setSummarizingPreviousContext] =
    useState(false)
  const [toasts, setToasts] = useState<Toast[]>([])
  const [expandedVolumes, setExpandedVolumes] = useState<Set<string>>(
    new Set()
  )
  const autoSaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const chapterListRequestRef = useRef(0)
  const writeContextRequestRef = useRef(0)
  const isActive = projectId
    ? location.pathname === `/projects/${projectId}/novel`
    : false

  const showToast = useCallback((type: ToastType, message: string) => {
    const id = ++toastId
    setToasts((prev) => [...prev, { id, type, message }])
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id))
    }, 3000)
  }, [])

  const refreshChapters = useCallback(async () => {
    if (!projectId) return
    const requestId = ++chapterListRequestRef.current
    const result = (await chapterApi.list(projectId)) as unknown as {
      data: ChapterItem[]
    }
    if (requestId === chapterListRequestRef.current) {
      setChapters(result.data || [])
    }
  }, [projectId])

  useEffect(() => {
    if (!projectId || !isActive) return

    let active = true
    setInitialDataReady(false)
    const loadInitialData = async () => {
      let loaded = true
      try {
        await refreshChapters()
      } catch {
        loaded = false
        console.error('Failed to load chapters')
      }

      try {
        await refreshProjectOutlineData(projectId, readDeviceDraft(lastOutlineKey(projectId)) || undefined)
      } catch {
        loaded = false
        console.error('Failed to load outlines')
      }
      if (active) setInitialDataReady(loaded)
    }

    void loadInitialData()
    return () => {
      active = false
      chapterListRequestRef.current += 1
    }
  }, [projectId, isActive, refreshChapters])

  useEffect(() => {
    if (!projectId || outlines.length === 0) return
    const currentOutlineAvailable =
      !!currentOutline &&
      currentOutline.project_id === projectId &&
      outlines.some((outline) => outline.id === currentOutline.id)
    if (currentOutlineAvailable) {
      loadedOutlineIdRef.current = currentOutline.id
      return
    }

    const rememberedOutlineId = readDeviceDraft(lastOutlineKey(projectId))
    const firstOutlineId = outlines.find((outline) => outline.id === rememberedOutlineId)?.id || outlines[0].id
    if (loadedOutlineIdRef.current === firstOutlineId) return
    loadedOutlineIdRef.current = firstOutlineId
    fetchTree(projectId, firstOutlineId).catch(() => {
      console.error('Failed to load outline tree')
      loadedOutlineIdRef.current = null
    })
  }, [
    projectId,
    outlines,
    currentOutline,
    fetchTree,
  ])

  const resetChapterSelection = useCallback(() => {
    writeContextRequestRef.current += 1
    setContextLoading(false)
    setSelectedChapter(null)
    setEditContent('')
    setWriteContext(null)
    setPolishSuggestions('')
    setShowPolishModal(false)
  }, [])

  const handleSelectOutline = async (outlineId: string) => {
    if (!projectId || !outlineId || generating || polishing) return
    await flushPendingSave()
    selectionRequest.current += 1
    try {
      loadedOutlineIdRef.current = outlineId
      await fetchTree(projectId, outlineId)
      saveDeviceDraft(lastOutlineKey(projectId), outlineId)
      restoreAttempt.current = ''
      setExpandedVolumes(new Set())
      setMobilePane('directory')
      resetChapterSelection()
    } catch {
      loadedOutlineIdRef.current = null
      showToast('error', '加载大纲失败')
    }
  }

  useEffect(() => {
    if (!projectId) return

    const handleSceneOrderUpdated = (event: Event) => {
      const detail = (event as CustomEvent<SceneOrderUpdatedDetail>).detail
      if (!detail || detail.projectId !== projectId) return

      const orderMap = new Map(
        detail.scenes.map((scene, index) => [scene.id, index])
      )
      setWriteContext((prev) => {
        if (!prev?.scenes) return prev
        const scenes = [...prev.scenes].sort((a, b) => {
          const aOrder = orderMap.get(a.id) ?? Number.MAX_SAFE_INTEGER
          const bOrder = orderMap.get(b.id) ?? Number.MAX_SAFE_INTEGER
          if (aOrder !== bOrder) return aOrder - bOrder
          return prev.scenes!.findIndex((scene) => scene.id === a.id) -
            prev.scenes!.findIndex((scene) => scene.id === b.id)
        })
        return {
          ...prev,
          scenes,
          scene_context: buildSceneContext(scenes),
        }
      })
    }

    window.addEventListener(SCENE_ORDER_UPDATED_EVENT, handleSceneOrderUpdated)
    return () => {
      window.removeEventListener(
        SCENE_ORDER_UPDATED_EVENT,
        handleSceneOrderUpdated
      )
    }
  }, [projectId])

  useEffect(() => {
    if (!projectId) return

    const refreshChapterList = () => {
      if (!isActive) return
      void refreshChapters().catch(() => {
        console.error('Failed to refresh chapters after Agent generation')
      })
    }

    const handleChapterContentUpdated = (event: Event) => {
      const detail = (event as CustomEvent<ChapterContentUpdatedDetail>).detail
      if (!detail || detail.projectId !== projectId || !isActive) return

      setChapters((prev) =>
        prev.map((chapter) =>
          chapter.id === detail.chapterId
            ? {
                ...chapter,
                content: detail.content ?? chapter.content,
                word_count: detail.wordCount,
              }
            : chapter
        )
      )
      refreshChapterList()

      if (
        selectedChapter?.id !== detail.chapterId ||
        detail.content === null
      )
        return
      if (generating || polishing || pendingSave.current || readDeviceDraft(`novel-draft:${projectId}:${detail.chapterId}`) !== null) {
        showToast('success', '章节已更新，你正在编辑的本机草稿继续保留')
        return
      }
      if (autoSaveTimer.current) {
        clearTimeout(autoSaveTimer.current)
        autoSaveTimer.current = null
      }
      setSelectedChapter((prev) =>
        prev
          ? {
              ...prev,
              content: detail.content ?? prev.content,
              word_count: detail.wordCount,
            }
          : prev
      )
      if (detail.content !== null) setEditContent(detail.content)
      setWriteContext(null)
    }

    const handleChaptersChanged = (event: Event) => {
      const detail = (event as CustomEvent<ChaptersChangedDetail>).detail
      if (!detail || detail.projectId !== projectId) return
      refreshChapterList()
    }

    window.addEventListener(
      CHAPTER_CONTENT_UPDATED_EVENT,
      handleChapterContentUpdated
    )
    window.addEventListener(CHAPTERS_CHANGED_EVENT, handleChaptersChanged)
    return () => {
      window.removeEventListener(
        CHAPTER_CONTENT_UPDATED_EVENT,
        handleChapterContentUpdated
      )
      window.removeEventListener(CHAPTERS_CHANGED_EVENT, handleChaptersChanged)
    }
  }, [projectId, isActive, generating, polishing, refreshChapters, selectedChapter?.id])

  const selectChapter = async (chapter: ChapterItem) => {
    if (!projectId) return
    if (generating || polishing) { showToast('error', '请等待当前章节生成完成'); return }
    await flushPendingSave()
    const request = ++selectionRequest.current
    try {
      const detail = (await chapterApi.get(
        projectId,
        chapter.id
      )) as unknown as ChapterItem
      if (request !== selectionRequest.current) return
      const draft = readDeviceDraft(`novel-draft:${projectId}:${chapter.id}`)
      setSelectedChapter(detail)
      writeContextRequestRef.current += 1
      setContextLoading(false)
      setEditContent(draft ?? detail.content ?? '')
      setMobilePane('editor')
      const outlineState = useOutlineStore.getState()
      const selectedOutline = outlineState.currentOutline
      if (selectedOutline?.project_id === projectId) {
        saveDeviceDraft(lastOutlineKey(projectId), selectedOutline.id)
        saveDeviceDraft(lastChapterKey(projectId, selectedOutline.id), detail.id)
        const ancestors = detail.outline_node_id
          ? findOutlineNodePath(outlineState.currentTree, detail.outline_node_id).slice(0, -1)
          : []
        if (ancestors.length) {
          setExpandedVolumes((previous) => new Set([...previous, ...ancestors.map((node) => node.id)]))
        }
      }
      setSaveError('')
      if (draft !== null && draft !== (detail.content || '')) {
        pendingSave.current = { projectId, chapterId: chapter.id, content: draft }
        autoSaveTimer.current = setTimeout(() => void flushPendingSave(), 1000)
        showToast('success', '已恢复本机草稿')
      }
      setWriteContext(null)
      setPolishSuggestions('')
      setShowPolishModal(false)
    } catch {
      showToast('error', '加载章节失败')
    }
  }

  // Restore only after both lists have loaded, and only within the remembered outline.
  // A missing/deleted chapter leaves the directory visible without selecting another book.
  useEffect(() => {
    if (!projectId || !isActive || !initialDataReady || selectedChapter ||
      currentOutline?.project_id !== projectId) return
    const key = lastChapterKey(projectId, currentOutline.id)
    const chapterId = readDeviceDraft(key)
    const attemptKey = `${key}:${chapterId || ''}`
    if (restoreAttempt.current === attemptKey) return
    restoreAttempt.current = attemptKey
    if (!chapterId) { setMobilePane('directory'); return }
    const chapter = chapters.find((item) => item.id === chapterId && item.outline_node_id &&
      outlineTree.some((node) => containsOutlineNode(node, item.outline_node_id!)))
    if (!chapter) {
      clearDeviceDraft(key, chapterId)
      setMobilePane('directory')
      return
    }
    void selectChapter(chapter)
  }, [projectId, isActive, initialDataReady, selectedChapter, currentOutline, chapters, outlineTree])

  const updateChapterContentState = useCallback(
    (chapterId: string, content: string, wordCount: number) => {
      setSelectedChapter((prev) =>
        prev?.id === chapterId
          ? { ...prev, content, word_count: wordCount }
          : prev
      )
      setChapters((prev) =>
        prev.map((chapter) =>
          chapter.id === chapterId
            ? { ...chapter, content, word_count: wordCount }
            : chapter
        )
      )
    },
    []
  )

  const persistContent = useCallback((item: { projectId: string; chapterId: string; content: string }) => {
    const task = saveQueue.current.catch(() => {}).then(async () => {
      setSaving(true)
      try {
        const count = (item.content.match(/[\u4e00-\u9fff]/g) || []).length
        await chapterApi.update(item.projectId, item.chapterId, { content: item.content, word_count: count })
        clearDeviceDraft(`novel-draft:${item.projectId}:${item.chapterId}`, item.content)
        updateChapterContentState(item.chapterId, item.content, count)
        setSaveError('')
      } catch {
        setSaveError('尚未写入数据库，草稿已保留在本机。请点“保存”重试。')
        throw new Error('章节保存失败')
      } finally { setSaving(false) }
    })
    saveQueue.current = trackChapterWrite(item.projectId, item.chapterId, task)
    return task
  }, [updateChapterContentState])

  const flushPendingSave = useCallback(async () => {
    if (autoSaveTimer.current) { clearTimeout(autoSaveTimer.current); autoSaveTimer.current = null }
    const item = pendingSave.current
    pendingSave.current = null
    if (item) await persistContent(item).catch(() => {})
    else await saveQueue.current.catch(() => {})
  }, [persistContent])

  useEffect(() => {
    const flush = () => { if (document.visibilityState === 'hidden') void flushPendingSave() }
    window.addEventListener('pagehide', flushPendingSave)
    document.addEventListener('visibilitychange', flush)
    return () => {
      window.removeEventListener('pagehide', flushPendingSave)
      document.removeEventListener('visibilitychange', flush)
      void flushPendingSave()
    }
  }, [flushPendingSave])

  useEffect(() => { if (!isActive) void flushPendingSave() }, [isActive, flushPendingSave])

  useEffect(() => {
    const chapterId = selectedChapter?.id
    if (!projectId || !chapterId || !isActive) return
    let active = true
    const initialContent = liveEditor.current.content
    const canRefresh = () => active && liveEditor.current.chapterId === chapterId &&
      !liveEditor.current.generating && !liveEditor.current.polishing && !pendingSave.current &&
      readDeviceDraft(`novel-draft:${projectId}:${chapterId}`) === null &&
      readDeviceDraft(`rich-chapter-draft:${projectId}:${chapterId}`) === null &&
      liveEditor.current.content === initialContent
    void (async () => {
      await waitForChapterWrites(projectId, chapterId)
      if (!canRefresh()) return
      const detail = await chapterApi.get(projectId, chapterId) as unknown as ChapterItem
      if (!canRefresh()) return
      setSelectedChapter(detail)
      writeContextRequestRef.current += 1
      setContextLoading(false)
      setEditContent(detail.content || '')
      setWriteContext(null)
    })().catch(() => { if (active) showToast('error', '未能刷新章节，当前内容仍保留') })
    return () => { active = false }
  }, [projectId, isActive, selectedChapter?.id, showToast])

  const handleSave = async () => {
    if (!projectId || !selectedChapter) return
    if (autoSaveTimer.current) { clearTimeout(autoSaveTimer.current); autoSaveTimer.current = null }
    pendingSave.current = null
    saveDeviceDraft(`novel-draft:${projectId}:${selectedChapter.id}`, editContent)
    try {
      await persistContent({ projectId, chapterId: selectedChapter.id, content: editContent })
      showToast('success', '已保存到本机')
    } catch { showToast('error', '保存失败，草稿保留，可重试') }
  }

  const handleContentChange = (value: string) => {
    setEditContent(value)
    if (!projectId || !selectedChapter) return
    if (!saveDeviceDraft(`novel-draft:${projectId}:${selectedChapter.id}`, value)) {
      setSaveError('本机草稿空间不足，请立即保存章节。')
    }
    pendingSave.current = { projectId, chapterId: selectedChapter.id, content: value }
    if (autoSaveTimer.current) clearTimeout(autoSaveTimer.current)
    autoSaveTimer.current = setTimeout(() => void flushPendingSave(), 1200)
  }

  const loadWriteContext = async (openPreview = false) => {
    if (!projectId || !selectedChapter) return
    if (openPreview) setShowWriteContext(true)
    if (openPreview && writeContext?.chapter_id === selectedChapter.id) return
    const requestId = ++writeContextRequestRef.current
    setContextLoading(true)
    try {
      const result = (await chapterApi.getNovelWriteContext(
        projectId,
        selectedChapter.id
      )) as unknown as NovelWriteContext
      if (requestId !== writeContextRequestRef.current) return
      setWriteContext({
        ...result,
        character_definitions: result.characters?.length
          ? buildCharacterDefinitions(result.characters)
          : result.character_definitions,
        scene_context: result.scenes?.length
          ? buildSceneContext(result.scenes)
          : result.scene_context,
      })
    } catch {
      showToast('error', '加载 AI 输入失败')
    } finally {
      if (requestId === writeContextRequestRef.current) setContextLoading(false)
    }
  }

  const updateWriteContext = (
    key: EditableNovelWriteContextKey,
    value: string
  ) => {
    setWriteContext((prev) => (prev ? { ...prev, [key]: value } : prev))
  }

  const updateCharacterSelection = (characterId: string, selected: boolean) => {
    setWriteContext((prev) => {
      if (!prev?.characters) return prev
      const characters = prev.characters.map((character) =>
        character.id === characterId ? { ...character, selected } : character
      )
      return {
        ...prev,
        characters,
        character_definitions: buildCharacterDefinitions(characters),
      }
    })
  }

  const setAllCharactersSelected = (selected: boolean) => {
    setWriteContext((prev) => {
      if (!prev?.characters) return prev
      const characters = prev.characters.map((character) => ({
        ...character,
        selected,
      }))
      return {
        ...prev,
        characters,
        character_definitions: buildCharacterDefinitions(characters),
      }
    })
  }

  const updateSceneSelection = (sceneId: string, selected: boolean) => {
    setWriteContext((prev) => {
      if (!prev?.scenes) return prev
      const scenes = prev.scenes.map((scene) =>
        scene.id === sceneId ? { ...scene, selected } : scene
      )
      return {
        ...prev,
        scenes,
        scene_context: buildSceneContext(scenes),
      }
    })
  }

  const setAllScenesSelected = (selected: boolean) => {
    setWriteContext((prev) => {
      if (!prev?.scenes) return prev
      const scenes = prev.scenes.map((scene) => ({
        ...scene,
        selected,
      }))
      return {
        ...prev,
        scenes,
        scene_context: buildSceneContext(scenes),
      }
    })
  }

  const buildWriteContextPayload = () => {
    if (!writeContext || writeContext.chapter_id !== selectedChapter?.id) return null
    return {
      outline_context: writeContext.outline_context,
      volume_context: writeContext.volume_context,
      chapter_title: writeContext.chapter_title,
      chapter_summary: writeContext.chapter_summary,
      character_definitions: writeContext.character_definitions,
      scene_context: writeContext.scene_context,
      previous_context: writeContext.previous_context,
      previous_chapter_content: writeContext.previous_chapter_content,
      style_requirements: writeContext.style_requirements,
    }
  }

  const handleSummarizePreviousContext = async () => {
    if (!projectId || !selectedChapter) return
    const cfgId = await getActiveLLMConfigId()
    if (!cfgId) {
      showToast('error', '请先配置 LLM')
      return
    }
    setSummarizingPreviousContext(true)
    try {
      const result =
        (await chapterApi.summarizeNovelWritePreviousContext(
          projectId,
          selectedChapter.id,
          cfgId,
          writeContext?.style_requirements,
          writeContext?.prerequisite_chapter_ids,
          depth.value
        )) as unknown as {
          previous_context: string
          chapter_count: number
        }
      setWriteContext((prev) =>
        prev?.chapter_id === selectedChapter.id
          ? {
              ...prev,
              previous_context:
                result.previous_context || prev.previous_context,
            }
          : prev
      )
      showToast(
        'success',
        result.chapter_count > 0
          ? `已总结 ${result.chapter_count} 章前文背景`
          : '暂无可总结的前文'
      )
    } catch {
      showToast('error', 'AI 总结前文背景失败，请稍后重试')
    } finally {
      setSummarizingPreviousContext(false)
    }
  }

  const handleAIWriteStream = async () => {
    if (!projectId || !selectedChapter) return
    const cfgId = await getActiveLLMConfigId()
    if (!cfgId) {
      showToast('error', '请先配置 LLM')
      return
    }
    if (autoSaveTimer.current) {
      clearTimeout(autoSaveTimer.current)
      autoSaveTimer.current = null
    }
    await flushPendingSave()
    setGenerating(true)
    setEditContent('')
    const previousContent = editContent
    let fullContent = ''
    try {
      const resp = await fetch(
        `/api/v1/projects/${projectId}/chapters/${selectedChapter.id}/novel-write-stream`,
        {
          method: 'POST',
          signal: pageStreams.current?.signal,
          headers: { ...thinkingHeaders(depth.value), 'Content-Type': 'application/json' },
          body: JSON.stringify({
            llm_config_id: cfgId,
            write_context: buildWriteContextPayload(),
            prerequisite_chapter_ids: writeContext?.prerequisite_chapter_ids || [],
          }),
        }
      )
      if (!resp.ok) {
        const error = await resp.json().catch(() => null)
        throw new Error(typeof error?.detail === 'string' ? error.detail : `AI 编写请求失败（${resp.status}）`)
      }
      let doneWordCount: number | null = null

      await readJsonSse(resp, (parsed) => {
        if (parsed.error) {
          throw new Error(String(parsed.error))
        }
        if (typeof parsed.content === 'string' && parsed.content.length > 0) {
          fullContent += parsed.content
          setEditContent(fullContent)
        }
        if (typeof parsed.word_count === 'number') {
          doneWordCount = parsed.word_count
        }
      })

      if (!fullContent.trim()) {
        throw new Error('AI 编写未返回正文')
      }

      const cnChars =
        doneWordCount ?? (fullContent.match(/[\u4e00-\u9fff]/g) || []).length
      updateChapterContentState(selectedChapter.id, fullContent, cnChars)
      showToast('success', `AI 编写完成，共 ${cnChars} 字`)
    } catch (error) {
      if (pageStreams.current?.signal.aborted) return
      if (!fullContent) {
        setEditContent(previousContent)
      }
      showToast(
        'error',
        error instanceof Error
          ? error.message
          : 'AI 编写失败，请检查 LLM 配置后重试'
      )
    } finally {
      setGenerating(false)
    }
  }

  const handleImportPolishSuggestions = async () => {
    if (!projectId || !selectedChapter) return
    setImportingPolishSuggestions(true)
    try {
      const result = (await analysisApi.getReports(
        projectId,
        selectedChapter.id
      )) as unknown as { data: AnalysisReportItem[] }
      const imported = formatAnalysisReportsForPolish(result.data || [])
      if (!imported.trim()) {
        showToast('error', '当前章节暂无可导入的一致性分析建议')
        return
      }
      setPolishSuggestions(imported)
      showToast('success', '已导入一致性分析建议')
    } catch {
      showToast('error', '导入一致性分析建议失败')
    } finally {
      setImportingPolishSuggestions(false)
    }
  }

  const handleOpenPolishModal = () => {
    if (!editContent.trim()) {
      showToast('error', '当前章节暂无可打磨内容')
      return
    }
    setShowPolishModal(true)
  }

  const handleAIPolish = async () => {
    if (!projectId || !selectedChapter) return
    if (!editContent.trim()) {
      showToast('error', '当前章节暂无可打磨内容')
      return
    }
    if (!polishSuggestions.trim()) {
      showToast('error', '请先填写打磨建议或导入一致性分析')
      return
    }
    const cfgId = await getActiveLLMConfigId()
    if (!cfgId) {
      showToast('error', '请先配置 LLM')
      return
    }

    if (autoSaveTimer.current) {
      clearTimeout(autoSaveTimer.current)
      autoSaveTimer.current = null
    }

    await flushPendingSave()
    setPolishing(true)
    setShowPolishModal(false)
    const previousContent = editContent
    const sourceContent = editContent
    let fullContent = ''
    let streamDone = false
    setEditContent('')
    try {
      const resp = await fetch(
        `/api/v1/projects/${projectId}/chapters/${selectedChapter.id}/novel-polish-stream`,
        {
          method: 'POST',
          signal: pageStreams.current?.signal,
          headers: { ...thinkingHeaders(depth.value), 'Content-Type': 'application/json' },
          body: JSON.stringify({
            llm_config_id: cfgId,
            chapter_content: sourceContent,
            polish_suggestions: polishSuggestions,
            include_previous_chapter: includePreviousChapterInPolish,
            include_next_chapter: includeNextChapterInPolish,
          }),
        }
      )
      if (!resp.ok) {
        throw new Error(`AI 打磨请求失败（${resp.status}）`)
      }
      let doneWordCount: number | null = null

      await readJsonSse(resp, (parsed) => {
        if (parsed.error) {
          throw new Error(String(parsed.error))
        }
        if (typeof parsed.content === 'string' && parsed.content.length > 0) {
          fullContent += parsed.content
          setEditContent(fullContent)
        }
        if (typeof parsed.word_count === 'number') {
          doneWordCount = parsed.word_count
          streamDone = true
        }
      })

      if (!fullContent.trim()) {
        throw new Error('AI 打磨未返回正文')
      }
      if (!streamDone) {
        throw new Error('AI 打磨未正常完成，请稍后重试')
      }

      const cnChars =
        doneWordCount ?? (fullContent.match(/[\u4e00-\u9fff]/g) || []).length
      updateChapterContentState(selectedChapter.id, fullContent, cnChars)
      showToast('success', `AI 打磨完成，共 ${cnChars} 字`)
    } catch (error) {
      if (pageStreams.current?.signal.aborted) return
      if (!streamDone) {
        setEditContent(previousContent)
      }
      showToast(
        'error',
        error instanceof Error
          ? error.message
          : 'AI 打磨失败，请检查 LLM 配置后重试'
      )
    } finally {
      setPolishing(false)
    }
  }

  const ensureChapter = async (node: OutlineNode) => {
    if (!projectId) return
    const existing = chapters.find(
      (c) => c.outline_node_id === node.id
    )
    if (existing) {
      await selectChapter(existing)
      return
    }
    try {
      const created = (await chapterApi.create(projectId, {
        outline_node_id: node.id,
        title: node.title,
        content: null,
        sort_order: node.sort_order,
      })) as unknown as ChapterItem
      setChapters((prev) => [...prev, created])
      await selectChapter(created)
    } catch {
      showToast('error', '创建章节失败')
    }
  }

  const openNewChapter = () => {
    setNewChapterTitle(`第${chapters.length + 1}章`)
    setNewChapterVolumeId(outlineTree.filter((node) => node.node_type === 'VOLUME').at(-1)?.id || '')
    setCreateChapterError('')
    setShowNewChapter(true)
  }

  const createManualChapter = async () => {
    if (!projectId || !newChapterTitle.trim() || creatingChapter) return
    setCreatingChapter(true)
    setCreateChapterError('')
    let createdNodeId: string | null = null
    try {
      await flushPendingSave()
      await refreshProjectOutlineData(projectId)
      let state = useOutlineStore.getState()
      let outlineId = state.currentOutline?.project_id === projectId ? state.currentOutline.id : undefined
      if (!outlineId) {
        const created = await outlineApi.create(projectId, { title: '故事大纲' }) as unknown as { id: string }
        outlineId = created.id
        await refreshProjectOutlineData(projectId, outlineId)
        state = useOutlineStore.getState()
      }
      const volumes = state.currentTree.filter((node) => node.node_type === 'VOLUME')
      let volume = volumes.find((node) => node.id === newChapterVolumeId) || volumes.at(-1)
      if (!volume) {
        volume = await outlineApi.addNode(projectId, {
          outline_id: outlineId, parent_id: null, node_type: 'VOLUME', title: '第一卷',
        }) as unknown as OutlineNode
      }
      const node = await outlineApi.addNode(projectId, {
        outline_id: outlineId, parent_id: volume.id, node_type: 'CHAPTER', title: newChapterTitle.trim(),
      }) as unknown as OutlineNode
      createdNodeId = node.id
      const chapter = await chapterApi.create(projectId, {
        outline_node_id: node.id, title: node.title, content: '', sort_order: node.sort_order,
      }) as unknown as ChapterItem
      await refreshProjectOutlineData(projectId, outlineId)
      await refreshChapters()
      setExpandedVolumes((previous) => new Set([...previous, volume.id]))
      setShowNewChapter(false)
      await selectChapter(chapter)
      showToast('success', '新章节已创建，可以离线写作')
    } catch {
      // Preserve a created outline node so tapping it can complete chapter creation.
      setCreateChapterError(createdNodeId ? '章节目录已保留，请关闭面板后点目录中的新章节继续。' : '章节创建失败，请重试。')
      await refreshProjectOutlineData(projectId).catch(() => {})
    } finally { setCreatingChapter(false) }
  }

  const toggleVolume = (volumeId: string) => {
    setExpandedVolumes((prev) => {
      const next = new Set(prev)
      if (next.has(volumeId)) next.delete(volumeId)
      else next.add(volumeId)
      return next
    })
  }

  const renderDirectoryNode = (node: OutlineNode, depth = 0): React.ReactNode => {
    const paddingLeft = 8 + Math.min(depth, 4) * 18
    // Imported novels contain root CHAPTER nodes; a chapter must remain selectable
    // at every depth, while only its enclosing groups expand and collapse.
    if (node.node_type === 'CHAPTER') {
      const chapter = chapters.find((item) => item.outline_node_id === node.id)
      const selected = selectedChapter?.outline_node_id === node.id
      return (
        <button
          key={node.id}
          onClick={() => ensureChapter(node)}
          disabled={!initialDataReady || generating || polishing}
          aria-current={selected ? 'page' : undefined}
          style={{ paddingLeft }}
          className={`flex w-full min-w-0 items-center gap-1.5 rounded px-2 py-2 text-left text-sm transition-colors ${
            selected ? 'bg-blue-50 text-blue-600 font-medium' : 'text-gray-600 hover:bg-gray-50'
          }`}
        >
          <FileText className="h-3.5 w-3.5 shrink-0 text-gray-400" />
          <span className="min-w-0 truncate">{node.title}</span>
          {chapter?.content && (
            <span className="ml-auto shrink-0 text-xs text-gray-400">{chapter.word_count}字</span>
          )}
        </button>
      )
    }

    if (node.node_type !== 'VOLUME' && !node.children?.length) return null
    const expanded = expandedVolumes.has(node.id)
    return (
      <div key={node.id} className="mb-1">
        <button
          onClick={() => toggleVolume(node.id)}
          aria-expanded={expanded}
          style={{ paddingLeft }}
          className="flex w-full min-w-0 items-center gap-1.5 rounded px-2 py-2 text-left text-sm font-medium text-gray-700 hover:bg-gray-50"
        >
          {expanded ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-gray-400" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-gray-400" />
          )}
          <span className="min-w-0 truncate">{node.title}</span>
        </button>
        {expanded && node.children?.map((child) => renderDirectoryNode(child, depth + 1))}
      </div>
    )
  }

  const cnCharCount = (editContent.match(/[\u4e00-\u9fff]/g) || []).length

  return (
    <div ref={panelRef} className="novel-mobile module-split flex h-full" data-pane={mobilePane}>
      <ModuleTabs value={mobilePane} onChange={setMobilePane} label="小说工作区"
        items={[{ value: 'directory', label: '章节目录' }, { value: 'editor', label: '正文编辑' }]} />
      <div className="module-directory app-wallpaper-surface flex w-64 flex-col border-r bg-white">
        <div className="border-b p-3">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-gray-700">
            <BookOpen className="h-4 w-4" /> 章节导航
          </h3>
          <Button className="mt-3 w-full" disabled={generating || polishing || creatingChapter} onClick={openNewChapter}>
            <Plus className="mr-2 h-4 w-4" />新建章节
          </Button>
          {outlines.length > 0 && (
            <div className="mt-3">
              <label className="block text-xs font-medium text-gray-500">
                当前大纲
              </label>
              <select
                className="mt-1 w-full rounded-md border px-2 py-1.5 text-sm text-gray-700"
                disabled={generating || polishing}
                value={currentOutline?.id || ''}
                onChange={(e) => handleSelectOutline(e.target.value)}
              >
                {outlines.map((outline) => (
                  <option key={outline.id} value={outline.id}>
                    {outline.title}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
        <div className="flex-1 overflow-auto p-2">
          {outlineTree.length === 0 ? (
            <p className="p-3 text-sm leading-6 text-gray-500">从第一章开始。新建章节后即可离线写作，目录会自动建立。</p>
          ) : (
            outlineTree.map((node) => renderDirectoryNode(node))
          )}
        </div>
      </div>

      <div className="module-editor flex min-w-0 min-h-0 flex-1 flex-col">
        {selectedChapter ? (
          <>
            <div className="novel-editor-toolbar flex items-center justify-between border-b px-4 py-2">
              <div className="flex items-center gap-3">
                <div className="min-w-0">
                  {currentOutline && (
                    <div className="truncate text-xs text-gray-400">
                      大纲：{currentOutline.title}
                    </div>
                  )}
                  <h3 className="truncate font-semibold text-gray-800">
                    {selectedChapter.title}
                  </h3>
                </div>
                <span className="text-sm text-gray-400">
                  {cnCharCount} 字
                </span>
                {saving && (
                  <span className="text-xs text-gray-400">保存中...</span>
                )}
                {!saving && !saveError && (
                  <span className="text-xs text-green-600">{editContent === (selectedChapter.content || "") ? "已保存到本机" : "本机草稿 · 待保存"}</span>
                )}
              </div>
              <div className="flex gap-2">
                <ReaderLauncher projectId={projectId!} chapterId={selectedChapter.id} content={editContent} disabled={generating || polishing} />
                <Button
                  variant="outline"
                  size="sm"
                  onClick={handleSave}
                  disabled={saving || polishing}
                >
                  <Save className="mr-1 h-4 w-4" /> 保存
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => loadWriteContext(true)}
                  disabled={contextLoading || generating || polishing}
                >
                  {contextLoading ? (
                    <Loader2 className="mr-1 h-4 w-4 animate-spin" />
                  ) : (
                    <FileText className="mr-1 h-4 w-4" />
                  )}
                  AI 输入
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={handleOpenPolishModal}
                  disabled={generating || polishing || !editContent.trim()}
                >
                  {polishing ? (
                    <Loader2 className="mr-1 h-4 w-4 animate-spin" />
                  ) : (
                    <Sparkles className="mr-1 h-4 w-4" />
                  )}
                  AI 打磨
                </Button>
                <Button
                  size="sm"
                  onClick={() => loadWriteContext(true)}
                  disabled={generating || polishing}
                >
                  {generating ? (
                    <>
                      <Loader2 className="mr-1 h-4 w-4 animate-spin" />{' '}
                      AI 编写中...
                    </>
                  ) : (
                    <>
                      <Sparkles className="mr-1 h-4 w-4" /> AI 编写
                    </>
                  )}
                </Button>
                {selectedChapter.content && !generating && !polishing && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => loadWriteContext(true)}
                  >
                    <RefreshCw className="mr-1 h-4 w-4" /> 重新生成
                  </Button>
                )}
              </div>
            </div>
            {saveError && <div role="status" className="border-b border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-800">{saveError}</div>}
            <div className="novel-manuscript min-h-0 flex-1 overflow-auto">
              {generating || polishing ? (
                <div className="mx-auto max-w-3xl p-8">
                  <div className="mb-4 flex items-center gap-2 text-blue-500">
                    <Loader2 className="h-5 w-5 animate-spin" />
                    <span className="text-sm">
                      {polishing ? 'AI 正在打磨章节内容...' : 'AI 正在编写章节内容...'}
                    </span>
                  </div>
                  <div className="whitespace-pre-wrap text-base leading-relaxed text-gray-800">
                    {editContent}
                    <span className="animate-pulse text-blue-500">▌</span>
                  </div>
                </div>
              ) : (
                <HighlightedTextarea key={selectedChapter.id} projectId={projectId!}
                  chapterId={selectedChapter.id} value={editContent} onChange={handleContentChange} />
              )}
            </div>
          </>
        ) : (
          <div className="flex h-full items-center justify-center">
            <div className="text-center">
              <BookOpen className="mx-auto mb-4 h-16 w-16 text-gray-300" />
              <div className="mb-4"><ReaderLauncher projectId={projectId!} /></div>
              <p className="text-gray-500">打开章节目录，选择章节开始写作</p>
              <p className="mt-1 text-sm text-gray-400">
                展开卷目录，点击章节名称进入
              </p>
            </div>
          </div>
        )}
      </div>

      <Modal open={showNewChapter} onClose={() => { if (!creatingChapter) setShowNewChapter(false) }} title="新建章节">
        <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); void createManualChapter() }}>
          <Input label="章节名称" value={newChapterTitle} maxLength={300} required
            onChange={(event) => setNewChapterTitle(event.target.value)} placeholder="例如：第一章 雨夜来信" />
          {outlineTree.some((node) => node.node_type === 'VOLUME') && <label className="block space-y-1">
            <span className="text-sm font-medium text-gray-700">所属卷</span>
            <select className="w-full rounded-lg border px-3 py-2" value={newChapterVolumeId}
              onChange={(event) => setNewChapterVolumeId(event.target.value)}>
              {outlineTree.filter((node) => node.node_type === 'VOLUME').map((volume) =>
                <option key={volume.id} value={volume.id}>{volume.title}</option>)}
            </select>
          </label>}
          <p className="text-sm leading-6 text-gray-500">内容保存在这台设备上，无需配置 AI 即可开始。</p>
          {createChapterError && <p role="alert" className="text-sm text-red-700">{createChapterError}</p>}
          <Button type="submit" className="w-full" disabled={creatingChapter || !newChapterTitle.trim()}>
            {creatingChapter ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Plus className="mr-2 h-4 w-4" />}
            {creatingChapter ? '正在创建…' : '创建并开始写作'}
          </Button>
        </form>
      </Modal>

      <div className="module-toast pointer-events-none fixed bottom-4 right-4 z-50 flex flex-col gap-2">
        {toasts.map((t) => (
          <div
            key={t.id}
            className={`pointer-events-auto flex items-center gap-2 rounded-lg px-4 py-2 text-sm shadow-lg transition-all ${
              t.type === 'success'
                ? 'bg-green-50 text-green-700 border border-green-200'
                : 'bg-red-50 text-red-700 border border-red-200'
            }`}
          >
            {t.message}
          </div>
        ))}
      </div>

      <Modal
        open={showWriteContext}
        onClose={() => setShowWriteContext(false)}
        title="AI 编写输入"
      >
        <div className="max-h-[70vh] space-y-4 overflow-auto pr-1">
          {contextLoading ? (
            <div className="flex items-center gap-2 text-sm text-gray-500">
              <Loader2 className="h-4 w-4 animate-spin" />
              加载中...
            </div>
          ) : writeContext ? (
            <>
              <ThinkingDepthSelect depth={depth} disabled={generating || summarizingPreviousContext} />
              <PrerequisiteChapterPicker
                key={writeContext.chapter_id}
                chapters={writeContext.prerequisite_chapters || []}
                selectedIds={writeContext.prerequisite_chapter_ids || []}
                onChange={(ids) => setWriteContext((prev) => prev ? { ...prev, prerequisite_chapter_ids: ids } : prev)}
                disabled={generating || summarizingPreviousContext}
              />
              <div>
                <div className="mb-1 text-xs font-medium text-gray-500">
                  大纲信息
                  {writeContext.outline_title
                    ? `：${writeContext.outline_title}`
                    : ''}
                </div>
                <textarea
                  className="w-full resize-y rounded border p-2 text-xs leading-relaxed text-gray-800 focus:outline-none focus:ring-2 focus:ring-blue-500"
                  rows={4}
                  value={writeContext.outline_context}
                  onChange={(e) =>
                    updateWriteContext('outline_context', e.target.value)
                  }
                />
              </div>
              <div>
                <div className="mb-1 text-xs font-medium text-gray-500">
                  卷信息
                  {writeContext.volume_title
                    ? `：${writeContext.volume_title}`
                    : ''}
                </div>
                <textarea
                  className="w-full resize-y rounded border p-2 text-xs leading-relaxed text-gray-800 focus:outline-none focus:ring-2 focus:ring-blue-500"
                  rows={4}
                  value={writeContext.volume_context}
                  onChange={(e) =>
                    updateWriteContext('volume_context', e.target.value)
                  }
                />
              </div>
              <div>
                <div className="mb-1 text-xs font-medium text-gray-500">
                  章节标题
                </div>
                <input
                  className="w-full rounded border p-2 text-sm text-gray-800 focus:outline-none focus:ring-2 focus:ring-blue-500"
                  value={writeContext.chapter_title}
                  onChange={(e) =>
                    updateWriteContext('chapter_title', e.target.value)
                  }
                />
              </div>
              <div>
                <div className="mb-1 text-xs font-medium text-gray-500">
                  章节摘要
                </div>
                <textarea
                  className="w-full resize-y rounded border p-2 text-xs leading-relaxed text-gray-800 focus:outline-none focus:ring-2 focus:ring-blue-500"
                  rows={5}
                  value={writeContext.chapter_summary}
                  onChange={(e) =>
                    updateWriteContext('chapter_summary', e.target.value)
                  }
                />
              </div>
              <div>
                <div className="mb-2 flex items-center justify-between gap-2">
                  <div className="text-xs font-medium text-gray-500">
                    人物设定（
                    {writeContext.characters
                      ? writeContext.characters.filter((c) => c.selected).length
                      : writeContext.character_count}
                    /{writeContext.character_count}）
                  </div>
                  {writeContext.characters && writeContext.characters.length > 0 && (
                    <div className="flex gap-2">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => setAllCharactersSelected(true)}
                      >
                        全选
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => setAllCharactersSelected(false)}
                      >
                        清空
                      </Button>
                    </div>
                  )}
                </div>
                {writeContext.characters && writeContext.characters.length > 0 ? (
                  <div className="grid max-h-72 gap-2 overflow-auto rounded border bg-gray-50 p-2 sm:grid-cols-2">
                    {writeContext.characters.map((character) => (
                      <button
                        key={character.id}
                        type="button"
                        onClick={() =>
                          updateCharacterSelection(
                            character.id,
                            !character.selected
                          )
                        }
                        className={`rounded-md border p-3 text-left transition-colors ${
                          character.selected
                            ? 'border-blue-300 bg-white ring-1 ring-blue-100'
                            : 'border-gray-200 bg-gray-100 text-gray-400'
                        }`}
                      >
                        <div className="mb-2 flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <div className="truncate text-sm font-medium text-gray-800">
                              {character.name}
                            </div>
                            {character.aliases?.length > 0 && (
                              <div className="truncate text-xs text-gray-400">
                                {character.aliases.join('、')}
                              </div>
                            )}
                          </div>
                          <span
                            className={`shrink-0 rounded px-2 py-0.5 text-xs ${
                              character.selected
                                ? 'bg-blue-100 text-blue-700'
                                : 'bg-gray-200 text-gray-500'
                            }`}
                          >
                            {character.selected ? '已加入' : '未加入'}
                          </span>
                        </div>
                        <div className="line-clamp-4 whitespace-pre-wrap text-xs leading-relaxed text-gray-500">
                          {character.definition}
                        </div>
                      </button>
                    ))}
                  </div>
                ) : (
                  <textarea
                    className="w-full resize-y rounded border p-2 text-xs leading-relaxed text-gray-800 focus:outline-none focus:ring-2 focus:ring-blue-500"
                    rows={7}
                    value={writeContext.character_definitions}
                    onChange={(e) =>
                      updateWriteContext(
                        'character_definitions',
                        e.target.value
                      )
                    }
                  />
                )}
              </div>
              <div>
                <div className="mb-2 flex items-center justify-between gap-2">
                  <div className="text-xs font-medium text-gray-500">
                    场景信息（
                    {writeContext.scenes
                      ? writeContext.scenes.filter((scene) => scene.selected)
                          .length
                      : 0}
                    /{writeContext.scene_count}）
                  </div>
                  {writeContext.scenes && writeContext.scenes.length > 0 && (
                    <div className="flex gap-2">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => setAllScenesSelected(true)}
                      >
                        全部加入
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => setAllScenesSelected(false)}
                      >
                        清空
                      </Button>
                    </div>
                  )}
                </div>
                {writeContext.scenes && writeContext.scenes.length > 0 ? (
                  <div className="grid max-h-72 gap-2 overflow-auto rounded border bg-gray-50 p-2 sm:grid-cols-2">
                    {writeContext.scenes.map((scene) => (
                      <button
                        key={scene.id}
                        type="button"
                        onClick={() =>
                          updateSceneSelection(scene.id, !scene.selected)
                        }
                        className={`rounded-md border p-3 text-left transition-colors ${
                          scene.selected
                            ? 'border-emerald-300 bg-white ring-1 ring-emerald-100'
                            : 'border-gray-200 bg-gray-100 text-gray-400'
                        }`}
                      >
                        <div className="mb-2 flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <div className="truncate text-sm font-medium text-gray-800">
                              {scene.name}
                            </div>
                          </div>
                          <span
                            className={`shrink-0 rounded px-2 py-0.5 text-xs ${
                              scene.selected
                                ? 'bg-emerald-100 text-emerald-700'
                                : 'bg-gray-200 text-gray-500'
                            }`}
                          >
                            {scene.selected ? '已加入' : '未加入'}
                          </span>
                        </div>
                        <div className="line-clamp-4 whitespace-pre-wrap text-xs leading-relaxed text-gray-500">
                          {scene.definition}
                        </div>
                      </button>
                    ))}
                  </div>
                ) : (
                  <textarea
                    className="w-full resize-y rounded border p-2 text-xs leading-relaxed text-gray-800 focus:outline-none focus:ring-2 focus:ring-blue-500"
                    rows={5}
                    value={writeContext.scene_context}
                    onChange={(e) =>
                      updateWriteContext('scene_context', e.target.value)
                    }
                  />
                )}
              </div>
              <div>
                <div className="mb-1 flex items-center justify-between gap-2">
                  <div className="text-xs font-medium text-gray-500">
                    前文背景
                  </div>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={handleSummarizePreviousContext}
                    disabled={summarizingPreviousContext || generating}
                  >
                    {summarizingPreviousContext ? (
                      <Loader2 className="mr-1 h-4 w-4 animate-spin" />
                    ) : (
                      <Sparkles className="mr-1 h-4 w-4" />
                    )}
                    AI 总结前文背景
                  </Button>
                </div>
                <textarea
                  className="w-full resize-y rounded border p-2 text-xs leading-relaxed text-gray-800 focus:outline-none focus:ring-2 focus:ring-blue-500"
                  rows={7}
                  value={writeContext.previous_context}
                  onChange={(e) =>
                    updateWriteContext('previous_context', e.target.value)
                  }
                />
              </div>
              <div>
                <div className="mb-1 text-xs font-medium text-gray-500">
                  前一章内容
                  {writeContext.previous_chapter_title
                    ? `：${writeContext.previous_chapter_title}`
                    : ''}
                </div>
                <textarea
                  className="w-full resize-y rounded border p-2 text-xs leading-relaxed text-gray-800 focus:outline-none focus:ring-2 focus:ring-blue-500"
                  rows={8}
                  value={writeContext.previous_chapter_content}
                  onChange={(e) =>
                    updateWriteContext(
                      'previous_chapter_content',
                      e.target.value
                    )
                  }
                />
              </div>
              <div>
                <div className="mb-1 text-xs font-medium text-gray-500">
                  文风要求
                </div>
                <textarea
                  className="w-full resize-y rounded border p-2 text-sm text-gray-800 focus:outline-none focus:ring-2 focus:ring-blue-500"
                  rows={3}
                  value={writeContext.style_requirements}
                  onChange={(e) =>
                    updateWriteContext('style_requirements', e.target.value)
                  }
                />
              </div>
              <div className="flex justify-end gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => loadWriteContext()}
                  disabled={contextLoading || generating || summarizingPreviousContext}
                >
                  恢复默认
                </Button>
                <Button
                  size="sm"
                  onClick={() => {
                    setShowWriteContext(false)
                    handleAIWriteStream()
                  }}
                  disabled={generating || summarizingPreviousContext}
                >
                  <Sparkles className="mr-1 h-4 w-4" />
                  AI 编写
                </Button>
              </div>
            </>
          ) : (
            <p className="text-sm text-gray-500">暂无可用输入</p>
          )}
        </div>
      </Modal>

      <Modal
        open={showPolishModal}
        onClose={() => setShowPolishModal(false)}
        title="AI 打磨"
      >
        <div className="max-h-[70vh] space-y-4 overflow-auto pr-1">
          <ThinkingDepthSelect depth={depth} disabled={polishing} />
          <div>
            <div className="mb-2 flex items-center justify-between gap-2">
              <div className="text-xs font-medium text-gray-500">
                打磨建议
              </div>
              <Button
                variant="outline"
                size="sm"
                onClick={handleImportPolishSuggestions}
                disabled={importingPolishSuggestions || polishing}
              >
                {importingPolishSuggestions ? (
                  <Loader2 className="mr-1 h-4 w-4 animate-spin" />
                ) : (
                  <FileText className="mr-1 h-4 w-4" />
                )}
                从一致性分析导入
              </Button>
            </div>
            <textarea
              className="w-full resize-y rounded border p-2 text-sm leading-relaxed text-gray-800 focus:outline-none focus:ring-2 focus:ring-blue-500"
              rows={12}
              value={polishSuggestions}
              onChange={(e) => setPolishSuggestions(e.target.value)}
              placeholder="打磨建议"
            />
          </div>
          <div className="space-y-2 rounded-md border border-gray-200 bg-gray-50 p-3">
            <div className="text-xs font-medium text-gray-500">输入上下文</div>
            <label className="flex items-center gap-2 text-sm text-gray-700">
              <input
                type="checkbox"
                className="h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                checked={includePreviousChapterInPolish}
                onChange={(event) =>
                  setIncludePreviousChapterInPolish(event.target.checked)
                }
                disabled={polishing}
              />
              前一章节与摘要
            </label>
            <label className="flex items-center gap-2 text-sm text-gray-700">
              <input
                type="checkbox"
                className="h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                checked={includeNextChapterInPolish}
                onChange={(event) =>
                  setIncludeNextChapterInPolish(event.target.checked)
                }
                disabled={polishing}
              />
              后一章节与摘要
            </label>
          </div>
          <div className="flex justify-end gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setShowPolishModal(false)}
              disabled={polishing}
            >
              取消
            </Button>
            <Button
              size="sm"
              onClick={handleAIPolish}
              disabled={polishing || !editContent.trim() || !polishSuggestions.trim()}
            >
              {polishing ? (
                <Loader2 className="mr-1 h-4 w-4 animate-spin" />
              ) : (
                <Sparkles className="mr-1 h-4 w-4" />
              )}
              {polishing ? '打磨中...' : '开始打磨'}
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  )
}
