import type { ReadingHistory } from '@/features/reading/readerState'
import type { TextHighlight } from '@/features/reading/highlights'

export interface ProjectClientState {
  reading_history?: ReadingHistory
  workspace_section?: string
  chat_draft?: string
  discussion_draft?: string
  last_outline_id?: string
  last_chapters?: Record<string, string>
  novel_drafts?: Record<string, string>
  chapter_drafts?: Record<string, string>
  highlight_drafts?: Record<string, TextHighlight[]>
}

// Store only the current project's entries. Android's rich editor keeps raw HTML,
// while the desktop editor JSON-encodes the same string in browser storage.
const scalarKeys = {
  workspace_section: 'nwa_workspace_section_',
  chat_draft: 'nwa_agent_chat_message_draft:',
  discussion_draft: 'discussion-draft:',
  last_outline_id: 'novel-last-outline:',
} as const

function draftPrefixes(projectId: string, android: boolean) {
  return {
    last_chapters: `novel-last-chapter:${projectId}:`,
    novel_drafts: `novel-draft:${projectId}:`,
    chapter_drafts: `${android ? 'rich-chapter-draft' : 'nforge:chapter-draft'}:${projectId}:`,
    highlight_drafts: `nforge:highlight-draft:${projectId}:`,
  } as const
}

type DraftField = keyof ReturnType<typeof draftPrefixes>

function usesJson(field: DraftField, android: boolean) {
  return field === 'highlight_drafts' || (field === 'chapter_drafts' && !android)
}

export function collectProjectState(projectId: string, android = false, storage = localStorage): ProjectClientState {
  const state: ProjectClientState = {}
  for (const field of Object.keys(scalarKeys) as (keyof typeof scalarKeys)[]) {
    const value = storage.getItem(scalarKeys[field] + projectId)
    if (value !== null) state[field] = value
  }
  const history = storage.getItem(`nforge:reading-history:${projectId}`)
  if (history !== null) state.reading_history = JSON.parse(history)
  const prefixes = draftPrefixes(projectId, android)
  const fields = Object.keys(prefixes) as DraftField[]
  const length = storage.length
  for (let index = 0; index < length; index++) {
    const key = storage.key(index)
    if (!key) continue
    const field = fields.find(name => key.startsWith(prefixes[name]))
    if (!field) continue
    const id = key.slice(prefixes[field].length)
    const value = storage.getItem(key)
    if (!id || value === null) continue
    const drafts = (state[field] ??= Object.create(null))
    drafts[id] = usesJson(field, android) ? JSON.parse(value) : value
  }
  return state
}

export function restoreProjectState(projectId: string, state: ProjectClientState, android = false, storage = localStorage) {
  for (const field of Object.keys(scalarKeys) as (keyof typeof scalarKeys)[]) {
    const value = state[field]
    if (value !== undefined) storage.setItem(scalarKeys[field] + projectId, value)
  }
  if (state.reading_history !== undefined) {
    storage.setItem(`nforge:reading-history:${projectId}`, JSON.stringify(state.reading_history))
  }
  const prefixes = draftPrefixes(projectId, android)
  for (const field of Object.keys(prefixes) as DraftField[]) {
    for (const [id, value] of Object.entries(state[field] ?? {})) {
      storage.setItem(prefixes[field] + id, usesJson(field, android) ? JSON.stringify(value) : String(value))
    }
  }
}

export const archiveFilename = (name: string) =>
  (name.replace(/[\\/:*?"<>|]/g, '_').trim().slice(0, 65) || 'novel') + '-项目备份.nwa'

export const importAccept = '.txt,.epub,.nwa,text/plain,application/epub+zip,application/vnd.narrative-forge.project,application/octet-stream,application/zip'

export function importFileError(file: File) {
  if (/\.nwa$/i.test(file.name)) return ''
  if (!/\.(txt|epub)$/i.test(file.name)) return '请选择 TXT、EPUB 或 NWA 项目备份文件。'
  if (file.size > 50 * 1024 * 1024) return 'TXT 或 EPUB 文件大小不能超过 50 MB。'
  return ''
}
