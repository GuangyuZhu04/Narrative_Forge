import { BookOpen, LibraryBig, Settings2 } from 'lucide-react'
import { Link, NavLink, useLocation } from 'react-router-dom'

export function StudyHeader() {
  const { pathname } = useLocation()
  return (
    <header className="study-masthead">
      <div className="study-masthead-inner">
        <Link to="/" className="study-brand" aria-label="文脉工坊首页">
          <span className="brand-seal"><BookOpen size={24} strokeWidth={1.5} /></span>
          <span><strong>文脉工坊</strong><small>Narrative Forge</small></span>
        </Link>
        <nav className="masthead-nav" aria-label="主导航">
          <NavLink to="/" end><LibraryBig size={16} />我的书房</NavLink>
          <NavLink to="/settings" state={pathname.startsWith('/projects/') ? { fromWorkspace: pathname } : undefined}><Settings2 size={16} />系统设置</NavLink>
        </nav>
      </div>
    </header>
  )
}
