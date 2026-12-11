// 多标签页：打开多篇、切换精准保留位置（长文/表格/图表/卡片模式/快速连切）、撤销历史、关闭、排序、右键菜单、快捷键、左侧栏与关闭后全新启动
import { URL, assert, assertEq, openSample, shot } from './helpers.mjs'

export const name = '多标签页'

const tabNames = (page) => page.locator('.tab .tab-name').allTextContents()
const state = (page) =>
  page.evaluate(() => {
    const W = window.__writee
    const t = W.session.useTabs.getState()
    const d = W.useDoc.getState()
    return { tabs: t.tabs.map((x) => x.name), active: t.active, doc: d.meta?.name ?? null, past: d.past.length, mode: W.useUI.getState().mode }
  })

async function openText(page, name, text) {
  await page.evaluate(({ name, text }) => window.__writee.session.openFromFile(new File([text], name)), { name, text })
  await page.waitForTimeout(250)
}

/** 构造含大量自动换行中文段落、表格、公式与 Mermaid 的长文，用来验证 CodeMirror 虚拟化与异步排版下切换标签页不跳位 */
function buildLongDoc() {
  const parts = ['# 长文定位测试\n']
  for (let i = 1; i <= 32; i++) {
    parts.push(`## 第 ${i} 节 · 段落锚点 ${i}\n`)
    parts.push(
      `【第${i}节正文起点】这是一段用于验证中文长段落自动换行后真实高度远大于单行估算高度的测试文本。`.repeat(6) +
        '\n',
    )
    parts.push(
      `【第${i}节第二段】写作时经常在多篇长文之间反复切换核对论据，如果切回来因为虚拟化估算行高或异步图表撑高而跳到别的段落，就会彻底打断思路。`.repeat(
        4,
      ) + '\n',
    )
    if (i % 6 === 0) {
      parts.push(`| 项目 | 说明 | 编号 |\n| --- | --- | --- |\n| 表格 ${i} | 较长的单元格内容用于撑开高度 | ${i} |\n| 第二行 | 验证表格块级替换后的稳定定位 | ${i + 1} |\n`)
    }
    if (i % 8 === 0) {
      parts.push(`$$\n\\sum_{k=1}^{${i}} k^2 = \\frac{${i}(${i}+1)(2\\cdot ${i}+1)}{6}\n$$\n`)
    }
    if (i === 5 || i === 12) {
      parts.push(`\`\`\`mermaid\nflowchart TD\n  A${i}[起点 ${i}] --> B${i}[中间节点]\n  B${i} --> C${i}[终点 ${i}]\n\`\`\`\n`)
    }
  }
  parts.push('## 终章 · 文末定位标记\n\n这是文章最末尾的段落，用来验证滚动到底部后切走再切回不会跳回中段。\n')
  return parts.join('\n')
}

/** 读取当前编辑区视口顶部可见的精确文档位置（行号、文本与相对视口顶部像素偏移） */
const visibleTopLine = (page) =>
  page.evaluate(() => {
    const sc = document.querySelector('.scroller')
    const view = window.__writee.registry.get('main')?.view
    if (!sc || !view) return null
    const sr = sc.getBoundingClientRect()
    const cr = view.contentDOM.getBoundingClientRect()
    const pos = view.posAtCoords({ x: cr.left + 16, y: sr.top + 8 })
    const docY = Math.max(0, sr.top - view.documentTop)
    const fallback = view.lineBlockAtHeight(docY)
    const p = pos ?? fallback.from
    const line = view.state.doc.lineAt(p)
    const coords = view.coordsAtPos(p, 1)
    return {
      lineNumber: line.number,
      text: line.text.slice(0, 32),
      offset: coords ? Math.round(coords.top - sr.top) : Math.round(view.documentTop + fallback.top - sr.top),
      scrollTop: Math.round(sc.scrollTop),
      maxScroll: Math.round(sc.scrollHeight - sc.clientHeight),
      selHead: view.state.selection.main.head,
    }
  })

export default async function ({ page }) {
  await openSample(page)
  assertEq(await page.locator('.tabstrip:not(.is-vertical) .tab').count(), 1, '打开文档即出现标签页')
  await openText(page, '甲.md', '# 甲\n\n## 一\n\n甲的正文。\n')
  await openText(page, '乙.md', '# 乙\n\n## 二\n\n乙的正文。\n')
  let s = await state(page)
  assertEq(s.tabs, ['示例：慢下来，才能写得更好.md', '甲.md', '乙.md'], '新标签页插在当前标签页之后')
  assertEq(s.doc, '乙.md', '新打开的文档成为当前标签页')
  assertEq(await tabNames(page), ['示例：慢下来，才能写得更好', '甲', '乙'], '标签名省略 .md')

  // 在乙中输入：切走再切回，正文与撤销历史都保留
  await page.evaluate(() => {
    const e = window.__writee.registry.forPos(0)
    const at = e.view.state.doc.toString().indexOf('乙的正文')
    e.view.dispatch({ changes: { from: at, insert: '新增：' }, userEvent: 'input.type' })
  })
  await page.waitForTimeout(100)
  await page.locator('.tab', { hasText: '示例' }).click()
  await page.waitForTimeout(250)
  assertEq((await state(page)).doc, '示例：慢下来，才能写得更好.md', '点击切换标签页')
  // 示例切到卡片模式并滚动
  await page.evaluate(() => window.__writee.useUI.setState({ mode: 'cards' }))
  await page.waitForTimeout(400)
  await page.evaluate(() => { document.querySelector('.scroller').scrollTop = 600 })
  await page.waitForTimeout(100)
  await page.locator('.tab', { hasText: '乙' }).click()
  await page.waitForTimeout(300)
  s = await state(page)
  assertEq([s.doc, s.mode], ['乙.md', 'editor'], '每个标签页保留自己的视图模式')
  assert(await page.evaluate(() => window.__writee.useDoc.getState().data.text.includes('新增：乙的正文')), '切回后保留未关闭期间的修改')
  assert(s.past > 0, '切回后撤销历史仍在')
  await page.keyboard.press('Control+z')
  await page.waitForTimeout(100)
  assert(!(await page.evaluate(() => window.__writee.useDoc.getState().data.text.includes('新增：'))), '切回后可以撤销之前的输入')
  await page.locator('.tab', { hasText: '示例' }).click()
  await page.waitForTimeout(500)
  s = await state(page)
  assertEq(s.mode, 'cards', '示例仍是卡片模式')
  const top = await page.evaluate(() => document.querySelector('.scroller').scrollTop)
  assert(Math.abs(top - 600) < 40, `切回后恢复滚动位置：${top}`)
  await shot(page, 'tabs-top')

  // 文件型标签页：切走时写回，后台期间的外部修改在切回时载入，关闭时写回
  const file = await page.evaluate(async () => {
    const W = window.__writee
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
    const root = await navigator.storage.getDirectory()
    const h = await root.getFileHandle('tab-file.md', { create: true })
    const w = await h.createWritable()
    await w.write('# 文件\n\n## 节\n\n原文。\n')
    await w.close()
    await W.session.openFromHandle(h)
    const out = { opened: W.useDoc.getState().meta.name, tabs: W.session.useTabs.getState().tabs.length }
    const e = W.registry.forPos(0)
    const at = e.view.state.doc.toString().indexOf('原文')
    e.view.dispatch({ changes: { from: at, insert: '改：' }, userEvent: 'input.type' })
    await W.session.activateTab('sample')
    out.diskAfterSwitch = await (await h.getFile()).text()
    out.status = W.session.useTabs.getState().tabs.find((t) => t.name === 'tab-file.md')?.status
    const w2 = await h.createWritable()
    await w2.write(out.diskAfterSwitch.replace('原文', '外部改过的原文'))
    await w2.close()
    const id = W.session.useTabs.getState().tabs.find((t) => t.name === 'tab-file.md').id
    await W.session.activateTab(id)
    await sleep(600)
    out.reloaded = W.useDoc.getState().data.text
    const e2 = W.registry.forPos(0)
    const end = e2.view.state.doc.length
    e2.view.dispatch({ changes: { from: end, insert: '关闭前追加。\n' }, userEvent: 'input.type' })
    await W.session.closeTab(id)
    out.diskAfterClose = await (await h.getFile()).text()
    out.afterClose = W.useDoc.getState().meta?.name
    await root.removeEntry('tab-file.md')
    return out
  })
  assertEq([file.opened, file.tabs], ['tab-file.md', 4], '文件以新标签页打开')
  assert(file.diskAfterSwitch.includes('改：原文'), `切换标签页前写回文件：${file.diskAfterSwitch}`)
  assertEq(file.status, 'saved', '后台标签页记录保存状态')
  assert(file.reloaded.includes('改：外部改过的原文'), `切回时载入后台期间的外部修改：${file.reloaded}`)
  assert(file.diskAfterClose.includes('关闭前追加。'), '关闭标签页前写回文件')
  assertEq(file.afterClose, '甲.md', '关闭后切到右侧相邻的标签页')
  await page.locator('.tab', { hasText: '示例' }).click()
  await page.waitForTimeout(400)
  await page.evaluate(() => { document.querySelector('.scroller').scrollTop = 600 })
  await page.waitForTimeout(100)
  await page.locator('.tab', { hasText: '乙' }).click()
  await page.waitForTimeout(300)
  await page.locator('.tab', { hasText: '示例' }).click()
  await page.waitForTimeout(500)

  // Alt+数字切换
  await page.keyboard.press('Alt+2')
  await page.waitForTimeout(250)
  assertEq((await state(page)).doc, '甲.md', 'Alt+2 切到第二个标签页')
  await page.keyboard.press('Alt+9')
  await page.waitForTimeout(250)
  assertEq((await state(page)).doc, '乙.md', 'Alt+9 切到最后一个标签页')

  // 拖动排序：把“乙”拖到最前
  const first = await page.locator('.tab').first().boundingBox()
  await page.locator('.tab', { hasText: '乙' }).dragTo(page.locator('.tab').first(), { targetPosition: { x: 8, y: first.height / 2 } })
  await page.waitForTimeout(150)
  assertEq((await state(page)).tabs[0], '乙.md', '拖动标签页调整顺序')

  // 右键菜单：关闭其他标签页
  await page.locator('.tab', { hasText: '乙' }).click({ button: 'right' })
  await page.locator('.menu-item', { hasText: '关闭其他标签页' }).click()
  await page.waitForTimeout(400)
  s = await state(page)
  assertEq([s.tabs, s.doc], [['乙.md'], '乙.md'], '关闭其他标签页')

  // “+”回到文档列表，从最近的文档再打开示例：新标签页
  await page.locator('.tab-new').click()
  await page.waitForTimeout(300)
  assert(await page.locator('.welcome').isVisible(), '“+”显示文档列表')
  assertEq(await page.locator('.tab').count(), 1, '文档列表上方仍显示已打开的标签页')
  await page.locator('.recent-main', { hasText: '示例' }).click()
  await page.waitForTimeout(400)
  s = await state(page)
  assertEq([s.tabs.length, s.doc], [2, '示例：慢下来，才能写得更好.md'], '从文档列表打开到新标签页')
  assertEq(s.mode, 'cards', '存档里的视图模式随文档恢复')

  // 关闭当前标签页：切到相邻标签页
  await page.locator('.tab.is-active .tab-close').click()
  await page.waitForTimeout(400)
  s = await state(page)
  assertEq([s.tabs, s.doc], [['乙.md'], '乙.md'], '关闭当前标签页后切到相邻标签页')

  // 长文档编辑模式 + 异步 Mermaid/表格/公式：切走再切回必须停在离开时的精确位置（不因估算行高跳位）
  await openText(page, '长文.md', buildLongDoc())
  await page.waitForTimeout(800)
  // 逐步往下滚动到第 18 节（模拟真实用户从上往下浏览，让前半段真实高度充分测量）
  const targetMarker = '## 第 18 节 · 段落锚点 18'
  const pos18 = await page.evaluate((marker) => window.__writee.useDoc.getState().data.text.indexOf(marker), targetMarker)
  assert(pos18 > 0, '长文包含第 18 节')
  await page.evaluate((pos) => {
    const sc = document.querySelector('.scroller')
    const view = window.__writee.registry.get('main').view
    for (let step = 0; step < 12; step++) {
      const b = view.lineBlockAt(pos)
      sc.scrollTop = Math.max(0, sc.scrollTop + view.documentTop + b.top - sc.getBoundingClientRect().top - 120)
      view.requestMeasure()
    }
    view.dispatch({ selection: { anchor: pos + 3 } })
  }, pos18)
  await page.waitForTimeout(500)
  // 微调至第 18 节某段落中间，确保既不在行首也不在文首
  await page.evaluate(() => { document.querySelector('.scroller').scrollTop += 155 })
  await page.waitForTimeout(250)
  const beforeMid = await visibleTopLine(page)
  assert(beforeMid && beforeMid.scrollTop > 1500, `已滚动到长文中段：${JSON.stringify(beforeMid)}`)

  // 切到乙，再切回长文，等待 Mermaid 与排版稳定
  await page.locator('.tab', { hasText: '乙' }).click()
  await page.waitForTimeout(300)
  await page.locator('.tab', { hasText: '长文' }).click()
  await page.waitForTimeout(1000)
  const afterMid = await visibleTopLine(page)
  assertEq(afterMid.lineNumber, beforeMid.lineNumber, `编辑模式切回后仍在同一行（${JSON.stringify(beforeMid)} -> ${JSON.stringify(afterMid)}）`)
  assert(Math.abs(afterMid.offset - beforeMid.offset) <= 8, `编辑模式切回后像素偏移精确（before=${beforeMid.offset}, after=${afterMid.offset}）`)
  assertEq(afterMid.selHead, beforeMid.selHead, '编辑模式切回后保留光标位置')

  // 快速连续来回切（不等恢复完成就立刻切走再切回）：位置不归零也不跳偏
  await page.locator('.tab', { hasText: '乙' }).click()
  await page.waitForTimeout(120)
  await page.locator('.tab', { hasText: '长文' }).click()
  await page.waitForTimeout(25)
  await page.locator('.tab', { hasText: '乙' }).click()
  await page.waitForTimeout(120)
  await page.locator('.tab', { hasText: '长文' }).click()
  await page.waitForTimeout(1000)
  const afterRapid = await visibleTopLine(page)
  assertEq(afterRapid.lineNumber, beforeMid.lineNumber, `快速连切后仍停在原位置（${JSON.stringify(afterRapid)}）`)
  assert(Math.abs(afterRapid.offset - beforeMid.offset) <= 8, `快速连切后像素偏移仍精确：${afterRapid.offset}`)

  // 切回后用户主动滚轮滚动：不被恢复保护期拉回旧位置
  await page.locator('.tab', { hasText: '乙' }).click()
  await page.waitForTimeout(120)
  await page.locator('.tab', { hasText: '长文' }).click()
  await page.waitForTimeout(250)
  const scrollBeforeWheel = await page.evaluate(() => document.querySelector('.scroller').scrollTop)
  await page.locator('.scroller').hover()
  await page.mouse.wheel(0, -450)
  await page.waitForTimeout(500)
  const scrollAfterWheel = await page.evaluate(() => document.querySelector('.scroller').scrollTop)
  assert(scrollAfterWheel < scrollBeforeWheel - 200, `切回后用户主动滚轮不被拉回（${scrollBeforeWheel} -> ${scrollAfterWheel}）`)

  // 滚动到长文底部，切走再切回仍停在底部
  await page.evaluate(async () => {
    const sc = document.querySelector('.scroller')
    const view = window.__writee.registry.get('main').view
    for (let i = 0; i < 12; i++) {
      sc.scrollTop = sc.scrollHeight
      view.requestMeasure()
      await new Promise((r) => requestAnimationFrame(r))
      if (sc.scrollHeight - sc.clientHeight - sc.scrollTop < 2) break
    }
  })
  await page.waitForTimeout(400)
  const beforeEnd = await visibleTopLine(page)
  assert(beforeEnd.maxScroll - beforeEnd.scrollTop < 30, `已滚动到长文底部：${JSON.stringify(beforeEnd)}`)
  await page.locator('.tab', { hasText: '乙' }).click()
  await page.waitForTimeout(250)
  await page.locator('.tab', { hasText: '长文' }).click()
  await page.waitForTimeout(1000)
  const afterEnd = await visibleTopLine(page)
  assert(Math.abs(afterEnd.lineNumber - beforeEnd.lineNumber) <= 1, `文末切回后仍在底部附近（${JSON.stringify(beforeEnd)} -> ${JSON.stringify(afterEnd)}）`)
  assert(afterEnd.maxScroll - afterEnd.scrollTop < 40, `文末切回后未跳回中段：${JSON.stringify(afterEnd)}`)

  // 长文切到卡片模式并滚到第 20 节卡片，切走再切回仍精准停在原卡片位置
  await page.evaluate(() => window.__writee.useUI.setState({ mode: 'cards' }))
  await page.waitForTimeout(600)
  const cardAnchorBefore = await page.evaluate(() => {
    const sc = document.querySelector('.scroller')
    const sec = window.__writee.useDoc.getState().tree.flat.find((s) => s.heading?.text.includes('第 20 节'))
    const el = document.querySelector(`[data-card="${sec.id}"]`)
    sc.scrollTop += el.getBoundingClientRect().top - sc.getBoundingClientRect().top + 90
    return {
      cardId: sec.id,
      offset: Math.round(el.getBoundingClientRect().top - sc.getBoundingClientRect().top),
    }
  })
  await page.waitForTimeout(200)
  await page.locator('.tab', { hasText: '乙' }).click()
  await page.waitForTimeout(250)
  await page.locator('.tab', { hasText: '长文' }).click()
  await page.waitForTimeout(900)
  const cardAnchorAfter = await page.evaluate((cardId) => {
    const sc = document.querySelector('.scroller')
    const el = document.querySelector(`[data-card="${cardId}"]`)
    return {
      offset: Math.round(el.getBoundingClientRect().top - sc.getBoundingClientRect().top),
    }
  }, cardAnchorBefore.cardId)
  assert(
    Math.abs(cardAnchorAfter.offset - cardAnchorBefore.offset) <= 8,
    `卡片模式切回后精准保留位置（before=${cardAnchorBefore.offset}, after=${cardAnchorAfter.offset}）`,
  )

  // 关闭长文标签页，继续测试其余标签页功能
  await page.locator('.tab.is-active .tab-close').click()
  await page.waitForTimeout(300)

  // 移到左侧栏：与大纲切换
  await page.locator('.tab-new').click()
  await page.waitForTimeout(250)
  await page.locator('.recent-main', { hasText: '示例' }).click()
  await page.waitForTimeout(400)
  await page.locator('.tabstrip-place').click()
  await page.waitForTimeout(300)
  assertEq(await page.locator('.tabstrip:not(.is-vertical)').count(), 0, '移到左侧后顶部不再显示标签栏')
  assertEq(await page.locator('.outline-wrap .tabstrip.is-vertical .tab').count(), 2, '左侧栏显示标签页')
  await shot(page, 'tabs-left')
  await page.locator('.left-switch button', { hasText: '大纲' }).click()
  await page.waitForTimeout(200)
  assert(await page.locator('.outline-wrap .outline').isVisible(), '左侧栏可切回大纲')
  await page.locator('.left-switch button', { hasText: '标签页' }).click()
  await page.locator('.outline-wrap .tab', { hasText: '乙' }).click()
  await page.waitForTimeout(300)
  assertEq((await state(page)).doc, '乙.md', '左侧标签页可切换文档')
  await page.locator('.tabstrip-head .chip-btn').click()
  await page.waitForTimeout(200)
  assertEq(await page.locator('.tabstrip:not(.is-vertical) .tab').count(), 2, '移回顶部')

  // 关闭/重新打开后所有标签页都已关掉，打开是全新的空首页（即使旧版 localStorage 残留 writee.tabs 也会清理）
  await page.evaluate(() => {
    localStorage.setItem('writee.tabs', JSON.stringify({ tabs: [{ id: 'legacy', name: '旧标签.md' }] }))
  })
  await page.waitForTimeout(200)
  await page.goto(URL)
  await page.waitForFunction(() => window.__writee)
  await page.waitForTimeout(400)
  s = await state(page)
  assertEq([s.tabs, s.active, s.doc], [[], null, null], '重新打开后所有标签页均已清空，不恢复旧标签页')
  assertEq(await page.locator('.tab').count(), 0, '重新打开后顶部无标签页')
  assert(await page.locator('.welcome').isVisible(), '重新打开后直接呈现全新欢迎页')
  assertEq(await page.evaluate(() => localStorage.getItem('writee.tabs')), null, '不写入且清理旧版 writee.tabs 缓存')
  // 但文档存档仍在“最近的文档”中，可按需手动打开
  await page.locator('.recent-main', { hasText: '乙' }).click()
  await page.waitForTimeout(400)
  s = await state(page)
  assertEq([s.tabs, s.doc], [['乙.md'], '乙.md'], '从最近的文档重新打开时仅开启当前这一篇')
  assert(!(await page.evaluate(() => window.__writee.useDoc.getState().data.text.includes('新增：'))), '载入的是撤销后的存档内容')
}
