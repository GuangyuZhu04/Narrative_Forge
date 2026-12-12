export type AssistAction = 'continue' | 'rewrite' | 'polish' | 'expand' | 'summarize' | 'dialogue'

export type AssistSnapshot = {
  chapterId: string
  document: string
  from: number
  to: number
  end: number
  action: AssistAction
}

export function requiresSelection(action: AssistAction): boolean {
  return action === 'rewrite' || action === 'polish' || action === 'expand'
}

export function candidateRange(snapshot: AssistSnapshot, chapterId: string, document: string) {
  if (snapshot.chapterId !== chapterId || snapshot.document !== document) {
    throw new Error('正文已变化，请根据当前内容重新生成建议。')
  }
  if (snapshot.action === 'summarize') throw new Error('摘要仅供参考，不替换正文。')
  if (requiresSelection(snapshot.action)) {
    if (snapshot.from === snapshot.to) throw new Error('请先选中需要修改的文本。')
    return { from: snapshot.from, to: snapshot.to }
  }
  const position = snapshot.action === 'continue' ? snapshot.end : snapshot.to
  return { from: position, to: position }
}

// Tiptap treats string input as HTML. Build text nodes so model output stays literal.
export function plainTextParagraphs(text: string) {
  return text.replace(/\r\n?/g, '\n').split('\n').map((line) => ({
    type: 'paragraph',
    content: line ? [{ type: 'text', text: line }] : [],
  }))
}
