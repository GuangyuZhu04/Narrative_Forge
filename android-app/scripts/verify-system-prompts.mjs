import { chromium } from '@playwright/test'
import { readFile, mkdir, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import assert from 'node:assert/strict'

const root = fileURLToPath(new URL('../', import.meta.url))
const { origin, cookie } = JSON.parse(await readFile(path.join(root, '.tools/preview.json'), 'utf8'))
const output = path.join(root, '.tools/qa/system-prompts')
await mkdir(output, { recursive: true })
async function api(route, method = 'GET', body) {
  const response = await fetch(origin + '/api/v1/system-settings/prompts' + route, { method, headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  assert.ok(response.ok, `${method} ${route}: ${response.status}`)
  return response.json()
}
const all = (await api('')).data
const originals = new Map(all.map(item => [item.key, item]))
const touched = new Set()
const errors = []
const results = []
const browser = await chromium.launch({ headless: true })
const context = await browser.newContext({ viewport: { width: 360, height: 800 }, isMobile: true, hasTouch: true })
await context.addCookies([{ name: cookie.split('=')[0], value: cookie.slice(cookie.indexOf('=') + 1), url: origin, httpOnly: true, sameSite: 'Strict' }])
const page = await context.newPage()
page.setDefaultTimeout(15_000)
page.on('pageerror', error => errors.push(error.message))
async function select(key) {
  if (await page.locator('.prompt-back').isVisible()) await page.locator('.prompt-back').click()
  const setting = originals.get(key)
  await page.getByRole('searchbox', { name: '搜索阶段或提示词' }).fill(setting.key)
  await page.locator('.prompt-stage').filter({ hasText: setting.title }).click()
}
async function assertValue(key, expected) {
  for (let retry = 0; retry < 40; retry++) {
    if ((await api('/' + key)).value === expected) return
    await page.waitForTimeout(100)
  }
  assert.equal((await api('/' + key)).value, expected)
}
try {
  await page.goto(origin + '/#/settings')
  await page.getByRole('button', { name: '系统 Prompt', exact: true }).click()
  await page.getByRole('searchbox', { name: '搜索阶段或提示词' }).waitFor()
  const first = 'novel_write.system'
  const second = 'novel_polish.system'
  const firstDraft = '手机保存验证：正文阶段。\n' + originals.get(first).value
  const secondDraft = '手机保存验证：打磨阶段。\n' + originals.get(second).value
  await select(first)
  const editor = page.getByRole('textbox', { name: '提示词内容', exact: true })
  await editor.fill(firstDraft)
  await select(second)
  await editor.fill(secondDraft)
  await select(first)
  assert.equal(await editor.inputValue(), firstDraft)
  touched.add(first)
  await page.getByRole('button', { name: '保存修改', exact: true }).click()
  await assertValue(first, firstDraft)
  await select(second)
  assert.equal(await editor.inputValue(), secondDraft)
  touched.add(second)
  await page.getByRole('button', { name: '保存修改', exact: true }).click()
  await assertValue(second, secondDraft)
  results.push('Phone stage selection, independent unsaved drafts and actual persistence for writing/polishing')
  await page.reload()
  await page.getByRole('button', { name: '系统 Prompt', exact: true }).click()
  await select(first)
  assert.equal(await editor.inputValue(), firstDraft)
  await page.getByRole('button', { name: '恢复默认', exact: true }).click()
  await assertValue(first, originals.get(first).default_value)
  await page.route('**/api/v1/system-settings/prompts/novel_write.system', async route => {
    if (route.request().method() === 'PUT') await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ detail: '模拟保存失败' }) })
    else await route.continue()
  }, { times: 1 })
  const failureDraft = '应在保存失败后保留的提示词草稿'
  await editor.fill(failureDraft)
  await page.getByRole('button', { name: '保存修改', exact: true }).click()
  await page.getByRole('alert').filter({ hasText: '保存失败' }).waitFor()
  assert.equal(await editor.inputValue(), failureDraft)
  await page.getByRole('button', { name: '保存修改', exact: true }).click()
  await assertValue(first, failureDraft)
  results.push('Reload and reset work; failed saves remain editable and retry persists')
  const stages = all.filter(item => item.key.startsWith('novel_agent_chat.') && item.value_type === 'text')
  assert.ok(stages.length >= 6, 'Creation stage prompts must be exposed by the runtime')
  for (const stage of stages) {
    await select(stage.key)
    const marker = `设备提示词回归 ${stage.key}`
    await editor.fill(marker)
    touched.add(stage.key)
    await page.getByRole('button', { name: '保存修改', exact: true }).click()
    await assertValue(stage.key, marker)
  }
  results.push(`All ${stages.length} creation-stage system prompts can be selected, edited and persisted`)
  const numeric = 'novel_write.temperature'
  await select(numeric)
  await page.getByRole('spinbutton', { name: '当前值' }).fill('9')
  await page.getByRole('button', { name: '保存修改', exact: true }).click()
  await page.getByRole('alert').filter({ hasText: '有效数值' }).waitFor()
  await page.getByRole('spinbutton', { name: '当前值' }).fill('1.2')
  touched.add(numeric)
  await page.getByRole('button', { name: '保存修改', exact: true }).click()
  await assertValue(numeric, '1.2')
  await select(first)
  for (const width of [320, 393, 800, 1280]) {
    await page.setViewportSize({ width, height: 850 })
    await page.waitForTimeout(120)
    const bounds = await editor.boundingBox()
    assert.ok(bounds.width >= Math.min(280, width - 36), `Editor too narrow at ${width}px`)
    assert.ok(bounds.x >= -1 && bounds.x + bounds.width <= width + 1, `Editor clipped at ${width}px`)
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `Page overflows at ${width}px`)
    await page.screenshot({ path: path.join(output, `prompt-editor-${width}.png`), fullPage: true })
  }
  assert.equal(errors.length, 0, errors.join('\n'))
  results.push('Text and numeric controls fit 320/393/800/1280px; no uncaught page errors')
  const report = { results, errors }
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report, null, 2))
} catch (error) {
  await page.screenshot({ path: path.join(output, 'failure.png'), fullPage: true })
  throw error
} finally {
  for (const key of touched) {
    const original = originals.get(key)
    await api('/' + key + (original.is_custom ? '' : '/reset'), original.is_custom ? 'PUT' : 'POST', original.is_custom ? { value: original.value } : undefined)
  }
  await context.close()
  await browser.close()
}
