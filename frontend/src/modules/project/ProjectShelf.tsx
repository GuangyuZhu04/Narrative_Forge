import { useState } from 'react'
import { ArrowDownUp, ArrowUpRight, BookOpen, BookPlus, ChevronDown, FileUp, ImagePlus, LibraryBig, ListTree, Loader2, Pencil, RefreshCw, Search, Trash2, X } from 'lucide-react'
import type { Project } from '@/types'

interface ShelfProps {
  projects: Project[]
  loading: boolean
  loadFailed: boolean
  busyCover: string | null
  onRetry: () => void
  onCreate: () => void
  onOpen: (project: Project) => void
  onRename: (project: Project) => void
  onDelete: (project: Project) => void
  onCover: (project: Project, file: File | null) => void
  onRemoveCover: (project: Project) => void
}

const guide = [
  { title: '从空白书稿开始', icon: BookPlus, text: '点击「新建项目」填写书名。进入作品后，可先在「创作构思」里列出大纲，再逐章落笔。' },
  { title: '接着已有的小说写', icon: FileUp, text: '点击「导入作品」可从 NWA 项目备份恢复书稿和创作资料，也可选择 TXT 或 EPUB 文件导入小说正文。' },
  { title: '找到合适的写作工具', icon: ListTree, text: '作品目录按构思、正文写作和校阅出版分组。在同一浏览器重新打开书稿，会回到上次使用的栏目。' },
]

export function StudyGuide() {
  return (
    <aside className="study-guide" aria-labelledby="guide-heading">
      <div className="guide-heading"><BookOpen size={19} /><h2 id="guide-heading">案头指南</h2></div>
      {guide.map(({ title, icon: Icon, text }, index) => (
        <details key={title} className="guide-entry" open={index === 0}>
          <summary><Icon size={16} /><span>{title}</span><ChevronDown size={15} /></summary>
          <p>{text}</p>
        </details>
      ))}
    </aside>
  )
}

export function ProjectShelf(props: ShelfProps) {
  const { projects, loading, loadFailed } = props
  const [query, setQuery] = useState('')
  const [order, setOrder] = useState('updated')
  const keyword = query.trim().toLocaleLowerCase()
  const visible = projects.filter(p => [p.name, p.description || ''].some(value => value.toLocaleLowerCase().includes(keyword)))
  visible.sort((a, b) => order === 'name'
    ? a.name.localeCompare(b.name, 'zh-CN')
    : Date.parse(b.updated_at) - Date.parse(a.updated_at))

  return (
    <section className="project-shelf" aria-labelledby="shelf-heading">
      <div className="shelf-heading">
        <div className="shelf-title"><LibraryBig size={22} /><h2 id="shelf-heading">作品书架</h2>
          {(!loadFailed || projects.length > 0) && !loading && <span>{projects.length} 部</span>}
        </div>
        <div className="shelf-tools">
          <label className="shelf-search"><Search size={15} />
            <input type="search" aria-label="搜索书名或简介" placeholder="搜索书名或简介" value={query} onChange={e => setQuery(e.target.value)} />
          </label>
          <label className="shelf-order"><ArrowDownUp size={14} />
            <select aria-label="作品排序" value={order} onChange={e => setOrder(e.target.value)}>
              <option value="updated">最近更新</option><option value="name">按书名</option>
            </select>
          </label>
        </div>
      </div>
      {loadFailed && <div role="alert" className="shelf-error">书架加载失败，请检查服务连接。<button onClick={props.onRetry}><RefreshCw size={14}/>重新加载</button></div>}
      {loading && !projects.length ? <div className="shelf-empty" role="status"><Loader2 className="animate-spin" />正在取阅书稿…</div>
        : visible.length > 0 ? (
          <div className="book-grid">
            {visible.map(p => (
              <article className="shelf-book" key={p.id}>
                <button className="book-open" onClick={() => props.onOpen(p)} aria-label={`打开《${p.name}》`}>
                  <span className="book-cover" data-tone={p.id.charCodeAt(p.id.length - 1) % 3}>
                    {p.cover_url ? <img src={p.cover_url} alt="" /> : <><i className="book-binding" /><span className="book-slip">{p.name}</span></>}
                  </span>
                  <span className="book-info">
                    <strong>{p.name}</strong>
                    {p.description && <span className="book-desc">{p.description}</span>}
                    <small>更新于 {new Date(p.updated_at).toLocaleDateString('zh-CN')}</small>
                    <span className="book-enter">进入书稿 <ArrowUpRight size={14} /></span>
                  </span>
                </button>
                <div className="book-tools">
                  <button onClick={() => props.onRename(p)}><Pencil size={13} />改名</button>
                  <label className="cover-upload"><ImagePlus size={14} />{p.cover_url ? '换封面' : '加封面'}
                    <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" disabled={props.busyCover === p.id}
                      aria-label={`为《${p.name}》选择封面`} onChange={e => { props.onCover(p, e.target.files?.[0] || null); e.target.value = '' }} />
                  </label>
                  {p.cover_url && <button title="移除封面" aria-label={`移除《${p.name}》封面`} disabled={props.busyCover === p.id} onClick={() => props.onRemoveCover(p)}><X size={14} /></button>}
                  <button className="delete-book" title="删除项目" aria-label={`删除《${p.name}》`} onClick={() => props.onDelete(p)}><Trash2 size={14} /></button>
                </div>
              </article>
            ))}
          </div>
        ) : !loadFailed && (
          <div className="shelf-empty">
            <span className="empty-emblem">{keyword ? <Search /> : <LibraryBig />}</span>
            <h3>{keyword ? '没有找到相符的作品' : '书架尚空'}</h3>
            <p>{keyword ? '试试其他书名或简介关键词。' : '从一部新作开始，让第一个故事在这里落笔。'}</p>
            <button className="ink-link" onClick={keyword ? () => setQuery('') : props.onCreate}>
              {keyword ? '清除搜索' : '创建第一部作品'} <ArrowUpRight size={14} />
            </button>
          </div>
        )}
    </section>
  )
}
