import { chromium } from '@playwright/test'
import { readFile, mkdir, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import assert from 'node:assert/strict'

const root = fileURLToPath(new URL('../', import.meta.url))
const { origin, cookie } = JSON.parse(await readFile(path.join(root, '.tools/preview.json'), 'utf8'))
const output = path.join(root, '.tools/qa')
await mkdir(output, { recursive: true })
async function api(route, method = 'GET', body) {
  const response = await fetch(origin + '/api/v1' + route, { method, headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
  assert.ok(response.ok, `${method} ${route}: ${response.status} ${await (response.ok ? Promise.resolve('') : response.text())}`)
  return response.status === 204 ? undefined : response.json()
}
const initial = (await api('/projects?page_size=100')).data
if (!initial.length) {
  for (const [name, description] of [
    ['山海之间', '山海交界，一位年轻的守书人发现了被遗忘的秘密。'],
    ['夜航船', '那些在漫长冬夜里相遇的人，终会迎来黎明。'],
    ['长安旧事', '风从长安来，带着旧日的信与未竟的约定。'],
    ['第七封来信', '一封没有署名的信，揭开了城市深处的往事。'],
  ]) await api('/projects', 'POST', { name, description })
}

const browser = await chromium.launch({ headless: true })
const context = await browser.newContext({ viewport: { width: 393, height: 852 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 })
await context.addCookies([{ name: cookie.split('=')[0], value: cookie.slice(cookie.indexOf('=') + 1), url: origin, httpOnly: true, sameSite: 'Strict' }])
await context.route('**/*', route => route.request().url().startsWith(origin) || route.request().url().startsWith('blob:') ? route.continue() : route.abort())
const page = await context.newPage()
page.setDefaultTimeout(15_000)
page.setDefaultNavigationTimeout(15_000)
const errors = []
page.on('pageerror', error => errors.push(error.message))
const overflow = []
const results = []
try {
  await page.goto(origin)
  await page.getByRole('heading', { name: /我的书架/ }).waitFor()
  await page.screenshot({ path: path.join(output, 'phone-bookshelf.png'), fullPage: true })
  await page.getByRole('textbox', { name: '搜索作品' }).fill('山海')
  assert.equal(await page.locator('.book-card').count(), 1)
  await page.getByRole('button', { name: '清空搜索' }).click()
  await page.getByRole('combobox', { name: '作品排序' }).selectOption('name')
  const shelfTitles = await page.locator('.book-information h3').allTextContents()
  assert.deepEqual(shelfTitles, [...shelfTitles].sort((a, b) => a.localeCompare(b, 'zh-CN')))
  await page.getByRole('button', { name: '新建作品', exact: true }).last().click()
  await page.getByRole('dialog').waitFor()
  await page.evaluate(() => window.dispatchEvent(new Event('mobile-back', { cancelable: true })))
  assert.equal(await page.getByRole('dialog').count(), 0)
  await page.getByRole('button', { name: '新建作品', exact: true }).last().click()
  const novelName = `远山来信 ${Date.now().toString().slice(-5)}`
  await page.getByRole('textbox', { name: '作品名称', exact: true }).fill(novelName)
  await page.getByRole('button', { name: '开始创作', exact: true }).click()
  await page.waitForURL('**/overview')
  const projectId = page.url().split('/projects/')[1].split('/')[0]
  await page.screenshot({ path: path.join(output, 'phone-workspace.png'), fullPage: true })
  results.push('Phone bookshelf search, native Back sheet close, project creation and overview')
  await page.getByRole('navigation', { name: '创作导航' }).getByRole('link', { name: '正文', exact: true }).click()
  await page.getByRole('button', { name: '新建章节', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('textbox').first().fill('第一章 雨落城门')
  await dialog.getByRole('button', { name: '创建并开始写作' }).click()
  const editor = page.getByRole('textbox', { name: '章节正文' })
  await editor.waitFor({ state: 'visible' })
  const draft = '雨落在城门前。\n\n沈知微收起油纸伞，把最后一封信藏进衣袖。\n\n这是无需连接电脑，也无需模型服务的本机写作验证。'
  await editor.fill(draft)
  await page.waitForTimeout(1600)
  const chapters = (await api(`/projects/${projectId}/chapters`)).data
  assert.equal(chapters.length, 1)
  assert.equal(chapters[0].content, draft)
  await page.screenshot({ path: path.join(output, 'phone-editor.png'), fullPage: true })
  await page.getByRole('navigation', { name: '创作导航' }).getByRole('link', { name: '设定', exact: true }).click()
  await page.getByRole('link', { name: /人物档案/ }).click()
  await page.getByRole('navigation', { name: '创作导航' }).getByRole('link', { name: '正文', exact: true }).click()
  assert.equal(await editor.inputValue(), draft)
  await page.goto(`${origin}/#/settings`)
  await page.waitForTimeout(200)
  await page.goto(`${origin}/#/projects/${projectId}/novel`)
  await editor.waitFor({ state: 'visible' })
  assert.equal(await editor.inputValue(), draft)
  await page.goto(`${origin}/#/projects/${projectId}`)
  await page.waitForURL('**/overview')
  await page.getByRole('navigation', { name: '创作导航' }).getByRole('link', { name: '正文', exact: true }).click()
  await page.waitForTimeout(300)
  assert.ok(page.url().endsWith('/novel'), 'Cached index redirect must not bounce back to overview')
  results.push('Offline manual chapter creation, real SQLite autosave and draft preservation across modules')
  results.push('Last chapter restored after Settings; index route remains navigable')
  await page.getByRole('button', { name: '返回书架' }).click()
  await page.getByRole('button', { name: `打开《${novelName}》`, exact: true }).click()
  await page.waitForURL('**/novel')
  await editor.waitFor({ state: 'visible' })
  assert.equal(await editor.inputValue(), draft)
  results.push('Book title ordering and last workspace section restored when reopening from the shelf')
  const routes = ['overview', 'novel', `chapters/${chapters[0].id}`, 'agent-chat', 'agent', 'agent-continue', 'library', 'outline', 'chapter-plans', 'characters', 'scenes', 'tools', 'discussion', 'consistency', 'audiobook', 'export']
  for (const viewport of [{ width: 360, height: 800 }, { width: 800, height: 1280 }, { width: 1280, height: 800 }]) {
    await page.setViewportSize(viewport)
    for (const route of routes) {
      await page.goto(`${origin}/#/projects/${projectId}/${route}`)
      await page.waitForTimeout(400)
      const sizes = await page.evaluate(() => {
        const visible = document.querySelector('.workspace-page:not([hidden])')
        return { page: document.documentElement.scrollWidth, viewport: window.innerWidth, module: visible?.scrollWidth, moduleWidth: visible?.clientWidth }
      })
      if (sizes.page > viewport.width + 1 || sizes.module > sizes.moduleWidth + 2) overflow.push({ viewport, route, ...sizes })
    }
    await page.goto(`${origin}/#/settings`)
    await page.waitForTimeout(350)
    const settingsWidth = await page.evaluate(() => document.documentElement.scrollWidth)
    if (settingsWidth > viewport.width + 1) overflow.push({ viewport, route: 'settings', width: settingsWidth })
    if (viewport.width === 800) {
      await page.goto(`${origin}/#/projects/${projectId}/novel`)
      await page.waitForTimeout(300)
      await page.screenshot({ path: path.join(output, 'tablet-editor.png'), fullPage: true })
    }
    if (viewport.width === 1280) {
      await page.goto(origin + '/#/')
      await page.waitForTimeout(300)
      await page.screenshot({ path: path.join(output, 'tablet-bookshelf.png'), fullPage: true })
    }
  }
  results.push('All 16 workspace routes including the rich text editor and settings opened at 360, 800 and 1280 pixels')
  await page.goto(`${origin}/#/projects/${projectId}/export`)
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: '导出项目', exact: true }).click(),
  ])
  await download.saveAs(path.join(output, download.suggestedFilename()))
  results.push('Real manuscript export downloaded through the browser fallback')
  const report = { results, errors, overflow, projectId }
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report, null, 2))
  assert.equal(errors.length, 0, 'Unexpected browser errors')
  assert.equal(overflow.length, 0, 'Horizontal layout overflow')
} catch (error) {
  await page.screenshot({ path: path.join(output, 'failure.png'), fullPage: true })
  await writeFile(path.join(output, 'failure.json'), JSON.stringify({ message: String(error), errors, overflow, url: page.url() }, null, 2))
  throw error
} finally {
  await context.close()
  await browser.close()
}
