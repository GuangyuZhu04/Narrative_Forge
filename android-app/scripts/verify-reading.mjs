// Uses preview-reading.py exclusively; creates and removes its own QA project.
import { chromium, expect } from '@playwright/test'
import { readFile, mkdir, writeFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const build = process.argv[2] || 'android'
const { origin, cookie } = JSON.parse(await readFile(path.join(root, `.tools/reading-preview-${build}.json`), 'utf8'))
assert.equal(new URL(origin).hostname, '127.0.0.1')
const output = path.join(root, `.tools/qa/reading-${build}`)
await mkdir(output, { recursive: true })
async function api(route, method = 'GET', data) {
  const response = await fetch(`${origin}/api/v1${route}`, { method, headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: data === undefined ? undefined : JSON.stringify(data) })
  assert.ok(response.ok, `${method} ${route}: ${response.status} ${response.ok ? '' : await response.text()}`)
  return response.status === 204 ? null : response.json()
}
const url = (route) => build === 'android' ? `${origin}/#${route}` : `${origin}${route}`
const project = await api('/projects', 'POST', { name: '阅读与高亮 · 隔离回归' })
const projectRoute = `/projects/${project.id}`
const outline = await api(`${projectRoute}/outlines`, 'POST', { title: '阅读回归大纲' })
const volume = await api(`${projectRoute}/outlines/nodes`, 'POST', { outline_id: outline.id, node_type: 'VOLUME', title: '第一卷 春夜', sort_order: 0 })
const content = '雨落在城门前。\n\n沈知微收起油纸伞，把最后一封信藏进衣袖。\n\n' + Array.from({ length: 70 }, (_, index) => `第${index + 1}段：长街的灯火渐次亮起。她沿着青石路往前走，风里带着春天的气息。那些未曾说出口的话，都留在了昨夜的雨声里。`).join('\n\n')
const chapters = []
for (const [index, title] of ['第一章 雨夜来信', '第二章 山海之间', '第三章 空白等待'].entries()) {
  const node = await api(`${projectRoute}/outlines/nodes`, 'POST', { outline_id: outline.id, parent_id: volume.id, node_type: 'CHAPTER', title, sort_order: index })
  chapters.push(await api(`${projectRoute}/chapters`, 'POST', { outline_node_id: node.id, title, sort_order: index, content: index === 0 ? content : index === 1 ? '<p>山海之间，月色正好。</p><p>她终于读完了那封信。</p><script>window.__readerInjected = true</script>' : '' }))
}
const browser = await chromium.launch({ headless: true })
const context = await browser.newContext({ viewport: build === 'android' ? { width: 393, height: 852 } : { width: 1440, height: 1000 }, hasTouch: build === 'android', isMobile: build === 'android' })
await context.addCookies([{ name: cookie.split('=')[0], value: cookie.slice(cookie.indexOf('=') + 1), url: origin, httpOnly: true, sameSite: 'Strict' }])
await context.route('**/*', route => route.request().url().startsWith(origin) || route.request().url().startsWith('blob:') ? route.continue() : route.abort())
const page = await context.newPage()
page.setDefaultTimeout(12000)
const errors = []
const results = []
page.on('pageerror', (error) => errors.push(error.message))
const editor = page.getByRole('textbox', { name: '章节正文', exact: true })
async function selectText(start, end) {
  await editor.evaluate((element, range) => { element.focus(); element.setSelectionRange(range.start, range.end); element.dispatchEvent(new Event('select', { bubbles: true })) }, { start, end })
}
async function openReader() {
  await page.getByRole('button', { name: '阅读模式', exact: true }).filter({ visible: true }).click()
  await expect(page.getByRole('dialog', { name: '阅读模式', exact: true })).toBeVisible()
  await expect(page.locator('.reader-text')).toBeVisible()
}
async function expectNoOverflow() {
  const sizes = await page.evaluate(() => ({ width: document.documentElement.scrollWidth, viewport: innerWidth, dialog: document.querySelector('.reading-mode')?.scrollWidth }))
  assert.ok(sizes.width <= sizes.viewport + 1, JSON.stringify(sizes))
  if (sizes.dialog) assert.ok(sizes.dialog <= sizes.viewport + 1, JSON.stringify(sizes))
}
try {
  await page.goto(url(`${projectRoute}/novel`))
  await page.getByText('第一卷 春夜', { exact: true }).click()
  await page.getByText('第一章 雨夜来信', { exact: true }).click()
  await expect(editor).toHaveValue(content)
  await selectText(0, 7)
  await page.getByRole('button', { name: '黄色高亮', exact: true }).filter({ visible: true }).click()
  await expect.poll(async () => (await api(`${projectRoute}/chapters/${chapters[0].id}`)).highlights.length).toBe(1)
  await expect(page.locator('.highlight-backdrop mark')).toHaveText('雨落在城门前。')
  assert.equal((await api(`${projectRoute}/chapters/${chapters[0].id}`)).content, content)
  await page.screenshot({ path: path.join(output, 'editor-highlight.png'), fullPage: true })
  results.push('Selection highlights persist independently without changing manuscript or count')

  await selectText(2, 5)
  await page.getByRole('button', { name: '粉色高亮', exact: true }).filter({ visible: true }).click()
  await expect.poll(async () => (await api(`${projectRoute}/chapters/${chapters[0].id}`)).highlights.length).toBe(3)
  await selectText(2, 5)
  await page.getByRole('button', { name: '清除所选高亮', exact: true }).filter({ visible: true }).click()
  await expect.poll(async () => (await api(`${projectRoute}/chapters/${chapters[0].id}`)).highlights.length).toBe(2)
  await editor.press('Control+Home')
  await editor.pressSequentially('序：')
  const edited = '序：' + content
  await expect(editor).toHaveValue(edited)
  await page.getByRole('button', { name: /^(保存|保存到本机)$/ }).filter({ visible: true }).click()
  await expect.poll(async () => (await api(`${projectRoute}/chapters/${chapters[0].id}`)).content).toBe(edited)
  await expect(page.locator('.highlight-backdrop mark').first()).toHaveText('雨落')
  results.push('Overlapping colors, partial removal, and edits before a highlighted quote')

  await expect.poll(async () => (await api(`${projectRoute}/chapters/${chapters[0].id}`)).highlights[0].start).toBe(2)
  const chapterPattern = `**${projectRoute}/chapters/${chapters[0].id}`
  let failHighlightSave = true
  const failOnce = (route) => {
    if (failHighlightSave && route.request().method() === 'PUT' && route.request().postDataJSON()?.highlights) return route.fulfill({ status: 503, contentType: 'application/json', body: '{"detail":"isolated save failure"}' })
    return route.fallback()
  }
  await context.route(chapterPattern, failOnce)
  await selectText(0, 2)
  await page.getByRole('button', { name: '蓝色高亮', exact: true }).filter({ visible: true }).click()
  await expect(page.getByText('高亮保存失败，已保留本机草稿。', { exact: false }).filter({ visible: true })).toBeVisible()
  assert.equal(await page.evaluate((key) => JSON.parse(localStorage.getItem(key)).length, `nforge:highlight-draft:${project.id}:${chapters[0].id}`), 3)
  failHighlightSave = false
  await page.getByRole('button', { name: '重试', exact: true }).filter({ visible: true }).click()
  await expect.poll(async () => (await api(`${projectRoute}/chapters/${chapters[0].id}`)).highlights.length).toBe(3)
  await selectText(0, 2)
  await page.getByRole('button', { name: '清除所选高亮', exact: true }).filter({ visible: true }).click()
  await expect.poll(async () => (await api(`${projectRoute}/chapters/${chapters[0].id}`)).highlights.length).toBe(2)
  await context.unroute(chapterPattern, failOnce)
  results.push('Failed highlight saves preserve a local draft and retry without overwriting the manuscript')

  // Both layers must keep identical wrapping geometry, even when scrolled.
  const geometry = await editor.evaluate((element) => {
    const background = document.querySelector('.highlight-backdrop')
    const a = getComputedStyle(element), b = getComputedStyle(background)
    return ['fontFamily', 'fontSize', 'lineHeight', 'padding', 'letterSpacing', 'whiteSpace', 'overflowWrap'].map((key) => [key, a[key], b[key]])
  })
  for (const [key, a, b] of geometry) assert.equal(a, b, `${key}: overlay wrapping mismatch`)
  await editor.evaluate((element) => { element.scrollTop = 420; element.dispatchEvent(new Event('scroll')) })
  assert.equal(await editor.evaluate((element) => element.scrollTop), await page.locator('.highlight-backdrop').evaluate((element) => element.scrollTop))

  await openReader()
  await expect(page.locator('.reader-text')).toHaveText(edited)
  await expect(page.locator('.reader-text mark')).toHaveCount(2)
  assert.equal(await page.locator('.reader-text').getAttribute('contenteditable'), null)
  // Selection in read-only content can also be annotated and cleared.
  await page.locator('.reader-text').evaluate((element) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
    let node
    while ((node = walker.nextNode())) {
      const start = node.textContent.indexOf('沈知微')
      if (start >= 0) {
        const range = document.createRange(); range.setStart(node, start); range.setEnd(node, start + 3)
        const selected = window.getSelection(); selected.removeAllRanges(); selected.addRange(range); break
      }
    }
  })
  await page.locator('.reading-mode').getByRole('button', { name: '蓝色高亮', exact: true }).click()
  await expect(page.locator('.reader-text mark')).toHaveCount(3)
  await page.locator('.reader-text mark').last().evaluate((element) => {
    const range = document.createRange(); range.selectNodeContents(element)
    const selected = window.getSelection(); selected.removeAllRanges(); selected.addRange(range)
  })
  await page.locator('.reading-mode').getByRole('button', { name: '清除所选高亮', exact: true }).click()
  await expect(page.locator('.reader-text mark')).toHaveCount(2)
  await page.locator('.reading-mode').getByRole('button', { name: '设置', exact: true }).click()
  await page.getByRole('button', { name: '夜间', exact: true }).click()
  await page.getByRole('slider', { name: '阅读字号', exact: true }).fill('24')
  await page.getByRole('slider', { name: '阅读行距', exact: true }).fill('2.2')
  await page.getByRole('combobox', { name: '翻页方式', exact: true }).selectOption('page')
  await page.getByRole('button', { name: '关闭阅读面板', exact: true }).click()
  await expect(page.locator('.reading-mode')).toHaveAttribute('data-theme', 'night')
  assert.equal(await page.locator('.reader-text').evaluate((element) => getComputedStyle(element).fontSize), '24px')
  await page.getByRole('button', { name: '下一页', exact: true }).click()
  await expect.poll(() => page.locator('.reader-scroller').evaluate((element) => element.scrollTop)).toBeGreaterThan(100)
  await page.getByRole('slider', { name: '本章阅读进度', exact: true }).fill('500')
  await expect.poll(() => page.getByRole('slider', { name: '本章阅读进度', exact: true }).inputValue()).toMatch(/^50[0-9]$/)
  await page.getByRole('button', { name: '添加当前位置书签', exact: true }).click()
  await expect(page.getByRole('button', { name: '移除当前位置书签', exact: true })).toBeVisible()
  await expectNoOverflow()
  await page.screenshot({ path: path.join(output, 'reader-night.png'), fullPage: true })
  await page.getByRole('button', { name: '沉浸阅读', exact: true }).click()
  await expect(page.locator('.reader-footer')).toBeHidden()
  await page.getByRole('button', { name: '显示阅读工具栏', exact: true }).click()
  await page.getByRole('button', { name: '退出阅读模式', exact: true }).click()
  await openReader()
  await expect(page.locator('.reading-mode')).toHaveAttribute('data-theme', 'night')
  await expect.poll(() => page.getByRole('slider', { name: '本章阅读进度', exact: true }).inputValue()).toMatch(/^50[0-9]$/)
  results.push('Reader: themes, typography, screen paging, progress, bookmarks, immersive mode, exit/resume')

  await page.getByRole('button', { name: '目录', exact: true }).click()
  await page.getByRole('textbox', { name: '搜索章节', exact: true }).fill('山海')
  await page.locator('.reader-directory').getByRole('button', { name: '第二章 山海之间', exact: true }).click()
  await expect(page.locator('.reader-text')).toHaveText('山海之间，月色正好。\n\n她终于读完了那封信。')
  assert.equal(await page.evaluate(() => window.__readerInjected), undefined)
  await page.getByRole('button', { name: '书签', exact: true }).click()
  await page.locator('.reader-bookmark-link').first().click()
  await expect(page.locator('.reader-page h1')).toHaveText('第一章 雨夜来信')
  await expect.poll(() => page.getByRole('slider', { name: '本章阅读进度', exact: true }).inputValue()).toMatch(/^50[0-9]$/)
  await page.getByRole('button', { name: '目录', exact: true }).click()
  await page.getByRole('textbox', { name: '搜索章节', exact: true }).fill('空白')
  await page.locator('.reader-directory').getByRole('button', { name: '第三章 空白等待', exact: true }).click()
  await expect(page.getByText('本章还没有正文。', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '下一章', exact: true })).toBeDisabled()
  results.push('Directory search, bookmark jump, empty/final chapters, and safe legacy HTML reading')
  await page.getByRole('button', { name: '退出阅读模式', exact: true }).click()
  await page.goto(url(`${projectRoute}/chapters/${chapters[0].id}`))
  const rich = page.locator('.tiptap')
  await expect(rich).toContainText('雨落在城门前')
  await expect(rich.locator('.manuscript-highlight')).toHaveCount(2)
  await rich.evaluate((element) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
    let node
    while ((node = walker.nextNode())) {
      const start = node.textContent.indexOf('沈知微')
      if (start !== -1) {
        const range = document.createRange(); range.setStart(node, start); range.setEnd(node, start + 3)
        const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range); break
      }
    }
  })
  await page.getByRole('button', { name: '绿色高亮', exact: true }).filter({ visible: true }).click()
  await expect.poll(async () => (await api(`${projectRoute}/chapters/${chapters[0].id}`)).highlights.length).toBe(3)
  await openReader()
  await expect(page.locator('.reader-text mark')).toHaveCount(3)
  results.push('Rich editor shares persisted highlights with manuscript and reader')
  for (const width of [360, 800, 1280]) {
    await page.setViewportSize({ width, height: 900 })
    await expectNoOverflow()
    await page.screenshot({ path: path.join(output, `reader-${width}.png`), fullPage: true })
  }
  await page.getByRole('button', { name: '退出阅读模式', exact: true }).click()
  await page.reload()
  await expect(page.locator('.tiptap .manuscript-highlight')).toHaveCount(3)
  await openReader()
  await expect(page.locator('.reader-text mark')).toHaveCount(3)
  await expect(page.locator('.reading-mode')).toHaveAttribute('data-theme', 'night')
  results.push('360/800/1280 layouts and highlights/settings retained after full reload')
  if (build === 'android') {
    await page.locator('.reading-mode').getByRole('button', { name: '设置', exact: true }).click()
    assert.equal(await page.evaluate(() => window.__nwaBack()), true)
    await expect(page.locator('.reader-panel')).toHaveCount(0)
    assert.equal(await page.evaluate(() => window.__nwaBack()), true)
    await expect(page.locator('.reading-mode')).toHaveCount(0)
    assert.ok(page.url().includes(`/chapters/${chapters[0].id}`))
    results.push('Android back closes the reading panel then reader, preserving the editor route')
  }
  assert.deepEqual(errors, [])
  await writeFile(path.join(output, 'report.json'), JSON.stringify({ build, results, errors }, null, 2))
  console.log(JSON.stringify({ build, results, errors }, null, 2))
} catch (error) {
  await page.screenshot({ path: path.join(output, 'failure.png'), fullPage: true })
  await writeFile(path.join(output, 'failure.json'), JSON.stringify({ error: String(error), url: page.url(), results, errors }, null, 2))
  throw error
} finally {
  await context.close()
  await browser.close()
  await api(projectRoute, 'DELETE')
}
