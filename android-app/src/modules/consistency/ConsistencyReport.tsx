import React, { useEffect, useState } from 'react'
import { useLocation, useParams } from 'react-router-dom'
import { analysisApi, getActiveLLMConfigId } from '@/services/api'
import { Button } from '@/components/ui/Button'
import { ThinkingDepthSelect } from '@/components/ThinkingDepthSelect'
import { useThinkingDepth } from '@/features/writing/useThinkingDepth'
import { Shield, AlertTriangle, CheckCircle } from 'lucide-react'
import { isAxiosError } from 'axios'
import { PrerequisiteChapterPicker, type PrerequisiteChapter } from '@/modules/novel/PrerequisiteChapterPicker'
import type { ChapterGenerationContext, ChapterReferenceSnapshot, ConsistencyAnalysisContext } from '@/types'

interface ReportItem {
  id: string
  project_id: string
  chapter_id: string | null
  chapter_title: string | null
  analysis_type: string
  status: string
  issues: Record<string, unknown>[] | null
  suggestions: unknown[] | null
  score: number | null
  created_at: string
  analysis_context: ConsistencyAnalysisContext | null
}

interface ReferenceContext {
  chapter_id: string
  generation_context: ChapterGenerationContext | null
  reference_chapters: PrerequisiteChapter[]
  reference_chapter_ids: string[]
  unavailable_generation_chapters: Array<ChapterReferenceSnapshot & { reason: string }>
}

const chapterNames = (chapters: ChapterReferenceSnapshot[]) => chapters.map((chapter) =>
  chapter.volume_title ? `${chapter.volume_title} / ${chapter.title}` : chapter.title
).join('、')

const GenerationRecord = ({ record }: { record: ChapterGenerationContext | null }) => (
  <div className="space-y-1 text-xs leading-relaxed text-gray-600">
    <p className="font-medium">生成时选中的章节</p>
    {record ? (
      <>
        <p>{record.prerequisite_chapters.length ? chapterNames(record.prerequisite_chapters) : '生成时未选择前置章节'}</p>
        <p className="text-gray-400">最近一次 AI 生成：{new Date(record.generated_at).toLocaleString()}</p>
      </>
    ) : <p>暂无生成参考记录；旧章节或尚未通过 AI 编写生成的章节可手动选择参考。</p>}
  </div>
)

const requestError = (error: unknown, fallback: string) =>
  isAxiosError(error) && typeof error.response?.data?.detail === 'string'
    ? error.response.data.detail : fallback

interface ChapterItem {
  id: string
  outline_node_id: string
  title: string
  summary: string | null
  volume_title: string | null
  sort_order: number
}

const ANALYSIS_DIMENSIONS = [
  'character_personality',
  'plot_consistency',
  'plot_continuity',
  'content_consistency',
]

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
  if (field === null || field === undefined) return null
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

export const ConsistencyReport: React.FC = () => {
  const depth = useThinkingDepth()
  const { projectId } = useParams<{ projectId: string }>()
  const location = useLocation()
  const [reports, setReports] = useState<ReportItem[]>([])
  const [chapters, setChapters] = useState<ChapterItem[]>([])
  const [selectedChapter, setSelectedChapter] = useState<string>('')
  const [analyzing, setAnalyzing] = useState(false)
  const [referenceContext, setReferenceContext] = useState<ReferenceContext | null>(null)
  const [selectedReferenceIds, setSelectedReferenceIds] = useState<string[]>([])
  const [contextLoadedFor, setContextLoadedFor] = useState('')
  const [contextRevision, setContextRevision] = useState(0)
  const [error, setError] = useState('')
  const contextKey = `${projectId}:${selectedChapter}:${contextRevision}`
  const contextLoading = !!selectedChapter && contextLoadedFor !== contextKey
  const isActive = projectId
    ? location.pathname === `/projects/${projectId}/consistency`
    : false

  const fetchReports = async (chapterId = selectedChapter) => {
    if (!projectId) return
    const result = (await analysisApi.getReports(
      projectId,
      chapterId || undefined
    )) as unknown as { data: ReportItem[] }
    setReports(result.data || [])
  }

  useEffect(() => {
    if (!projectId || !isActive) return
    let cancelled = false

    const loadChapters = async () => {
      const chaptersResult = (await analysisApi.getChapters(projectId)) as unknown as {
        data: ChapterItem[]
      }

      if (!cancelled) {
        const availableChapters = chaptersResult.data || []
        setChapters(availableChapters)
        setSelectedChapter((current) =>
          current && availableChapters.some((chapter) => chapter.id === current)
            ? current
            : ''
        )
      }
    }

    void loadChapters().catch(() => {
      if (!cancelled) setError('加载章节失败，请重试')
    })
    return () => {
      cancelled = true
    }
  }, [projectId, isActive])

  useEffect(() => {
    if (!projectId || !isActive) return
    let cancelled = false

    const loadReports = async () => {
      const result = (await analysisApi.getReports(
        projectId,
        selectedChapter || undefined
      )) as unknown as { data: ReportItem[] }
      if (!cancelled) {
        setReports(result.data || [])
      }
    }

    void loadReports().catch(() => {
      if (!cancelled) setError('加载分析报告失败，请重试')
    })
    return () => {
      cancelled = true
    }
  }, [projectId, selectedChapter, isActive])

  useEffect(() => {
    if (!projectId || !selectedChapter || !isActive) return
    let cancelled = false
    void analysisApi.getReferenceContext(projectId, selectedChapter).then((result) => {
      if (cancelled) return
      setError('')
      const context = result as unknown as ReferenceContext
      setReferenceContext(context)
      setSelectedReferenceIds(context.reference_chapter_ids)
    }).catch((error: unknown) => {
      if (!cancelled) {
        setReferenceContext(null)
        setError(requestError(error, '加载参考章节失败，请刷新重试'))
      }
    }).finally(() => {
      if (!cancelled) setContextLoadedFor(contextKey)
    })
    return () => { cancelled = true }
  }, [projectId, selectedChapter, isActive, contextKey])

  const handleAnalyze = async () => {
    if (!projectId || !selectedChapter || referenceContext?.chapter_id !== selectedChapter) return
    setAnalyzing(true)
    setError('')
    try {
      const cfgId = await getActiveLLMConfigId()
      if (!cfgId) {
        setError('请先配置并启用 LLM')
        return
      }
      await analysisApi.analyze(projectId, cfgId, selectedChapter, ANALYSIS_DIMENSIONS, selectedReferenceIds, depth.value)
      await fetchReports()
    } catch (error) {
      setError(requestError(error, '一致性分析失败，请稍后重试'))
    } finally {
      setAnalyzing(false)
    }
  }

  if (!projectId) {
    return (
      <div className="flex h-full items-center justify-center text-gray-500">
        请先选择项目
      </div>
    )
  }

  return (
    <div className="analysis-mobile flex h-full min-h-0 flex-col">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b p-4">
        <h2 className="text-lg font-semibold">一致性分析</h2>
        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
          <select
            className="min-w-32 max-w-full rounded-md border px-3 py-1.5 text-sm"
            value={selectedChapter}
            aria-label="待分析章节"
            disabled={analyzing}
            onChange={(e) => {
              setSelectedChapter(e.target.value)
              setReferenceContext(null)
              setSelectedReferenceIds([])
              setError('')
            }}
          >
            <option value="">全部章节</option>
            {chapters.map((c) => (
              <option key={c.id} value={c.id}>
                {c.volume_title ? `${c.volume_title} / ${c.title}` : c.title}
              </option>
            ))}
          </select>
          <ThinkingDepthSelect depth={depth} disabled={analyzing} />
          <Button
            size="sm"
            onClick={handleAnalyze}
            disabled={analyzing || !selectedChapter || contextLoading || referenceContext?.chapter_id !== selectedChapter}
          >
            <Shield className="mr-1 h-4 w-4" />
            {analyzing ? '分析中...' : '执行分析'}
          </Button>
        </div>
      </div>
      <div className="flex-1 overflow-auto p-4">
        {error && <p role="alert" className="mb-4 rounded border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</p>}
        {selectedChapter && (
          <section className="mb-4 space-y-3 rounded-lg border bg-white p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-medium">本次分析的参考范围</h3>
              <Button size="sm" variant="outline" disabled={analyzing || contextLoading} onClick={() => setContextRevision((value) => value + 1)}>
                刷新参考章节
              </Button>
            </div>
            {contextLoading ? <p className="text-sm text-gray-500">加载参考章节中...</p> : referenceContext?.chapter_id === selectedChapter && (
              <>
                <GenerationRecord record={referenceContext.generation_context} />
                {referenceContext.unavailable_generation_chapters.length > 0 && (
                  <p className="text-xs leading-relaxed text-amber-700">
                    以下生成参考已删除、不在当前目录或暂无正文，本次未自动加入：{chapterNames(referenceContext.unavailable_generation_chapters)}
                  </p>
                )}
                <PrerequisiteChapterPicker
                  key={selectedChapter}
                  title="分析参考章节（可多选）"
                  description="默认勾选生成时使用的前置章节，可追加跨卷或后续章节，最多 50 章。分析会读取最新已保存正文，长文保留开头和结尾摘录；系统仍会检查相邻章节。"
                  emptyMessage="暂无其他可选章节，将使用当前章节及已有自动上下文进行分析。"
                  searchLabel="搜索分析参考章节"
                  chapters={referenceContext.reference_chapters.map((chapter) => ({
                    ...chapter,
                    badge: referenceContext.generation_context?.prerequisite_chapters.some((item) => item.id === chapter.id) ? '生成时选中' : undefined,
                  }))}
                  selectedIds={selectedReferenceIds}
                  onChange={setSelectedReferenceIds}
                  disabled={analyzing}
                />
                <Button size="sm" variant="outline" disabled={analyzing} onClick={() => setSelectedReferenceIds(referenceContext.reference_chapter_ids)}>
                  恢复生成时的选择
                </Button>
              </>
            )}
          </section>
        )}
        {reports.length === 0 ? (
          <div className="text-center text-gray-500">
            暂无分析报告，请选择章节执行一致性分析
          </div>
        ) : (
          <div className="space-y-4">
            {reports.map((r) => {
              const issues = r.issues || []
              const suggestions = r.suggestions || []

              return (
                <div key={r.id} className="rounded-lg border bg-white p-4 shadow-sm">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      {r.status === 'completed' ? (
                        <CheckCircle className="h-5 w-5 text-green-500" />
                      ) : (
                        <AlertTriangle className="h-5 w-5 text-yellow-500" />
                      )}
                      <span className="font-medium">
                        {ANALYSIS_TYPE_LABELS[r.analysis_type] || r.analysis_type}
                      </span>
                    </div>
                    {r.score !== null && (
                      <span className="rounded-full bg-blue-100 px-2 py-0.5 text-sm text-blue-700">
                        评分：{r.score.toFixed(1)}
                      </span>
                    )}
                  </div>
                  <p className="mt-2 text-sm text-gray-600">
                    章节：{r.chapter_title || chapters.find((c) => c.id === r.chapter_id)?.title || '未知章节'}
                  </p>

                  {r.analysis_context ? (
                    <details className="mt-3 rounded border bg-gray-50 p-3 text-xs text-gray-600">
                      <summary className="cursor-pointer font-medium">本次分析参考记录</summary>
                      <div className="mt-2 space-y-2 break-words">
                        <GenerationRecord record={r.analysis_context.generation_context} />
                        <p>分析所选章节：{chapterNames(r.analysis_context.reference_chapters) || '未额外选择'}</p>
                        <p>本次追加章节：{chapterNames(r.analysis_context.reference_chapters.filter((item) => item.origin === 'additional')) || '无'}</p>
                        <p>自动参考章节：{chapterNames(r.analysis_context.automatic_chapters) || '无'}</p>
                        {r.analysis_context.unavailable_generation_chapters.length > 0 && (
                          <p className="text-amber-700">未能读取的生成参考：{chapterNames(r.analysis_context.unavailable_generation_chapters)}</p>
                        )}
                      </div>
                    </details>
                  ) : <p className="mt-2 text-xs text-gray-400">此历史报告未记录参考范围</p>}

                  {r.status !== 'completed' ? (
                    <p className="mt-3 text-sm text-amber-700">本次分析未完成，请重试。</p>
                  ) : issues.length > 0 ? (
                    <div className="mt-3 space-y-2">
                      <p className="text-sm font-medium text-red-600">
                        发现 {issues.length} 个问题
                      </p>
                      {issues.map((issue, index) => {
                        const description =
                          getTextField(issue, 'description') ||
                          formatUnknownItem(issue)
                        const location = getTextField(issue, 'location')
                        const characterName = getTextField(issue, 'character_name')
                        const severity = getTextField(issue, 'severity')
                        const suggestion = getTextField(issue, 'suggestion')

                        return (
                          <div
                            key={index}
                            className="rounded-md border border-red-100 bg-red-50 p-3 text-sm"
                          >
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-medium text-red-700">
                                问题 {index + 1}
                              </span>
                              {severity && (
                                <span className="rounded-full bg-white px-2 py-0.5 text-xs text-red-600">
                                  {SEVERITY_LABELS[severity] || severity}
                                </span>
                              )}
                              {characterName && (
                                <span className="text-xs text-gray-500">
                                  人物：{characterName}
                                </span>
                              )}
                            </div>
                            {location && (
                              <p className="mt-1 text-xs text-gray-500">
                                位置：{location}
                              </p>
                            )}
                            <p className="mt-1 leading-relaxed text-gray-800">
                              {description}
                            </p>
                            {suggestion && (
                              <p className="mt-2 leading-relaxed text-gray-700">
                                <span className="font-medium">建议：</span>
                                {suggestion}
                              </p>
                            )}
                          </div>
                        )
                      })}
                    </div>
                  ) : (
                    <p className="mt-3 rounded-md bg-green-50 px-3 py-2 text-sm text-green-700">
                      未发现明显问题
                    </p>
                  )}

                  {suggestions.length > 0 && (
                    <div className="mt-3 rounded-md bg-blue-50 p-3 text-sm">
                      <p className="font-medium text-blue-700">整体建议</p>
                      <ul className="mt-1 space-y-1 text-gray-700">
                        {suggestions.map((suggestion, index) => (
                          <li key={index}>
                            {index + 1}. {formatUnknownItem(suggestion)}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  <p className="mt-2 text-xs text-gray-400">
                    {new Date(r.created_at).toLocaleString()}
                  </p>
                </div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
