import { Bot, ClipboardList, Download, FilePenLine, FileText, Headphones, MapPinned, MessageSquare, PenLine, Shield, Sparkles, Users } from 'lucide-react'

export const workspaceNavGroups = [
  { title: '创作构思', items: [
    { path: 'outline', label: '故事大纲', icon: FileText },
    { path: 'chapter-plans', label: '章节规划', icon: ClipboardList },
    { path: 'characters', label: '人物设定', icon: Users },
    { path: 'scenes', label: '场景设定', icon: MapPinned },
  ] },
  { title: '正文写作', items: [
    { path: 'novel', label: '小说正文', icon: PenLine },
    { path: 'agent-chat', label: '对话创作', icon: Bot },
    { path: 'agent', label: 'Agent 生成', icon: Sparkles },
    { path: 'agent-continue', label: 'Agent 续写改编', icon: FilePenLine },
    { path: 'discussion', label: '小说讨论', icon: MessageSquare },
  ] },
  { title: '校阅出版', items: [
    { path: 'consistency', label: '一致性检查', icon: Shield },
    { path: 'audiobook', label: '有声书', icon: Headphones },
    { path: 'export', label: '作品导出', icon: Download },
  ] },
]

export function lastWorkspaceSection(projectId: string) {
  try {
    const saved = localStorage.getItem(`nwa_workspace_section_${projectId}`)
    return workspaceNavGroups.flatMap(group => group.items).find(item => item.path === saved)
  } catch {
    return undefined
  }
}

export function rememberWorkspaceSection(projectId: string, section: string) {
  try {
    localStorage.setItem(`nwa_workspace_section_${projectId}`, section)
  } catch {
    // The current session also works when browser storage is unavailable.
  }
}
