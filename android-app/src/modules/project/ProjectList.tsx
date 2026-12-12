import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ArrowRight, BookOpen, CalendarDays, ChevronRight, Feather, FileUp, ImagePlus, LoaderCircle, MoreHorizontal, Plus, RefreshCw, Search, Sparkles, Trash2, X } from 'lucide-react'
import { StudyHeader } from '@/components/StudyHeader'
import { useProjectStore } from '@/stores/projectStore'
import { projectApi } from '@/services/api'
import { importAccept, importFileError, restoreProjectState } from './projectArchive'
import { Modal } from '@/components/ui/Modal'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import type { Project } from '@/types'

function errorMessage(error: unknown, fallback: string) {
  const detail = (error as { response?: { data?: { detail?: unknown } } })?.response?.data?.detail
  return typeof detail === 'string' ? detail : fallback
}
const statusNames: Record<string, string> = { active: '创作中', draft: '创作中', completed: '已完结', archived: '已归档' }
function dateLabel(value: string) {
  return new Date(value.endsWith('Z') || /[+-]\d\d:\d\d$/.test(value) ? value : `${value}Z`).toLocaleDateString('zh-CN', { month: 'short', day: 'numeric' })
}

export function ProjectList() {
  const navigate = useNavigate()
  const { projects, loading, fetchProjects, setCurrentProject } = useProjectStore()
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState('all')
  const [order, setOrder] = useState('updated')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [dialog, setDialog] = useState<'create' | 'import' | 'edit' | 'delete' | null>(null)
  const [selected, setSelected] = useState<Project | null>(null)
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [cover, setCover] = useState<File | null>(null)
  const [importFile, setImportFile] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)
  const [formError, setFormError] = useState('')
  const [projectStatus, setProjectStatus] = useState('active')
  const load = useCallback(async () => {
    setError('')
    try { await fetchProjects() } catch { setError('书架暂时未能读取。请重试；你的作品仍保存在本机。') }
  }, [fetchProjects])
  useEffect(() => { void load() }, [load])
  const sorted = useMemo(() => [...projects].sort((a, b) => b.updated_at.localeCompare(a.updated_at)), [projects])
  const filtered = useMemo(() => {
    const keyword = query.trim().toLocaleLowerCase()
    const matches = sorted.filter(project => `${project.name} ${project.description || ''}`.toLocaleLowerCase().includes(keyword) &&
      (filter === 'all' || (filter === 'active' ? !['completed', 'archived'].includes(project.status) : project.status === filter)))
    if (order === 'name') matches.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
    return matches
  }, [sorted, query, filter, order])
  const latest = sorted.find(p => p.status !== 'archived')
  const openProject = (project: Project, path?: string) => {
    setCurrentProject(project)
    navigate(`/projects/${project.id}${path ? '/' + path : ''}`, { state: { resume: !path } })
  }
  const openDialog = (type: typeof dialog, project?: Project) => {
    setDialog(type); setSelected(project || null); setName(project?.name || ''); setDescription(project?.description || ''); setProjectStatus(project?.status === 'draft' ? 'active' : project?.status || 'active'); setCover(null); setImportFile(null); setFormError('')
  }
  const closeDialog = () => {
    if (busy) return
    setDialog(null)
    setCover(null)
    setImportFile(null)
  }
  const saveProject = async () => {
    if (!name.trim() || busy) return
    setBusy(true); setFormError('')
    try {
      const project = (dialog === 'edit' && selected
        ? await projectApi.update(selected.id, { name: name.trim(), description, status: projectStatus })
        : await projectApi.create({ name: name.trim(), description })) as unknown as Project
      if (cover) {
        try { await projectApi.uploadCover(project.id, cover) }
        catch { setNotice('作品已保存，封面上传失败，可稍后在作品设置中重试。') }
      }
      setDialog(null)
      setCover(null)
      await load()
      if (dialog === 'create') openProject(project)
    } catch (err) { setFormError(errorMessage(err, '保存失败，请重试。')) }
    finally { setBusy(false) }
  }
  const importNovel = async () => {
    if (!importFile || busy) return
    const fileError = importFileError(importFile)
    if (fileError) { setFormError(fileError); return }
    setBusy(true); setFormError('')
    try {
      const result = await projectApi.importNovel(importFile, name)
      const warnings = [...result.warnings]
      if (result.format === 'nwa' && result.client_state) {
        try { restoreProjectState(result.project.id, result.client_state, true) }
        catch { warnings.push('未能写入全部书签和草稿。请检查本机存储空间，并保留备份文件。') }
      }
      setDialog(null); setImportFile(null); await load()
      if (warnings.length) setNotice(`《${result.project.name}》已导入。${warnings.join(' ')}`)
      else openProject(result.project, result.format === 'nwa' ? undefined : 'novel')
    } catch (err) { setFormError(errorMessage(err, '导入失败，请检查文件后重试。')) }
    finally { setBusy(false) }
  }
  const deleteProject = async () => {
    if (!selected || busy) return
    setBusy(true); setFormError('')
    try { await projectApi.delete(selected.id); setDialog(null); await load() }
    catch (err) { setFormError(errorMessage(err, '删除失败，请重试。')) }
    finally { setBusy(false) }
  }
  return <div className="bookshelf-page">
    <StudyHeader />
    <main className="bookshelf-main">
      <section className="bookshelf-greeting"><div><span className="hero-date"><CalendarDays size={14} />{new Date().toLocaleDateString('zh-CN', { year: 'numeric', month: 'long', day: 'numeric', weekday: 'long' })}</span><h1>我的书房</h1><p>整理案头书稿，续写未完的篇章。</p></div><button className="primary-action new-book-desktop" onClick={() => openDialog('create')}><Plus size={19} />新建作品</button></section>
      {latest && <section className="resume-section"><button className="resume-book" onClick={() => openProject(latest, 'novel')}><span className="resume-symbol"><BookOpen size={27} strokeWidth={1.4} /></span><span className="resume-title"><small>接着上次，写一点</small><strong>{latest.name}</strong></span><span className="resume-cta">继续写作 <ArrowRight size={18} /></span></button><button className="import-shortcut" onClick={() => openDialog('import')}><FileUp size={23} strokeWidth={1.5} /><span>导入作品<small>NWA / TXT / EPUB</small></span><ChevronRight size={17} /></button></section>}
      <section className="shelf-section">
        <div className="shelf-heading"><h2>我的书架 <span>{projects.length}</span></h2><div className="shelf-actions"><select className="shelf-order" aria-label="作品排序" value={order} onChange={event => setOrder(event.target.value)}><option value="updated">最近更新</option><option value="name">按书名</option></select><button className="icon-button" aria-label="刷新书架" onClick={() => void load()} disabled={loading}><RefreshCw size={17} className={loading ? 'spin' : ''} /></button><button className="text-action import-small" onClick={() => openDialog('import')}><FileUp size={17} />导入</button></div></div>
        <div className="shelf-filters"><div className="filter-tabs" aria-label="作品状态">{[['all', '全部作品'], ['active', '创作中'], ['completed', '已完结'], ['archived', '已归档']].map(([value, label]) => <button key={value} aria-pressed={filter === value} onClick={() => setFilter(value)} className={filter === value ? 'active' : ''}>{label}</button>)}</div><label className="book-search"><Search size={17} /><input aria-label="搜索作品" placeholder="寻找一个故事…" value={query} onChange={e => setQuery(e.target.value)} />{query && <button aria-label="清空搜索" onClick={() => setQuery('')}><X size={16} /></button>}</label></div>
        {error && <div className="page-error" role="alert">{error}<button onClick={() => void load()}>重新读取</button></div>}
        {notice && <div className="shelf-notice" role="status"><span>{notice}</span><button className="icon-button" aria-label="关闭提示" onClick={() => setNotice('')}><X size={17} /></button></div>}
        {loading && !projects.length ? <div className="shelf-empty" role="status"><LoaderCircle className="spin" />正在整理书架…</div> : filtered.length ? <div className="book-grid">{filtered.map((project, index) => <article className="book-card" key={project.id}>
          <button className="book-open" onClick={() => openProject(project)} aria-label={`打开《${project.name}》`}><div className={`book-cover cover-${index % 5}`}>{project.cover_url ? <img src={project.cover_url} alt="" loading="lazy" /> : <><div className="cover-line" /><span className="cover-edition">NARRATIVE / {String(index + 1).padStart(2, '0')}</span><strong>{project.name}</strong><span className="cover-motif"><Feather size={48} strokeWidth={0.7} /></span><span className="cover-footer">文脉工坊 · 原创作品</span></>}</div><div className="book-information"><h3>{project.name}</h3><p>{project.description || '一个等待展开的故事'}</p></div></button>
          <div className="book-meta"><span className={`status-dot status-${project.status}`}>{statusNames[project.status] || '创作中'}</span><time>{dateLabel(project.updated_at)}</time><button className="icon-button" aria-label={`管理《${project.name}》`} onClick={() => openDialog('edit', project)}><MoreHorizontal size={20} /></button></div>
        </article>)}<button className="new-book-card" onClick={() => openDialog('create')}><span><Plus size={26} strokeWidth={1.3} /></span><strong>新的故事</strong><small>下一段旅程，从这里开始</small></button></div> : !error && <div className="shelf-empty"><span className="empty-illustration"><Feather size={50} strokeWidth={1} /></span><h3>{query || filter !== 'all' ? '这里还没有作品' : '给你的第一个故事，一个开始'}</h3><p>{query ? '换个关键词试试。' : '新建一部作品，或把正在写的小说带进来。'}</p><div><button className="primary-action" onClick={() => openDialog('create')}><Plus size={18} />新建作品</button><button className="secondary-action" onClick={() => openDialog('import')}><FileUp size={18} />导入作品</button></div></div>}
      </section>
      <footer className="bookshelf-footer"><Sparkles size={14} /><span>灵感随行，落笔有声。</span><span className="footer-local">你的作品 · 保存在本机</span></footer>
    </main>
    <button className="mobile-create-fab" onClick={() => openDialog('create')} aria-label="新建作品"><Plus size={23} />新建作品</button>
    <Modal open={dialog === 'create' || dialog === 'edit'} onClose={closeDialog} title={dialog === 'edit' ? '作品设置' : '开始一个新故事'}>
      <form className="mobile-form" onSubmit={e => { e.preventDefault(); void saveProject() }}><Input label="作品名称" value={name} maxLength={200} required placeholder="给故事取个名字" onChange={e => setName(e.target.value)} /><label className="field-label">故事简介<textarea rows={4} value={description} onChange={e => setDescription(e.target.value)} placeholder="关于这个故事，你最想说什么？" /></label>
        {dialog === 'edit' && <label className="field-label">创作状态<select value={projectStatus} onChange={e => setProjectStatus(e.target.value)}><option value="active">创作中</option><option value="completed">已完结</option><option value="archived">已归档</option></select></label>}
        <label className="file-picker"><ImagePlus size={23} /><span>{cover?.name || '选择作品封面'}<small>可选 · 图片保存在本机</small></span><input type="file" accept="image/*" onChange={e => setCover(e.target.files?.[0] || null)} /></label>
        {dialog === 'edit' && selected?.cover_url && <Button type="button" variant="outline" disabled={busy} onClick={async () => { setBusy(true); try { await projectApi.deleteCover(selected.id); setSelected({ ...selected, cover_url: null }); await load() } catch { setFormError('移除封面失败，请重试。') } finally { setBusy(false) } }}>移除当前封面</Button>}
        {formError && <p className="inline-error" role="alert">{formError}</p>}<div className="form-actions">{dialog === 'edit' && <button type="button" className="danger-action" onClick={() => { setFormError(''); setDialog('delete') }} disabled={busy}><Trash2 size={17} />删除</button>}<Button variant="outline" onClick={closeDialog} disabled={busy}>取消</Button><Button type="submit" disabled={!name.trim() || busy}>{busy ? '正在保存…' : dialog === 'edit' ? '保存修改' : '开始创作'}</Button></div>
      </form>
    </Modal>
    <Modal open={dialog === 'import'} onClose={closeDialog} title="把故事带进来"><div className="mobile-form"><p className="muted">选择 NWA 项目备份可恢复为新项目。TXT 和 EPUB 可导入正文，最大 50 MB。</p><label className="file-picker import-picker"><FileUp size={27} /><span>{importFile?.name || '从设备选择作品文件'}<small>{importFile ? `${(importFile.size / 1024).toFixed(1)} KB` : '点击打开文件选择器'}</small></span><input type="file" accept={importAccept} disabled={busy} onChange={e => setImportFile(e.target.files?.[0] || null)} /></label><Input label="作品名称（可选）" maxLength={200} disabled={busy} placeholder="默认沿用原项目名称、书名或文件名" value={name} onChange={e => setName(e.target.value)} />{formError && <p className="inline-error" role="alert">{formError}</p>}<div className="form-actions"><Button variant="outline" disabled={busy} onClick={closeDialog}>取消</Button><Button disabled={!importFile || busy} onClick={() => void importNovel()}>{busy ? '正在导入，请稍候…' : '导入到书架'}</Button></div></div></Modal>
    <Modal open={dialog === 'delete'} onClose={closeDialog} title="删除这部作品？"><p className="delete-copy">《{selected?.name}》的章节、大纲、人物和其他创作资料都会被删除。建议先在作品的「工具 → 导出」中保留稿件。</p>{formError && <p className="inline-error" role="alert">{formError}</p>}<div className="form-actions"><Button variant="outline" onClick={closeDialog} disabled={busy}>保留作品</Button><Button variant="destructive" onClick={() => void deleteProject()} disabled={busy}>{busy ? '正在删除…' : '确认删除'}</Button></div></Modal>
  </div>
}
