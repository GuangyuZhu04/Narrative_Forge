import { useWorkspaceModels } from '@/features/writing/useThinkingDepth'
import { Suspense, useEffect, useState, type ReactElement } from 'react'
import { Link, Navigate, useLocation, useNavigate, useOutlet, useParams } from 'react-router-dom'
import { ArrowLeft, ChevronRight, Feather, Settings, Pencil, PanelLeftClose, PanelLeftOpen } from 'lucide-react'
import { useProjectStore } from '@/stores/projectStore'
import { projectApi } from '@/services/api'
import { RenameProjectModal } from '@/modules/project/RenameProjectModal'
import { sections, tabs, sectionGroup, lastSection, rememberSection } from '@/mobile/navigation'
import type { Project } from '@/types'

// Only the fixed writing tools retain drafts and active generation between visits.
// Rich chapter editors flush on exit and own a single, chapter-keyed lifetime.
function WorkspacePages({ section, pathname, outlet }: { section: string; pathname: string; outlet: ReactElement | null }) {
  const [visited, setVisited] = useState(() => new Map<string, ReactElement>())
  const persistent = sections.some(item => item.path === section && item.path !== 'overview')
  if (persistent && outlet && !visited.has(section)) {
    setVisited(new Map(visited).set(section, outlet))
  }
  const fallback = <div className="loading-page" role="status">正在打开…</div>
  return <main className="workspace-main">
    {!persistent && <div key={pathname} className="workspace-page" data-section={section}>
      <Suspense fallback={fallback}>{outlet}</Suspense>
    </div>}
    {Array.from(visited, ([key, element]) => <div key={key} className="workspace-page" data-section={key} hidden={key !== section}>
      <Suspense fallback={fallback}>{element}</Suspense>
    </div>)}
  </main>
}

export function ProjectWorkspace() {
  const { projectId } = useParams()
  const { pathname, state } = useLocation()
  const navigate = useNavigate()
  useWorkspaceModels()
  const outlet = useOutlet()
  const { currentProject, setCurrentProject } = useProjectStore()
  const [rename, setRename] = useState(false)
  const [focused, setFocused] = useState(false)
  const [error, setError] = useState('')
  const section = pathname.split('/')[3] || 'overview'
  const isIndex = pathname.replace(/\/$/, '') === `/projects/${projectId}`
  const group = sectionGroup(section)
  const title = sections.find(item => item.path === section)?.label || (section === 'library' ? '故事设定' : section === 'tools' ? '创作工具' : '章节编辑')
  useEffect(() => {
    if (projectId && !isIndex) rememberSection(projectId, section === 'chapters' ? 'novel' : section)
  }, [projectId, isIndex, section])
  useEffect(() => {
    let cancelled = false
    if (projectId) {
      setError('')
      void projectApi.get(projectId).then(result => {
        if (!cancelled) setCurrentProject(result as unknown as Project)
      }).catch(() => { if (!cancelled) setError('未能读取这部作品，请返回书架重试。') })
    }
    return () => { cancelled = true }
  }, [projectId, setCurrentProject])
  return <div className={`mobile-workspace ${focused ? 'workspace-focused' : ''}`}>
    <aside className="workspace-rail" aria-label="项目导航">
      <Link to="/" className="brand"><span className="brand-mark"><Feather size={21} /></span><span>文脉工坊<small>NARRATIVE FORGE</small></span></Link>
      <Link to="/" className="rail-back"><ArrowLeft size={16} />我的书架</Link>
      <div className="rail-project"><span className="eyebrow">正在创作</span><strong>{currentProject && currentProject.id === projectId ? currentProject.name : '读取作品…'}</strong><button onClick={() => setRename(true)} className="text-action"><Pencil size={13} />修改名称</button></div>
      <nav>{sections.map(item => <Link key={item.path} to={item.path} className={`rail-link ${section === item.path ? 'active' : ''}`} aria-current={section === item.path ? 'page' : undefined}><item.icon size={18} /><span>{item.label}</span>{section === item.path && <span className="nav-dot" />}</Link>)}</nav>
      <Link className="rail-link rail-settings" to="/settings"><Settings size={18} />设置</Link>
    </aside>
    <div className="workspace-body">
      <header className="workspace-header">
        <button className="icon-button phone-only" aria-label="返回书架" onClick={() => navigate('/')}><ArrowLeft size={21} /></button>
        <button className="icon-button tablet-only" aria-label={focused ? '显示项目导航' : '专注模式'} onClick={() => setFocused(!focused)}>{focused ? <PanelLeftOpen size={20} /> : <PanelLeftClose size={20} />}</button>
        <div className="workspace-heading"><span>{currentProject && currentProject.id === projectId ? currentProject.name : '创作空间'}</span><ChevronRight size={14} /><strong>{title}</strong></div>
        <button className="icon-button" aria-label="设置" onClick={() => navigate('/settings')}><Settings size={19} /></button>
      </header>
      {group === 'ai' && <nav className="section-tabs" aria-label="AI 创作方式">{sections.filter(item => item.group === 'ai').map(item => <Link key={item.path} to={item.path} className={section === item.path ? 'active' : ''}>{item.label}</Link>)}</nav>}
      {error ? <div className="page-error" role="alert">{error}<Link to="/">返回书架</Link></div> :
        isIndex ? <Navigate replace to={state?.resume && projectId ? lastSection(projectId) : 'overview'} /> :
        <WorkspacePages key={projectId} section={section} pathname={pathname} outlet={outlet} />}
      <nav className="bottom-nav" aria-label="创作导航">{tabs.map(item => <Link key={item.path} to={item.path} className={group === item.group ? 'active' : ''} aria-current={group === item.group ? 'page' : undefined}><span><item.icon size={21} strokeWidth={group === item.group ? 2.2 : 1.6} /></span><small>{item.label}</small></Link>)}</nav>
    </div>
    <RenameProjectModal open={rename} project={currentProject} onClose={() => setRename(false)} />
  </div>
}
