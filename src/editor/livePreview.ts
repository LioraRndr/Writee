import { syntaxTree } from '@codemirror/language'
import { EditorState, Facet, Prec, StateEffect, StateField, type Range, type Extension } from '@codemirror/state'
import { Decoration, EditorView, ViewPlugin, WidgetType, keymap, type DecorationSet, type ViewUpdate } from '@codemirror/view'
import type { SyntaxNode } from '@lezer/common'
import { findMathRanges, type MathRange, type TextRange } from '../core/math'
import { findWikiLinks, linkKind, type WikiLink } from '../core/links'
import { isLocalFile } from '../core/localFile'
import type { FileHandle } from '../core/types'
import { diagramLanguage, isStandaloneSvgSource, type DiagramKind } from '../core/svg'
import { MathWidget } from './MathWidget'
import { LinkWidget } from './LinkWidget'
import { DiagramWidget } from './DiagramWidget'
import { TableWidget, focusTableAt } from './TableWidget'

/** 是否隐藏 Markdown 标记（实时预览）；关闭时为“源码模式”，仍保留排版样式 */
export const hideMarks = Facet.define<boolean, boolean>({ combine: (v) => (v.length ? v[v.length - 1] : true) })
export const diagramTheme = Facet.define<string, string>({ combine: (v) => (v.length ? v[v.length - 1] : 'xuan') })
export const fileHandle = Facet.define<FileHandle | null, FileHandle | null>({ combine: (v) => (v.length ? v[v.length - 1] : null) })

class BulletWidget extends WidgetType {
  constructor(readonly depth: number) {
    super()
  }
  eq(o: BulletWidget) {
    return o.depth === this.depth
  }
  toDOM() {
    const s = document.createElement('span')
    s.className = 'cm-md-bullet'
    s.textContent = ['•', '◦', '▪'][this.depth % 3]
    return s
  }
}

class OrderWidget extends WidgetType {
  constructor(readonly label: string) {
    super()
  }
  eq(o: OrderWidget) {
    return o.label === this.label
  }
  toDOM() {
    const s = document.createElement('span')
    s.className = 'cm-md-olnum'
    s.textContent = this.label
    return s
  }
}

class CheckboxWidget extends WidgetType {
  constructor(readonly checked: boolean, readonly pos: number) {
    super()
  }
  eq(o: CheckboxWidget) {
    return o.checked === this.checked && o.pos === this.pos
  }
  toDOM(view: EditorView) {
    const s = document.createElement('span')
    s.className = 'cm-md-check' + (this.checked ? ' is-checked' : '')
    s.setAttribute('role', 'checkbox')
    s.setAttribute('aria-checked', String(this.checked))
    s.addEventListener('mousedown', (e) => {
      e.preventDefault()
      const insert = this.checked ? '[ ]' : '[x]'
      view.dispatch({ changes: { from: this.pos, to: this.pos + 3, insert }, userEvent: 'input.toggle' })
    })
    return s
  }
  ignoreEvent() {
    return true
  }
}

class HrWidget extends WidgetType {
  eq() {
    return true
  }
  toDOM() {
    const s = document.createElement('span')
    s.className = 'cm-md-hr'
    return s
  }
}

function imageUrl(src: string, handle: FileHandle | null) {
  if (/^(https?:|data:|blob:)/.test(src)) return src
  if (!handle || !isLocalFile(handle)) return null
  return `/__local_asset/${handle.localKey}?token=${encodeURIComponent(handle.token)}&path=${encodeURIComponent(src)}`
}

class ImageWidget extends WidgetType {
  readonly url: string | null

  constructor(
    readonly src: string,
    readonly alt: string,
    handle: FileHandle | null,
    readonly block: boolean,
    readonly from: number,
  ) {
    super()
    this.url = imageUrl(src, handle)
  }

  eq(o: ImageWidget) {
    return o.src === this.src && o.alt === this.alt && o.url === this.url && o.block === this.block && o.from === this.from
  }

  toDOM(view: EditorView) {
    return new ImageController(view, this).root
  }

  updateDOM(dom: HTMLElement, view: EditorView) {
    return imageControllers.get(dom)?.update(this, view) ?? false
  }

  destroy(dom: HTMLElement) {
    imageControllers.get(dom)?.destroy()
  }

  get estimatedHeight() {
    return this.block ? 280 : 48
  }

  ignoreEvent() {
    return true
  }
}

const imageControllers = new WeakMap<HTMLElement, ImageController>()

class ImageController {
  readonly root: HTMLElement
  private readonly frame: HTMLElement
  private readonly image: HTMLImageElement | null
  private zoom = 1
  private zoomLabel: HTMLButtonElement | null = null

  constructor(private view: EditorView, private widget: ImageWidget) {
    this.root = document.createElement(widget.block ? 'div' : 'span')
    this.root.className = 'cm-md-image' + (widget.block ? ' is-block' : '')
    this.frame = document.createElement('div')
    this.frame.className = 'cm-image-frame'
    if (!widget.url) {
      this.broken()
      this.image = null
      imageControllers.set(this.root, this)
      return
    }
    if (widget.block) this.root.append(this.tools(), this.frame)
    else this.root.append(this.frame)
    const image = document.createElement('img')
    image.alt = widget.alt
    image.src = widget.url
    image.onload = () => {
      this.applyZoom()
      view.requestMeasure()
    }
    image.onerror = () => this.broken()
    this.image = image
    this.frame.append(image)
    this.applyZoom()
    imageControllers.set(this.root, this)
  }

  update(widget: ImageWidget, view: EditorView) {
    if (widget.url !== this.widget.url || widget.alt !== this.widget.alt || widget.src !== this.widget.src || widget.block !== this.widget.block) {
      return false
    }
    this.widget = widget
    this.view = view
    return true
  }

  private tools() {
    const tools = document.createElement('div')
    tools.className = 'cm-image-tools'
    const button = (text: string, title: string, action: () => void) => {
      const el = document.createElement('button')
      el.type = 'button'
      el.textContent = text
      el.title = title
      el.setAttribute('aria-label', title)
      el.addEventListener('mousedown', (event) => event.preventDefault())
      el.addEventListener('click', action)
      return el
    }
    const label = button('100%', '适应宽度', () => this.setZoom(1))
    this.zoomLabel = label
    tools.append(
      button('−', '缩小', () => this.setZoom(this.zoom / 1.25)),
      label,
      button('＋', '放大', () => this.setZoom(this.zoom * 1.25)),
    )
    return tools
  }

  private setZoom(value: number) {
    this.zoom = Math.max(0.25, Math.min(8, value))
    this.applyZoom()
  }

  private applyZoom() {
    if (!this.image) return
    this.image.style.width = `${Math.round(this.zoom * 100)}%`
    if (this.zoomLabel) this.zoomLabel.textContent = `${Math.round(this.zoom * 100)}%`
    this.view.requestMeasure()
  }

  private broken() {
    this.root.textContent = '🖼 ' + (this.widget.alt || this.widget.src)
    this.root.classList.add('is-broken')
    this.root.title = this.widget.src
  }

  destroy() {
    imageControllers.delete(this.root)
  }
}

function standaloneImage(state: EditorState, from: number, to: number) {
  const line = state.doc.lineAt(from)
  return line.number === state.doc.lineAt(to).number && !line.text.slice(0, from - line.from).trim() && !line.text.slice(to - line.from).trim()
}

function touches(state: EditorState, focused: boolean, from: number, to: number) {
  if (!focused) return false
  for (const r of state.selection.ranges) if (r.from <= to && r.to >= from) return true
  return false
}

function lineTouched(state: EditorState, focused: boolean, pos: number) {
  if (!focused) return false
  const line = state.doc.lineAt(pos)
  return touches(state, true, line.from, line.to)
}

function listDepth(node: SyntaxNode) {
  let d = 0
  for (let p = node.parent; p; p = p.parent) if (p.name === 'BulletList' || p.name === 'OrderedList') d++
  return Math.max(0, d - 1)
}

interface DiagramRange {
  from: number
  to: number
  source: string
  kind: DiagramKind
}

interface TableRange {
  from: number
  to: number
  source: string
}

interface BlockImageRange {
  from: number
  to: number
  nodeFrom: number
  nodeTo: number
  src: string
  alt: string
}

interface DocScan {
  tree: ReturnType<typeof syntaxTree>
  maths: MathRange[]
  blockMaths: MathRange[]
  wikis: WikiLink[]
  diagrams: DiagramRange[]
  tables: TableRange[]
  blockImages: BlockImageRange[]
}

const EMPTY_MATHS: MathRange[] = []
const EMPTY_WIKIS: WikiLink[] = []
const docScanCache = new WeakMap<EditorState['doc'], DocScan>()

const MATH_AND_WIKI_EXCLUDED = new Set(['CodeBlock', 'InlineCode', 'HTMLTag', 'Comment'])

/**
 * 单次语法树遍历提取公式/双链排除区、图表、表格与独立图片，并按 doc + syntaxTree 缓存：
 * 光标移动、选区变化、聚焦切换与滚动不再触发全量 AST 遍历和 doc.toString()。
 */
function scanDoc(state: EditorState): DocScan {
  const tree = syntaxTree(state)
  const cached = docScanCache.get(state.doc)
  if (cached && cached.tree === tree) return cached

  const doc = state.doc
  const mathExcluded: TextRange[] = []
  const wikiExcluded: TextRange[] = []
  const diagrams: DiagramRange[] = []
  const tables: TableRange[] = []
  const blockImages: BlockImageRange[] = []

  tree.iterate({
    enter: (ref) => {
      const name = ref.name
      if (name === 'FencedCode') {
        const range = { from: ref.from, to: ref.to }
        mathExcluded.push(range)
        wikiExcluded.push(range)
        const info = ref.node.getChild('CodeInfo')
        const kind = info ? diagramLanguage(doc.sliceString(info.from, info.to)) : null
        if (kind) {
          const code = ref.node.getChild('CodeText')
          diagrams.push({
            from: doc.lineAt(ref.from).from,
            to: doc.lineAt(ref.to).to,
            source: code ? doc.sliceString(code.from, code.to) : '',
            kind,
          })
        }
        return false
      }
      if (name === 'Table') {
        const range = { from: ref.from, to: ref.to }
        mathExcluded.push(range)
        wikiExcluded.push(range)
        const from = doc.lineAt(ref.from).from
        const to = doc.lineAt(ref.to).to
        tables.push({ from, to, source: doc.sliceString(from, to) })
        return false
      }
      if (name === 'Image') {
        const range = { from: ref.from, to: ref.to }
        mathExcluded.push(range)
        wikiExcluded.push(range)
        if (standaloneImage(state, ref.from, ref.to)) {
          let src = ''
          const marks: SyntaxNode[] = []
          for (let child = ref.node.firstChild; child; child = child.nextSibling) {
            if (child.name === 'URL') src = doc.sliceString(child.from, child.to)
            if (child.name === 'LinkMark') marks.push(child)
          }
          const alt = marks.length >= 2 ? doc.sliceString(marks[0].to, marks[1].from) : ''
          blockImages.push({
            from: doc.lineAt(ref.from).from,
            to: doc.lineAt(ref.to).to,
            nodeFrom: ref.from,
            nodeTo: ref.to,
            src,
            alt,
          })
        }
        return false
      }
      if (name === 'HTMLBlock') {
        const range = { from: ref.from, to: ref.to }
        mathExcluded.push(range)
        wikiExcluded.push(range)
        const source = doc.sliceString(ref.from, ref.to)
        if (isStandaloneSvgSource(source)) {
          diagrams.push({
            from: doc.lineAt(ref.from).from,
            to: doc.lineAt(ref.to).to,
            source,
            kind: 'svg',
          })
        }
        return false
      }
      if (MATH_AND_WIKI_EXCLUDED.has(name)) {
        const range = { from: ref.from, to: ref.to }
        mathExcluded.push(range)
        wikiExcluded.push(range)
        return false
      }
      if (name === 'URL') {
        mathExcluded.push({ from: ref.from, to: ref.to })
        return false
      }
      if (name === 'Paragraph') {
        const head = doc.sliceString(ref.from, Math.min(ref.to, ref.from + 16)).trimStart()
        if (head.charCodeAt(0) === 60 && /^<(?:svg|\?xml)/i.test(head)) {
          const source = doc.sliceString(ref.from, ref.to)
          if (isStandaloneSvgSource(source)) {
            const range = { from: ref.from, to: ref.to }
            mathExcluded.push(range)
            wikiExcluded.push(range)
            diagrams.push({
              from: doc.lineAt(ref.from).from,
              to: doc.lineAt(ref.to).to,
              source,
              kind: 'svg',
            })
            return false
          }
        }
      }
    },
  })

  const raw = doc.length > 0 ? doc.toString() : ''
  const hasMathHint = raw.includes('$') || raw.includes('\\(') || raw.includes('\\[')
  const maths = hasMathHint ? findMathRanges(raw, mathExcluded) : EMPTY_MATHS
  const blockMaths = maths.length ? maths.filter((m) => isMathBlock(state, m) || spansLines(state, m)) : EMPTY_MATHS
  const hasWikiHint = raw.includes('[[')
  const wikis = hasWikiHint ? findWikiLinks(raw, maths.length ? [...maths, ...wikiExcluded] : wikiExcluded) : EMPTY_WIKIS

  const result: DocScan = { tree, maths, blockMaths, wikis, diagrams, tables, blockImages }
  docScanCache.set(doc, result)
  return result
}

function touchedSame<T>(
  items: T[],
  oldState: EditorState,
  newState: EditorState,
  getRange: (item: T) => [number, number],
) {
  const oldFocused = oldState.field(focusedField)
  const newFocused = newState.field(focusedField)
  for (const item of items) {
    const [from, to] = getRange(item)
    if (touches(oldState, oldFocused, from, to) !== touches(newState, newFocused, from, to)) return false
  }
  return true
}

/** 公式跨越换行：视图插件不能替换换行符，必须交给 StateField 渲染 */
function spansLines(state: EditorState, range: MathRange) {
  return state.doc.lineAt(range.from).number !== state.doc.lineAt(range.to).number
}

function isMathBlock(state: EditorState, range: MathRange) {
  if (!range.display) return false
  const first = state.doc.lineAt(range.from)
  const last = state.doc.lineAt(range.to)
  return !first.text.slice(0, range.from - first.from).trim() && !last.text.slice(range.to - last.from).trim()
}

function buildInline(view: EditorView): DecorationSet {
  const state = view.state
  const hide = state.facet(hideMarks)
  const focused = view.hasFocus
  const decos: Range<Decoration>[] = []
  const doc = state.doc
  const { maths, wikis, diagrams } = scanDoc(state)
  const lineDecoDone = new Set<number>()
  const addLine = (pos: number, cls: string, attrs?: Record<string, string>) => {
    const line = doc.lineAt(pos)
    const key = line.from * 8 + cls.length
    if (lineDecoDone.has(key) && !attrs) return
    lineDecoDone.add(key)
    decos.push(Decoration.line({ class: cls, attributes: attrs }).range(line.from))
  }
  const hideRange = (from: number, to: number) => {
    if (to > from) decos.push(Decoration.replace({}).range(from, to))
  }
  const mark = (from: number, to: number, cls: string) => {
    if (to > from) decos.push(Decoration.mark({ class: cls }).range(from, to))
  }

  // 空行收窄，段落间距更自然
  for (const { from, to } of view.visibleRanges) {
    for (let pos = from; pos <= to; ) {
      const line = doc.lineAt(pos)
      if (line.length === 0 || !line.text.trim()) decos.push(Decoration.line({ class: 'cm-blank' }).range(line.from))
      pos = line.to + 1
    }
  }

  for (const { from, to } of view.visibleRanges) {
    const visMaths = maths.length ? maths.filter((m) => m.to >= from && m.from <= to) : EMPTY_MATHS
    const visWikis = wikis.length ? wikis.filter((w) => w.to >= from && w.from <= to) : EMPTY_WIKIS
    const visDiagrams = diagrams.length ? diagrams.filter((d) => d.to >= from && d.from <= to) : []
    syntaxTree(state).iterate({
      from,
      to,
      enter: (ref) => {
        const name = ref.name
        const node = ref.node
        if (/^ATXHeading(\d)$/.test(name)) {
          const lvl = name.slice(-1)
          addLine(ref.from, 'cm-h cm-h' + lvl)
          const active = lineTouched(state, focused, ref.from)
          for (let c = node.firstChild; c; c = c.nextSibling) {
            if (c.name !== 'HeaderMark') continue
            if (hide && !active) {
              let end = c.to
              while (end < ref.to && doc.sliceString(end, end + 1) === ' ') end++
              let start = c.from
              if (c.from > ref.from) while (start > ref.from && doc.sliceString(start - 1, start) === ' ') start--
              hideRange(start, end)
            } else mark(c.from, c.to, 'cm-md-mark cm-md-hmark')
          }
          return
        }
        if (/^SetextHeading(\d)$/.test(name)) {
          addLine(ref.from, 'cm-h cm-h' + name.slice(-1))
          return
        }
        if (
          (visMaths.length > 0 && visMaths.some((m) => ref.from >= m.from && ref.to <= m.to)) ||
          (visWikis.length > 0 && visWikis.some((w) => ref.from >= w.from && ref.to <= w.to)) ||
          (visDiagrams.length > 0 && visDiagrams.some((d) => ref.from >= d.from && ref.to <= d.to && hide && !touches(state, focused, d.from, d.to)))
        ) return false
        switch (name) {
          case 'Emphasis':
          case 'StrongEmphasis':
          case 'Strikethrough':
          case 'InlineCode': {
            const cls =
              name === 'Emphasis'
                ? 'cm-md-em'
                : name === 'StrongEmphasis'
                  ? 'cm-md-strong'
                  : name === 'Strikethrough'
                    ? 'cm-md-strike'
                    : 'cm-md-code-inline'
            mark(ref.from, ref.to, cls)
            const active = touches(state, focused, ref.from, ref.to)
            for (let c = node.firstChild; c; c = c.nextSibling) {
              if (c.name === 'EmphasisMark' || c.name === 'CodeMark' || c.name === 'StrikethroughMark') {
                if (hide && !active) hideRange(c.from, c.to)
                else mark(c.from, c.to, 'cm-md-mark')
              }
            }
            return
          }
          case 'Link': {
            const active = touches(state, focused, ref.from, ref.to)
            const marks: SyntaxNode[] = []
            let url = ''
            for (let c = node.firstChild; c; c = c.nextSibling) {
              if (c.name === 'LinkMark') marks.push(c)
              if (c.name === 'URL') url = doc.sliceString(c.from, c.to)
            }
            if (marks.length >= 2) {
              const textFrom = marks[0].to
              const textTo = marks[1].from
              const safe = linkKind(url) !== 'unsafe'
              decos.push(
                Decoration.mark({
                  class: 'cm-md-link',
                  attributes: safe ? { 'data-href': url, title: url + '（Ctrl/Cmd+点击打开）' } : { title: '不支持此链接协议' },
                }).range(textFrom, textTo),
              )
              if (hide && !active) {
                hideRange(marks[0].from, marks[0].to)
                hideRange(marks[1].from, ref.to)
              } else {
                mark(marks[0].from, marks[0].to, 'cm-md-mark')
                mark(marks[1].from, ref.to, 'cm-md-mark cm-md-url')
              }
            }
            return false
          }
          case 'Autolink':
          case 'URL': {
            if (node.parent?.name === 'Link' || node.parent?.name === 'Image') return
            const urlNode = node.getChild('URL')
            const url = urlNode ? doc.sliceString(urlNode.from, urlNode.to) : doc.sliceString(ref.from, ref.to).replace(/^<|>$/g, '')
            if (linkKind(url) !== 'unsafe') {
              decos.push(
                Decoration.mark({ class: 'cm-md-link', attributes: { 'data-href': url, title: url + '（Ctrl/Cmd+点击打开）' } }).range(ref.from, ref.to),
              )
            } else mark(ref.from, ref.to, 'cm-md-link')
            if (name === 'Autolink') return false
            return
          }
          case 'Image': {
            const active = touches(state, focused, ref.from, ref.to)
            let src = ''
            const marks: SyntaxNode[] = []
            for (let c = node.firstChild; c; c = c.nextSibling) {
              if (c.name === 'URL') src = doc.sliceString(c.from, c.to)
              if (c.name === 'LinkMark') marks.push(c)
            }
            const alt = marks.length >= 2 ? doc.sliceString(marks[0].to, marks[1].from) : ''
            if (hide && !active && !standaloneImage(state, ref.from, ref.to)) {
              decos.push(Decoration.replace({ widget: new ImageWidget(src, alt, state.facet(fileHandle), false, ref.from) }).range(ref.from, ref.to))
            } else if (!(hide && !active)) mark(ref.from, ref.to, 'cm-md-mark')
            return false
          }
          case 'Blockquote': {
            for (let pos = ref.from; pos <= ref.to; ) {
              const line = doc.lineAt(pos)
              addLine(line.from, 'cm-md-quote')
              pos = line.to + 1
            }
            return
          }
          case 'QuoteMark': {
            if (hide && !lineTouched(state, focused, ref.from)) {
              let end = ref.to
              if (doc.sliceString(end, end + 1) === ' ') end++
              hideRange(ref.from, end)
            } else mark(ref.from, ref.to, 'cm-md-mark')
            return
          }
          case 'ListMark': {
            const item = node.parent
            const list = item?.parent
            const depth = listDepth(node)
            const line = doc.lineAt(ref.from)
            const active = lineTouched(state, focused, ref.from)
            const ordered = list?.name === 'OrderedList'
            if (hide && !active) {
              let end = ref.to
              if (doc.sliceString(end, end + 1) === ' ') end++
              const label = doc.sliceString(ref.from, ref.to)
              decos.push(
                Decoration.replace({
                  widget: ordered ? new OrderWidget(label) : new BulletWidget(depth),
                }).range(line.from, end),
              )
              addLine(line.from, 'cm-md-li', { style: `--li-depth:${depth}` })
            } else {
              mark(ref.from, ref.to, ordered ? 'cm-md-olmark' : 'cm-md-mark')
            }
            return
          }
          case 'TaskMarker': {
            const checked = /x/i.test(doc.sliceString(ref.from, ref.to))
            if (checked) addLine(ref.from, 'cm-md-done')
            if (hide && !lineTouched(state, focused, ref.from)) {
              let end = ref.to
              if (doc.sliceString(end, end + 1) === ' ') end++
              decos.push(Decoration.replace({ widget: new CheckboxWidget(checked, ref.from) }).range(ref.from, end))
            } else mark(ref.from, ref.to, 'cm-md-mark')
            return
          }
          case 'HorizontalRule': {
            if (hide && !lineTouched(state, focused, ref.from)) {
              decos.push(Decoration.replace({ widget: new HrWidget() }).range(ref.from, ref.to))
              addLine(ref.from, 'cm-md-hr-line')
            } else mark(ref.from, ref.to, 'cm-md-mark')
            return
          }
          case 'FencedCode':
          case 'CodeBlock': {
            const first = doc.lineAt(ref.from).number
            const last = doc.lineAt(ref.to).number
            for (let n = first; n <= last; n++) {
              const l = doc.line(n)
              let cls = 'cm-md-codeblock'
              if (n === first) cls += ' is-first'
              if (n === last) cls += ' is-last'
              addLine(l.from, cls)
            }
            for (let c = node.firstChild; c; c = c.nextSibling) {
              if (c.name === 'CodeMark' || c.name === 'CodeInfo') mark(c.from, c.to, 'cm-md-mark cm-md-fence')
            }
            return false
          }
          case 'HTMLBlock':
          case 'Comment':
          case 'HTMLTag':
            mark(ref.from, ref.to, 'cm-md-html')
            return
          case 'Escape':
            if (hide && !touches(state, focused, ref.from, ref.to)) hideRange(ref.from, ref.from + 1)
            return
          case 'Table':
            return false
        }
      },
    })
  }
  for (const { from, to } of view.visibleRanges) {
    if (hide) {
      for (const m of maths) {
        // 跨行公式由 mathBlockField 渲染；插件里替换换行会让 CodeMirror 更新到一半抛错，点击位置随之错行
        if (m.to < from || m.from > to || isMathBlock(state, m) || spansLines(state, m) || touches(state, focused, m.from, m.to)) continue
        decos.push(Decoration.replace({ widget: new MathWidget(m.source, m.display, false, m.from) }).range(m.from, m.to))
      }
    }
    for (const w of wikis) {
      if (w.to < from || w.from > to) continue
      if (hide && !touches(state, focused, w.from, w.to)) {
        decos.push(Decoration.replace({ widget: new LinkWidget(w.label, w.target, w.from) }).range(w.from, w.to))
      } else {
        decos.push(
          Decoration.mark({ class: 'cm-md-link cm-md-wiki-source', attributes: { 'data-href': w.target, title: w.target } }).range(w.from, w.to),
        )
      }
    }
  }
  return Decoration.set(decos, true)
}

const inlinePlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet
    constructor(view: EditorView) {
      this.decorations = buildInline(view)
    }
    update(u: ViewUpdate) {
      if (
        u.docChanged ||
        u.viewportChanged ||
        u.selectionSet ||
        u.focusChanged ||
        syntaxTree(u.startState) !== syntaxTree(u.state) ||
        u.startState.facet(hideMarks) !== u.state.facet(hideMarks) ||
        u.startState.facet(fileHandle) !== u.state.facet(fileHandle)
      )
        this.decorations = buildInline(u.view)
    }
  },
  { decorations: (v) => v.decorations },
)

// ---- 表格：块级替换必须来自 StateField ----

const focusEffect = EditorView.focusChangeEffect
const setFocused = StateEffect.define<boolean>()

const focusedField = StateField.define<boolean>({
  create: () => false,
  update(v, tr) {
    for (const e of tr.effects) if (e.is(setFocused)) return e.value
    return v
  },
})

function buildTables(state: EditorState): DecorationSet {
  if (!state.facet(hideMarks)) return Decoration.none
  const tables = scanDoc(state).tables
  if (!tables.length) return Decoration.none
  const focused = state.field(focusedField)
  const decos: Range<Decoration>[] = []
  for (const table of tables) {
    if (!touches(state, focused, table.from, table.to)) {
      decos.push(Decoration.replace({ widget: new TableWidget(table.source, table.from), block: true }).range(table.from, table.to))
    }
  }
  return decos.length ? Decoration.set(decos) : Decoration.none
}

interface CachedDecos {
  tree: ReturnType<typeof syntaxTree>
  decos: DecorationSet
}

const tableField = StateField.define<CachedDecos>({
  create: (s) => ({ tree: syntaxTree(s), decos: buildTables(s) }),
  update(v, tr) {
    const tree = syntaxTree(tr.state)
    if (tr.docChanged || v.tree !== tree || tr.startState.facet(hideMarks) !== tr.state.facet(hideMarks)) {
      return { tree, decos: buildTables(tr.state) }
    }
    if (tr.selection || tr.effects.some((e) => e.is(setFocused))) {
      if (!tr.state.facet(hideMarks)) return v
      const tables = scanDoc(tr.state).tables
      if (!tables.length || touchedSame(tables, tr.startState, tr.state, (t) => [t.from, t.to])) return v
      return { tree, decos: buildTables(tr.state) }
    }
    return v
  },
  provide: (f) => EditorView.decorations.from(f, (v) => v.decos),
})

/** pos 所在的已渲染表格（未渲染成部件时返回 null） */
export function renderedTableAt(state: EditorState, pos: number) {
  let hit: { from: number; to: number } | null = null
  state.field(tableField, false)?.decos.between(pos, pos, (from, to) => {
    hit = { from, to }
    return false
  })
  return hit as { from: number; to: number } | null
}

/** 上下方向键移入渲染表格时选中单元格，而不是把表格切回源码 */
function enterTable(forward: boolean) {
  return (view: EditorView) => {
    const sel = view.state.selection.main
    if (!sel.empty) return false
    const line = view.state.doc.lineAt(sel.head)
    const next = forward ? line.to + 1 : line.from - 1
    if (next < 0 || next > view.state.doc.length) return false
    // 只在光标处于紧邻表格的那一行的首 / 末视觉行时接管
    const target = view.moveVertically(sel, forward)
    if (view.state.doc.lineAt(target.head).number === line.number) return false
    const table = renderedTableAt(view.state, next)
    if (!table) return false
    return focusTableAt(view, table.from, forward ? 'first' : 'last')
  }
}

const tableKeys = Prec.high(
  keymap.of([
    { key: 'ArrowDown', run: enterTable(true) },
    { key: 'ArrowUp', run: enterTable(false) },
  ]),
)

/** 独占整行的块级公式，以及夹在段落里但跨越换行的公式 */
function buildMathBlocks(state: EditorState): DecorationSet {
  if (!state.facet(hideMarks)) return Decoration.none
  const maths = scanDoc(state).blockMaths
  if (!maths.length) return Decoration.none
  const focused = state.field(focusedField)
  const decos: Range<Decoration>[] = []
  for (const m of maths) {
    if (touches(state, focused, m.from, m.to)) continue
    if (isMathBlock(state, m)) {
      const from = state.doc.lineAt(m.from).from
      const to = state.doc.lineAt(m.to).to
      decos.push(Decoration.replace({ widget: new MathWidget(m.source, true, true, m.from), block: true }).range(from, to))
    } else if (spansLines(state, m)) {
      decos.push(Decoration.replace({ widget: new MathWidget(m.source, m.display, false, m.from) }).range(m.from, m.to))
    }
  }
  return decos.length ? Decoration.set(decos, true) : Decoration.none
}

const mathBlockField = StateField.define<CachedDecos>({
  create: (s) => ({ tree: syntaxTree(s), decos: buildMathBlocks(s) }),
  update(v, tr) {
    const tree = syntaxTree(tr.state)
    if (tr.docChanged || v.tree !== tree || tr.startState.facet(hideMarks) !== tr.state.facet(hideMarks)) {
      return { tree, decos: buildMathBlocks(tr.state) }
    }
    if (tr.selection || tr.effects.some((e) => e.is(setFocused))) {
      if (!tr.state.facet(hideMarks)) return v
      const maths = scanDoc(tr.state).blockMaths
      if (!maths.length || touchedSame(maths, tr.startState, tr.state, (m) => [m.from, m.to])) return v
      return { tree, decos: buildMathBlocks(tr.state) }
    }
    return v
  },
  provide: (f) => EditorView.decorations.from(f, (v) => v.decos),
})

const imageBlockField = StateField.define<CachedDecos>({
  create: (state) => ({ tree: syntaxTree(state), decos: buildImageBlocks(state) }),
  update(value, tr) {
    const tree = syntaxTree(tr.state)
    if (
      tr.docChanged ||
      value.tree !== tree ||
      tr.startState.facet(hideMarks) !== tr.state.facet(hideMarks) ||
      tr.startState.facet(fileHandle) !== tr.state.facet(fileHandle)
    ) {
      return { tree, decos: buildImageBlocks(tr.state) }
    }
    if (tr.selection || tr.effects.some((effect) => effect.is(setFocused))) {
      if (!tr.state.facet(hideMarks)) return value
      const images = scanDoc(tr.state).blockImages
      if (!images.length || touchedSame(images, tr.startState, tr.state, (img) => [img.nodeFrom, img.nodeTo])) return value
      return { tree, decos: buildImageBlocks(tr.state) }
    }
    return value
  },
  provide: (field) => EditorView.decorations.from(field, (v) => v.decos),
})

function buildImageBlocks(state: EditorState): DecorationSet {
  if (!state.facet(hideMarks)) return Decoration.none
  const images = scanDoc(state).blockImages
  if (!images.length) return Decoration.none
  const focused = state.field(focusedField)
  const handle = state.facet(fileHandle)
  const decos: Range<Decoration>[] = []
  for (const img of images) {
    if (touches(state, focused, img.nodeFrom, img.nodeTo)) continue
    decos.push(Decoration.replace({ widget: new ImageWidget(img.src, img.alt, handle, true, img.from), block: true }).range(img.from, img.to))
  }
  return decos.length ? Decoration.set(decos, true) : Decoration.none
}

function buildDiagramBlocks(state: EditorState): DecorationSet {
  if (!state.facet(hideMarks)) return Decoration.none
  const diagrams = scanDoc(state).diagrams
  if (!diagrams.length) return Decoration.none
  const focused = state.field(focusedField)
  const decos: Range<Decoration>[] = []
  for (const diagram of diagrams) {
    if (touches(state, focused, diagram.from, diagram.to)) continue
    decos.push(
      Decoration.replace({
        widget: new DiagramWidget(diagram.kind, diagram.source, diagram.from, state.facet(diagramTheme)),
        block: true,
      }).range(diagram.from, diagram.to),
    )
  }
  return decos.length ? Decoration.set(decos) : Decoration.none
}

const diagramBlockField = StateField.define<CachedDecos>({
  create: (state) => ({ tree: syntaxTree(state), decos: buildDiagramBlocks(state) }),
  update(value, tr) {
    const tree = syntaxTree(tr.state)
    if (
      tr.docChanged ||
      value.tree !== tree ||
      tr.startState.facet(hideMarks) !== tr.state.facet(hideMarks) ||
      tr.startState.facet(diagramTheme) !== tr.state.facet(diagramTheme)
    ) {
      return { tree, decos: buildDiagramBlocks(tr.state) }
    }
    if (tr.selection || tr.effects.some((effect) => effect.is(setFocused))) {
      if (!tr.state.facet(hideMarks)) return value
      const diagrams = scanDoc(tr.state).diagrams
      if (!diagrams.length || touchedSame(diagrams, tr.startState, tr.state, (d) => [d.from, d.to])) return value
      return { tree, decos: buildDiagramBlocks(tr.state) }
    }
    return value
  },
  provide: (field) => EditorView.decorations.from(field, (v) => v.decos),
})

/** 语法树逐步解析完成后刷新块级部件 */
const treeWatcher = ViewPlugin.fromClass(
  class {
    update(u: ViewUpdate) {
      if (syntaxTree(u.startState) !== syntaxTree(u.state) && !u.docChanged) {
        // 触发一次表格重建
        queueMicrotask(() => u.view.dispatch({ effects: setFocused.of(u.view.hasFocus) }))
      }
    }
  },
)

export function livePreview(): Extension {
  return [
    inlinePlugin,
    focusedField,
    tableField,
    tableKeys,
    mathBlockField,
    imageBlockField,
    diagramBlockField,
    treeWatcher,
    focusEffect.of((_s, focusing) => setFocused.of(focusing)),
  ]
}
