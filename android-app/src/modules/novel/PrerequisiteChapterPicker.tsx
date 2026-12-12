import { useId, useState } from 'react'
import { Button } from '@/components/ui/Button'

export interface PrerequisiteChapter {
  id: string
  title: string
  volume_title: string | null
  content_length: number
  has_content: boolean
  badge?: string
}

interface Props {
  chapters: PrerequisiteChapter[]
  selectedIds: string[]
  onChange: (ids: string[]) => void
  disabled?: boolean
  title?: string
  description?: string
  emptyMessage?: string
  searchLabel?: string
}

export function PrerequisiteChapterPicker({
  chapters, selectedIds, onChange, disabled,
  title = '前置章节（可选，可多选）',
  description = '可选择本章之前、不同卷中的章节，补充人物经历、剧情和伏笔。AI 会读取所选章节的最新正文，并继续参考前一章内容；长篇正文会保留结尾摘录。最多选择 50 章。',
  emptyMessage = '本章之前暂无可选章节，可直接开始编写。',
  searchLabel = '搜索前置章节',
}: Props) {
  const [query, setQuery] = useState('')
  const searchId = useId()
  const search = query.trim().toLocaleLowerCase()
  const visibleChapters = chapters.filter((chapter) =>
    `${chapter.volume_title || ''} ${chapter.title}`.toLocaleLowerCase().includes(search)
  )

  return (
    <fieldset disabled={disabled} className="min-w-0 rounded-lg border border-blue-100 bg-blue-50/40 p-3">
      <legend className="px-1 text-sm font-medium text-gray-800">{title}</legend>
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="text-xs text-gray-500" aria-live="polite">已选 {selectedIds.length} 章</span>
        <Button variant="outline" size="sm" disabled={disabled || selectedIds.length === 0} onClick={() => onChange([])}>
          清空选择
        </Button>
      </div>
      <p className="mb-3 text-xs leading-relaxed text-gray-500">
        {description}
      </p>
      {chapters.length > 0 ? (
        <>
          <label htmlFor={searchId} className="sr-only">{searchLabel}</label>
          <input
            id={searchId}
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索章节或卷名"
            className="mb-2 w-full rounded border bg-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
          <div className="max-h-56 space-y-1 overflow-y-auto">
            {visibleChapters.map((chapter) => {
              const selected = selectedIds.includes(chapter.id)
              return (
                <label key={chapter.id} className={`flex items-start gap-2 rounded p-2 text-sm ${selected ? 'bg-blue-100' : 'bg-white'} ${chapter.has_content ? 'cursor-pointer' : 'text-gray-400'}`}>
                  <input
                    type="checkbox"
                    className="mt-1 shrink-0 accent-blue-600"
                    checked={selected}
                    disabled={!chapter.has_content || (!selected && selectedIds.length >= 50)}
                    onChange={(event) => onChange(event.target.checked
                      ? [...selectedIds, chapter.id]
                      : selectedIds.filter((id) => id !== chapter.id))}
                  />
                  <span className="min-w-0 break-words">
                    <span className="block">{chapter.title}</span>
                    <span className="block text-xs text-gray-500">
                      {chapter.volume_title ? `${chapter.volume_title} · ` : ''}
                      {chapter.has_content ? `${chapter.content_length.toLocaleString()} 字符` : '暂无正文，暂不可选'}
                      {chapter.badge ? ` · ${chapter.badge}` : ''}
                    </span>
                  </span>
                </label>
              )
            })}
            {visibleChapters.length === 0 && <p className="p-2 text-xs text-gray-500">没有匹配的章节</p>}
          </div>
        </>
      ) : <p className="text-xs text-gray-500">{emptyMessage}</p>}
    </fieldset>
  )
}
