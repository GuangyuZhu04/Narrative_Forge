import React, { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useProjectStore } from '@/stores/projectStore'
import { projectApi } from '@/services/api'
import { useObjectUrl } from '@/utils/useObjectUrl'
import { Button } from '@/components/ui/Button'
import { Modal } from '@/components/ui/Modal'
import { Input } from '@/components/ui/Input'
import { RenameProjectModal } from '@/modules/project/RenameProjectModal'
import { StudyHeader } from '@/components/StudyHeader'
import { ProjectShelf, StudyGuide } from './ProjectShelf'
import { importAccept, importFileError, restoreProjectState } from './projectArchive'
import { lastWorkspaceSection } from '@/modules/workspace/workspaceNavigation'
import type { Project } from '@/types'
import {
  FileUp,
  Image as ImageIcon,
  ImagePlus,
  Loader2,
  CalendarDays,
  Plus,
  X,
} from 'lucide-react'

export const ProjectList: React.FC = () => {
  const navigate = useNavigate()
  const { projects, loading, fetchProjects, setCurrentProject, createProject, deleteProject } = useProjectStore()
  const today = new Date()
  const [loadFailed, setLoadFailed] = useState(false)
  const [notice, setNotice] = useState('')
  const [creating, setCreating] = useState(false)
  const [deletingProject, setDeletingProject] = useState<Project | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState('')
  const [showCreate, setShowCreate] = useState(false)
  const [editingProject, setEditingProject] = useState<Project | null>(null)
  const [newName, setNewName] = useState('')
  const [newDesc, setNewDesc] = useState('')
  const [newCoverFile, setNewCoverFile] = useState<File | null>(null)
  const newCoverPreview = useObjectUrl(newCoverFile)
  const [createError, setCreateError] = useState('')
  const [coverBusyProjectId, setCoverBusyProjectId] = useState<string | null>(null)
  const [showImport, setShowImport] = useState(false)
  const [importFile, setImportFile] = useState<File | null>(null)
  const [importProjectName, setImportProjectName] = useState('')
  const [importing, setImporting] = useState(false)
  const [importError, setImportError] = useState('')

  const loadShelf = useCallback(() => fetchProjects().then(
    () => setLoadFailed(false),
    () => setLoadFailed(true),
  ), [fetchProjects])

  useEffect(() => { void loadShelf() }, [loadShelf])

  const resetCreateForm = () => {
    setNewName('')
    setNewDesc('')
    setNewCoverFile(null)
    setCreateError('')
  }

  const setCreateCover = (file: File | null) => {
    setNewCoverFile(file)
    setCreateError('')
  }

  const handleCreate = async () => {
    if (!newName.trim() || creating) return
    setCreating(true)
    setCreateError('')
    try {
      const created = await createProject({
        name: newName.trim(),
        description: newDesc,
      })
      let message = `《${created.name}》已收入书架。`
      if (newCoverFile) {
        try {
          await projectApi.uploadCover(created.id, newCoverFile)
        } catch {
          message = '项目已创建。封面上传失败，可在书架上重新添加。'
        }
      }
      resetCreateForm()
      setShowCreate(false)
      setNotice(message)
      await loadShelf()
    } catch {
      setCreateError('创建失败，请稍后重试')
    } finally {
      setCreating(false)
    }
  }

  const resetImportForm = () => {
    setImportFile(null)
    setImportProjectName('')
    setImportError('')
  }

  const handleImportFileChange = (file: File | null) => {
    setImportError('')
    if (!file) {
      setImportFile(null)
      return
    }
    const error = importFileError(file)
    if (error) {
      setImportFile(null)
      setImportError(error)
      return
    }
    setImportFile(file)
    setImportProjectName('')
  }

  const getImportErrorMessage = (error: unknown) => {
    const detail = (
      error as { response?: { data?: { detail?: unknown } } }
    )?.response?.data?.detail
    return typeof detail === 'string' ? detail : '导入失败，请检查文件后重试'
  }

  const handleImport = async () => {
    if (!importFile || importing) return
    setImporting(true)
    setImportError('')
    try {
      const result = await projectApi.importNovel(importFile, importProjectName)
      const warnings = [...result.warnings]
      if (result.format === 'nwa' && result.client_state) {
        try { restoreProjectState(result.project.id, result.client_state) }
        catch { warnings.push('浏览器未能写入全部书签和草稿。请检查本机存储空间，并保留备份文件。') }
      }
      setCurrentProject(result.project)
      setShowImport(false)
      resetImportForm()
      if (result.format === 'nwa' && warnings.length) {
        setNotice(`《${result.project.name}》已导入。${warnings.join(' ')}`)
        await loadShelf()
      } else {
        const section = result.format === 'nwa' ? lastWorkspaceSection(result.project.id)?.path || 'outline' : 'novel'
        navigate(`/projects/${result.project.id}/${section}`)
      }
    } catch (error) {
      setImportError(getImportErrorMessage(error))
    } finally {
      setImporting(false)
    }
  }

  const handleDelete = async () => {
    if (!deletingProject || deleting) return
    setDeleting(true)
    try {
      await deleteProject(deletingProject.id)
      setNotice(`《${deletingProject.name}》已删除。`)
      setDeletingProject(null)
    } catch {
      setDeleteError('删除失败，请重试。')
    } finally {
      setDeleting(false)
    }
  }

  const handleCoverUpload = async (project: Project, file: File | null) => {
    if (!file) return
    if (!file.type.startsWith('image/')) return
    setCoverBusyProjectId(project.id)
    try {
      await projectApi.uploadCover(project.id, file)
      await loadShelf()
    } catch {
      setNotice('封面上传失败，请检查图片后重试。')
    } finally {
      setCoverBusyProjectId(null)
    }
  }

  const handleCoverDelete = async (project: Project) => {
    setCoverBusyProjectId(project.id)
    try {
      await projectApi.deleteCover(project.id)
      await loadShelf()
    } catch {
      setNotice('封面移除失败，请重试。')
    } finally {
      setCoverBusyProjectId(null)
    }
  }

  const handleOpen = (project: Project) => {
    setCurrentProject(project)
    const section = lastWorkspaceSection(project.id)?.path || 'outline'
    navigate(`/projects/${project.id}/${section}`)
  }

  return (
    <div className="study-home app-wallpaper-root">
      <StudyHeader />
      <main className="study-width study-home-main">
        <section className="study-hero" aria-labelledby="study-title">
          <div className="hero-content">
            <time className="hero-date" dateTime={today.toLocaleDateString('sv-SE')}>
              <CalendarDays size={14} />{today.toLocaleDateString('zh-CN', { year: 'numeric', month: 'long', day: 'numeric', weekday: 'long' })}
            </time>
            <h1 id="study-title">我的书房</h1>
            <p>整理案头书稿，续写未完的篇章。</p>
            <div className="hero-actions">
              <Button onClick={() => setShowCreate(true)}><Plus size={17} />新建项目</Button>
              <Button variant="outline" onClick={() => setShowImport(true)}><FileUp size={16} />导入作品</Button>
            </div>
          </div>
        </section>
        {notice && <div className="shelf-notice" role="status">{notice}<button aria-label="关闭提示" onClick={() => setNotice('')}><X size={15} /></button></div>}
        <div className="study-collection">
          <ProjectShelf projects={projects} loading={loading} loadFailed={loadFailed} busyCover={coverBusyProjectId}
            onRetry={loadShelf} onCreate={() => setShowCreate(true)} onOpen={handleOpen} onRename={setEditingProject}
            onDelete={p => { setDeleteError(''); setDeletingProject(p) }} onCover={handleCoverUpload} onRemoveCover={handleCoverDelete} />
          <StudyGuide />
        </div>
      </main>
      <Modal open={Boolean(deletingProject)} title="删除写作项目" onClose={() => { if (!deleting) setDeletingProject(null) }}>
        <p className="mb-5 break-words text-sm">删除《{deletingProject?.name}》及其中的书稿和设定？此操作无法撤销。</p>
        {deleteError && <p className="mb-3 text-sm text-red-700" role="alert">{deleteError}</p>}
        <div className="flex justify-end gap-2">
          <Button variant="outline" disabled={deleting} onClick={() => setDeletingProject(null)}>保留作品</Button>
          <Button variant="destructive" disabled={deleting} onClick={handleDelete}>{deleting ? '正在删除…' : '确认删除'}</Button>
        </div>
      </Modal>

      <Modal
        open={showCreate}
        onClose={() => {
          if (creating) return
          setShowCreate(false)
          resetCreateForm()
        }}
        title="新建写作项目"
      >
        <form className="space-y-4" onSubmit={e => { e.preventDefault(); void handleCreate() }}>
          <Input
            label="项目名称"
            autoFocus
            maxLength={200}
            required
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
          />
          <div>
            <label htmlFor="project-description" className="mb-1 block text-sm font-medium text-gray-700">
              项目描述
            </label>
            <textarea
              id="project-description"
              className="w-full rounded-md border p-2 text-sm"
              rows={3}
              value={newDesc}
              onChange={(e) => setNewDesc(e.target.value)}
            />
          </div>
          <div>
            <label className="mb-2 block text-sm font-medium text-gray-700">
              小说封面
            </label>
            <div className="flex items-center gap-4">
              <div className="flex h-32 w-24 flex-shrink-0 items-center justify-center overflow-hidden rounded-md border bg-gray-100">
                {newCoverPreview ? (
                  <img
                    src={newCoverPreview}
                    alt="小说封面预览"
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <ImageIcon className="h-8 w-8 text-gray-300" />
                )}
              </div>
              <div className="space-y-2">
                <label className="inline-flex cursor-pointer items-center justify-center rounded-md border border-gray-300 bg-white px-3 py-1.5 text-xs font-medium transition-colors hover:bg-gray-50">
                  <ImagePlus className="mr-1 h-4 w-4" />
                  {newCoverFile ? '更换封面' : '选择封面'}
                  <input
                    className="sr-only"
                    aria-label="选择小说封面"
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/gif"
                    onChange={(event) => {
                      const file = event.currentTarget.files?.[0] || null
                      if (file && !file.type.startsWith('image/')) {
                        setCreateError('请选择图片文件')
                        event.currentTarget.value = ''
                        return
                      }
                      setCreateCover(file)
                      event.currentTarget.value = ''
                    }}
                  />
                </label>
                {newCoverFile && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setCreateCover(null)}
                  >
                    <X className="mr-1 h-4 w-4" />
                    移除封面
                  </Button>
                )}
              </div>
            </div>
          </div>
          {createError && (
            <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
              {createError}
            </div>
          )}
          <div className="flex justify-end gap-2">
            <Button
              variant="outline"
              disabled={creating}
              onClick={() => {
                setShowCreate(false)
                resetCreateForm()
              }}
            >
              取消
            </Button>
            <Button type="submit" disabled={creating || !newName.trim()}>{creating ? '正在创建…' : '创建'}</Button>
          </div>
        </form>
      </Modal>
      <Modal
        open={showImport}
        onClose={() => {
          if (importing) return
          setShowImport(false)
          resetImportForm()
        }}
        title="导入作品"
      >
        <div className="space-y-4">
          <div className="rounded-md border border-blue-100 bg-blue-50 px-3 py-2 text-sm leading-6 text-blue-800">
            NWA 项目备份会还原为书架上的新项目。TXT 会识别章节标题，EPUB 会按阅读顺序导入正文及书籍信息。
          </div>
          <div>
            <label className="mb-1 block text-sm font-medium text-gray-700">
              作品文件
            </label>
            <label
              className={`flex min-h-24 cursor-pointer flex-col items-center justify-center rounded-md border border-dashed px-4 py-3 text-center transition-colors hover:bg-gray-50 ${
                importing ? 'pointer-events-none opacity-60' : ''
              }`}
            >
              <FileUp className="mb-2 h-6 w-6 text-gray-400" />
              <span className="text-sm font-medium text-gray-700">
                {importFile ? importFile.name : '选择 NWA、TXT 或 EPUB 文件'}
              </span>
              <span className="mt-1 text-xs text-gray-400">TXT 和 EPUB 最大 50 MB</span>
              <input
                className="sr-only"
                aria-label="选择作品文件"
                type="file"
                accept={importAccept}
                disabled={importing}
                onChange={(event) => {
                  handleImportFileChange(event.currentTarget.files?.[0] || null)
                  event.currentTarget.value = ''
                }}
              />
            </label>
          </div>
          <Input
            label="项目名称（可选）"
            value={importProjectName}
            maxLength={200}
            disabled={importing}
            placeholder="默认沿用原项目名称、书名或文件名"
            onChange={(event) => setImportProjectName(event.target.value)}
          />
          {importError && (
            <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
              {importError}
            </div>
          )}
          <div className="flex justify-end gap-2">
            <Button
              variant="outline"
              disabled={importing}
              onClick={() => {
                setShowImport(false)
                resetImportForm()
              }}
            >
              取消
            </Button>
            <Button disabled={!importFile || importing} onClick={handleImport}>
              {importing ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  正在导入
                </>
              ) : (
                <>
                  <FileUp className="mr-2 h-4 w-4" />
                  导入并创建项目
                </>
              )}
            </Button>
          </div>
        </div>
      </Modal>
      <RenameProjectModal
        open={Boolean(editingProject)}
        project={editingProject}
        onClose={() => setEditingProject(null)}
      />
    </div>
  )
}
