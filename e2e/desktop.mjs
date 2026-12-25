import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { _electron as electron } from 'playwright-core'
import { assert, assertEq, assertPdfWhiteBackground } from './helpers.mjs'

const require = createRequire(import.meta.url)
const executablePath = process.env.WRITEE_DESKTOP_EXECUTABLE ?? require('electron')
const packaged = Boolean(process.env.WRITEE_DESKTOP_EXECUTABLE)
const launchArguments = (profile, file) => [...(packaged ? [] : ['.']), `--user-data-dir=${profile}`, ...(file ? [file] : [])]
const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)))

export default async function desktopTest() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'writee-desktop-e2e-'))
  const profile = path.join(dir, 'profile')
  const fileA = path.join(dir, '桌面 A.md')
  const fileB = path.join(dir, '桌面 B.md')
  const fileC = path.join(dir, '桌面 另存.md')
  const filePdf = path.join(dir, '桌面 导出.pdf')
  const originalA = '# 桌面 A\n\n```mermaid\nflowchart LR\n  A[离线] --> B[图表]\n```\n\n<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 40"><text x="4" y="25">SVG</text></svg>\n\n原文。\n'
  await fs.writeFile(fileA, originalA, 'utf8')
  await fs.writeFile(fileB, '# 桌面 B\n\n第二篇。\n', 'utf8')
  if (process.env.SHOTS) await fs.mkdir(process.env.SHOTS, { recursive: true })
  const app = await electron.launch({
    executablePath,
    args: launchArguments(profile, fileA),
    cwd: packaged ? dir : root,
    env: { ...process.env, NODE_ENV: 'production', WRITEE_DISABLE_AUTO_UPDATE: '1' },
    timeout: 30000,
  })
  try {
    const page = await app.firstWindow()
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()) })
    await page.getByRole('tab', { name: /桌面 A/ }).waitFor({ timeout: 20000 })
    if (process.platform === 'win32') {
      assert(await page.locator('.topbar.is-win-titlebar').isVisible(), 'Windows 桌面版启用融入顶栏的无原生标题栏样式')
    }
    await page.locator('.cm-md-diagram.is-mermaid.is-ready').waitFor({ timeout: 20000 })
    await page.locator('.cm-md-diagram.is-svg.is-ready').waitFor({ timeout: 5000 })
    assertEq(await app.windows().length, 1, '冷启动只有一个桌面窗口')
    assertEq(await page.getByRole('tab').count(), 1, '冷启动只有一个 Writee 标签')
    assertEq(await page.evaluate(() => [typeof window.require, typeof window.process, typeof window.module]), ['undefined', 'undefined', 'undefined'], '渲染进程没有 Node 能力')

    await page.locator('.cm-content').first().click()
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+End' : 'Control+End')
    await page.keyboard.type('桌面写回。')
    await page.waitForTimeout(200)
    await page.locator('.fstatus.is-ok').waitFor({ timeout: 5000 })
    await page.waitForFunction(() => document.querySelector('.fstatus.is-ok')?.textContent.includes('已保存'))
    const written = await fs.readFile(fileA, 'utf8')
    assert(written.includes('桌面写回。'), `编辑自动写回原始文件；当前内容：${JSON.stringify(written)}`)

    execFileSync(executablePath, launchArguments(profile, fileB), { cwd: packaged ? dir : root, timeout: 15000 })
    await page.getByRole('tab', { name: /桌面 B/ }).waitFor({ timeout: 10000 })
    await page.waitForFunction(() => document.querySelector('.tab.is-active')?.getAttribute('title').startsWith('桌面 B.md'))
    assertEq(await app.windows().length, 1, '第二次文件打开仍只有一个桌面窗口')
    assertEq(await page.getByRole('tab').count(), 2, '第二篇文件进入 Writee 内标签')

    execFileSync(executablePath, launchArguments(profile, fileA), { cwd: packaged ? dir : root, timeout: 15000 })
    await page.waitForFunction(() => document.querySelector('.tab.is-active')?.getAttribute('title').startsWith('桌面 A.md'), null, { timeout: 10000 })
    assertEq(await app.windows().length, 1, '重复打开 A 不创建桌面窗口')
    assertEq(await page.getByRole('tab').count(), 2, '重复打开 A 不创建重复标签')
    if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, 'desktop.png') })

    await app.evaluate(({ dialog }, file) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] })
    }, fileB)
    await page.locator('.file-btn').click()
    await page.getByText('打开…', { exact: true }).click()
    await page.waitForFunction(() => document.querySelector('.tab.is-active')?.getAttribute('title').startsWith('桌面 B.md'))
    assertEq(await page.getByRole('tab').count(), 2, '原生打开对话框复用已有 Writee 标签')

    await app.evaluate(({ dialog }, file) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: file })
    }, fileC)
    await page.locator('.file-btn').click()
    await page.getByText('另存为…', { exact: true }).click()
    await page.waitForFunction(() => document.querySelector('.tab.is-active')?.getAttribute('title').startsWith('桌面 另存.md'))
    await page.waitForTimeout(200)
    const savedAs = await fs.readFile(fileC, 'utf8')
    assert(savedAs.includes('第二篇。'), '原生另存为创建并写入新文件')

    await app.evaluate(({ dialog }, file) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: file })
    }, filePdf)
    await page.locator('.file-btn').click()
    await page.getByText('导出 PDF…', { exact: true }).click()
    await page.locator('.pdf-rendering').waitFor({ state: 'detached' })
    await page.getByRole('button', { name: '导出 PDF', exact: true }).click()
    await page.getByText('PDF 已导出', { exact: true }).waitFor({ timeout: 20000 })
    const pdf = await fs.readFile(filePdf)
    assert(pdf.subarray(0, 5).toString() === '%PDF-', '桌面导出生成真实 PDF 文件头')
    assert(pdf.length > 5000, `桌面 PDF 包含实际排版内容（${pdf.length} 字节）`)
    assertPdfWhiteBackground(pdf, '桌面端宣纸主题 PDF')

    // 切换深色主题后再导出一份 PDF，验证整页与页边距仍为纯白
    await page.locator('.pdf-export-head .icon-btn').click()
    await page.getByRole('dialog', { name: '导出 PDF' }).waitFor({ state: 'detached' })
    await page.locator('.topbar-right [title="外观与偏好"]').click()
    await page.getByRole('button', { name: /暮山/ }).click()
    await page.keyboard.press('Escape')
    await page.locator('.modal').waitFor({ state: 'detached' })
    await page.getByText('PDF 已导出', { exact: true }).waitFor({ state: 'detached', timeout: 8000 })
    const filePdfDark = path.join(dir, '桌面 深色导出.pdf')
    await app.evaluate(({ dialog }, file) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: file })
    }, filePdfDark)
    await page.locator('.file-btn').click()
    await page.getByText('导出 PDF…', { exact: true }).click()
    await page.locator('.pdf-rendering').waitFor({ state: 'detached' })
    await page.getByRole('button', { name: '导出 PDF', exact: true }).click()
    await page.getByText('PDF 已导出', { exact: true }).waitFor({ timeout: 20000 })
    const darkPdf = await fs.readFile(filePdfDark)
    assert(darkPdf.subarray(0, 5).toString() === '%PDF-', '桌面深色主题导出生成真实 PDF 文件头')
    assertPdfWhiteBackground(darkPdf, '桌面端暮山主题 PDF')
    assertEq(await app.windows().length, 1, 'PDF 导出不创建额外桌面窗口')
    assertEq(errors, [], '桌面生产页面没有控制台异常')
  } finally {
    await app.close()
  }

  // 关闭桌面应用后再重新打开（同 profile、不传文件）：之前所有标签页已清空，呈全新首页，且可收到更新推送并触发一键下载安装流程
  const relaunched = await electron.launch({
    executablePath,
    args: launchArguments(profile),
    cwd: packaged ? dir : root,
    env: { ...process.env, NODE_ENV: 'production', WRITEE_MOCK_UPDATE: '9.9.9' },
    timeout: 30000,
  })
  try {
    const page2 = await relaunched.firstWindow()
    const errors2 = []
    page2.on('pageerror', (error) => errors2.push(error.message))
    page2.on('console', (message) => { if (message.type() === 'error') errors2.push(message.text()) })
    await page2.locator('.welcome').waitFor({ timeout: 15000 })
    assertEq(await page2.getByRole('tab').count(), 0, '关闭再打开后之前的所有标签页已清空')
    assertEq(await page2.evaluate(() => localStorage.getItem('writee.tabs')), null, '桌面端不持久化旧标签页')
    if (!packaged) {
      const updateBtn = page2.locator('.update-btn[aria-label*="新版本 v9.9.9"]')
      await updateBtn.waitFor({ timeout: 10000 })
      // 打开示例并在不同窗口宽度下验证顶栏所有按钮零重叠、无文字折行、且不侵入右侧 Windows 控制区
      await page2.getByText('看看示例').click()
      await page2.locator('.topbar-center').waitFor({ timeout: 10000 })
      for (const width of [1280, 1060, 920, 760]) {
        await relaunched.evaluate(({ BrowserWindow }, w) => {
          const win = BrowserWindow.getAllWindows()[0]
          const [, h] = win.getSize()
          win.setSize(w, h)
        }, width)
        await page2.waitForTimeout(200)
        const check = await page2.evaluate(() => {
          const overlap = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1
          const buttons = [...document.querySelectorAll('.topbar button')].filter((el) => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden')
          const rects = buttons.map((el) => ({ name: el.getAttribute('aria-label') || el.title || el.textContent.trim().slice(0, 16), rect: el.getBoundingClientRect() }))
          const overlaps = []
          const tall = []
          const rightLimit = document.querySelector('.topbar.is-win-titlebar') ? innerWidth - 138 : innerWidth + 1
          const overflowRight = []
          rects.forEach((a, i) => {
            if (a.rect.height > 36) tall.push([a.name, Math.round(a.rect.height)])
            if (a.rect.right > rightLimit) overflowRight.push([a.name, Math.round(a.rect.right), Math.round(rightLimit)])
            rects.slice(i + 1).forEach((b) => { if (overlap(a.rect, b.rect)) overlaps.push([a.name, b.name]) })
          })
          return { overlaps, tall, overflowRight, innerWidth }
        })
        assertEq(check.overlaps, [], `${width}px 桌面顶栏按钮不应重叠`)
        assertEq(check.tall, [], `${width}px 桌面顶栏按钮不应折行增高`)
        assertEq(check.overflowRight, [], `${width}px 桌面顶栏按钮不应侵入窗口控制区`)
      }
      await updateBtn.click()
      await page2.getByRole('button', { name: /一键下载并安装|下载安装包/ }).click()
      await page2.getByText('已模拟保存并触发一键安装', { exact: false }).waitFor({ timeout: 10000 })
    }
    assertEq(errors2, [], '重新打开桌面应用无控制台异常')
  } finally {
    await relaunched.close()
    await fs.rm(dir, { recursive: true, force: true })
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  await desktopTest()
  console.log('✓ Electron 桌面端到端测试')
}
