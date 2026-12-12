import test from 'node:test'
import assert from 'node:assert/strict'
import { archiveFilename, collectProjectState, importFileError, restoreProjectState } from '../src/modules/project/projectArchive.ts'

function memoryStorage() {
  const map = new Map()
  return {
    get length() { return map.size },
    key: i => [...map.keys()][i] ?? null,
    getItem: key => map.get(key) ?? null,
    setItem: (key, value) => map.set(key, value),
  }
}

test('a restored archive retains project-only state across desktop and Android storage formats', () => {
  const storage = memoryStorage()
  const history = { chapterId: 'c1', positions: { c1: 0.4 }, bookmarks: [{ id: 'b1', chapterId: 'c1', excerpt: '段落' }] }
  const state = {
    reading_history: history, workspace_section: 'novel', chat_draft: '未发消息', discussion_draft: '',
    last_outline_id: 'o1', last_chapters: { o1: 'c1' }, novel_drafts: { c1: '正文草稿' },
    chapter_drafts: { c1: '<p>草稿。</p>', c2: '' }, highlight_drafts: { c1: [], c2: [{ text: '草稿' }] },
  }
  storage.setItem('nwa_active_llm_config_id', 'global')
  storage.setItem('nforge:chapter-draft:another-project:c3', '"另一部作品"')
  restoreProjectState('first', state, false, storage)
  assert.equal(storage.getItem('nforge:chapter-draft:first:c1'), '"<p>草稿。</p>"')
  const exported = JSON.parse(JSON.stringify(collectProjectState('first', false, storage)))
  assert.deepEqual(exported, state)
  restoreProjectState('second', exported, true, storage)
  assert.equal(storage.getItem('rich-chapter-draft:second:c1'), '<p>草稿。</p>')
  assert.deepEqual(JSON.parse(JSON.stringify(collectProjectState('second', true, storage))), state)
  assert.deepEqual(collectProjectState('unrelated', false, storage), {})
})

test('large NWA archives use their own import limits and archive names keep the extension', () => {
  assert.equal(importFileError({ name: '还原.NWA', size: 80 * 1024 * 1024 }), '')
  assert.ok(importFileError({ name: '新书.TXT', size: 51 * 1024 * 1024 }))
  assert.ok(importFileError({ name: '还原.nwa.zip', size: 1024 }))
  assert.equal(archiveFilename('夏/秋'), '夏_秋-项目备份.nwa')
})
