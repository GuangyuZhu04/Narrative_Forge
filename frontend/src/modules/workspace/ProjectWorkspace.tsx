import { useWorkspaceModels } from '@/features/writing/useThinkingDepth'
import React, { Suspense, useState, useEffect, useLayoutEffect, useRef } from 'react'
import { Link, useLocation, useParams, useOutlet } from 'react-router-dom'
import { StudyHeader } from '@/components/StudyHeader'
import { useProjectStore } from '@/stores/projectStore'
import { RenameProjectModal } from '@/modules/project/RenameProjectModal'
import { BookOpen, ChevronRight, Menu, PanelLeftClose, PanelLeftOpen, Pencil, X } from 'lucide-react'
import { rememberWorkspaceSection, workspaceNavGroups } from './workspaceNavigation'
import { projectApi } from '@/services/api'
import type { Project } from '@/types'

const getWorkspaceSection = (pathname: string, projectId?: string) => {
  if (!projectId) return ''
  const projectPrefix = `/projects/${projectId}/`
  const relativePath = pathname.startsWith(projectPrefix)
    ? pathname.slice(projectPrefix.length)
    : ''
  return relativePath.split('/')[0] || 'outline'
}

export const ProjectWorkspace: React.FC = () => {
  const { projectId } = useParams<{ projectId: string }>()
  return <WorkspaceSession key={projectId} projectId={projectId} />
}

function WorkspaceSession({ projectId }: { projectId?: string }) {
  const location = useLocation()
  useWorkspaceModels()
  const outlet = useOutlet()
  const { currentProject, setCurrentProject } = useProjectStore()
  const [failedProject, setFailedProject] = useState('')
  const [retry, setRetry] = useState(0)
  const [sidebarOpen, setSidebarOpen] = useState(true)
  const [mobileOpen, setMobileOpen] = useState(false)
  const [showRename, setShowRename] = useState(false)
  const mainRef = useRef<HTMLElement | null>(null)
  const [sections, setSections] = useState(() => new Map<string, React.ReactElement>())
  const scrollPositionsRef = useRef<Record<string, number>>({})

  useEffect(() => {
    if (!projectId || currentProject?.id === projectId) return
    let cancelled = false
    void projectApi.get(projectId).then(result => {
      if (!cancelled) setCurrentProject(result as unknown as Project)
    }).catch(() => { if (!cancelled) setFailedProject(projectId) })
    return () => { cancelled = true }
  }, [projectId, currentProject?.id, setCurrentProject, retry])

  const currentSection = getWorkspaceSection(location.pathname, projectId)
  // Fixed writing tools keep their drafts and ongoing Agent sessions. Each chapter owns
  // an editor, document and listeners, so mount only the currently open chapter.
  const isChapter = currentSection === 'chapters'
  if (!isChapter && outlet && !sections.has(currentSection)) {
    setSections(new Map(sections).set(currentSection, outlet))
  }

  useLayoutEffect(() => {
    const main = mainRef.current
    if (!main) return
    const positions = scrollPositionsRef.current
    main.scrollTop = isChapter ? 0 : positions[currentSection] || 0

    return () => {
      if (!isChapter) positions[currentSection] = main.scrollTop
    }
  }, [currentSection, isChapter, location.pathname])

  const navPath = currentSection === 'chapters' ? 'novel' : currentSection
  const group = workspaceNavGroups.find(g => g.items.some(item => item.path === navPath))
  const currentLabel = currentSection === 'chapters' ? '章节编辑' : group?.items.find(item => item.path === navPath)?.label
  const project = currentProject?.id === projectId ? currentProject : null
  useEffect(() => {
    if (project && group) rememberWorkspaceSection(project.id, navPath)
  }, [project, group, navPath])

  return (
    <div className="study-workspace app-wallpaper-root">
      <StudyHeader />
      <div className="workspace-frame" data-compact={!sidebarOpen} data-menu-open={mobileOpen}>
        <div className="workspace-location">
          <button className="mobile-menu-toggle" aria-label="作品目录" aria-controls="workspace-nav" aria-expanded={mobileOpen}
            onClick={() => setMobileOpen(!mobileOpen)}>{mobileOpen ? <X size={19} /> : <Menu size={19} />}</button>
          <span className="workspace-project" title={project?.name}><BookOpen size={16} /><b>{project?.name || '写作项目'}</b></span>
          {project && <button className="rename-project" title="修改项目名称" aria-label="修改项目名称" onClick={() => setShowRename(true)}><Pencil size={14} /></button>}
          <ChevronRight size={14} /><span>{group?.title}</span><ChevronRight size={14} /><strong>{currentLabel}</strong>
        </div>
        <aside className="workspace-aside" id="workspace-nav" aria-label="作品目录">
          <div className="workspace-nav-heading"><span>作品目录</span>
            <button aria-expanded={sidebarOpen} title={sidebarOpen ? '收起目录' : '展开目录'} aria-label={sidebarOpen ? '收起目录' : '展开目录'} onClick={() => setSidebarOpen(!sidebarOpen)}>
              {sidebarOpen ? <PanelLeftClose size={18} /> : <PanelLeftOpen size={18} />}
            </button>
          </div>
          <nav className="workspace-links" aria-label="作品工具">
            {workspaceNavGroups.map(({ title, items }) => (
              <section key={title} aria-label={title}>
                <h2>{title}</h2>
                {items.map(({ path, label, icon: Icon }) => (
                  <Link key={path} to={path} title={label} aria-label={label} aria-current={navPath === path ? 'page' : undefined}
                    onClick={() => setMobileOpen(false)}>
                    <Icon size={17} /><span>{label}</span>
                  </Link>
                ))}
              </section>
            ))}
          </nav>
        </aside>
        <main ref={mainRef} className="workspace-main" aria-label={currentLabel}>
          {!project && failedProject === projectId && <div className="shelf-error" role="alert">无法载入作品信息。
            <button onClick={() => { setFailedProject(''); setRetry(retry + 1) }}>重试</button>
          </div>}
          {Array.from(sections, ([section, element]) => (
            <div key={section} className={section === currentSection ? 'h-full' : 'hidden'}>
              <Suspense fallback={<p role="status">正在打开页面…</p>}>{element}</Suspense>
            </div>
          ))}
          {isChapter && <div className="h-full"><Suspense fallback={<p role="status">正在打开章节…</p>}>{outlet}</Suspense></div>}
        </main>
      </div>
      <RenameProjectModal
        open={showRename}
        project={project}
        onClose={() => setShowRename(false)}
      />
    </div>
  )
}
