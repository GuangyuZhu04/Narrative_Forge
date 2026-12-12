import type { Editor } from '@tiptap/react'

export interface VoiceTarget {
  element: HTMLElement
  label: string
  isAvailable(): boolean
  begin(): (text: string) => boolean
}

const editors = new WeakMap<HTMLElement, VoiceTarget>()
const changedMessage = '输入框、光标或文字已改变，语音输入已停止，请重新开始。'

/** Respect UTF-16 maxlength without cutting an emoji's surrogate pair. */
export function insertDictation(value: string, start: number, end: number, transcript: string, maxLength = -1) {
  const room = maxLength < 0 ? Infinity : Math.max(0, maxLength - value.length + end - start)
  let inserted = ''
  for (const character of transcript) {
    if (inserted.length + character.length > room) break
    inserted += character
  }
  // No text must never delete an existing selection.
  return {
    value: inserted ? value.slice(0, start) + inserted + value.slice(end) : value,
    caret: inserted ? start + inserted.length : start,
    complete: inserted.length === transcript.length,
    inserted,
  }
}

function visible(element: HTMLElement) {
  return element.isConnected && !element.closest('[hidden], [inert], [aria-hidden="true"], [data-voice-input="off"]')
    && element.getClientRects().length > 0 && getComputedStyle(element).visibility === 'visible'
}

function isTextField(element: Element): element is HTMLInputElement | HTMLTextAreaElement {
  return element instanceof HTMLTextAreaElement || (element instanceof HTMLInputElement && ['text', 'search'].includes(element.type))
}

export function findVoiceTarget(element: EventTarget | null): VoiceTarget | null {
  if (!(element instanceof HTMLElement) || element.closest('[data-voice-input="off"]')) return null
  if (isTextField(element)) {
    const isAvailable = () => visible(element) && isTextField(element) && !element.matches(':disabled') && !element.readOnly
    if (!isAvailable()) return null
    const labelElement = element.labels?.[0] || element.parentElement?.querySelector('label')
    const labelCopy = labelElement?.cloneNode(true) as HTMLElement | undefined
    // Mobile forms wrap the textarea inside its label; omit the field's text.
    labelCopy?.querySelectorAll('input, textarea, select, [contenteditable]').forEach(control => control.remove())
    const label = element.getAttribute('aria-label') || labelCopy?.textContent || element.placeholder || '当前输入框'
    return {
      element,
      label: label.trim(),
      isAvailable,
      begin() {
        let expected = element.value
        let start = element.selectionStart ?? expected.length
        let end = element.selectionEnd ?? start
        return (transcript) => {
          if (!isAvailable() || element.value !== expected || element.selectionStart !== start || element.selectionEnd !== end) {
            throw new Error(changedMessage)
          }
          const text = element instanceof HTMLInputElement ? transcript.replace(/[\r\n]+/g, ' ') : transcript
          const next = insertDictation(expected, start, end, text, element.maxLength)
          if (next.inserted) {
            // Use the native setter so React's controlled onChange sees a real value change.
            const prototype = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
            Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(element, next.value)
            element.setSelectionRange(next.caret, next.caret)
            element.dispatchEvent(new Event('input', { bubbles: true }))
            if (element.value !== next.value) throw new Error(changedMessage)
            expected = next.value
            start = end = next.caret
          }
          return next.complete
        }
      },
    }
  }
  const editable = element.closest<HTMLElement>('[contenteditable="true"]')
  const target = editable ? editors.get(editable) : undefined
  return target?.isAvailable() ? target : null
}

/** Insert plain text through Tiptap transactions, preserving history and autosave. */
export function registerVoiceEditor(editor: Editor) {
  const element = editor.view.dom
  const isAvailable = () => !editor.isDestroyed && editor.isEditable && visible(element)
  const target: VoiceTarget = {
    element,
    label: '章节正文',
    isAvailable,
    begin() {
      let expectedDoc = editor.state.doc
      let { from, to } = editor.state.selection
      return (text) => {
        if (!isAvailable() || editor.state.doc !== expectedDoc || editor.state.selection.from !== from || editor.state.selection.to !== to) {
          throw new Error(changedMessage)
        }
        editor.view.dispatch(editor.state.tr.insertText(text, from, to).scrollIntoView())
        expectedDoc = editor.state.doc
        ;({ from, to } = editor.state.selection)
        return true
      }
    },
  }
  editors.set(element, target)
  return () => { editors.delete(element) }
}
