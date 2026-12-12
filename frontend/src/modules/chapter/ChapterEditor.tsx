import React, { useCallback, useEffect, useRef, useState } from 'react'
import { useParams } from 'react-router-dom'
import { useEditor, EditorContent } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import { RichChapterTools } from '@/features/reading/RichChapterTools'
import { readLocal, writeLocal } from '@/features/reading/highlights'
import { trackChapterWrite, waitForChapterWrites } from './chapterSynchronization'
import { registerVoiceEditor } from '@/features/voice/voiceTargets'
import { candidateRange, plainTextParagraphs, requiresSelection } from '@/features/writing/assist'
import type { AssistAction, AssistSnapshot } from '@/features/writing/assist'
import type { TextHighlight } from '@/features/reading/highlights'
import type { Chapter } from '@/types'
import { Button } from '@/components/ui/Button'
import { ThinkingDepthSelect } from '@/components/ThinkingDepthSelect'
import { useThinkingDepth } from '@/features/writing/useThinkingDepth'
import { chapterApi, getActiveLLMConfigId } from '@/services/api'
import { Sparkles, Save, X } from 'lucide-react'

type SaveDraft = { content: string; word_count: number }
type Candidate = { snapshot: AssistSnapshot; source: string; content: string; sources: string[] }

const actionLabels: Record<AssistAction, string> = {
  continue: '续写', rewrite: '改写', polish: '润色', expand: '扩写', summarize: '摘要', dialogue: '对话',
}

export const ChapterEditor: React.FC = () => {
  const { projectId, chapterId } = useParams<{ projectId: string; chapterId: string }>()
  if (!projectId || !chapterId) {
    return <div className="flex h-full items-center justify-center text-gray-500">请从大纲中选择章节</div>
  }
  // Give each chapter its own editor and async lifecycle; old requests cannot edit the next chapter.
  return <ChapterEditorSession key={`${projectId}:${chapterId}`} projectId={projectId} chapterId={chapterId} />
}

function ChapterEditorSession({ projectId, chapterId }: { projectId: string; chapterId: string }) {
  const depth = useThinkingDepth()
  const [chapter, setChapter] = useState<{ title: string; highlights: TextHighlight[] } | null>(null)
  const [showAi, setShowAi] = useState(false)
  const [aiAction, setAiAction] = useState<AssistAction>('continue')
  const [instructions, setInstructions] = useState('')
  const [includeStoryContext, setIncludeStoryContext] = useState(true)
  const [candidate, setCandidate] = useState<Candidate | null>(null)
  const [generating, setGenerating] = useState(false)
  const [accepting, setAccepting] = useState(false)
  const [aiError, setAiError] = useState('')
  const [saving, setSaving] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [loadError, setLoadError] = useState('')
  const [wordCount, setWordCount] = useState(0)
  const [documentSnapshot, setDocumentSnapshot] = useState('')
  const mounted = useRef(true)
  const loaded = useRef(false)
  const requestId = useRef(0)
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pendingSave = useRef<SaveDraft | null>(null)
  const saveQueue = useRef<Promise<void>>(Promise.resolve())
  const saveSequence = useRef(0)
  const draftKey = `nforge:chapter-draft:${projectId}:${chapterId}`
  const backedUpContent = useRef<string | null>(null)

  const flushSave = useCallback((): Promise<void> => {
    if (saveTimer.current) clearTimeout(saveTimer.current)
    saveTimer.current = null
    const draft = pendingSave.current
    if (!draft) return saveQueue.current
    pendingSave.current = null
    const sequence = ++saveSequence.current
    // Serialize writes, so a slow earlier autosave cannot overwrite a newer edit.
    const task = saveQueue.current.catch(() => undefined).then(async () => {
      if (mounted.current) { setSaving(true); setSaveError('') }
      try {
        await chapterApi.update(projectId, chapterId, draft)
        if (backedUpContent.current !== null && readLocal(draftKey, null) === backedUpContent.current) {
          try { localStorage.removeItem(draftKey) } catch { /* A later reopen can retry. */ }
          backedUpContent.current = null
        }
        if (mounted.current && sequence === saveSequence.current && !pendingSave.current) setDirty(false)
      } catch (error) {
        if (mounted.current) setSaveError('保存失败，请重试')
        if (!pendingSave.current && sequence === saveSequence.current) {
          pendingSave.current = draft
          if (writeLocal(draftKey, draft.content)) backedUpContent.current = draft.content
        }
        throw error
      } finally {
        if (mounted.current && sequence === saveSequence.current) setSaving(false)
      }
    })
    saveQueue.current = trackChapterWrite(projectId, chapterId, task)
    return task
  }, [projectId, chapterId, draftKey])

  const editor = useEditor({
    extensions: [StarterKit],
    content: '',
    editable: false,
    onUpdate: ({ editor: current }) => {
      if (!loaded.current) return
      const length = current.getText().length
      setWordCount(length)
      setDocumentSnapshot(JSON.stringify(current.getJSON()))
      setDirty(true)
      pendingSave.current = { content: current.getHTML(), word_count: length }
      if (saveTimer.current) clearTimeout(saveTimer.current)
      saveTimer.current = setTimeout(() => { void flushSave().catch(() => undefined) }, 1200)
    },
  })

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      requestId.current += 1
      // Flush to the chapter captured by this session, never the newly opened chapter.
      void flushSave().catch(() => undefined)
    }
  }, [flushSave])

  useEffect(() => {
    if (!editor) return
    let active = true
    void (async () => {
      await waitForChapterWrites(projectId, chapterId)
      if (!active) return
      const data = await chapterApi.get(projectId, chapterId)
      if (!active) return
      const current = data as unknown as Chapter
      const draft = readLocal<string | null>(draftKey, null)
      backedUpContent.current = draft
      editor.commands.setContent(draft ?? current.content ?? '', { emitUpdate: false })
      editor.setEditable(true)
      loaded.current = true
      setChapter({ title: current.title, highlights: current.highlights || [] })
      setWordCount(editor.getText().length)
      setDocumentSnapshot(JSON.stringify(editor.getJSON()))
      if (draft !== null) {
        pendingSave.current = { content: draft, word_count: editor.getText().length }
        setDirty(true)
        void flushSave().catch(() => undefined)
      }
    })().catch(() => { if (active) setLoadError('章节加载失败，请重新打开章节。') })
    return () => { active = false }
  }, [projectId, chapterId, editor, draftKey, flushSave])

  useEffect(() => {
    if (editor && chapter) return registerVoiceEditor(editor)
  }, [editor, chapter])

  const handleAiAssist = async () => {
    if (!editor || !loaded.current || generating || accepting) return
    setAiError('')
    const { from, to, empty } = editor.state.selection
    const selection = empty ? undefined : editor.state.doc.textBetween(from, to, '\n\n')
    if (requiresSelection(aiAction) && !selection?.trim()) {
      setAiError('请先在正文中选中需要修改的文本。')
      return
    }
    const documentContent = editor.getText()
    if (!documentContent.trim() && !instructions.trim()) {
      setAiError('请先输入正文或创作要求。')
      return
    }
    const snapshot: AssistSnapshot = {
      chapterId, action: aiAction, from, to,
      end: Math.max(1, editor.state.doc.content.size - 1),
      document: JSON.stringify(editor.getJSON()),
    }
    const currentRequest = ++requestId.current
    setCandidate(null)
    setGenerating(true)
    try {
      const cfgId = await getActiveLLMConfigId()
      if (!mounted.current || requestId.current !== currentRequest) return
      if (!cfgId) throw new Error('请先在模型设置中配置并启用 LLM。')
      const result = await chapterApi.aiAssist(projectId, cfgId, chapterId, aiAction, aiAction === 'continue' ? undefined : selection, undefined, {
        document_content: documentContent,
        instructions: instructions.trim(),
        include_story_context: includeStoryContext,
      }, depth.value) as unknown as { content: string; context_sources?: string[] }
      if (!mounted.current || requestId.current !== currentRequest) return
      if (!result.content?.trim()) throw new Error('AI 未返回内容，请调整要求后重试。')
      setCandidate({ snapshot, source: aiAction === 'continue' ? documentContent : selection || documentContent, content: result.content, sources: result.context_sources || [] })
    } catch (error) {
      if (mounted.current && requestId.current === currentRequest) {
        setAiError(error instanceof Error ? error.message : '生成失败，请重试。')
      }
    } finally {
      if (mounted.current && requestId.current === currentRequest) setGenerating(false)
    }
  }

  const handleAccept = async () => {
    if (!editor || !candidate || accepting) return
    setAiError('')
    setAccepting(true)
    try {
      candidateRange(candidate.snapshot, chapterId, JSON.stringify(editor.getJSON()))
      await flushSave()
      if (!mounted.current || editor.isDestroyed) return
      candidateRange(candidate.snapshot, chapterId, JSON.stringify(editor.getJSON()))
      await chapterApi.createVersion(projectId, chapterId, `采纳 AI ${actionLabels[candidate.snapshot.action]}前的正文`)
      if (!mounted.current || editor.isDestroyed) return
      const range = candidateRange(candidate.snapshot, chapterId, JSON.stringify(editor.getJSON()))
      const applied = editor.chain().focus().insertContentAt(range, plainTextParagraphs(candidate.content)).run()
      if (!applied) throw new Error('无法应用到原位置，请重新选择文本。')
      setCandidate(null)
      await flushSave()
    } catch (error) {
      if (mounted.current) setAiError(error instanceof Error ? error.message : '采纳失败，请重试。')
    } finally {
      if (mounted.current) setAccepting(false)
    }
  }

  const staleCandidate = !!candidate && candidate.snapshot.document !== documentSnapshot
  const candidateAction = candidate?.snapshot.action

  return (
    <div className="chapter-desk flex h-full min-w-0">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2">
          <div className="flex items-center gap-4 text-sm text-gray-500" aria-live="polite">
            <span className="font-medium text-gray-700">{chapter?.title || '加载中...'}</span>
            <span>{wordCount} 字</span>
            <span>{saveError || (saving ? '保存中...' : dirty ? '待保存' : chapter ? '已保存' : '')}</span>
            {saveError && <Button size="sm" variant="outline" onClick={() => { void flushSave().catch(() => undefined) }}>重试保存</Button>}
          </div>
          <Button variant="ghost" size="sm" onClick={() => setShowAi(!showAi)}>
            <Sparkles className="mr-1 h-4 w-4" /> AI 助手
          </Button>
        </div>
        {loadError && <p role="alert" className="p-4 text-sm text-red-600">{loadError}</p>}
        {chapter && <RichChapterTools editor={editor} projectId={projectId} chapterId={chapterId} ready initialMarks={chapter.highlights} />}
        <div className="mx-auto w-full max-w-4xl flex-1 overflow-auto p-8">
          <EditorContent editor={editor} className="prose prose-lg max-w-none" />
        </div>
      </div>
      {showAi && (
        <aside className="w-80 shrink-0 overflow-auto border-l p-4" aria-label="AI 写作助手">
          <h3 className="mb-3 font-semibold">AI 助手</h3>
          <div className="mb-3 flex flex-wrap gap-2">
            {Object.entries(actionLabels).map(([key, label]) => (
              <Button key={key} variant={aiAction === key ? 'default' : 'outline'} size="sm"
                disabled={generating || accepting} onClick={() => setAiAction(key as AssistAction)}>{label}</Button>
            ))}
          </div>
          <p className="mb-3 text-xs text-gray-500">
            {requiresSelection(aiAction) ? '选中要修改的段落，生成后对照原文采纳。' : aiAction === 'continue' ? '读取当前正文，采纳后追加到本章末尾。' : aiAction === 'summarize' ? '提炼选区或本章摘要，作为参考展示。' : '根据选区或正文创作对白，采纳后插入原光标或选区末尾。'}
          </p>
          <label className="mb-3 block text-sm">
            本次要求
            <textarea className="mt-1 w-full rounded border p-2" rows={3} value={instructions}
              disabled={generating || accepting} onChange={(event) => setInstructions(event.target.value)}
              placeholder="例如：保留人物口吻，减少重复心理描写" />
          </label>
          <div className="mb-3">
            <ThinkingDepthSelect depth={depth} disabled={generating || accepting} />
          </div>
          <label className="mb-2 flex items-center gap-2 text-sm">
            <input type="checkbox" checked={includeStoryContext} disabled={generating || accepting}
              onChange={(event) => setIncludeStoryContext(event.target.checked)} />参考故事设定
          </label>
          <p className="mb-3 text-xs text-gray-500">使用当前编辑内容。建议预览后由你采纳；采纳前自动保存正文版本。</p>
          <Button onClick={handleAiAssist} disabled={!chapter || generating || accepting} className="mb-3 w-full">
            <Sparkles className="mr-2 h-4 w-4" />{generating ? '正在生成…' : '生成建议'}
          </Button>
          {aiError && <p role="alert" className="mb-3 text-sm text-red-600">{aiError}</p>}
          {candidate && (
            <div className="space-y-3">
              <details className="rounded border p-2 text-sm">
                <summary className="cursor-pointer">本次原文</summary>
                <div className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap">{candidate.source || '（空白正文）'}</div>
              </details>
              <div className="rounded-md bg-gray-50 p-3 text-sm">
                <p className="mb-2 font-medium">{candidateAction && actionLabels[candidateAction]}{candidateAction === 'summarize' ? '参考' : '建议'}</p>
                <div className="whitespace-pre-wrap">{candidate.content}</div>
              </div>
              {candidate.sources.length > 0 && <p className="text-xs text-gray-500">参考来源：{candidate.sources.join('、')}</p>}
              {staleCandidate && <p role="status" className="text-sm text-amber-700">正文已变化，请重新生成建议后再采纳。</p>}
              {candidateAction !== 'summarize' && <Button onClick={handleAccept} size="sm" className="w-full" disabled={staleCandidate || accepting}>
                <Save className="mr-1 h-4 w-4" />{accepting ? '正在保存…' : candidateAction && requiresSelection(candidateAction) ? '采纳并替换原选区' : candidateAction === 'continue' ? '采纳并追加到章末' : '采纳并插入原位置'}
              </Button>}
              <Button variant="outline" size="sm" className="w-full" disabled={accepting} onClick={() => { setCandidate(null); setAiError('') }}>
                <X className="mr-1 h-4 w-4" />{candidateAction === 'summarize' ? '关闭参考' : '放弃建议'}
              </Button>
            </div>
          )}
        </aside>
      )}
    </div>
  )
}
