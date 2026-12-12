import { useCallback, useEffect, useSyncExternalStore } from 'react'
import { chapterApi } from '@/services/api'
import { paintHighlight, readLocal, rebaseHighlights, resolveHighlights, writeLocal, type HighlightColor, type TextHighlight } from './highlights'

interface Snapshot { marks: TextHighlight[]; ready: boolean; saving: boolean; error: string }
interface Entry { snapshot: Snapshot; listeners: Set<() => void>; loading: boolean; unsavedInMemory: boolean; revision: number; queue: Promise<unknown> }
const entries = new Map<string, Entry>()
const initialSnapshot: Snapshot = { marks: [], ready: false, saving: false, error: '' }
const draftKey = (key: string) => `nforge:highlight-draft:${key}`
function getEntry(key: string): Entry {
  let entry = entries.get(key)
  if (!entry) {
    entry = { snapshot: initialSnapshot, listeners: new Set(), loading: false, unsavedInMemory: false, revision: 0, queue: Promise.resolve() }
    entries.set(key, entry)
  }
  return entry
}
function releaseIfIdle(key: string, entry: Entry) {
  if (!entry.listeners.size && !entry.loading && !entry.snapshot.saving && !entry.unsavedInMemory && entries.get(key) === entry) entries.delete(key)
}
function publish(entry: Entry, patch: Partial<Snapshot>) {
  entry.snapshot = { ...entry.snapshot, ...patch }
  entry.listeners.forEach((listener) => listener())
}
function persist(projectId: string, chapterId: string, marks: TextHighlight[]) {
  const key = `${projectId}:${chapterId}`
  const entry = getEntry(key)
  const revision = ++entry.revision
  const backedUp = writeLocal(draftKey(key), marks)
  entry.unsavedInMemory = !backedUp
  publish(entry, { marks, saving: true, error: backedUp ? '' : '本机标注备份空间不足，正在保存到章节。' })
  entry.queue = entry.queue.catch(() => {}).then(async () => {
    if (entry.revision !== revision) return
    try {
      await chapterApi.update(projectId, chapterId, { highlights: marks })
      if (entry.revision === revision) {
        entry.unsavedInMemory = false
        try { localStorage.removeItem(draftKey(key)) } catch { /* Database save succeeded. */ }
        publish(entry, { saving: false, error: '' })
      }
    } catch {
      if (entry.revision === revision) publish(entry, { saving: false, error: backedUp ? '高亮保存失败，已保留本机草稿。' : '高亮尚未保存，请重试。' })
    } finally { releaseIfIdle(key, entry) }
  })
}

async function load(projectId: string, chapterId: string, initialMarks?: TextHighlight[]) {
  if (!projectId || !chapterId) return
  const key = `${projectId}:${chapterId}`
  const entry = getEntry(key)
  if (entry.loading || entry.snapshot.ready) return
  entry.loading = true
  try {
    const chapterMarks = initialMarks ?? (await chapterApi.get(projectId, chapterId) as unknown as { highlights?: TextHighlight[] }).highlights
    const draft = readLocal<TextHighlight[] | null>(draftKey(key), null)
    const marks = Array.isArray(draft) ? draft : chapterMarks || []
    publish(entry, { marks, ready: true, error: '' })
    if (draft) persist(projectId, chapterId, marks)
  } catch { publish(entry, { error: '高亮加载失败，请重试。' }) }
  finally { entry.loading = false; releaseIfIdle(key, entry) }
}

export function useHighlights(projectId: string, chapterId: string, text: string, initialMarks?: TextHighlight[]) {
  const key = `${projectId}:${chapterId}`
  const subscribe = useCallback((listener: () => void) => {
    const entry = getEntry(key)
    entry.listeners.add(listener)
    return () => { entry.listeners.delete(listener); releaseIfIdle(key, entry) }
  }, [key])
  const snapshot = useSyncExternalStore(subscribe, () => entries.get(key)?.snapshot ?? initialSnapshot)
  useEffect(() => { void load(projectId, chapterId, initialMarks) }, [projectId, chapterId, initialMarks])
  return {
    ...snapshot,
    marks: resolveHighlights(text, snapshot.marks),
    paint: (start: number, end: number, color: HighlightColor | null) => {
      if (snapshot.ready) persist(projectId, chapterId, paintHighlight(text, getEntry(key).snapshot.marks, start, end, color))
    },
    rebase: (next: string) => {
      const marks = entries.get(key)?.snapshot.marks
      if (snapshot.ready && marks?.length && text !== next) persist(projectId, chapterId, rebaseHighlights(text, next, marks))
    },
    retry: () => snapshot.ready ? persist(projectId, chapterId, getEntry(key).snapshot.marks) : void load(projectId, chapterId),
  }
}
