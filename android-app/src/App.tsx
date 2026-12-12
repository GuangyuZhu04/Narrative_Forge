import { lazy, Suspense } from 'react'
import { HashRouter, Routes, Route, Navigate } from 'react-router-dom'
import { ProjectList } from '@/modules/project/ProjectList'
import { NativeLifecycle } from '@/mobile/NativeLifecycle'
import { VoiceInput } from '@/features/voice/VoiceInput'

const ProjectWorkspace = lazy(() => import('@/modules/workspace/ProjectWorkspace').then(m => ({ default: m.ProjectWorkspace })))
const WorkspaceHome = lazy(() => import('@/mobile/WorkspaceHome').then(m => ({ default: m.WorkspaceHome })))
const WorkspaceHub = lazy(() => import('@/mobile/WorkspaceHome').then(m => ({ default: m.WorkspaceHub })))
const MobileSettings = lazy(() => import('@/mobile/MobileSettings').then(m => ({ default: m.MobileSettings })))
const OutlineEditor = lazy(() => import('@/modules/outline/OutlineEditor').then(m => ({ default: m.OutlineEditor })))
const CharacterManager = lazy(() => import('@/modules/character/CharacterManager').then(m => ({ default: m.CharacterManager })))
const SceneManager = lazy(() => import('@/modules/scene/SceneManager').then(m => ({ default: m.SceneManager })))
const ChapterEditor = lazy(() => import('@/modules/chapter/ChapterEditor').then(m => ({ default: m.ChapterEditor })))
const NovelContent = lazy(() => import('@/modules/novel/NovelContent').then(m => ({ default: m.NovelContent })))
const NovelAgent = lazy(() => import('@/modules/agent/NovelAgent').then(m => ({ default: m.NovelAgent })))
const NovelAgentChat = lazy(() => import('@/modules/agent/NovelAgentChat').then(m => ({ default: m.NovelAgentChat })))
const AgentContinue = lazy(() => import('@/modules/agent/AgentContinue').then(m => ({ default: m.AgentContinue })))
const NovelDiscussion = lazy(() => import('@/modules/discussion/NovelDiscussion').then(m => ({ default: m.NovelDiscussion })))
const ConsistencyReport = lazy(() => import('@/modules/consistency/ConsistencyReport').then(m => ({ default: m.ConsistencyReport })))
const ExportPanel = lazy(() => import('@/modules/export/ExportPanel').then(m => ({ default: m.ExportPanel })))
const AudiobookPanel = lazy(() => import('@/modules/audiobook/AudiobookPanel').then(m => ({ default: m.AudiobookPanel })))
const ChapterPlanning = lazy(() => import('@/modules/chapter-planning/ChapterPlanning').then(m => ({ default: m.ChapterPlanning })))

export default function App() {
  return <HashRouter><NativeLifecycle /><VoiceInput /><Suspense fallback={<div className="loading-page" role="status"><span className="loading-dot" />正在打开创作空间…</div>}>
    <Routes>
      <Route path="/" element={<ProjectList />} />
      <Route path="/settings" element={<MobileSettings />} />
      <Route path="/projects/:projectId" element={<ProjectWorkspace />}>
        <Route path="overview" element={<WorkspaceHome />} />
        <Route path="library" element={<WorkspaceHub kind="library" />} />
        <Route path="tools" element={<WorkspaceHub kind="tools" />} />
        <Route path="outline" element={<OutlineEditor />} />
        <Route path="chapter-plans" element={<ChapterPlanning />} />
        <Route path="characters" element={<CharacterManager />} />
        <Route path="scenes" element={<SceneManager />} />
        <Route path="agent-chat" element={<NovelAgentChat />} />
        <Route path="agent" element={<NovelAgent />} />
        <Route path="agent-continue" element={<AgentContinue />} />
        <Route path="chapters/:chapterId" element={<ChapterEditor />} />
        <Route path="novel" element={<NovelContent />} />
        <Route path="discussion" element={<NovelDiscussion />} />
        <Route path="consistency" element={<ConsistencyReport />} />
        <Route path="audiobook" element={<AudiobookPanel />} />
        <Route path="export" element={<ExportPanel />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  </Suspense></HashRouter>
}
