import type {
  ChapterPlanDetail,
  ChapterPlanDocument,
  ChapterPlanError,
  ChapterPlanMetadata,
  ChapterPlanNode,
  ChapterPlanStatus,
  NovelAgentChatArtifact,
  NovelAgentSession,
} from '@/types'

export const asChapterPlanRecord = (
  value: unknown
): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null

const textValue = (value: unknown): string =>
  typeof value === 'string' ? value.trim() : ''

const numberValue = (value: unknown, fallback = 0): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback

const normalizeMetadata = (value: unknown): ChapterPlanMetadata | null => {
  const metadata = asChapterPlanRecord(value)
  return metadata ? (metadata as ChapterPlanMetadata) : null
}

const normalizeNode = (value: unknown): ChapterPlanNode | null => {
  const node = asChapterPlanRecord(value)
  if (!node) return null

  const children = Array.isArray(node.children)
    ? node.children.flatMap((child) => {
        const normalized = normalizeNode(child)
        return normalized ? [normalized] : []
      })
    : []

  return {
    node_type: textValue(node.node_type) || (children.length > 0 ? 'VOLUME' : 'CHAPTER'),
    title: textValue(node.title) || '未命名章节',
    summary: textValue(node.summary) || null,
    metadata: normalizeMetadata(node.metadata),
    children,
  }
}

export const normalizeChapterPlanDocument = (
  value: unknown
): ChapterPlanDocument | null => {
  const document = asChapterPlanRecord(value)
  if (!document) return null
  const children = Array.isArray(document.children)
    ? document.children.flatMap((child) => {
        const normalized = normalizeNode(child)
        return normalized ? [normalized] : []
      })
    : []
  const rawStatus = textValue(document.plan_status)
  const planStatus = isChapterPlanStatus(rawStatus) ? rawStatus : undefined

  return {
    title: textValue(document.title) || '章节规划',
    description: textValue(document.description) || null,
    children,
    ...(planStatus ? { plan_status: planStatus } : {}),
    ...(typeof document.generated_count === 'number'
      ? { generated_count: numberValue(document.generated_count) }
      : {}),
    ...(typeof document.total_count === 'number'
      ? { total_count: numberValue(document.total_count) }
      : {}),
  }
}

export const chapterNodesFromPlan = (
  plan: ChapterPlanDocument | null
): ChapterPlanNode[] => {
  const chapters: ChapterPlanNode[] = []
  const visit = (node: ChapterPlanNode) => {
    if (node.node_type.toUpperCase() === 'CHAPTER') {
      chapters.push(node)
      return
    }
    node.children.forEach(visit)
  }
  plan?.children.forEach(visit)
  return chapters
}

const isChapterPlanStatus = (value: string): value is ChapterPlanStatus =>
  ['partial', 'ready', 'confirmed', 'materialized'].includes(value)

const planStatusFromState = (
  state: Record<string, unknown>,
  hasCompletePlan: boolean,
  generatedCount: number,
  totalCount: number
): ChapterPlanStatus => {
  const materialized = asChapterPlanRecord(state.materialized_structure)
  const materializedIds = Array.isArray(materialized?.chapter_ids)
    ? materialized.chapter_ids
    : []
  if (state.structure_created === true || materializedIds.length > 0) {
    return 'materialized'
  }
  const confirmed = asChapterPlanRecord(state.confirmed)
  if (confirmed?.chapters === true) return 'confirmed'
  if (hasCompletePlan || (totalCount > 0 && generatedCount >= totalCount)) {
    return 'ready'
  }
  return 'partial'
}

const outlineVolumesFromState = (
  state: Record<string, unknown>
): ChapterPlanNode[] => {
  const artifacts = asChapterPlanRecord(state.artifacts)
  const outlineArtifact = asChapterPlanRecord(artifacts?.outline)
  const outline = asChapterPlanRecord(outlineArtifact?.outline)
  if (!Array.isArray(outline?.children)) return []

  return outline.children.flatMap((value, index) => {
    const node = asChapterPlanRecord(value)
    if (!node) return []
    return [
      {
        node_type: 'VOLUME',
        title: textValue(node.title) || `第 ${index + 1} 卷`,
        summary: textValue(node.summary) || null,
        metadata: normalizeMetadata(node.metadata),
        children: [],
      },
    ]
  })
}

const partialDocumentFromState = (
  state: Record<string, unknown>
): ChapterPlanDocument | null => {
  const draft = asChapterPlanRecord(state.chapter_generation)
  const rawChapters = Array.isArray(draft?.chapters) ? draft.chapters : []
  if (rawChapters.length === 0) return null

  const scale = asChapterPlanRecord(state.scale)
  const totalCount = Math.max(
    rawChapters.length,
    numberValue(scale?.chapter_count, rawChapters.length)
  )
  const volumes = outlineVolumesFromState(state)
  const fallbackVolume: ChapterPlanNode = {
    node_type: 'VOLUME',
    title: '章节规划',
    summary: null,
    metadata: null,
    children: [],
  }
  const targetVolumes = volumes.length > 0 ? volumes : [fallbackVolume]

  rawChapters.forEach((value, index) => {
    const chapter = asChapterPlanRecord(value)
    if (!chapter) return
    const requestedVolume = numberValue(chapter.volume_index)
    const fallbackIndex = Math.min(
      targetVolumes.length - 1,
      Math.floor((index * targetVolumes.length) / Math.max(1, totalCount))
    )
    const volumeIndex =
      requestedVolume >= 1 && requestedVolume <= targetVolumes.length
        ? requestedVolume - 1
        : fallbackIndex
    targetVolumes[volumeIndex].children.push({
      node_type: 'CHAPTER',
      title: textValue(chapter.title) || `第 ${index + 1} 章`,
      summary: textValue(chapter.summary) || null,
      metadata: normalizeMetadata(chapter.metadata),
      children: [],
    })
  })

  return {
    title: '章节规划（生成中）',
    description: null,
    children: targetVolumes,
    plan_status: 'partial',
    generated_count: rawChapters.length,
    total_count: totalCount,
  }
}

export const chapterPlanArtifactFromDraft = (
  state: Record<string, unknown>
): NovelAgentChatArtifact | null => {
  const plan = partialDocumentFromState(state)
  if (!plan) return null
  return {
    stage: 'chapters',
    kind: 'chapters',
    title: '章节合同',
    status: `已保存 ${plan.generated_count || 0}/${plan.total_count || 0} 章`,
    data: plan,
  }
}

const normalizeLastError = (value: unknown): ChapterPlanError | null => {
  const error = asChapterPlanRecord(value)
  return error ? (error as ChapterPlanError) : null
}

export const chapterPlanDetailFromSession = (
  session: NovelAgentSession
): ChapterPlanDetail | null => {
  const payload = asChapterPlanRecord(session.request_payload)
  const state = asChapterPlanRecord(payload?.chat_state)
  if (!state) return null
  const artifacts = asChapterPlanRecord(state.artifacts)
  const artifactPlan = normalizeChapterPlanDocument(artifacts?.chapters)
  const partialPlan = partialDocumentFromState(state)
  const scale = asChapterPlanRecord(state.scale)
  const artifactCount = chapterNodesFromPlan(artifactPlan).length
  const partialCount = chapterNodesFromPlan(partialPlan).length
  const totalHint = Math.max(
    artifactCount,
    partialCount,
    numberValue(artifactPlan?.total_count),
    numberValue(partialPlan?.total_count),
    numberValue(scale?.chapter_count)
  )
  const hasActiveDraft = partialCount > 0
  const artifactIsComplete =
    !hasActiveDraft &&
    artifactPlan !== null &&
    (totalHint === 0 || artifactCount >= totalHint)
  const plan = hasActiveDraft ? partialPlan : artifactPlan || partialPlan
  if (!plan) return null

  const chapters = chapterNodesFromPlan(plan)
  const totalCount = Math.max(chapters.length, numberValue(plan.total_count), totalHint)
  const generatedCount = Math.max(
    chapters.length,
    numberValue(plan.generated_count)
  )
  const draft = asChapterPlanRecord(state.chapter_generation)
  const planStatus = planStatusFromState(
    state,
    artifactIsComplete,
    generatedCount,
    totalCount
  )

  return {
    session_id: session.id,
    name: session.name,
    status: session.status,
    plan_status: planStatus,
    generated_count: generatedCount,
    total_count: totalCount,
    error_message: session.error_message,
    updated_at: session.updated_at,
    plan: {
      ...plan,
      plan_status: planStatus,
      generated_count: generatedCount,
      total_count: totalCount,
    },
    last_error: normalizeLastError(draft?.last_error),
  }
}

export const normalizeChapterPlanDetail = (
  value: unknown
): ChapterPlanDetail | null => {
  const detail = asChapterPlanRecord(value)
  if (!detail) return null
  const rawStatus = textValue(detail.plan_status)
  if (!isChapterPlanStatus(rawStatus)) return null
  const sessionId = textValue(detail.session_id)
  if (!sessionId) return null

  return {
    session_id: sessionId,
    name: textValue(detail.name) || sessionId,
    status: textValue(detail.status),
    plan_status: rawStatus,
    generated_count: numberValue(detail.generated_count),
    total_count: numberValue(detail.total_count),
    error_message: textValue(detail.error_message) || null,
    updated_at: textValue(detail.updated_at),
    plan: normalizeChapterPlanDocument(detail.plan),
    last_error: normalizeLastError(detail.last_error),
  }
}
