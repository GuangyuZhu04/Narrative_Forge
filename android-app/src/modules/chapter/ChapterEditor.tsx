import React, { useCallback, useEffect, useRef, useState } from 'react'
import { useLocation, useParams } from 'react-router-dom'
import { useEditor, EditorContent } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import { RichChapterTools } from '@/features/reading/RichChapterTools'
import { registerVoiceEditor } from '@/features/voice/voiceTargets'
import { candidateRange, plainTextParagraphs, requiresSelection } from '@/features/writing/assist'
import type { AssistAction, AssistSnapshot } from '@/features/writing/assist'
import type { TextHighlight } from '@/features/reading/highlights'
import type { Chapter } from '@/types'
import { Button } from '@/components/ui/Button'
import { ThinkingDepthSelect } from '@/components/ThinkingDepthSelect'
import { useThinkingDepth } from '@/features/writing/useThinkingDepth'
import { Modal } from '@/components/ui/Modal'
import { readDeviceDraft, saveDeviceDraft, clearDeviceDraft } from '@/components/ui/ModuleNavigation'
import { chapterApi, getActiveLLMConfigId } from '@/services/api'
import { trackChapterWrite, waitForChapterWrites } from './chapterSynchronization'
import { Sparkles, Save, History, Loader2 } from 'lucide-react'

type SaveItem = { projectId: string; chapterId: string; content: string; wordCount: number }
type Version = { id: string; version_number: number; content: string; word_count: number; change_summary: string | null }
type Candidate = { snapshot: AssistSnapshot; source: string; content: string; sources: string[] }
const draftKey = (projectId: string, chapterId: string) => `rich-chapter-draft:${projectId}:${chapterId}`
const actionLabels: Record<AssistAction, string> = {
  continue: '续写', rewrite: '改写', polish: '润色', expand: '扩写', summarize: '摘要', dialogue: '对话',
}

export const ChapterEditor: React.FC = () => {
  const depth = useThinkingDepth()
  const { projectId, chapterId } = useParams<{ projectId: string; chapterId: string }>()
  const { pathname } = useLocation()
  const isActive = pathname === `/projects/${projectId}/chapters/${chapterId}`
  const [title, setTitle] = useState('加载中…')
  const [initialMarks, setInitialMarks] = useState<TextHighlight[]>([])
  const [loaded, setLoaded] = useState(false)
  const [showAi, setShowAi] = useState(false)
  const [candidate, setCandidate] = useState<Candidate | null>(null)
  const [aiAction, setAiAction] = useState<AssistAction>('continue')
  const [instructions, setInstructions] = useState('')
  const [includeStoryContext, setIncludeStoryContext] = useState(true)
  const [accepting, setAccepting] = useState(false)
  const [aiError, setAiError] = useState('')
  const [documentSnapshot, setDocumentSnapshot] = useState('')
  const [aiBusy, setAiBusy] = useState(false)
  const [saving, setSaving] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [wordCount, setWordCount] = useState(0)
  const [error, setError] = useState('')
  const [showVersions, setShowVersions] = useState(false)
  const [versions, setVersions] = useState<Version[]>([])
  const [versionBusy, setVersionBusy] = useState(false)
  const pending = useRef<SaveItem | null>(null)
  const queue = useRef<Promise<void>>(Promise.resolve())
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const loadedFor = useRef('')
  const revision = useRef(0)
  const requestId = useRef(0)
  const aiBusyRef = useRef(aiBusy)
  aiBusyRef.current = aiBusy || accepting

  useEffect(() => {
    // Mobile keeps inactive workspaces mounted. Invalidate suggestions when their route changes.
    requestId.current += 1
    setCandidate(null)
    setAiBusy(false)
    setAccepting(false)
    setAiError('')
    return () => { requestId.current += 1 }
  }, [projectId, chapterId, isActive])

  const flush = useCallback(async () => {
    if (timer.current) { clearTimeout(timer.current); timer.current = null }
    const item = pending.current
    pending.current = null
    if (!item) return queue.current.then(() => true, () => false)
    const task = queue.current.catch(() => {}).then(async () => {
      setSaving(true)
      try {
        await chapterApi.update(item.projectId, item.chapterId, { content: item.content, word_count: item.wordCount })
        clearDeviceDraft(draftKey(item.projectId, item.chapterId), item.content)
        if (!pending.current) setDirty(false)
        setError('')
      } catch {
        setError('保存失败，草稿仍保留在本机。请点保存重试。')
        throw new Error('save failed')
      } finally { setSaving(false) }
    })
    queue.current = trackChapterWrite(item.projectId, item.chapterId, task)
    return task.then(() => true, () => false)
  }, [])

  const editor = useEditor({
    extensions: [StarterKit],
    content: '',
    editable: false,
    editorProps: { attributes: { 'aria-label': '章节富文本正文', class: 'outline-none min-h-full', spellcheck: 'false' } },
    onUpdate: ({ editor: current }) => {
      if (!projectId || !chapterId) return
      revision.current += 1
      const content = current.getHTML()
      const count = current.getText().length
      setWordCount(count)
      setDocumentSnapshot(JSON.stringify(current.getJSON()))
      setDirty(true)
      if (!saveDeviceDraft(draftKey(projectId, chapterId), content)) setError('本机草稿空间不足，请立即保存。')
      pending.current = { projectId, chapterId, content, wordCount: count }
      if (timer.current) clearTimeout(timer.current)
      timer.current = setTimeout(() => void flush(), 1200)
    },
  }, [projectId, chapterId])

  useEffect(() => { editor?.setEditable(loaded, false) }, [editor, loaded])

  useEffect(() => {
    if (editor && loaded && isActive) return registerVoiceEditor(editor)
  }, [editor, loaded, isActive])

  useEffect(() => {
    if (!projectId || !chapterId || !editor || !isActive) return
    let active = true
    const key = draftKey(projectId, chapterId)
    const alreadyLoaded = loadedFor.current === key
    const initialRevision = revision.current
    if (!alreadyLoaded) { setLoaded(false); setError('') }
    const canRefresh = () => active && !aiBusyRef.current && !pending.current &&
      revision.current === initialRevision &&
      (!alreadyLoaded || (readDeviceDraft(key) === null &&
        readDeviceDraft(`novel-draft:${projectId}:${chapterId}`) === null))
    void (async () => {
      await waitForChapterWrites(projectId, chapterId)
      if (!canRefresh()) return
      const response = await chapterApi.get(projectId, chapterId)
      if (!canRefresh()) return
      const chapter = response as unknown as Chapter
      const draft = readDeviceDraft(key)
      editor.commands.setContent(draft ?? chapter.content ?? '', { emitUpdate: false })
      loadedFor.current = key
      setTitle(chapter.title)
      setInitialMarks(chapter.highlights || [])
      setWordCount(editor.getText().length)
      setDocumentSnapshot(JSON.stringify(editor.getJSON()))
      setLoaded(true)
      setDirty(draft !== null)
      if (draft !== null && !alreadyLoaded) {
        pending.current = { projectId, chapterId, content: draft, wordCount: editor.getText().length }
        void flush()
      }
    })().catch(() => { if (active) setError('章节加载失败，当前草稿仍保留，请返回后重试。') })
    return () => { active = false; void flush() }
  }, [projectId, chapterId, editor, flush, isActive])

  useEffect(() => {
    const save = () => { if (document.visibilityState === 'hidden') void flush() }
    document.addEventListener('visibilitychange', save)
    window.addEventListener('pagehide', flush)
    return () => { document.removeEventListener('visibilitychange', save); window.removeEventListener('pagehide', flush); void flush() }
  }, [flush])

  const saveNow = async () => {
    if (!editor || !projectId || !chapterId || !loaded) return false
    const content = editor.getHTML()
    saveDeviceDraft(draftKey(projectId, chapterId), content)
    pending.current = { projectId, chapterId, content, wordCount: editor.getText().length }
    return flush()
  }

  const handleAiAssist = async () => {
    if (!projectId || !chapterId || !editor || !loaded || !isActive || aiBusy || accepting) return
    setAiError('')
    const { from, to, empty } = editor.state.selection
    const selection = empty ? undefined : editor.state.doc.textBetween(from, to, '\n\n')
    if (requiresSelection(aiAction) && !selection?.trim()) {
      setAiError('请先关闭助手，在正文中选中需要修改的文本。')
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
    const isCurrent = () => currentRequest === requestId.current && !editor.isDestroyed
    setCandidate(null)
    setAiBusy(true)
    try {
      const cfgId = await getActiveLLMConfigId()
      if (!isCurrent()) return
      if (!cfgId) throw new Error('请先在设置中配置 AI 模型。')
      const result = await chapterApi.aiAssist(projectId, cfgId, chapterId, aiAction, aiAction === 'continue' ? undefined : selection, undefined, {
        document_content: documentContent,
        instructions: instructions.trim(),
        include_story_context: includeStoryContext,
      }, depth.value) as unknown as { content: string; context_sources?: string[] }
      if (!isCurrent()) return
      if (!result.content?.trim()) throw new Error('AI 未返回内容，请调整要求后重试。')
      setCandidate({ snapshot, source: aiAction === 'continue' ? documentContent : selection || documentContent, content: result.content, sources: result.context_sources || [] })
    } catch (caught) {
      if (isCurrent()) setAiError(caught instanceof Error ? caught.message : 'AI 请求未完成，请检查网络和模型配置后重试。')
    } finally { if (isCurrent()) setAiBusy(false) }
  }

  const handleAccept = async () => {
    if (!projectId || !chapterId || !editor || !candidate || !isActive || accepting || aiBusy) return
    const currentRequest = requestId.current
    const isCurrent = () => currentRequest === requestId.current && !editor.isDestroyed
    setAiError('')
    setAccepting(true)
    try {
      candidateRange(candidate.snapshot, chapterId, JSON.stringify(editor.getJSON()))
      if (!(await saveNow())) throw new Error('请先重试保存正文，再采纳建议。')
      if (!isCurrent()) return
      candidateRange(candidate.snapshot, chapterId, JSON.stringify(editor.getJSON()))
      await chapterApi.createVersion(projectId, chapterId, `采纳 AI ${actionLabels[candidate.snapshot.action]}前的正文`)
      if (!isCurrent()) return
      const range = candidateRange(candidate.snapshot, chapterId, JSON.stringify(editor.getJSON()))
      if (!editor.chain().focus().insertContentAt(range, plainTextParagraphs(candidate.content)).run()) {
        throw new Error('无法应用到原位置，请重新选择文本。')
      }
      setCandidate(null)
      if (!(await saveNow())) throw new Error('建议已保留在本机草稿，请重试保存。')
      if (isCurrent()) setShowAi(false)
    } catch (caught) {
      if (isCurrent()) setAiError(caught instanceof Error ? caught.message : '采纳失败，请重试。')
    } finally { if (isCurrent()) setAccepting(false) }
  }

  const loadVersions = async () => {
    if (!projectId || !chapterId) return
    setShowVersions(true)
    setVersionBusy(true)
    try {
      const response = await chapterApi.getVersions(projectId, chapterId) as unknown as { data: Version[] }
      setVersions(response.data || [])
    } catch { setError('版本记录加载失败。') }
    finally { setVersionBusy(false) }
  }

  if (!projectId || !chapterId) return <div className="p-6 text-gray-500">请从大纲中选择章节。</div>
  const staleCandidate = !!candidate && candidate.snapshot.document !== documentSnapshot
  const candidateAction = candidate?.snapshot.action
  return (
    <div className="chapter-mobile flex h-full min-h-0 flex-col">
      <div className="novel-editor-toolbar flex items-center justify-between border-b px-4 py-2">
        <div className="flex items-center gap-3 text-sm text-gray-500">
          <span className="font-medium text-gray-800">{title}</span><span>{wordCount} 字</span>
          <span>{saving ? '保存中…' : dirty ? '本机草稿' : loaded ? '已保存到本机' : ''}</span>
        </div>
        <div className="flex gap-2">
          <Button variant="ghost" size="sm" disabled={!loaded} onClick={() => void saveNow()}><Save className="mr-1 h-4 w-4" />保存</Button>
          <Button variant="ghost" size="sm" disabled={!loaded} onClick={() => setShowAi(true)}><Sparkles className="mr-1 h-4 w-4" />AI 助手</Button>
          <Button variant="ghost" size="sm" disabled={!loaded} onClick={() => void loadVersions()}><History className="mr-1 h-4 w-4" />版本</Button>
        </div>
      </div>
      {error && <p role="status" className="bg-amber-50 px-4 py-2 text-sm text-amber-900">{error}</p>}
      {loaded && <RichChapterTools editor={editor} projectId={projectId} chapterId={chapterId} ready initialMarks={initialMarks} />}
      <div className="novel-manuscript min-h-0 flex-1 overflow-auto">
        <EditorContent editor={editor} className="prose prose-lg mx-auto min-h-full max-w-4xl p-5 sm:p-8" />
      </div>
      <Modal open={showAi} onClose={() => setShowAi(false)} title="AI 写作助手">
        <div className="mb-4 flex flex-wrap gap-2">{Object.entries(actionLabels).map(([key, label]) =>
          <Button key={key} disabled={aiBusy || accepting} variant={aiAction === key ? 'default' : 'outline'} onClick={() => setAiAction(key as AssistAction)}>{label}</Button>,
        )}</div>
        <p className="mb-3 text-sm text-gray-500">{requiresSelection(aiAction) ? '先在正文中选中片段，生成后对照原文采纳。' : aiAction === 'continue' ? '读取当前正文，采纳后追加到本章末尾。' : aiAction === 'summarize' ? '提炼选区或本章摘要，仅供参考。' : '对白采纳后插入原光标或选区末尾。'}</p>
        <label className="mb-3 block text-sm">本次要求
          <textarea rows={3} className="mt-1 w-full rounded border p-3" value={instructions} disabled={aiBusy || accepting}
            onChange={(event) => setInstructions(event.target.value)} placeholder="例如：保留人物口吻，减少重复心理描写" />
        </label>
        <div className="mb-3">
          <ThinkingDepthSelect depth={depth} disabled={aiBusy || accepting} />
        </div>
        <label className="mb-3 flex min-h-11 items-center gap-2 text-sm">
          <input type="checkbox" checked={includeStoryContext} disabled={aiBusy || accepting} onChange={(event) => setIncludeStoryContext(event.target.checked)} />参考故事设定
        </label>
        <p className="mb-3 text-xs text-gray-500">使用当前编辑内容；采纳前自动保存正文版本。</p>
        <Button onClick={() => void handleAiAssist()} disabled={aiBusy || accepting} className="w-full">
          {aiBusy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}{aiBusy ? '正在创作…' : '开始生成'}</Button>
        {aiError && <p role="alert" className="mt-3 text-sm text-amber-800">{aiError}</p>}
        {candidate && <div className="mt-4 space-y-3">
          <details className="rounded border p-3 text-sm"><summary className="min-h-11 cursor-pointer py-2">本次原文</summary>
            <p className="max-h-48 overflow-auto whitespace-pre-wrap">{candidate.source || '（空白正文）'}</p>
          </details>
          <p className="text-sm font-medium">{candidateAction && actionLabels[candidateAction]}{candidateAction === 'summarize' ? '参考' : '建议'}</p>
          <p className="whitespace-pre-wrap rounded-xl bg-gray-50 p-4 text-base leading-7">{candidate.content}</p>
          {candidate.sources.length > 0 && <p className="text-xs text-gray-500">参考来源：{candidate.sources.join('、')}</p>}
          {staleCandidate && <p role="status" className="text-sm text-amber-800">正文已变化，请重新生成建议后再采纳。</p>}
          {candidateAction !== 'summarize' && <Button className="w-full" disabled={staleCandidate || accepting} onClick={() => void handleAccept()}>
            {accepting ? '正在保存…' : candidateAction && requiresSelection(candidateAction) ? '采纳并替换原选区' : candidateAction === 'continue' ? '采纳并追加到章末' : '采纳并插入原位置'}
          </Button>}
          <Button variant="outline" className="w-full" disabled={accepting} onClick={() => { setCandidate(null); setAiError('') }}>{candidateAction === 'summarize' ? '关闭参考' : '放弃建议'}</Button>
        </div>}
      </Modal>
      <Modal open={showVersions} onClose={() => setShowVersions(false)} title="章节版本">
        <Button variant="outline" disabled={versionBusy} onClick={async () => {
          setVersionBusy(true)
          try { if (!(await saveNow())) return; await chapterApi.createVersion(projectId, chapterId, '手动保存'); await loadVersions() }
          catch { setError('保存版本失败。') }
          finally { setVersionBusy(false) }
        }}>保存当前版本</Button>
        {error && <p role="alert" className="mt-3 text-sm text-amber-800">{error}</p>}
        {versionBusy && <p className="mt-3 text-sm text-gray-500">读取版本…</p>}
        {!versionBusy && !versions.length && <p className="mt-3 text-sm text-gray-500">还没有历史版本。</p>}
        <div className="mt-4 space-y-3">{versions.map((version) => <details key={version.id} className="rounded-xl border p-3">
          <summary className="min-h-11 cursor-pointer py-2 text-sm font-medium">版本 {version.version_number} · {version.word_count} 字 · {version.change_summary || '章节快照'}</summary>
          <div className="max-h-72 overflow-auto whitespace-pre-wrap break-words text-sm leading-6">{version.content}</div>
        </details>)}</div>
      </Modal>
    </div>
  )
}
