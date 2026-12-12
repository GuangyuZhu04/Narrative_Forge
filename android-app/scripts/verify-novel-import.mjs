// Run after build + scripts/preview-runtime.py; all changes use its isolated SQLite data.
import { chromium, expect } from '@playwright/test'
import { readFile, mkdir, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import assert from 'node:assert/strict'

const root = fileURLToPath(new URL('../', import.meta.url))
const { origin, cookie } = JSON.parse(await readFile(path.join(root, '.tools/preview.json'), 'utf8'))
assert.equal(new URL(origin).hostname, '127.0.0.1', 'Use the isolated local preview runtime')
const output = path.join(root, '.tools/qa/novel-import')
await mkdir(output, { recursive: true })
const createdProjects = []
const results = []
const errors = []
async function api(route, method = 'GET', body) {
  const response = await fetch(`${origin}/api/v1${route}`, {
    method, headers: { Cookie: cookie, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  assert.ok(response.ok, `${method} ${route}: ${response.status} ${response.ok ? '' : await response.text()}`)
  return response.status === 204 ? undefined : response.json()
}
const firstTitle = '第一章 雨落城门'
const secondTitle = '第二章 山海之间'
const firstContent = '雨落在城门前。\n\n沈知微收起油纸伞，把最后一封信藏进衣袖。'
const secondContent = '第二天，海面升起了晨雾。\n\n信封上的地址，指向山外那座小城。'
const fixtures = [
  { format: 'txt', name: '导入正文回归.txt', mimeType: 'text/plain', buffer: Buffer.from(`${firstTitle}\n${firstContent}\n\n${secondTitle}\n${secondContent}`, 'utf8') },
  { format: 'epub', name: '导入正文回归.epub', mimeType: 'application/epub+zip', buffer: await readFile(path.join(root, 'tests/fixtures/imported-novel.epub')) },
]
const browser = await chromium.launch({ headless: true })
const context = await browser.newContext({ viewport: { width: 393, height: 852 }, isMobile: true, hasTouch: true })
await context.addCookies([{ name: cookie.split('=')[0], value: cookie.slice(cookie.indexOf('=') + 1), url: origin, httpOnly: true, sameSite: 'Strict' }])
await context.route('**/*', route => route.request().url().startsWith(origin) || route.request().url().startsWith('blob:') ? route.continue() : route.abort())
const page = await context.newPage()
page.setDefaultTimeout(15_000)
page.setDefaultNavigationTimeout(15_000)
page.on('pageerror', error => errors.push(error.message))
const editor = page.getByRole('textbox', { name: '章节正文', exact: true })
const directory = page.locator('.novel-mobile .module-directory')
async function showDirectory() {
  const tab = page.getByRole('button', { name: '章节目录', exact: true })
  if (await tab.isVisible()) await tab.click()
  await expect(directory).toBeVisible()
}
async function selectChapter(title, content) {
  await showDirectory()
  await directory.getByRole('button', { name: new RegExp(`^${title}`) }).click()
  await expect(editor).toBeVisible()
  await expect(editor).toHaveValue(content)
}
async function assertSaved(projectId, chapterId, content) {
  await expect.poll(async () => (await api(`/projects/${projectId}/chapters/${chapterId}`)).content).toBe(content)
}
try {
  for (const fixture of fixtures) {
    await page.goto(`${origin}/#/`)
    await page.getByRole('heading', { name: /我的书架/ }).waitFor()
    await page.getByRole('button', { name: '导入', exact: true }).click()
    const dialog = page.getByRole('dialog')
    await dialog.locator('input[type="file"]').setInputFiles({ name: fixture.name, mimeType: fixture.mimeType, buffer: fixture.buffer })
    const imported = page.waitForResponse(response => response.request().method() === 'POST' && response.url().includes('/api/v1/projects/import'))
    await dialog.getByRole('button', { name: '导入到书架', exact: true }).click()
    const response = await imported
    assert.equal(response.status(), 201)
    const result = await response.json()
    const projectId = result.project.id
    createdProjects.push(projectId)
    assert.equal(result.chapter_count, 2)
    await page.waitForURL(`**/projects/${projectId}/novel`)
    const chapters = (await api(`/projects/${projectId}/chapters`)).data
    assert.deepEqual(chapters.map(chapter => [chapter.title, chapter.content]), [[firstTitle, firstContent], [secondTitle, secondContent]])
    const outlines = (await api(`/projects/${projectId}/outlines`)).data
    const outlineId = outlines[0].id
    const tree = (await api(`/projects/${projectId}/outlines/${outlineId}/tree`)).tree
    assert.ok(tree.every(node => node.node_type === 'CHAPTER'), 'Fixture must reproduce root-level imported chapters')

    await selectChapter(firstTitle, firstContent)
    await page.screenshot({ path: path.join(output, `${fixture.format}-phone-editor.png`), fullPage: true })
    const edited = `${firstContent}\n\n这段修改来自手机正文编辑，切章时立即保存。`
    await editor.fill(edited)
    await selectChapter(secondTitle, secondContent)
    await assertSaved(projectId, chapters[0].id, edited)
    await selectChapter(firstTitle, edited)
    await page.goto(`${origin}/#/settings`)
    await page.getByRole('heading', { name: '偏好与服务', exact: true }).waitFor()
    await page.goto(`${origin}/#/projects/${projectId}/novel`)
    await expect(editor).toHaveValue(edited)
    await page.reload()
    await expect(editor).toHaveValue(edited)
    assert.equal((await api(`/projects/${projectId}/chapters`)).data.length, 2, 'Opening imported chapters must not create empty duplicates')
    results.push(`${fixture.format.toUpperCase()}: bookshelf import, exact body display, rapid chapter switching, SQLite save and selection restored after settings/reload`)

    await page.setViewportSize({ width: 800, height: 1280 })
    await selectChapter(secondTitle, secondContent)
    const sizes = await page.evaluate(() => ({ viewport: innerWidth, width: document.documentElement.scrollWidth }))
    assert.ok(sizes.width <= sizes.viewport + 1, 'Tablet directory/editor must fit the viewport')
    await page.screenshot({ path: path.join(output, `${fixture.format}-tablet-editor.png`), fullPage: true })
    await page.setViewportSize({ width: 393, height: 852 })
    results.push(`${fixture.format.toUpperCase()}: imported chapter remains readable and selectable on tablet`)

    if (fixture.format === 'txt') {
      // A continued imported novel mixes root chapters with newly created volume chapters.
      await showDirectory()
      await directory.getByRole('button', { name: '新建章节', exact: true }).click()
      const creation = page.getByRole('dialog')
      const newTitle = '第三章 新的旅程'
      await creation.getByRole('textbox').first().fill(newTitle)
      await creation.getByRole('button', { name: '创建并开始写作' }).click()
      await expect(editor).toHaveValue('')
      const newContent = '导入后的故事，还可以继续写下去。'
      await editor.fill(newContent)
      await selectChapter(firstTitle, edited)
      const updatedChapters = (await api(`/projects/${projectId}/chapters`)).data
      const newChapter = updatedChapters.find(chapter => chapter.title === newTitle)
      assert.ok(newChapter)
      await assertSaved(projectId, newChapter.id, newContent)
      await selectChapter(newTitle, newContent)
      await page.reload()
      await expect(editor).toHaveValue(newContent)
      await showDirectory()
      await expect(directory.getByRole('button', { name: '第一卷', exact: true })).toHaveAttribute('aria-expanded', 'true')
      results.push('Manual chapter creation in an imported book, mixed root/volume directory, save and expanded-volume restoration')

      // Preserve the existing rich/plain editor route-exit save coordination.
      await selectChapter(newTitle, newContent)
      const syncedContent = `${newContent}离开页面时的草稿，也必须保留。`
      await editor.fill(syncedContent)
      await page.goto(`${origin}/#/projects/${projectId}/chapters/${newChapter.id}`)
      const richEditor = page.locator('[aria-label="章节富文本正文"]')
      await expect(richEditor).toHaveText(syncedContent)
      const richContent = '富文本编辑后的同一章节，返回正文时应读取最新内容。'
      await richEditor.fill(richContent)
      await page.goto(`${origin}/#/projects/${projectId}/novel`)
      await expect(editor).toHaveValue(`<p>${richContent}</p>`)
      await assertSaved(projectId, newChapter.id, `<p>${richContent}</p>`)
      results.push('Pending plain-text and rich-text saves synchronize across cached editor routes')
    }
  }
  assert.equal(errors.length, 0, 'Unexpected browser errors')
  const report = { results, errors }
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report, null, 2))
} catch (error) {
  await page.screenshot({ path: path.join(output, 'failure.png'), fullPage: true })
  await writeFile(path.join(output, 'failure.json'), JSON.stringify({ message: String(error), url: page.url(), results, errors }, null, 2))
  throw error
} finally {
  await context.close()
  await browser.close()
  // Only remove projects this test just created in the isolated preview database.
  for (const projectId of createdProjects) await api(`/projects/${projectId}`, 'DELETE')
}
