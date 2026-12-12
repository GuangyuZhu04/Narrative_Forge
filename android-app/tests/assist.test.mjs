import assert from 'node:assert/strict'
import test from 'node:test'
import { candidateRange, plainTextParagraphs, requiresSelection } from '../src/features/writing/assist.ts'

const snapshot = { chapterId: 'chapter-1', document: 'original document', from: 5, to: 12, end: 40, action: 'rewrite' }

test('targeted edits replace the captured selection instead of the current cursor', () => {
  for (const action of ['rewrite', 'polish', 'expand']) {
    assert.equal(requiresSelection(action), true)
    assert.deepEqual(candidateRange({ ...snapshot, action }, 'chapter-1', snapshot.document), { from: 5, to: 12 })
  }
})

test('edited documents and a different chapter reject stale candidates', () => {
  assert.throws(() => candidateRange(snapshot, 'chapter-1', 'new text'), /正文已变化/)
  assert.throws(() => candidateRange(snapshot, 'chapter-2', snapshot.document), /正文已变化/)
})

test('continuation appends to captured chapter end and dialogue uses original insertion anchor', () => {
  assert.deepEqual(candidateRange({ ...snapshot, action: 'continue' }, 'chapter-1', snapshot.document), { from: 40, to: 40 })
  assert.deepEqual(candidateRange({ ...snapshot, action: 'dialogue' }, 'chapter-1', snapshot.document), { from: 12, to: 12 })
})

test('summaries cannot replace manuscript and local edits require a selection', () => {
  assert.throws(() => candidateRange({ ...snapshot, action: 'summarize' }, 'chapter-1', snapshot.document), /仅供参考/)
  assert.throws(() => candidateRange({ ...snapshot, from: 5, to: 5 }, 'chapter-1', snapshot.document), /先选中/)
})

test('model HTML and newlines become literal text nodes', () => {
  assert.deepEqual(plainTextParagraphs('<img src=x onerror=alert(1)>\r\n\r\n第二段'), [
    { type: 'paragraph', content: [{ type: 'text', text: '<img src=x onerror=alert(1)>' }] },
    { type: 'paragraph', content: [] },
    { type: 'paragraph', content: [{ type: 'text', text: '第二段' }] },
  ])
})
