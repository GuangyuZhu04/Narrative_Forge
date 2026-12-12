import { BookOpen, LayoutDashboard, PenLine, Bot, LibraryBig, SlidersHorizontal, FileText, Users, MapPinned, ClipboardList, Sparkles, FilePenLine, MessageSquare, ShieldCheck, Headphones, Download } from 'lucide-react'

export const sections = [
  { path: 'overview', label: '创作概览', icon: LayoutDashboard, group: 'home', description: '回到故事，继续上次的创作' },
  { path: 'novel', label: '小说正文', icon: PenLine, group: 'write', description: '章节编辑、AI 续写与润色' },
  { path: 'agent-chat', label: '对话创作', icon: Bot, group: 'ai', description: '与 AI 一起，打磨故事的每个想法' },
  { path: 'agent', label: 'Agent 生成', icon: Sparkles, group: 'ai', description: '从创作要求到完整小说，分阶段生成' },
  { path: 'agent-continue', label: '续写与改编', icon: FilePenLine, group: 'ai', description: '延续已有故事，探索另一种可能' },
  { path: 'outline', label: '故事大纲', icon: FileText, group: 'library', description: '梳理卷、章、场景与关键事件' },
  { path: 'chapter-plans', label: '章节规划', icon: ClipboardList, group: 'library', description: '安排情节节奏与每一章的目标' },
  { path: 'characters', label: '人物档案', icon: Users, group: 'library', description: '人物小传、形象与关系图谱' },
  { path: 'scenes', label: '场景设定', icon: MapPinned, group: 'library', description: '地点、时间、氛围与世界细节' },
  { path: 'discussion', label: '小说讨论', icon: MessageSquare, group: 'tools', description: '带着故事上下文展开深入讨论' },
  { path: 'consistency', label: '一致性检查', icon: ShieldCheck, group: 'tools', description: '检查人物、情节与设定中的矛盾' },
  { path: 'audiobook', label: '有声书', icon: Headphones, group: 'tools', description: '配置角色声音，生成并试听章节' },
  { path: 'export', label: '导出作品', icon: Download, group: 'tools', description: '导出 TXT、Markdown、Word 和投稿稿件' },
]
export const tabs = [
  { path: 'overview', label: '概览', icon: BookOpen, group: 'home' },
  { path: 'novel', label: '正文', icon: PenLine, group: 'write' },
  { path: 'agent-chat', label: 'AI 创作', icon: Sparkles, group: 'ai' },
  { path: 'library', label: '设定', icon: LibraryBig, group: 'library' },
  { path: 'tools', label: '工具', icon: SlidersHorizontal, group: 'tools' },
]
export function sectionGroup(path: string) {
  if (path === 'chapters') return 'write'
  if (path === 'library' || path === 'tools') return path
  return sections.find(item => item.path === path)?.group || 'home'
}

const restorableSections = new Set([...sections, ...tabs].map(item => item.path))

export function lastSection(projectId: string) {
  try {
    const saved = localStorage.getItem(`nwa_workspace_section_${projectId}`)
    if (saved && restorableSections.has(saved)) return saved
  } catch { /* A full or unavailable device store must not block navigation. */ }
  return 'overview'
}

export function rememberSection(projectId: string, section: string) {
  if (!restorableSections.has(section)) return
  try { localStorage.setItem(`nwa_workspace_section_${projectId}`, section) }
  catch { /* Navigation still works for this session. */ }
}
