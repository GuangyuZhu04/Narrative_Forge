import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useParams } from 'react-router-dom'
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  FileText,
  Loader2,
  RefreshCw,
  Search,
} from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { ModuleTabs } from '@/components/ui/ModuleNavigation'
import { novelAgentApi } from '@/services/api'
import type {
  ChapterPlanDetail,
  ChapterPlanMetadata,
  ChapterPlanNode,
  ChapterPlanStatus,
  ChapterPlanSummary,
  NovelAgentSession,
} from '@/types'
import {
  asChapterPlanRecord,
  chapterNodesFromPlan,
  chapterPlanDetailFromSession,
  normalizeChapterPlanDetail,
} from './chapterPlanUtils'

const PLAN_STATUS_LABELS: Record<ChapterPlanStatus, string> = {
  partial: '部分草稿',
  ready: '完整待确认',
  confirmed: '已确认',
  materialized: '已写入项目',
}

const PLAN_STATUS_CLASSES: Record<ChapterPlanStatus, string> = {
  partial: 'border-amber-200 bg-amber-50 text-amber-700',
  ready: 'border-blue-200 bg-blue-50 text-blue-700',
  confirmed: 'border-emerald-200 bg-emerald-50 text-emerald-700',
  materialized: 'border-violet-200 bg-violet-50 text-violet-700',
}

const SESSION_STATUS_LABELS: Record<string, string> = {
  idle: '未执行',
  planning: '计划生成中',
  awaiting_input: '等待输入',
  awaiting_confirmation: '等待确认',
  running: '执行中',
  completed: '已完成',
  failed: '执行失败',
}

const METADATA_FIELDS: Array<{
  key: keyof ChapterPlanMetadata
  label: string
}> = [
  { key: 'pov', label: '叙事视角' },
  { key: 'scene_focus', label: '核心场景' },
  { key: 'characters', label: '出场人物' },
  { key: 'hook', label: '章末钩子' },
  { key: 'target_chars', label: '目标字数' },
  { key: 'ordered_beats', label: '情节节拍' },
  { key: 'must_reveal', label: '必须揭示' },
  { key: 'must_not_reveal', label: '暂不揭示' },
  { key: 'expected_state_deltas', label: '预期状态变化' },
]

type ChapterPlanGroup = {
  key: string
  title: string
  summary: string | null
  chapters: ChapterPlanNode[]
}

const hasDisplayValue = (value: unknown): boolean => {
  if (value === null || value === undefined || value === '') return false
  if (Array.isArray(value)) return value.length > 0
  if (typeof value === 'object') return Object.keys(value).length > 0
  return true
}

const displayValue = (value: unknown): string => {
  if (typeof value === 'string') return value
  if (typeof value === 'number') return new Intl.NumberFormat('zh-CN').format(value)
  if (typeof value === 'boolean') return value ? '是' : '否'
  if (Array.isArray(value)) {
    return value
      .map((item, index) => {
        if (typeof item === 'string') return `${index + 1}. ${item}`
        if (item !== null && typeof item === 'object') {
          return `${index + 1}. ${JSON.stringify(item, null, 2)}`
        }
        return `${index + 1}. ${String(item)}`
      })
      .join('\n')
  }
  if (value !== null && typeof value === 'object') {
    return JSON.stringify(value, null, 2)
  }
  return ''
}

const collectChapters = (node: ChapterPlanNode): ChapterPlanNode[] => {
  if (node.node_type.toUpperCase() === 'CHAPTER') return [node]
  return node.children.flatMap(collectChapters)
}

const groupsFromPlan = (detail: ChapterPlanDetail | null): ChapterPlanGroup[] => {
  const plan = detail?.plan
  if (!plan) return []
  const groups: ChapterPlanGroup[] = []
  let looseChapters: ChapterPlanNode[] = []

  plan.children.forEach((node, index) => {
    if (node.node_type.toUpperCase() === 'VOLUME') {
      groups.push({
        key: `volume-${index}-${node.title}`,
        title: node.title,
        summary: node.summary,
        chapters: collectChapters(node),
      })
    } else {
      looseChapters = [...looseChapters, ...collectChapters(node)]
    }
  })

  if (looseChapters.length > 0) {
    groups.unshift({
      key: 'ungrouped',
      title: '未分卷章节',
      summary: null,
      chapters: looseChapters,
    })
  }
  if (groups.length === 0) {
    const chapters = chapterNodesFromPlan(plan)
    if (chapters.length > 0) {
      groups.push({ key: 'chapters', title: plan.title, summary: null, chapters })
    }
  }
  return groups
}

const errorDetail = (error: unknown, fallback: string): string => {
  const response = asChapterPlanRecord(asChapterPlanRecord(error)?.response)
  const data = asChapterPlanRecord(response?.data)
  const serverDetail = typeof data?.detail === 'string' ? data.detail.trim() : ''
  if (serverDetail) return serverDetail
  if (error instanceof Error && error.message) return error.message
  return fallback
}

const dateLabel = (value: string): string => {
  if (!value) return ''
  const date = new Date(value)
  return Number.isNaN(date.getTime())
    ? value
    : new Intl.DateTimeFormat('zh-CN', {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      }).format(date)
}

const summaryFromDetail = (detail: ChapterPlanDetail): ChapterPlanSummary => ({
  session_id: detail.session_id,
  name: detail.name,
  status: detail.status,
  plan_status: detail.plan_status,
  generated_count: detail.generated_count,
  total_count: detail.total_count,
  error_message: detail.error_message,
  updated_at: detail.updated_at,
})

const MetadataGrid: React.FC<{ metadata: ChapterPlanMetadata | null }> = ({
  metadata,
}) => {
  if (!metadata) return null
  const fields = METADATA_FIELDS.flatMap(({ key, label }) => {
    const value = metadata[key]
    return hasDisplayValue(value) ? [{ key, label, value }] : []
  })
  if (fields.length === 0) return null

  return (
    <dl className="mt-3 grid grid-cols-1 gap-3 border-t border-gray-100 pt-3 lg:grid-cols-2">
      {fields.map((field) => (
        <div
          key={field.key}
          className={
            ['ordered_beats', 'expected_state_deltas'].includes(field.key)
              ? 'lg:col-span-2'
              : ''
          }
        >
          <dt className="text-xs font-medium text-gray-500">{field.label}</dt>
          <dd className="mt-1 whitespace-pre-wrap break-words text-sm leading-6 text-gray-700">
            {displayValue(field.value)}
          </dd>
        </div>
      ))}
    </dl>
  )
}

export const ChapterPlanning: React.FC = () => {
  const [mobilePane, setMobilePane] = useState('chapters')
  const { projectId } = useParams<{ projectId: string }>()
  const location = useLocation()
  const [plans, setPlans] = useState<ChapterPlanSummary[]>([])
  const [selectedSessionId, setSelectedSessionId] = useState('')
  const [detail, setDetail] = useState<ChapterPlanDetail | null>(null)
  const [fallbackDetails, setFallbackDetails] = useState<
    Record<string, ChapterPlanDetail>
  >({})
  const [loadingList, setLoadingList] = useState(false)
  const [loadingDetail, setLoadingDetail] = useState(false)
  const [error, setError] = useState('')
  const [search, setSearch] = useState('')
  const [expandedChapters, setExpandedChapters] = useState<Set<string>>(
    () => new Set()
  )
  const listRequestIdRef = useRef(0)
  const [detailRefreshVersion, setDetailRefreshVersion] = useState(0)
  const isChapterPlanningRoute = location.pathname.endsWith('/chapter-plans')

  const loadPlans = useCallback(async () => {
    if (!projectId) return
    const requestId = ++listRequestIdRef.current
    setLoadingList(true)
    setError('')
    try {
      let summaries: ChapterPlanSummary[] = []
      let legacyDetails: Record<string, ChapterPlanDetail> = {}
      try {
        const response = await novelAgentApi.listChapterPlans(projectId)
        summaries = Array.isArray(response.data) ? response.data : []
      } catch {
        const response = (await novelAgentApi.listSessions(
          projectId,
          'chat_generate'
        )) as unknown as { data: NovelAgentSession[] }
        legacyDetails = Object.fromEntries(
          (response.data || []).flatMap((session) => {
            const legacyDetail = chapterPlanDetailFromSession(session)
            return legacyDetail ? [[session.id, legacyDetail]] : []
          })
        )
        summaries = Object.values(legacyDetails).map(summaryFromDetail)
      }
      if (requestId !== listRequestIdRef.current) return
      setFallbackDetails(legacyDetails)
      setPlans(summaries)
      setSelectedSessionId((current) =>
        summaries.some((plan) => plan.session_id === current)
          ? current
          : summaries[0]?.session_id || ''
      )
      if (summaries.length === 0) setDetail(null)
      else setDetailRefreshVersion((current) => current + 1)
    } catch (caught) {
      if (requestId !== listRequestIdRef.current) return
      setPlans([])
      setSelectedSessionId('')
      setDetail(null)
      setError(errorDetail(caught, '章节规划列表加载失败'))
    } finally {
      if (requestId === listRequestIdRef.current) setLoadingList(false)
    }
  }, [projectId])

  useEffect(() => {
    const requestId = ++listRequestIdRef.current
    if (!isChapterPlanningRoute) return
    const frame = window.requestAnimationFrame(() => {
      if (requestId !== listRequestIdRef.current) return
      setPlans([])
      setSelectedSessionId('')
      setDetail(null)
      setFallbackDetails({})
      setSearch('')
      setExpandedChapters(new Set())
      void loadPlans()
    })
    return () => {
      listRequestIdRef.current += 1
      window.cancelAnimationFrame(frame)
    }
  }, [isChapterPlanningRoute, loadPlans, location.key, projectId])

  useEffect(() => {
    if (!projectId || !selectedSessionId) return
    let cancelled = false
    const loadDetail = async () => {
      setLoadingDetail(true)
      setError('')
      try {
        let nextDetail: ChapterPlanDetail | null =
          fallbackDetails[selectedSessionId] || null
        if (!nextDetail) {
          try {
            const response = await novelAgentApi.getChapterPlan(
              projectId,
              selectedSessionId
            )
            nextDetail = normalizeChapterPlanDetail(response)
          } catch {
            const session = (await novelAgentApi.getSession(
              projectId,
              selectedSessionId
            )) as unknown as NovelAgentSession
            nextDetail = chapterPlanDetailFromSession(session)
          }
        }
        if (!nextDetail) throw new Error('该会话没有可展示的章节规划')
        if (!cancelled) {
          setDetail(nextDetail)
          setExpandedChapters(new Set())
        }
      } catch (caught) {
        if (!cancelled) {
          setDetail(null)
          setError(errorDetail(caught, '章节规划详情加载失败'))
        }
      } finally {
        if (!cancelled) setLoadingDetail(false)
      }
    }
    void loadDetail()
    return () => {
      cancelled = true
    }
  }, [detailRefreshVersion, fallbackDetails, projectId, selectedSessionId])

  const groups = useMemo(() => groupsFromPlan(detail), [detail])
  const indexedGroups = useMemo(() => {
    let chapterNumber = 0
    return groups.map((group) => ({
      ...group,
      chapters: group.chapters.map((chapter) => ({
        chapter,
        number: ++chapterNumber,
      })),
    }))
  }, [groups])
  const query = search.trim().toLowerCase()
  const filteredGroups = useMemo(
    () =>
      indexedGroups.flatMap((group) => {
        const chapters = query
          ? group.chapters.filter(({ chapter }) =>
              [chapter.title, chapter.summary || '', JSON.stringify(chapter.metadata || {})]
                .join(' ')
                .toLowerCase()
                .includes(query)
            )
          : group.chapters
        return chapters.length > 0 ? [{ ...group, chapters }] : []
      }),
    [indexedGroups, query]
  )
  const visibleChapterCount = filteredGroups.reduce(
    (total, group) => total + group.chapters.length,
    0
  )
  const total = detail?.total_count || 0
  const generated = detail?.generated_count || 0
  const progress = total > 0 ? Math.min(100, Math.round((generated / total) * 100)) : 0
  const lastErrorMessage =
    typeof detail?.last_error?.message === 'string'
      ? detail.last_error.message.trim()
      : ''

  if (!projectId) {
    return (
      <div className="flex h-full items-center justify-center text-gray-500">
        请先选择项目
      </div>
    )
  }

  return (
    <div className="planning-mobile app-wallpaper-canvas flex h-full min-h-0 flex-col bg-gray-50" data-pane={mobilePane}>
      <header className="app-wallpaper-surface border-b bg-white px-5 py-4 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <ClipboardList className="h-5 w-5 text-blue-600" />
              <h1 className="text-lg font-semibold text-gray-900">章节规划</h1>
            </div>
            <p className="mt-1 text-xs text-gray-500">
              查看对话创作生成并保存的完整规划，以及中断前已保存的部分章节。
            </p>
          </div>
          <Button
            variant="outline"
            size="sm"
            disabled={loadingList || loadingDetail}
            onClick={() => void loadPlans()}
          >
            {loadingList ? (
              <Loader2 className="mr-1 h-4 w-4 animate-spin" />
            ) : (
              <RefreshCw className="mr-1 h-4 w-4" />
            )}
            刷新
          </Button>
        </div>
      </header>

      <ModuleTabs value={mobilePane} onChange={setMobilePane} label="章节规划视图"
        items={[{ value: 'chapters', label: '章节详情' }, { value: 'overview', label: '规划概览' }]} />
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-hidden p-4">
        {error && (
          <div className="flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span className="min-w-0 flex-1">{error}</span>
          </div>
        )}

        <section className="app-wallpaper-surface rounded-xl border border-gray-200 bg-white p-4 shadow-sm">
          <div className="flex flex-wrap items-end gap-3">
            <label className="min-w-0 flex-1">
              <span className="mb-1 block text-xs font-medium text-gray-600">
                对话创作会话
              </span>
              <select
                value={selectedSessionId}
                disabled={loadingList || plans.length === 0}
                onChange={(event) => setSelectedSessionId(event.target.value)}
                className="w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
              >
                {plans.length === 0 && <option value="">暂无章节规划</option>}
                {plans.map((plan) => (
                  <option key={plan.session_id} value={plan.session_id}>
                    {plan.name} · {PLAN_STATUS_LABELS[plan.plan_status]} ·{' '}
                    {plan.generated_count}/{plan.total_count} 章
                  </option>
                ))}
              </select>
            </label>
            <label className="relative min-w-0 flex-1">
              <span className="mb-1 block text-xs font-medium text-gray-600">
                搜索章节
              </span>
              <Search className="pointer-events-none absolute bottom-2.5 left-3 h-4 w-4 text-gray-400" />
              <input
                value={search}
                disabled={!detail}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="标题、摘要、人物或情节节拍"
                className="w-full rounded-md border border-gray-300 py-2 pl-9 pr-3 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </label>
          </div>
        </section>

        {loadingList || loadingDetail ? (
          <div className="app-wallpaper-surface flex min-h-0 flex-1 items-center justify-center rounded-xl border bg-white">
            <div className="text-center text-sm text-gray-500">
              <Loader2 className="mx-auto mb-2 h-7 w-7 animate-spin text-blue-500" />
              正在加载章节规划…
            </div>
          </div>
        ) : !detail ? (
          <div className="app-wallpaper-surface flex min-h-0 flex-1 items-center justify-center rounded-xl border border-dashed border-gray-300 bg-white">
            <div className="max-w-md px-6 text-center">
              <FileText className="mx-auto h-10 w-10 text-gray-300" />
              <h2 className="mt-3 text-sm font-medium text-gray-700">暂无已保存的章节规划</h2>
              <p className="mt-1 text-xs leading-5 text-gray-500">
                在“对话创作”中开始生成章节规划；每个完成批次都会保存，并会显示在这里。
              </p>
            </div>
          </div>
        ) : (
          <div className="planning-columns grid min-h-0 flex-1 gap-4 overflow-hidden">
            <aside className="app-wallpaper-surface overflow-y-auto rounded-xl border border-gray-200 bg-white p-4 shadow-sm">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`rounded-full border px-2.5 py-1 text-xs font-medium ${PLAN_STATUS_CLASSES[detail.plan_status]}`}
                >
                  {PLAN_STATUS_LABELS[detail.plan_status]}
                </span>
                <span className="text-xs text-gray-400">
                  {SESSION_STATUS_LABELS[detail.status] || detail.status}
                </span>
              </div>
              <h2 className="mt-3 break-words text-base font-semibold text-gray-900">
                {detail.plan?.title || detail.name}
              </h2>
              {detail.plan?.description && (
                <p className="mt-2 text-xs leading-5 text-gray-500">
                  {detail.plan.description}
                </p>
              )}
              <div className="mt-4">
                <div className="flex items-center justify-between text-xs text-gray-500">
                  <span>规划进度</span>
                  <span className="font-medium text-gray-700">
                    {generated}/{total} 章
                  </span>
                </div>
                <div className="mt-2 h-2 overflow-hidden rounded-full bg-gray-100">
                  <div
                    className="h-full rounded-full bg-blue-500 transition-[width]"
                    style={{ width: `${progress}%` }}
                  />
                </div>
              </div>
              <dl className="mt-4 space-y-2 border-t border-gray-100 pt-4 text-xs">
                <div className="flex justify-between gap-3">
                  <dt className="text-gray-400">会话</dt>
                  <dd className="min-w-0 truncate text-right text-gray-700" title={detail.name}>
                    {detail.name}
                  </dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt className="text-gray-400">更新时间</dt>
                  <dd className="text-right text-gray-700">{dateLabel(detail.updated_at)}</dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt className="text-gray-400">当前显示</dt>
                  <dd className="text-right text-gray-700">{visibleChapterCount} 章</dd>
                </div>
              </dl>
              {(lastErrorMessage || detail.error_message) && (
                <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs leading-5 text-amber-800">
                  <div className="flex items-center gap-1.5 font-medium">
                    <AlertCircle className="h-3.5 w-3.5" /> 最近一次生成中断
                  </div>
                  <p className="mt-1 break-words">
                    {lastErrorMessage || detail.error_message}
                  </p>
                  {detail.plan_status === 'partial' && (
                    <p className="mt-1 text-amber-700">
                      已完成章节仍然保留，可回到“对话创作”从检查点继续。
                    </p>
                  )}
                </div>
              )}
            </aside>

            <main className="app-wallpaper-surface min-h-0 overflow-y-auto rounded-xl border border-gray-200 bg-white p-4 shadow-sm">
              {filteredGroups.length === 0 ? (
                <div className="flex h-full items-center justify-center text-sm text-gray-500">
                  没有匹配的章节
                </div>
              ) : (
                <div className="mx-auto max-w-5xl space-y-6">
                  {filteredGroups.map((group) => (
                    <section key={group.key}>
                      <div className="mb-3 border-b border-gray-100 pb-2">
                        <div className="flex items-center gap-2">
                          <CheckCircle2 className="h-4 w-4 text-blue-500" />
                          <h2 className="font-semibold text-gray-900">{group.title}</h2>
                          <span className="text-xs text-gray-400">
                            {group.chapters.length} 章
                          </span>
                        </div>
                        {group.summary && (
                          <p className="mt-1 text-xs leading-5 text-gray-500">
                            {group.summary}
                          </p>
                        )}
                      </div>
                      <div className="space-y-2">
                        {group.chapters.map(({ chapter, number }) => {
                          const key = `${group.key}:${number}:${chapter.title}`
                          const expanded = expandedChapters.has(key)
                          return (
                            <article
                              key={key}
                              className="overflow-hidden rounded-lg border border-gray-200 bg-white"
                            >
                              <button
                                type="button"
                                className="flex w-full items-start gap-3 px-3 py-3 text-left hover:bg-gray-50"
                                aria-expanded={expanded}
                                onClick={() =>
                                  setExpandedChapters((current) => {
                                    const next = new Set(current)
                                    if (next.has(key)) next.delete(key)
                                    else next.add(key)
                                    return next
                                  })
                                }
                              >
                                <span className="mt-0.5 flex h-6 min-w-6 items-center justify-center rounded bg-blue-50 px-1.5 text-xs font-medium text-blue-600">
                                  {number}
                                </span>
                                <span className="min-w-0 flex-1">
                                  <span className="block text-sm font-medium text-gray-800">
                                    {chapter.title}
                                  </span>
                                  {chapter.summary && (
                                    <span
                                      className={`mt-1 block text-xs leading-5 text-gray-500 ${expanded ? '' : 'line-clamp-2'}`}
                                    >
                                      {chapter.summary}
                                    </span>
                                  )}
                                </span>
                                {expanded ? (
                                  <ChevronDown className="mt-1 h-4 w-4 shrink-0 text-gray-400" />
                                ) : (
                                  <ChevronRight className="mt-1 h-4 w-4 shrink-0 text-gray-400" />
                                )}
                              </button>
                              {expanded && (
                                <div className="border-t border-gray-100 bg-gray-50/50 px-4 pb-4">
                                  <MetadataGrid metadata={chapter.metadata} />
                                </div>
                              )}
                            </article>
                          )
                        })}
                      </div>
                    </section>
                  ))}
                </div>
              )}
            </main>
          </div>
        )}
      </div>
    </div>
  )
}
