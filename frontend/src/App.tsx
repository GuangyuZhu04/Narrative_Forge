import React from 'react'
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom'
import { ProjectList } from '@/modules/project/ProjectList'
import { ProjectWorkspace } from '@/modules/workspace/ProjectWorkspace'
import { OutlineEditor } from '@/modules/outline/OutlineEditor'
import { CharacterManager } from '@/modules/character/CharacterManager'
import { SceneManager } from '@/modules/scene/SceneManager'
import { ChapterEditor } from '@/modules/chapter/ChapterEditor'
import { NovelContent } from '@/modules/novel/NovelContent'
import { NovelAgent } from '@/modules/agent/NovelAgent'
import { NovelAgentChat } from '@/modules/agent/NovelAgentChat'
import { AgentContinue } from '@/modules/agent/AgentContinue'
import { NovelDiscussion } from '@/modules/discussion/NovelDiscussion'
import { ConsistencyReport } from '@/modules/consistency/ConsistencyReport'
import { LLMConfigPanel } from '@/modules/llm-config/LLMConfigPanel'
import { ExportPanel } from '@/modules/export/ExportPanel'
import { AudiobookPanel } from '@/modules/audiobook/AudiobookPanel'
import { ChapterPlanning } from '@/modules/chapter-planning/ChapterPlanning'

const App: React.FC = () => {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<ProjectList />} />
        <Route path="/projects/:projectId" element={<ProjectWorkspace />}>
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
        <Route path="/settings" element={<LLMConfigPanel />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  )
}

export default App
