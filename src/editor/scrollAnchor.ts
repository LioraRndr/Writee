import { BlockType, type EditorView } from '@codemirror/view'
import { registry } from './registry'
import { useSel } from './setup'
import { useDoc } from '../store/docStore'
import { useUI } from '../store/uiStore'

export interface EditorSelection {
  anchor: number
  head: number
}

export type ScrollAnchor =
  | { kind: 'top'; scrollTop: number }
  | { kind: 'editor'; pos: number; granularity: 'char' | 'block'; offset: number; scrollTop: number }
  | { kind: 'card-editor'; sectionId: string; pos: number; granularity: 'char' | 'block'; offset: number; scrollTop: number }
  | { kind: 'card'; cardId: string; offset: number; scrollTop: number }

export interface ViewBookmark {
  anchor: ScrollAnchor
  selection?: EditorSelection | null
  cursor?: number | null
}

/** 读取 .mode-fade 入场动画当前的 Y 轴位移，避免动画期间测得的坐标产生偏移 */
export function modeFadeOffsetY(scroller: HTMLElement): number {
  const fade = scroller.querySelector<HTMLElement>('.mode-fade')
  if (!fade) return 0
  const tf = getComputedStyle(fade).transform
  if (!tf || tf === 'none') return 0
  try {
    return new DOMMatrix(tf).m42
  } catch {
    return 0
  }
}

/** 纯计算：把目标滚动量钳位到合法范围，并判断是否已被边界截断 */
export function clampScrollTarget(current: number, delta: number, scrollHeight: number, clientHeight: number) {
  const max = Math.max(0, scrollHeight - clientHeight)
  const desired = current + delta
  const next = Math.max(0, Math.min(max, desired))
  const applied = Math.abs(next - current) > 0.5
  const atBound = (desired < -0.5 && current <= 0.5) || (desired > max + 0.5 && current >= max - 0.5)
  return { next, applied, atBound, max }
}

function captureFromView(view: EditorView, sc: HTMLElement, fadeY: number): {
  pos: number
  granularity: 'char' | 'block'
  offset: number
} | null {
  const scRect = sc.getBoundingClientRect()
  const docTop = view.documentTop - fadeY
  const docY = scRect.top - docTop
  if (docY < 0) return null
  const block = view.lineBlockAtHeight(docY)
  if (block.type === BlockType.Text) {
    const cr = view.contentDOM.getBoundingClientRect()
    const probeX = cr.left + Math.min(16, Math.max(4, cr.width / 2))
    const probeY = scRect.top + 4 + fadeY
    const pos = view.posAtCoords({ x: probeX, y: probeY })
    if (pos !== null && pos >= block.from && pos <= block.to) {
      const coords = view.coordsAtPos(pos, 1)
      if (coords) {
        const offset = coords.top - fadeY - scRect.top
        if (Math.abs(offset) < Math.max(120, view.defaultLineHeight * 3)) {
          return { pos, granularity: 'char', offset }
        }
      }
    }
  }
  return { pos: block.from, granularity: 'block', offset: docTop + block.top - scRect.top }
}

function findCardElement(page: HTMLElement, cardId: string): HTMLElement | null {
  if (cardId === '__title') return page.querySelector<HTMLElement>('.title-block')
  for (const el of page.querySelectorAll<HTMLElement>('[data-card]')) {
    if (el.dataset.card === cardId) return el
  }
  return null
}

/** 离开标签页时同步捕获当前视图的精确内容锚点与光标位置 */
export function captureViewBookmark(mode: 'editor' | 'cards'): ViewBookmark {
  const sc = registry.scroller()
  const cursor = useSel.getState().cursor
  if (!sc) return { anchor: { kind: 'top', scrollTop: 0 }, cursor }

  const scrollTop = sc.scrollTop
  const fadeY = modeFadeOffsetY(sc)

  if (mode === 'editor') {
    const view = registry.get('main')?.view
    const selection = view
      ? { anchor: view.state.selection.main.anchor, head: view.state.selection.main.head }
      : null
    if (scrollTop <= 1 || !view) {
      return { anchor: { kind: 'top', scrollTop }, selection, cursor }
    }
    const captured = captureFromView(view, sc, fadeY)
    if (!captured) return { anchor: { kind: 'top', scrollTop }, selection, cursor }
    return {
      anchor: { kind: 'editor', ...captured, scrollTop },
      selection,
      cursor,
    }
  }

  // 卡片模式
  if (scrollTop <= 1) return { anchor: { kind: 'top', scrollTop }, cursor }
  const scRect = sc.getBoundingClientRect()

  // 优先定位视口顶部所处的卡片编辑器内部行
  for (const entry of registry.all()) {
    if (entry.kind !== 'card' || !entry.sectionId) continue
    const r = entry.view.dom.getBoundingClientRect()
    if (r.top - fadeY <= scRect.top + 8 && r.bottom - fadeY > scRect.top + 4) {
      const captured = captureFromView(entry.view, sc, fadeY)
      if (captured) {
        return {
          anchor: { kind: 'card-editor', sectionId: entry.sectionId, ...captured, scrollTop },
          cursor,
        }
      }
    }
  }

  // 其次定位最内层覆盖视口顶部的卡片元素（先序遍历中子卡片位于父卡片之后，取最后一个匹配项）
  const page = registry.page()
  if (page) {
    const cards = [...page.querySelectorAll<HTMLElement>('.title-block, [data-card]')]
    let covering: HTMLElement | null = null
    let firstBelow: HTMLElement | null = null
    for (const el of cards) {
      const r = el.getBoundingClientRect()
      const top = r.top - fadeY
      const bottom = r.bottom - fadeY
      if (top <= scRect.top + 8 && bottom > scRect.top) covering = el
      else if (!firstBelow && top > scRect.top) firstBelow = el
    }
    const chosen = covering ?? firstBelow
    if (chosen) {
      const cardId = chosen.dataset.card ?? '__title'
      const offset = chosen.getBoundingClientRect().top - fadeY - scRect.top
      return {
        anchor: { kind: 'card', cardId, offset, scrollTop },
        cursor,
      }
    }
  }

  return { anchor: { kind: 'top', scrollTop }, cursor }
}

interface AlignResult {
  ready: boolean
  applied: boolean
  settled: boolean
}

function measureEditorDelta(
  view: EditorView,
  sc: HTMLElement,
  fadeY: number,
  pos: number,
  granularity: 'char' | 'block',
  offset: number,
) {
  const scRect = sc.getBoundingClientRect()
  const clampedPos = Math.max(0, Math.min(view.state.doc.length, pos))
  const inViewport = clampedPos >= view.viewport.from && clampedPos <= view.viewport.to
  if (granularity === 'char' && inViewport) {
    const coords = view.coordsAtPos(clampedPos, 1)
    if (coords) {
      const currentOffset = coords.top - fadeY - scRect.top
      return { delta: currentOffset - offset, precise: true }
    }
  }
  const block = view.lineBlockAt(clampedPos)
  const currentOffset = view.documentTop - fadeY + block.top - scRect.top
  return { delta: currentOffset - offset, precise: granularity === 'block' && inViewport }
}

const NAV_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '])

export interface RestoreCallbacks {
  /** 用户主动操作，立即交还控制权 */
  onUserCancel?: () => void
  /** 恢复保护期结束 */
  onComplete?: () => void
}

/**
 * 将滚动容器恢复到离开时的内容锚点，并在短时间保护期内抵抗异步排版（语法树、图片、图表）造成的漂移。
 * 一旦用户产生任何滚动或导航交互，立即停止干预。
 */
export function restoreViewBookmark(
  sc: HTMLElement,
  page: HTMLElement,
  bookmark: ViewBookmark,
  callbacks: RestoreCallbacks = {},
) {
  let stopped = false
  let raf = 0
  let settleTimer = 0
  let hardTimer = 0
  let stableFrames = 0
  let convergeSteps = 0
  let firstSettled = false
  let expectedScrollTop = sc.scrollTop
  let lastScrollHeight = sc.scrollHeight

  const anchor = bookmark.anchor

  const cleanup = () => {
    if (stopped) return
    stopped = true
    cancelAnimationFrame(raf)
    clearTimeout(settleTimer)
    clearTimeout(hardTimer)
    ro.disconnect()
    offLayout()
    offUI()
    offDoc()
    sc.removeEventListener('wheel', userCancel)
    sc.removeEventListener('touchstart', userCancel)
    sc.removeEventListener('pointerdown', userCancel)
    sc.removeEventListener('scroll', onScroll)
    window.removeEventListener('keydown', onKeyDown, true)
    document.fonts?.removeEventListener?.('loadingdone', onAsyncLayout)
  }

  const finish = () => {
    if (stopped) return
    cleanup()
    callbacks.onComplete?.()
  }

  const userCancel = () => {
    if (stopped) return
    cleanup()
    callbacks.onUserCancel?.()
  }

  const onKeyDown = (e: KeyboardEvent) => {
    if (!e.altKey && !e.ctrlKey && !e.metaKey && NAV_KEYS.has(e.key)) userCancel()
  }

  const align = (): AlignResult => {
    const fadeY = modeFadeOffsetY(sc)
    const maxScroll = Math.max(0, sc.scrollHeight - sc.clientHeight)
    let delta = 0
    let precise = false
    let activeView: EditorView | null = null

    if (anchor.kind === 'top') {
      const target = Math.max(0, Math.min(maxScroll, anchor.scrollTop))
      delta = target - sc.scrollTop
      precise = anchor.scrollTop <= maxScroll + 1
    } else if (anchor.kind === 'editor') {
      const view = registry.get('main')?.view ?? null
      if (!view) return { ready: false, applied: false, settled: false }
      activeView = view
      const m = measureEditorDelta(view, sc, fadeY, anchor.pos, anchor.granularity, anchor.offset)
      delta = m.delta
      precise = m.precise
    } else if (anchor.kind === 'card-editor') {
      const view = registry.get('card:' + anchor.sectionId)?.view ?? null
      if (view) {
        activeView = view
        const m = measureEditorDelta(view, sc, fadeY, anchor.pos, anchor.granularity, anchor.offset)
        delta = m.delta
        precise = m.precise
      } else {
        const el = findCardElement(page, anchor.sectionId)
        if (el) {
          delta = el.getBoundingClientRect().top - fadeY - sc.getBoundingClientRect().top - anchor.offset
          precise = true
        } else {
          delta = Math.max(0, Math.min(maxScroll, anchor.scrollTop)) - sc.scrollTop
          precise = anchor.scrollTop <= maxScroll + 1
        }
      }
    } else if (anchor.kind === 'card') {
      const el = findCardElement(page, anchor.cardId)
      if (el) {
        delta = el.getBoundingClientRect().top - fadeY - sc.getBoundingClientRect().top - anchor.offset
        precise = true
      } else {
        delta = Math.max(0, Math.min(maxScroll, anchor.scrollTop)) - sc.scrollTop
        precise = anchor.scrollTop <= maxScroll + 1
      }
    }

    const { next, applied, atBound } = clampScrollTarget(sc.scrollTop, delta, sc.scrollHeight, sc.clientHeight)
    if (applied) {
      sc.scrollTop = next
      expectedScrollTop = sc.scrollTop
      activeView?.requestMeasure()
    } else {
      expectedScrollTop = sc.scrollTop
    }
    lastScrollHeight = sc.scrollHeight
    const settled = precise && (Math.abs(delta) <= 1 || atBound)
    return { ready: true, applied, settled }
  }

  const extendProtection = (ms: number) => {
    clearTimeout(settleTimer)
    settleTimer = window.setTimeout(finish, ms)
  }

  const step = () => {
    raf = 0
    if (stopped) return
    const res = align()
    if (!res.ready || !res.settled) {
      stableFrames = 0
      if (++convergeSteps < 45) raf = requestAnimationFrame(step)
      else extendProtection(400)
      return
    }
    stableFrames++
    if (!firstSettled) {
      if (stableFrames < 2) {
        raf = requestAnimationFrame(step)
        return
      }
      firstSettled = true
      // 首次精确收敛后，进入短暂保护期抵御图片 / Mermaid / 语法树延迟撑高
      extendProtection(anchor.kind === 'top' && anchor.scrollTop <= 1 ? 150 : 700)
      return
    }
    if (res.applied) extendProtection(400)
  }

  const scheduleStep = () => {
    if (stopped || raf) return
    raf = requestAnimationFrame(step)
  }

  const onAsyncLayout = () => {
    if (stopped) return
    if (firstSettled) extendProtection(400)
    scheduleStep()
  }

  const onScroll = () => {
    if (stopped) return
    // 页面高度没变但 scrollTop 明显偏离预期值：说明外部（如滚动条拖拽或脚本）主动滚动了
    if (Math.abs(sc.scrollTop - expectedScrollTop) > 2 && Math.abs(sc.scrollHeight - lastScrollHeight) <= 1) {
      userCancel()
      return
    }
    if (Math.abs(sc.scrollHeight - lastScrollHeight) > 1) {
      lastScrollHeight = sc.scrollHeight
      onAsyncLayout()
    }
  }

  const ro = new ResizeObserver(() => onAsyncLayout())
  ro.observe(page)
  const textCol = page.querySelector('.text-col')
  if (textCol) ro.observe(textCol)

  const offLayout = registry.onLayout(onAsyncLayout)
  const offUI = useUI.subscribe((s, p) => {
    if (s.reveal !== p.reveal || s.focusCard !== p.focusCard || s.mode !== p.mode) userCancel()
  })
  const offDoc = useDoc.subscribe((s, p) => {
    if (s.meta?.id !== p.meta?.id) userCancel()
    else if (s.event !== p.event && s.event?.textChanged && s.event.origin !== 'load' && s.event.origin !== 'disk') userCancel()
  })

  sc.addEventListener('wheel', userCancel, { passive: true })
  sc.addEventListener('touchstart', userCancel, { passive: true })
  sc.addEventListener('pointerdown', userCancel, { passive: true })
  sc.addEventListener('scroll', onScroll, { passive: true })
  window.addEventListener('keydown', onKeyDown, true)
  document.fonts?.addEventListener?.('loadingdone', onAsyncLayout)

  // 总保护期上限，避免无限期监听
  hardTimer = window.setTimeout(finish, 2200)

  // 首帧绘制前同步先对齐一次，减少或消除闪烁
  const first = align()
  if (first.settled && anchor.kind === 'top' && anchor.scrollTop <= 1) {
    firstSettled = true
    extendProtection(150)
  } else {
    scheduleStep()
  }

  return cleanup
}
