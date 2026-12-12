import { useNavigate } from 'react-router-dom'
import { ArrowLeft, HardDrive, KeyRound, Feather } from 'lucide-react'
import { LLMConfigPanel } from '@/modules/llm-config/LLMConfigPanel'

export function MobileSettings() {
  const navigate = useNavigate()
  return <div className="mobile-settings"><header className="settings-topbar"><button className="icon-button" aria-label="返回" onClick={() => navigate(-1)}><ArrowLeft size={22} /></button><h1>偏好与服务</h1><Feather size={20} /></header><div className="settings-local-card"><span className="feature-icon"><HardDrive size={24} /></span><div><h2>你的随身写作空间</h2><p>作品保存在本机。离线也能整理设定、编辑和导出。</p></div><span className="local-badge">本地</span></div><div className="settings-tip"><KeyRound size={17} /><span>添加自己的模型 API 密钥，即可启用 AI 创作。密钥加密保存在设备内。</span></div><div className="settings-content"><LLMConfigPanel /></div></div>
}
