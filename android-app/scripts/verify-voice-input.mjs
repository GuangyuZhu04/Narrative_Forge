// Isolated UI regression: every API and native speech callback is simulated.
// Never reads the user's database, opens the microphone, or calls an AI service.
import { chromium, expect } from '@playwright/test'
import { createServer } from 'vite'
import { fileURLToPath } from 'node:url'
import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import assert from 'node:assert/strict'

const root = fileURLToPath(new URL('../', import.meta.url))
const output = path.join(root, '.tools/qa/voice-input')
await mkdir(output, { recursive: true })
const server = await createServer({ root, server: { host: '127.0.0.1', port: 0, strictPort: false, open: false } })
let browser
const checks = []
try {
  await server.listen()
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`
  browser = await chromium.launch({ headless: true, ...(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {}) })
  for (const viewport of [{ width: 360, height: 800 }, { width: 800, height: 1000 }]) {
    const context = await browser.newContext({ viewport, hasTouch: true })
    const project = { id: 'voice-qa', name: '语音输入验证', description: '', status: 'active', settings: {}, created_at: '2026-10-23T00:00:00Z', updated_at: '2026-10-23T00:00:00Z' }
    let chapter = { id: 'chapter-qa', project_id: project.id, title: '语音验证章节', content: '<p>原有正文。</p>', highlights: [], word_count: 5 }
    const creates = [], saves = [], errors = []
    await context.route('**/api/**', async route => {
      const { pathname } = new URL(route.request().url())
      const method = route.request().method()
      let data = { data: [] }
      if (pathname.endsWith('/projects')) {
        if (method === 'POST') { creates.push(route.request().postDataJSON()); data = { ...project, ...creates.at(-1) } }
        else data = { data: [project], total: 1, page: 1, page_size: 20 }
      } else if (pathname.endsWith('/chapters/chapter-qa')) {
        if (method === 'PUT') { const update = route.request().postDataJSON(); saves.push(update); chapter = { ...chapter, ...update } }
        data = chapter
      } else if (pathname.endsWith('/outlines') || pathname.endsWith('/llm-configs')) data = []
      else if (pathname.endsWith('/projects/voice-qa')) data = project
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(data) })
    })
    await context.addInitScript(() => {
      const storage = window.localStorage
      window.__speechCalls = []
      window.SpeechRecognition = undefined
      window.webkitSpeechRecognition = undefined
      window.AndroidBridge = {
        isAndroid: () => true,
        setKeepAlive: () => {},
        storageGet: key => storage.getItem(key),
        storageSet: (key, value) => storage.setItem(key, value),
        storageRemove: key => storage.removeItem(key),
        storageKeys: () => JSON.stringify(Object.keys(storage)),
        speechStart(id, language) {
          window.__speechCalls.push(['start', id, language])
          window.dispatchEvent(new CustomEvent('native-speech-result', { detail: { sessionId: id, type: 'start' } }))
        },
        speechStop: id => window.__speechCalls.push(['stop', id]),
        speechAbort: id => window.__speechCalls.push(['abort', id]),
      }
    })
    const page = await context.newPage()
    page.on('pageerror', error => errors.push(error.message))
    const panel = page.getByRole('region', { name: '语音输入工具' })
    const start = () => page.getByRole('button', { name: '语音输入', exact: true }).click()
    const id = () => page.evaluate(() => window.__speechCalls.filter(call => call[0] === 'start').at(-1)[1])
    const emit = async (type, detail = {}, sessionId) => {
      sessionId ??= await id()
      await page.evaluate(({ type, detail, sessionId }) => {
        window.dispatchEvent(new CustomEvent('native-speech-result', { detail: { sessionId, type, ...detail } }))
      }, { type, detail, sessionId })
    }
    const final = async text => { await emit('result', { text }); await emit('end') }
    const select = (field, from, to = from) => field.evaluate((element, [from, to]) => { element.focus(); element.setSelectionRange(from, to) }, [from, to])
    const assertBounds = async () => {
      const bounds = await panel.boundingBox()
      const size = page.viewportSize()
      assert.ok(bounds && bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= size.width + 1 && bounds.y + bounds.height <= size.height + 1, JSON.stringify({ bounds, size }))
    }
    try {
      await page.goto(origin)
      assert.equal(await page.evaluate(() => window.__speechCalls.length), 0)
      await page.getByRole('button', { name: '新建作品', exact: true }).filter({ visible: true }).last().click()
      const dialog = page.getByRole('dialog')
      const title = dialog.getByRole('textbox', { name: '作品名称', exact: true })
      const description = dialog.locator('textarea')
      await title.fill('前文后文')
      await select(title, 2)
      await expect(dialog.getByRole('region', { name: '语音输入工具' })).toBeVisible()
      await start()
      await emit('partial', { text: '长按' })
      await emit('partial', { text: '长安' })
      await expect(title).toHaveValue('前文后文')
      await expect(panel).toContainText('长安')
      await page.getByRole('button', { name: '停止语音输入', exact: true }).click()
      assert.equal(await page.evaluate(() => window.__speechCalls.at(-1)[0]), 'stop')
      await final('长安')
      await expect(title).toHaveValue('前文长安后文')
      await select(title, 2, 4)
      await start()
      await final('来信')
      await expect(title).toHaveValue('前文来信后文')

      await description.fill('原有简介。')
      await select(description, 5)
      await start()
      const stale = await id()
      await title.click()
      await emit('result', { text: '迟到的文字' }, stale)
      await emit('end', {}, stale)
      await expect(title).toHaveValue('前文来信后文')
      await expect(description).toHaveValue('原有简介。')
      await start()
      await emit('error', { error: 'not-allowed' })
      await expect(panel).toContainText('系统设置 → 应用 → 文脉工坊')
      await start()
      await emit('error', { error: 'service-unavailable' })
      await expect(panel).toContainText('没有可用的语音识别服务')
      await assertBounds()
      await page.screenshot({ path: path.join(output, `phone-${viewport.width}-error.png`) })

      await description.click()
      await select(description, 5)
      await start()
      await final('口述的新故事。')
      await expect(description).toHaveValue('原有简介。口述的新故事。')
      await expect(panel.locator('.voice-input-target')).toHaveText('输入到：故事简介')
      await start()
      await emit('partial', { text: '这段还在识别中…' })
      await expect(panel).toContainText('这段还在识别中')
      await assertBounds()
      await page.screenshot({ path: path.join(output, `phone-${viewport.width}-listening.png`) })
      await page.evaluate(() => window.__nwaBack())
      await expect(dialog).toBeVisible()
      await expect(panel).toContainText('已停止')
      assert.equal(await page.evaluate(() => window.__speechCalls.at(-1)[0]), 'abort')
      await start()
      await description.press('Escape')
      await expect(dialog).toBeVisible()
      await expect(panel).toContainText('已停止')

      await page.setViewportSize({ width: viewport.width, height: 420 })
      await description.click()
      await start()
      await emit('partial', { text: '键盘展开时的语音输入' })
      await expect(panel).toContainText('键盘展开时')
      await assertBounds()
      await page.screenshot({ path: path.join(output, `phone-${viewport.width}-keyboard.png`) })
      await page.getByRole('button', { name: '关闭语音输入', exact: true }).click()
      await page.setViewportSize(viewport)
      await dialog.getByRole('button', { name: '开始创作', exact: true }).click()
      await page.waitForURL('**/overview')
      await expect.poll(() => creates.length).toBe(1)
      assert.deepEqual(creates[0], { name: '前文来信后文', description: '原有简介。口述的新故事。' })
      await expect(panel).toHaveCount(0)
      checks.push(`${viewport.width}px: native recognition, partial/final results, insertion/selection, save, errors, late callbacks, Back/Escape and keyboard layout`)

      await page.goto(`${origin}/#/projects/voice-qa/chapters/chapter-qa`)
      const rich = page.locator('[contenteditable="true"][aria-label="章节富文本正文"]')
      await expect(rich).toHaveText('原有正文。')
      await rich.click()
      await rich.press('ControlOrMeta+A')
      await rich.press('ArrowRight')
      await start()
      await final('口述续写。')
      await expect(rich).toHaveText('原有正文。口述续写。')
      await expect.poll(() => saves.filter(item => item.content).at(-1)?.content).toContain('口述续写。')
      await start()
      await final('<img src=x onerror=alert(1)>')
      await expect(rich.locator('img')).toHaveCount(0)
      await expect(rich).toContainText('<img src=x onerror=alert(1)>')
      await start()
      await page.evaluate(() => window.dispatchEvent(new Event('pagehide')))
      await expect(panel).toHaveCount(0)
      assert.equal(await page.evaluate(() => window.__speechCalls.at(-1)[0]), 'abort')
      assert.deepEqual(errors, [])
      checks.push(`${viewport.width}px: rich-text transaction, autosave, plain-text safety and page-hide cleanup`)
    } catch (error) {
      await page.screenshot({ path: path.join(output, `failure-${viewport.width}.png`) })
      if (errors.length) console.error('Page errors:', errors)
      throw error
    } finally { await context.close() }
  }
  console.log(JSON.stringify({ passed: checks, screenshots: output }, null, 2))
} finally {
  if (browser) await browser.close()
  await server.close()
}
