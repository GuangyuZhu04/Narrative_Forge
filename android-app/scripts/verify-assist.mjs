import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, expect } from '@playwright/test'

// Serve only build output. Every API request is intercepted below; no database or model is used.
const repo = fileURLToPath(new URL('../../', import.meta.url))
const target = process.argv[2] || 'web'
const builds = { web: 'frontend/dist', desktop: 'open_source_release/narrative-forge/frontend/dist', android: 'android-app/dist' }
assert.ok(builds[target], 'Expected web, desktop or android')
const root = path.resolve(repo, builds[target])
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' }
const server = createServer(async (request, response) => {
  try {
    const pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname)
    if (pathname.startsWith('/api/')) { response.writeHead(500); response.end('API must be mocked'); return }
    let file = path.resolve(root, `.${pathname}`)
    assert.ok(file === root || file.startsWith(`${root}${path.sep}`))
    let bytes
    try { bytes = await readFile(file) } catch { file = path.join(root, 'index.html'); bytes = await readFile(file) }
    response.writeHead(200, { 'Content-Type': mime[path.extname(file)] || 'application/octet-stream' })
    response.end(bytes)
  } catch { response.writeHead(404); response.end() }
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const origin = `http://127.0.0.1:${server.address().port}`
let browser
try {
  browser = await chromium.launch({ headless: true, ...(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {}) })
  const context = await browser.newContext({ viewport: target === 'android' ? { width: 393, height: 852 } : { width: 1440, height: 1000 } })
  await context.addInitScript(() => localStorage.setItem('nwa_active_llm_config_id', 'mock-model'))
  const original = '<p>保留前文。</p><p>第一段原文。</p><p>第二段原文。</p><p>保留后文。</p>'
  const chapter = { id: 'mock-chapter', project_id: 'mock-project', title: '烟测章节', content: original, highlights: [], word_count: 28 }
  const project = { id: 'mock-project', name: '纯 Mock 回归', settings: {}, status: 'in_progress', word_count: 28 }
  const versions = []
  const requests = []
  let usageRequests = 0
  let failUsage = false
  let usageGroups = [
    { config_id: 'mock-model', provider: 'deepseek', model: 'model-a', request_count: 1, usage_reported_calls: 1, input_tokens: 100, output_tokens: 20, cached_input_tokens: 80, cache_write_tokens: 0, cache_usage_available: true, cache_reported_input_tokens: 100, cache_reported_cached_tokens: 80 },
    { config_id: 'mock-model', provider: 'deepseek', model: 'model-b', request_count: 1, usage_reported_calls: 1, input_tokens: 900, output_tokens: 80, cached_input_tokens: 90, cache_write_tokens: 200, cache_usage_available: true, cache_reported_input_tokens: 900, cache_reported_cached_tokens: 90 },
    { config_id: 'unreported', provider: 'openai_compatible', model: 'model-c', request_count: 1, usage_reported_calls: 0, input_tokens: 0, output_tokens: 0, cached_input_tokens: 0, cache_write_tokens: 0, cache_usage_available: false, cache_reported_input_tokens: 0, cache_reported_cached_tokens: 0 },
  ]
  let nextResult = '<img src=x onerror=window.__injected=true>\n改写第二段。'
  await context.route('**/*', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.origin !== origin) return route.abort()
    if (!url.pathname.startsWith('/api/')) return route.continue()
    const json = (value) => route.fulfill({ contentType: 'application/json', body: JSON.stringify(value) })
    if (url.pathname.endsWith('/llm-configs/usage')) {
      usageRequests += 1
      if (failUsage) return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ detail: 'Mock unavailable' }) })
      return json({ scope: 'process', since: '2026-11-11T00:00:00Z', groups: usageGroups, totals: {} })
    }
    if (url.pathname.endsWith('/llm-configs')) return json({ data: [{ id: 'mock-model', provider: 'deepseek', model_name: 'model-a', is_active: true, api_key_masked: '****' }] })
    if (url.pathname.endsWith('/ai-assist')) {
      requests.push(request.postDataJSON())
      return json({ content: nextResult, action: requests.at(-1).action, tokens_used: 12, context_sources: ['当前正文'] })
    }
    if (url.pathname.endsWith('/versions')) {
      if (request.method() === 'POST') { versions.push({ ...chapter }); return json({ id: `version-${versions.length}` }) }
      return json({ data: versions })
    }
    if (url.pathname.endsWith('/chapters/mock-chapter')) {
      if (request.method() === 'PUT') Object.assign(chapter, request.postDataJSON())
      return json(chapter)
    }
    if (url.pathname.endsWith('/projects/mock-project')) return json(project)
    if (url.pathname.endsWith('/projects')) return json({ data: [project] })
    return json({ data: [] })
  })
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const route = '/projects/mock-project/chapters/mock-chapter'
  await page.goto(`${origin}${target === 'android' ? '/#' : ''}${route}`)
  const editor = page.locator('.tiptap[contenteditable="true"]').filter({ visible: true })
  await expect(editor).toBeVisible()
  await expect(editor).toContainText('第一段原文。')
  await editor.evaluate(element => {
    const paragraphs = element.querySelectorAll('p')
    const range = document.createRange()
    range.setStart(paragraphs[1].firstChild, 0)
    range.setEnd(paragraphs[2].firstChild, paragraphs[2].textContent.length)
    element.focus()
    const selection = window.getSelection()
    selection.removeAllRanges()
    selection.addRange(range)
    document.dispatchEvent(new Event('selectionchange'))
  })
  await page.getByRole('button', { name: 'AI 助手', exact: true }).click()
  const assistant = target === 'android'
    ? page.getByRole('dialog', { name: 'AI 写作助手', exact: true })
    : page.getByRole('complementary', { name: 'AI 写作助手', exact: true })
  const generate = () => assistant.getByRole('button', { name: target === 'android' ? '开始生成' : '生成建议', exact: true }).click()
  await assistant.getByRole('button', { name: '润色', exact: true }).click()
  await generate()
  await expect(assistant.getByRole('button', { name: '采纳并替换原选区', exact: true })).toBeEnabled()
  assert.equal(requests[0].selection, '第一段原文。\n\n第二段原文。')
  assert.ok(requests[0].document_content.includes('保留后文。'))
  assert.equal(chapter.content, original, 'Generating a candidate must not write the manuscript')
  await assistant.getByRole('button', { name: '采纳并替换原选区', exact: true }).click()
  await expect(editor).toContainText('<img src=x onerror=window.__injected=true>')
  await expect(editor).toContainText('保留前文。')
  await expect(editor).toContainText('保留后文。')
  await expect(editor).not.toContainText('第一段原文。')
  assert.equal(await editor.locator('img').count(), 0)
  assert.equal(await page.evaluate(() => window.__injected), undefined)
  await expect.poll(() => versions.length).toBe(1)
  assert.equal(versions[0].content, original, 'Accept must save the source version first')
  await expect.poll(() => chapter.content).toContain('&lt;img')

  if (target === 'android') await page.getByRole('button', { name: 'AI 助手', exact: true }).click()
  nextResult = '尚未采纳的续写。'
  await assistant.getByRole('button', { name: '续写', exact: true }).click()
  await generate()
  await expect(assistant.getByRole('button', { name: '采纳并追加到章末', exact: true })).toBeEnabled()
  if (target === 'android') await assistant.getByRole('button', { name: '关闭AI 写作助手', exact: true }).click()
  await editor.press('Control+End')
  await editor.pressSequentially('作者追加。')
  if (target === 'android') await page.getByRole('button', { name: 'AI 助手', exact: true }).click()
  await expect(assistant.getByRole('button', { name: '采纳并追加到章末', exact: true })).toBeDisabled()
  await assistant.getByRole('button', { name: '放弃建议', exact: true }).click()
  await expect(editor).not.toContainText('尚未采纳的续写。')
  assert.equal(versions.length, 1, 'Rejecting a candidate must not create a revision')

  nextResult = '只读摘要。'
  await assistant.getByRole('button', { name: '摘要', exact: true }).click()
  await generate()
  await expect(assistant.getByText('只读摘要。', { exact: true })).toBeVisible()
  assert.equal(await assistant.getByRole('button', { name: /^采纳/ }).count(), 0)
  await page.goto(`${origin}${target === 'android' ? '/#' : ''}/settings`)
  const usagePanel = page.getByRole('region', { name: '服务商 Token 用量', exact: true })
  await expect(usagePanel).toBeVisible()
  assert.equal(usageRequests, 0, 'Collapsed usage panel must not issue requests')
  await usagePanel.getByRole('button', { name: '服务商 Token 用量', exact: true }).click()
  await expect(usagePanel.getByText('17.0%', { exact: true }).filter({ visible: true })).toBeVisible()
  await expect(usagePanel.getByText('部分调用未返回完整用量，当前仅汇总已收到的计数。', { exact: true })).toBeVisible()
  await usagePanel.locator('summary').filter({ hasText: 'DeepSeek' }).click()
  await expect(usagePanel.getByText('80.0%', { exact: true })).toBeVisible()
  await expect(usagePanel.getByText('10.0%', { exact: true })).toBeVisible()
  failUsage = true
  await usagePanel.getByRole('button', { name: '刷新用量', exact: true }).click()
  await expect(usagePanel.getByRole('alert')).toContainText('用量读取失败')
  await expect(usagePanel.getByText('80.0%', { exact: true })).toBeVisible()
  failUsage = false
  usageGroups = []
  await usagePanel.getByRole('button', { name: '刷新用量', exact: true }).click()
  await expect(usagePanel.getByText('本次后端启动后暂无模型调用记录。', { exact: true })).toBeVisible()
  assert.equal(await usagePanel.getByText('80.0%', { exact: true }).count(), 0)
  assert.equal(usageRequests, 3)
  if (target === 'android') assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'Usage panel must fit a phone viewport')
  assert.deepEqual(errors, [])
  console.log(`${target}: multi-paragraph replacement, literal HTML, backup, stale/reject, read-only summary and provider usage refresh/error/reset passed`)
} finally {
  await browser?.close()
  await new Promise(resolve => server.close(resolve))
}
