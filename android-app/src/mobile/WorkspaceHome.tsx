import { useEffect, useState } from 'react'
import { Link, useLocation, useParams } from 'react-router-dom'
import { ArrowUpRight, ArrowRight, BookOpen, Feather, FileText, Sparkles } from 'lucide-react'
import { chapterApi, characterApi } from '@/services/api'
import { useProjectStore } from '@/stores/projectStore'
import { sections } from './navigation'
import type { Chapter, Character } from '@/types'

export function WorkspaceHome() {
  const { projectId } = useParams()
  const { pathname } = useLocation()
  const { currentProject } = useProjectStore()
  const [chapters, setChapters] = useState<Chapter[]>([])
  const [people, setPeople] = useState(0)
  const [error, setError] = useState('')
  useEffect(() => {
    if (!projectId || !pathname.endsWith('/overview')) return
    let cancelled = false
    Promise.all([chapterApi.list(projectId), characterApi.list(projectId)]).then(([c, p]) => {
      if (cancelled) return
      setChapters((c as unknown as { data: Chapter[] }).data || [])
      setPeople((p as unknown as { data: Character[] }).data?.length || 0)
      setError('')
    }).catch(() => { if (!cancelled) setError('暂时无法读取创作统计，仍可进入各模块继续。') })
    return () => { cancelled = true }
  }, [projectId, pathname])
  const words = chapters.reduce((sum, chapter) => sum + chapter.word_count, 0)
  const recent = [...chapters].sort((a, b) => b.updated_at.localeCompare(a.updated_at))[0]
  return <div className="hub-page">
    <div className="page-intro"><span className="eyebrow">YOUR WRITING SPACE</span><h1>让故事，慢慢生长。</h1><p>{currentProject?.description || '从一个灵感开始，把心中的世界写下来。'}</p></div>
    <Link to="../novel" className="continue-card"><div><span className="small-label"><Feather size={14} />回到创作</span><h2>{recent?.title || currentProject?.name || '写下第一章'}</h2><p>{recent ? `${recent.word_count.toLocaleString()} 字 · 继续打磨你的故事` : '打开正文编辑器，开启新的篇章'}</p><span className="inline-cta">继续写作 <ArrowRight size={17} /></span></div><BookOpen className="continue-art" size={112} strokeWidth={0.7} /></Link>
    {error && <p className="inline-error" role="alert">{error}</p>}
    <div className="writing-stats"><div><strong>{words.toLocaleString()}</strong><span>累计字数</span></div><div><strong>{chapters.length}</strong><span>故事章节</span></div><div><strong>{people}</strong><span>人物档案</span></div></div>
    <div className="section-heading"><h2>创作的下一步</h2><span>一点一滴，构筑世界</span></div>
    <div className="quick-grid">{sections.filter(item => ['agent-chat', 'outline', 'characters', 'scenes'].includes(item.path)).map(item => <Link to={`../${item.path}`} key={item.path} className="feature-card"><span className={`feature-icon tint-${item.group}`}><item.icon size={22} /></span><ArrowUpRight className="feature-arrow" size={18} /><h3>{item.label}</h3><p>{item.description}</p></Link>)}</div>
    <div className="writing-note"><Sparkles size={19} /><p>不必一次写得完美。先把故事写下来，再和 AI 一起打磨。</p></div>
  </div>
}

export function WorkspaceHub({ kind }: { kind: 'library' | 'tools' }) {
  const items = sections.filter(item => item.group === kind)
  return <div className="hub-page"><div className="page-intro"><span className="eyebrow">{kind === 'library' ? 'STORY BIBLE' : 'WRITING TOOLKIT'}</span><h1>{kind === 'library' ? '你的故事世界' : '为作品，再进一步'}</h1><p>{kind === 'library' ? '让每个人物、每处场景，都有迹可循。' : '讨论、检查、聆听，再把故事分享出去。'}</p></div><div className="hub-list">{items.map((item, index) => <Link key={item.path} to={`../${item.path}`} className="hub-item"><span className={`feature-icon tone-${index}`}><item.icon size={25} /></span><div><h2>{item.label}</h2><p>{item.description}</p></div><ArrowUpRight size={20} /></Link>)}</div><div className="writing-note"><FileText size={18} /><p>{kind === 'library' ? '设定会成为 AI 创作和一致性检查的参考。' : '作品与设置保存在这台设备，AI 和语音生成需要联网。'}</p></div></div>
}
