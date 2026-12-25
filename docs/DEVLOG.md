# 开发日志

按时间倒序记录每次开发会话做了什么、为什么、留下了什么问题。新会话请在顶部追加。

---

## 2026-12-25 · 修复导出 PDF 页面与页边距背景无法纯白

- **现象与根因**：Electron 桌面版（v0.3.0）及深色主题下导出 PDF 时，页面四周页边距无法保持纯白，而是显示主题底色（宣纸 `#f5f0e6`、素白 `#fafaf8`、青瓷 `#ecf1eb`）或黑色（暮山/墨夜下为 `#121212`）。排查原始 PDF 内容流确认三处原因：① `src/core/pdf.ts` 的 `pdfPageCss()` 未在 `@page` 中声明 `background: #fff`，而 `html, body` 的白色背景仅覆盖页边距以内的内容区，导致物理整页（含页边距）在浅色主题下回退到 Electron `BrowserWindow` 的 `backgroundColor`、在深色主题下回退到 Chromium `color-scheme: dark` 默认画布色 `#121212`；② `@media print` 未将 `:root, html, body` 重置为 `color-scheme: light !important`；③ `@media print` 中 `.pdf-export` 未覆盖屏幕态的 `background: var(--bg-elev)`，导致内容流额外绘制 `--bg-elev` 矩形。
- **修复**：
  - `src/core/pdf.ts`：`pdfPageCss()` 在 `@page` 规则中显式增加 `background: #fff;`。
  - `src/styles/pdf.css`：`@media print` 中为 `:root, html, body` 增加 `color-scheme: light !important;` 与 `print-color-adjust: exact`，并为 `.pdf-export`、`.pdf-sheet` 补齐 `background: #fff !important;`。
  - `desktop/main.cjs`：记录当前窗口背景色 `windowBgColor`，在 `writee:save-pdf` 调用 `printToPDF()` 期间临时 `setBackgroundColor('#ffffff')`，并在 `finally` 中恢复主题背景色，作为桌面端兜底。
- **测试与验证**：
  - `src/core/core.test.ts` 新增 `@page` 包含 `background: #fff;` 断言；`e2e/helpers.mjs` 新增 `assertPdfWhiteBackground` 解析 PDF 压缩流校验每页整页填充色为纯白且不含五套主题底色，接入 `e2e/pdf.mjs`（宣纸 + 暮山）与 `e2e/desktop.mjs`（宣纸 + 暮山）。
  - 实测通过：`npm run typecheck`、`core.test.ts`（22 项）与 `updater.test.ts`（3 项）通过（Windows 上既有的 `localFiles.test.ts` POSIX `0o600` 权限位断言仍为平台已知差异）；`npm run build` 通过；隔离端口 Electron 实测五套主题（宣纸/素白/青瓷/暮山/墨夜）与四套预设/横向模式，PDF 内容流校验与 `pdftoppm` 渲染图像素采样均确认全部 12 页边距与页面背景为 `#FFFFFF`；本机 Chrome `node e2e/run-all.mjs pdf`（隔离 Vite `5179` 端口）通过；隔离桌面预览窗口已由用户实测确认。因本机 `5183` 端口被用户运行中的 `Writee.exe` 占用，未终止用户进程，完整 `npm run e2e:desktop` 未在 `5183` 上跑；已提交推送至 `main`，未重新打标签发版。

---

## 2026-12-11（三）· 性能优化与安装包/构建体积大幅精简

- **体积精简（零功能削减）**：
  - **依赖归位（最大收益）**：此前 `package.json` 将所有 Vite 构建期前端包（含 `mermaid` 120.5 MB、`@fontsource/noto-serif-sc` 83.0 MB、`@anthropic-ai/sdk` 等 169 个传递包共 285.4 MB）放在 `dependencies`，导致 `electron-builder` 将其完整打包进 `app.asar`。现仅保留 Electron 主进程真正运行时依赖 `electron-updater`（16 个包、2.28 MB）在 `dependencies`，其余前端包移至 `devDependencies` 并同步 `package-lock.json`。
  - **剔除冗余字体格式与重复 KaTeX**：将思源宋体 400/600/700 CSS 引入移至 `src/main.tsx`，在 `vite.config.ts` 中新增 `woff2Only` 插件剔除同一 `@font-face` 中已存在 `woff2` 时的 `.woff`/`.ttf` 回退（移除 334 个冗余文件、12.31 MB）；配置 `resolve.dedupe: ['katex']` 消除 `mermaid` 嵌套的重复 KaTeX 副本（-260 KB）。
  - **Electron 打包配置**：`electron-builder.yml` 启用 `compression: maximum`、`electronLanguages: [zh-CN, zh-TW, en-US, en-GB]`（裁剪 51 个未使用语言 `.pak`，locales 从 48.82 MB 降至 2.26 MB），并排除 `dist` 重复图标（`!dist/writee-logo.png`、`!dist/apple-touch-icon.png`）与 `node_modules` 中的 `*.map`/`*.d.ts`。
  - **实测前后对比**：`app.asar` `311.96 MB → 19.06 MB`（-93.9%）；`win-unpacked` `668.79 MB → 329.32 MB`（-50.8%）；Windows NSIS `.exe` `259.85 MB → 120.95 MB`（-53.5%）；`dist/` `30.33 MB → 17.72 MB`（-41.6%）；首屏主包 `index-*.js` `1,379.4 KB → 233.0 KB`（-83.1%）。
- **启动与运行时性能优化**：
  - **分包与按需加载**：`vite.config.ts` 使用 Rolldown `codeSplitting` 拆分 `vendor-react`、`vendor-codemirror`、`vendor-katex`、`vendor-markdown`；`src/App.tsx` 将 9 个弹窗改为 `React.lazy` + `Suspense`，`markdown-it` 等导出依赖仅在打开 PDF 弹窗时加载。
  - **实时预览缓存与短路**：`src/editor/livePreview.ts` 将原本按 `EditorState` 缓存（每次光标移动都失效）的 5 次全量 AST 遍历 + 2 次 `doc.toString()` 合并为按 `state.doc` + `syntaxTree` 缓存的单次 `scanDoc`，并在无 `$`/`\(`/ `\[`/`[[` 时跳过扫描；4 个块级 `StateField` 跟踪上次构建时的 `tree` 与选区触碰集合，普通光标移动直接复用 `DecorationSet`；内联装饰按 `visibleRanges` 预过滤。
  - **覆盖层与组件重绘减负**：`src/editor/setup.ts` 对比前后 `OverlaySpec`，跳过双空与无变化的 `setOverlay` 事务；`src/editor/MathWidget.ts` 与 `src/core/mermaid.ts` 增加有界渲染缓存；`src/core/sections.ts` 为 `parseHeadings` 增加前导字符快路径；`src/core/derive.ts` 缓存 `countWords` 避免 `StatusBar` 与 `Outline` 重复计算；`CardsView` 对 `Card` 应用 `memo` 避免单卡折叠触发其余卡片 `resync`；`NotesRail` 与 `StructureRail` 增加布局浅比较跳过无变化 `setLayout`。
- **验证**：`npm run typecheck`、`core.test.ts`（22 项，新增快路径与缓存边界测试）与 `updater.test.ts`（3 项）通过；`npm run build` 无分包警告；本机 Chrome 全部 10 组 E2E 通过；打包产物 `release/win-unpacked/Writee.exe` 通过完整 `npm run e2e:desktop`；Chromium 16.5 KB / 81 节 / 8 表格 / 88 公式文档实测 200 次光标移动均耗时 0.095 ms、50 次连续输入均耗时 1.05 ms。

---

## 2026-12-11（二）· Windows 无原生顶栏与自动更新推送一键安装

- **Windows 无原生标题栏与菜单栏**：
  - `desktop/main.cjs` 在 Windows 上移除默认应用菜单（`Menu.setApplicationMenu(null)` + `autoHideMenuBar: true` + `setMenuBarVisibility(false)`），避免原生 `File Edit View Window` 菜单栏与按 `Alt` 误触；macOS 保持原生应用菜单以保障系统编辑快捷键。
  - 窗口改为 `titleBarStyle: 'hidden'` + `titleBarOverlay`（高度 52px、透明底色），将原生最小化/最大化/关闭按钮融入 `.topbar` 右侧，保留 Windows 11 Snap Layout、窗口阴影与边缘缩放。新增 `writee:set-titlebar-theme` IPC，随五套配色实时同步按钮图标色与窗口背景色；`.topbar.is-win-titlebar` 开启 `-webkit-app-region: drag` 并在交互控件上设 `no-drag`，右侧按 `titlebar-area-width` 预留控制区宽度。
- **GitHub 自动更新推送与一键安装**：
  - 引入 `electron-updater`，新增主进程更新器 `desktop/updater.cjs` 与隔离 preload IPC（全部校验当前窗口和 `127.0.0.1:5183/` 来源）。启动 4 秒后及每 4 小时自动静默检查 GitHub Releases 更新；Windows 打包版通过 `electron-updater` 执行应用内差量下载与 `quitAndInstall(false, true)` 一键重启安装；macOS 打包版未签名前自动降级为应用内检查推送 + 直下对应架构 `.dmg`（仅允许 GitHub HTTPS 域）并一键打开挂载。
  - 新增 `src/store/updater.ts`、`src/components/dialogs/UpdateDialog.tsx`、`TopBar` 更新胶囊与 `SettingsDialog` 版本更新区；安装前通过 `session.flushBeforeUpdate()` 确保当前文档写回磁盘与存档，存在未解决冲突时不强制重启。
  - 更新 `electron-builder.yml`（新增 `publish: github` 及 macOS `zip` 目标）与 `.github/workflows/desktop-release.yml`（同步上传 `latest.yml`、`latest-mac.yml`、`.blockmap` 与 `.zip`），以便后续发版自动推送给已安装客户端。
- **验证**：`npm run typecheck`、`core.test.ts`（20 项）与新增 `updater.test.ts`（3 项）单元测试、`npm run build`，以及 Windows 本机 `npm run e2e:desktop`（含无原生顶栏样式、关闭重开清空标签页、PDF 导出与 `WRITEE_MOCK_UPDATE` 更新推送一键下载安装全链路）均通过。

---

## 2026-12-11 · 关闭清空标签页与多标签页精准位置恢复

- **关闭即清空标签页**：移除 `src/store/session.ts` 中对 `localStorage` 键 `writee.tabs` 的读写持久化；启动时主动清理旧版本可能残留的 `writee.tabs`，`useTabs` 始终以空列表 `{ tabs: [], active: null }` 初始化；窗口卸载时（`beforeunload` / `pagehide`）先触发当前文档存档与写回，再清空全部标签页与后台快照，确保重新打开时完全是全新空状态。
- **多标签页切换跳位根因与修复**：
  - 根因：原有实现仅在 `park()` 异步等待之后保存裸像素 `scrollTop`，切回重挂载 `<Workspace>` 后隔 2 个 RAF 写入一次 `scrollTop`。对于含中文自动换行长段落、表格、公式、图片或 Mermaid 图表的文档，新建 `EditorView` 对视口外内容采用估算行高，直接赋值 `scrollTop` 会跳到完全不同的段落或被截断；后续语法树延迟解析、图片 `onload`、Mermaid 异步渲染也会再次推走视口内容；且快速连切时会在恢复完成前把 `scrollTop = 0` 覆写回快照。
  - 修复：新增 `src/editor/scrollAnchor.ts`，在 `park()` 任意 `await` 前同步捕获内容锚点（编辑模式记录视口顶部字符/块锚点、像素偏移与光标选区；卡片模式优先记录卡片编辑器内部行，其次最内层覆盖视口顶部的卡片元素），并扣除 `.mode-fade` 动画的 `translateY`。`MainEditor` 改为 `useLayoutEffect` 挂载并接收初始选区（不抢焦点、不滚动）。切回时在 `Workspace` 的 `useLayoutEffect` 中先同步定位再迭代收敛，并在短暂保护期内监听 `ResizeObserver` 与 `registry.onLayout` 补偿异步高度变化；用户任何滚轮/点击/导航键/外部滚动/编辑操作均立即交还控制权；若未完成恢复即再次切走则沿用原书签不归零。
- **验证**：`npm run typecheck`、`core.test.ts` 20 项单元测试（新增 `scrollAnchor` 边界单测）、`npm run build` 与本机 Chrome 全部 10 组 E2E 全部通过。`e2e/tabs.mjs` 新增含中文长段落、表格、公式与 Mermaid 的长文编辑模式中段/文末切换、25ms 快速连切、切回后主动滚轮不被拉回、卡片模式定位及关闭重开清空标签页断言。`e2e/desktop.mjs` 补充了关闭应用后同 profile 重启呈全新首页断言（并修复 Windows `fileURLToPath` 路径解析）；因本机 5183 端口被运行中的 Writee 占用，未擅自关闭用户应用，桌面 E2E 需退出占用后复跑。

---

## 2026-11-01 · Writee v0.2.0 打包发布

- 版本从 `0.1.0` 升至 `0.2.0`，本地生成 macOS arm64/x64 DMG 与 Windows x64 EXE；旧 `0.1.0` 产物保留。两个 DMG 均通过 `hdiutil verify`，三个包内的 `app.asar` 均确认包含 PDF preload、生产页面与正确版本。
- 发布源码在独立副本中核对、测试并推送 `main`，标签 `v0.2.0` 触发原生 CI。修复两处发布流程问题：electron-builder 在构建末尾意外尝试自动发布（改为 `--publish never`），Release job 缺少 checkout 导致 `gh` 找不到 `.git`（补上 checkout）。macOS runner 先执行桌面 E2E，真实 `%PDF` 文件断言通过，随后才允许发布。
- [Writee v0.2.0 Release](https://github.com/LioraRndr/Writee/releases/tag/v0.2.0) 已公开，三个附件齐全，说明包含功能、验证和未签名/公证提示。线上网页未部署。

---

## 2026-11-01 · 精简 AGENTS 交接文档

- 将 `AGENTS.md` 从约 43 KB 压缩到约 13 KB：合并逐文件目录与重复说明，22 条关键不变量全部保留但改为短句；历史过程不再重复，仍以本日志为准。
- 保留 macOS 当前目录、Linux 历史环境、数据流、测试命令、PDF 桌面复测待办、已知限制与部署交接，未改代码行为。

---

## 2026-11-01 · Markdown 导出 PDF 与排版预览

- **功能**：文件菜单新增“导出 PDF…”。全尺寸弹窗左侧提供雅致书页、现代简约、学术论文、紧凑笔记四套预设，以及 A4/A5/Letter、纵横方向、宋体/黑体/楷体、字号、行距、页边距、段间距、强调色、文档名标题、三级目录、页眉和页码；右侧实时显示纸张预览、估算页数与 40%–140% 缩放。选项单独保存在 localStorage `writee.pdf`。
- **渲染**：新增轻量 `markdown-it` 独立渲染链路，正文直接来自当前 `DocData.text`，不包含注释、结构标签或编辑器装饰。支持表格、任务列表、链接、本机相对图片、KaTeX、Mermaid 与独立 SVG；HTML 经 DOMPurify，原始和生成的 SVG 继续经 `sanitizeSvg`。Mermaid 的全局串行加载与渲染抽到 `core/mermaid.ts`，编辑器和 PDF 共用。图表围栏先传纯文本占位，成功后再替换为安全 SVG，避免自定义源码属性在清理中丢失。
- **打印**：预览和导出使用同一个 DOM 与 `styles/pdf.css`，打印时隐藏应用、选项和缩放，只保留纸张内容。Chromium 的 `@page` 管理纸张与页边距，`@top-right` / `@bottom-center` 生成页眉和真实页码；成品缩略图已确认页码为 1（固定页脚的 `counter(page)` 会输出 0，已弃用）。浏览器调用系统打印并提示选择“存储为 PDF”；桌面新增隔离 preload 的 `savePdf` 能力和限来源 IPC，原生保存对话框后由当前 `webContents.printToPDF()` 写入 `.pdf`，不暴露 Node 全局。
- **验证**：类型检查、24 项单元测试、生产构建、本机 Chrome 全部 10 组 E2E 通过。新增 `pdf` 覆盖公式、Mermaid/SVG 安全、表格、任务列表、目录、A5 横向、缩放、设置持久化、浏览器打印回退，以及 Chromium 实际 PDF 文件头和非空内容；人工检查了预览与 Quick Look 成品缩略图。桌面 E2E 已加入真实 `%PDF` 文件断言，但本机 `/Applications/Writee.app` 正在占用固定 5183 端口，未擅自关闭用户应用，桌面保存链路需退出该应用后复跑 `npm run e2e:desktop`。未部署线上或生成新安装包。

---

## 2026-11-01 · 本地 SVG 图片与图表缩放

- **根因补充**：实际讲义 SVG 带 `width="100%"`。图片部件又设置了 `max-width: 100%`，两者在自适应容器里循环计算，显示宽度变成 0。现改为独占一行的图片按版心宽度显示，并提供放大、缩小和适应宽度。
- **图片**：新增 `/__local_asset/`，沿用当前文档能力令牌，只读取该 Markdown 目录及其子目录中的常见图片。拒绝绝对路径、协议 URL 和目录穿越；服务端解码一次百分号编码，避免 `%20` 被当成字面文件名。SVG 以静态图片响应并加 CSP。纯网页 FSA 入口仍不获得额外目录权限。
- **图表**：Mermaid 与 SVG 增加缩小、放大、适应宽度、拖动画布、全屏和 `⌘/Ctrl+滚轮`，范围 25%–800%。工具栏点击不回源码，点击画布空白处仍回源码。
- **验证**：重启 5173 后，`local-file` 覆盖中文空格路径 SVG、目录外路径拒绝；`editing` 覆盖两种模式的放大、拖动、全屏和回源码。类型检查通过。

---



- **图表**：新增 `core/svg.ts` 与 `DiagramWidget.ts`，支持 Mermaid 围栏、SVG 围栏和独立 SVG 块。跨行内容统一由 `diagramBlockField` 替换，复用 `hideMarks` / 选区逻辑；原始与 Mermaid SVG 都经 DOMPurify、元素/属性及 URL 检查，Shadow DOM 隔离 CSS。Mermaid 按需加载并串行渲染，主题 facet 触发五套配色重绘，异步代次避免旧结果覆盖，ResizeObserver + `requestMeasure()` 保护高度表。修复了无宽高 SVG 在 flex 中变成 0×0、随后又被默认拉满的问题，最终按 viewBox 显示并限高；点击图表回源码时保留代码块样式。
- **桌面**：Electron 主进程 + 仅 127.0.0.1:5183 的回环静态服务，直接复用 `local-files.cjs` 的 UTF-8、令牌、版本冲突、串行写入和 BOM/CRLF 保护，不打包 Vite。`contextIsolation` / sandbox / 禁 Node 集成、严格 CSP、限制导航；原生打开/另存为返回同一 `LocalFileHandle`。单实例接收 macOS `open-file`、Windows 参数与第二实例，统一进入原子打开队列。新增 electron-builder、Mac/Windows 文件关联、原生 CI Release 工作流与欢迎页下载入口。
- **macOS 旧启动器**：根因是 `launch-mac.cjs` 每次 Finder 事件都向 Chrome 打开一个新 URL。改为 `local-launch.cjs` 的 0600 原子队列，页面串行 `openFromHandle()` 后确认；启动器只用 AppleScript 查找并激活 `localhost:5173` 标签，无匹配时才打开基础页。队列轮询加入可见期间的 2 秒调度；旧 Vite 没有 JSON 队列端点时静默跳过，避免重启前反复弹错。
- **验证**：类型检查、22 项单元测试、生产构建及本机 Chrome 全部 9 组 E2E 通过。Mermaid/SVG 两种模式覆盖五主题、恶意 SVG、无效 Mermaid、点击回源码与图后落点，并人工检查截图；纯静态 8080 生产页面通过图表与无调试钩子验收。Electron 开发构建及打包 arm64 `.app` 都通过离线图表、无 Node 全局、真实写回、A→B→A 单窗口两内标签、原生打开/另存为，打包测试从临时 cwd 运行且不碰真实存档。真实 Chrome A→B→A 也确认始终 1 窗口、4 个既有标签，测试前文档恢复、默认队列清空；同时修正测试在 macOS 误用 Ctrl+End/Ctrl+C/Ctrl+Z/Ctrl+点击及异步冲突检查竞态。
- **产物与边界**：已生成 Mac arm64 / x64 DMG 和 Windows x64 NSIS，均未签名或公证；Windows 运行和文件关联未实测。用户授权重启 5173 后，旧 Chrome 启动器真实 A→B→A 与完整 `local-file` 均已通过，Electron 单实例路径也已实测。网页静态产物已验证，但本机没有服务器交接目录或 SSH 凭据，未部署线上、未发布 Release。

---

## 2026-11-01 · Mac 项目迁移

- 按用户要求将源码、依赖、运行数据与 Mac 应用迁移至 `/Volumes/AnonBox/R_Program/Writee`，作为后续开发目录。
- 迁移时对 7,565 个非运行缓存文件做 SHA-256 校验；原目录保留可恢复备份，旧 outputs 路径改为符号链接。
- Mac 应用改为使用解析符号链接后的自身父目录作为根目录；command 入口也直接从当前目录运行。重新编译及本地签名验证通过。
- 类型检查及 19 项单元测试通过；停止旧服务后由新目录应用后台冷启动，lsof 确认服务 cwd 为新目录。
- Finder 明确选择新目录的 Writee.app 并对全部 .md 应用默认打开关联；双击验证文档在 Chrome 加载正确正文，显示已保存。
- 保持 localhost:5173，不更换浏览器资料或清理站点数据。


## 2026-10-29 · 公式导致的点击错行

- **现象**：用户反馈点击正文时光标落不到对应的行，怀疑与 LaTeX 有关。写了逐行点击探针（对每个可见行取文档行号，再点击并读取光标所在行），在含行内公式、公式块、段落中显示公式、跨行公式、`aligned` 环境的文档上复现。
- **原因一**：`$$` 可以跨行；夹在段落中间的跨行 `$$…$$` 不满足“独占整行”，被 `inlinePlugin` 当作行内替换装饰，覆盖了换行符。CodeMirror 禁止视图插件这样做，在 DOM 更新途中抛 `RangeError: Decorations that replace line breaks may not be specified via plugins`，之后屏幕与内部状态不一致。修复：新增 `spansLines`，插件跳过跨行公式；`mathBlockField`（StateField，可替换换行）负责所有跨行公式，整行的用块级部件、其余用行内部件。
- **原因二**：公式块（`margin: 0.65em 0 1em`）和表格（`margin: 0.55em 0 1.15em`）用 margin 留间距。CodeMirror 测量块级部件高度时不计 margin，高度表每遇到一个就少一截；对比 DOM 位置与 `lineBlockAt().top`，6 组公式 + 表格后偏差累计 362px，点击按高度表换算行号，越往下错得越多。修复：公式块改为等量 padding；表格部件新增只有 padding 的根节点 `.cm-table-block`（控制器同时登记根节点与 `.cm-md-table`），视觉间距不变。修复后所有行偏差为 0，探针 13 行全部命中（编辑与卡片两种模式）。
- **测试**：`editing` 新增 `formulaPositions`（两种模式）：段落中的跨行公式渲染且无页面错误、高度表与实际行位置一致、点击 5 组公式与表格之后的最后一行时光标落在该行。分别只回退插件修复（报 RangeError）和只回退间距修复（偏差 0→60→…→301px）确认用例能抓到两个问题。卡片编辑器会虚拟化屏幕外的行，用例先滚到相应位置再检查。类型检查、19 项单元测试、生产构建通过；云端 9 组 E2E 中 7 组通过，`file-sync`、`workspace` 仍因容器 Chromium 的 OPFS 句柄问题无法运行。
- 上一轮 PR 已合并，本分支从最新 `main` 重新开始；推送到 `claude/adoring-thompson-ml3vu0`，未部署线上。

---

## 2026-10-28（二）· 宽表格出界、表格宽度自适应、窄屏左侧栏挤压正文

- **复现**：6 列长文字表格在编辑模式下 `.cm-content` 为 895px，而版心只有 592px，正文伸到注释栏下面；卡片模式里内容区 869px，卡片只有 542px，表格前后的正文一起跳出卡片。根因是 CodeMirror 的内容区是 flex 子项，`min-width: auto` 等于最宽内容的最小宽度；上一轮重写表格样式时去掉了原来的 `container-type: inline-size`，还给每列加了最小宽度，表格最小宽度因此向上撑开整个编辑器。
- **修复**：`.cm-content { min-width: 0 }`，宽表格、长公式等都只在自身范围内滚动。表格 `.cm-md-table` 改为 `width: fit-content; max-width: 100%`、`table { width: auto }`：窄表按内容收缩，宽表封顶到卡片 / 版心并在格内换行；去掉逐列最小宽度，改为短单元格（≤6em、单行）`.is-short` 不折行，避免长格把“直接成稿”挤成两行；列太多时表内横向滚动。进入编辑前记下格宽作为编辑格的 `min-width`，列宽仍不跳。工具条改为靠左浮出，窄表时不再伸出左边界。
- **窄屏左侧栏**：≤900px 时不再 `position: absolute` 覆盖，留在文档流中挤压右侧正文，宽度用 `--outline-eff = min(--outline-w, 46vw)`（大纲、左侧标签页、切换开关共用）。右侧注释栏仍覆盖、两侧互斥。原先每次 Workspace 挂载（多标签页切换时每次都会）都会在窄屏下收起侧栏，改为只在进入窄屏或首次以窄屏打开时收起（模块变量 `lastNarrow`）。窄卡片头部“N 张子卡片”改为单行省略，不再逐字竖排。
- **测试**：`editing` 新增 `wideContent`（两种模式：内容区不被撑宽、正文不出卡片 / 版心、12 列表表内滚动、长格表格占满可用宽度、窄表收缩、短格单行、页面无横向溢出），先暂存源码修复在旧代码上确认会失败；拖选用例改为先把表格滚到视口中间（鼠标 API 不自动滚动，表格变窄后起点落到了标签栏下）。`layout` 改为断言左侧栏挤压正文、宽度封顶、页面不溢出、新开标签页后大纲保持打开，并保留右栏覆盖与两侧互斥。类型检查、19 项单元测试、生产构建通过；云端 9 组 E2E 中 7 组通过，`file-sync`、`workspace` 仍因容器 Chromium 读取 IndexedDB 里的 OPFS 句柄崩溃而无法运行。
- 上一轮 PR 已合并，本分支从最新 `main` 重新开始；推送到 `claude/adoring-thompson-ml3vu0`，未部署线上。

---

## 2026-10-28 · 多标签页、表格交互、卡片折叠动效与全角标点

- **卡片折叠/展开**：逐帧录制（CDP 降速 + 截图）发现两处不自然：收起时正文瞬间消失、只剩空框收缩；展开/收起时标题本身也在模糊淡入。新增 `cards/fold.ts`：在 `collapsed` 变化的同步监听里（React 重渲染前）克隆即将移除的内容做 `.card-fold-ghost`，克隆里去掉全部 `data-*`、焦点与光标层并隐藏标题，原位淡出；新内容按卡片上的 `data-fold` 属性用 CSS 模糊淡入，编辑器首行（标题）与折叠标题都不参与。展开中卡片的子卡不再叠加入场位移。`playFlip` 在折叠时按最大高度变化量统一时长（240–460ms）与 `FOLD_EASE = cubic-bezier(0.2, 0, 0, 1)`；一度改成先批量读取位置，导致下方卡片位移翻倍（高度动画本身会推动后续元素），已恢复逐个读取并在注释里说明。收尾按 CSS 动画的 `finished` 清理，不靠固定定时器。
- **全角/半角逗号**：在容器里装入真实思源宋体（Source Han Serif CN）测量：`proportional-width`（pwid）把 `，` 收窄到 7.0px（`,` 为 4.7px），`（`、`“` 同样变窄，两种逗号看起来一样；fontsource 的 Noto Serif SC 没有 pwid，所以开发机上看不出。正文与折叠标题改为 `font-variant-east-asian: normal` 并显式 `'pwid' 0`，实测 `，` 恢复 18.5px。E2E 断言该样式。
- **表格**：`TableWidget` 改为 `TableController` 挂在 DOM 上，`updateDOM` 原地更新（同一张表：起点或源码之一相同），提交不再整块重建、滚动位置与焦点保留。编辑框改为覆盖整格、隐藏的同样式文本撑开尺寸：进入编辑时列宽不变；每列按内容给最小宽度（封顶 10em），长单元格不再把短列挤到折行；表格占满正文宽度、格内换行。点击处落光标（渲染文字与源码一致时）；Enter 提交并编辑下一行、Shift+Enter 换行、⌘/Ctrl+Enter 插入行、Tab 到末格新增行、方向键在文字边缘跨格；拖动鼠标选择范围；右键菜单与行/列把手菜单（插入、删除、移动、对齐、复制、编辑源码、删除表格）；悬停时表格下方/右侧出现添加行列细条；工具条改为获得焦点时浮在右上方，选区样式只在聚焦时显示。修复：失焦提交会把焦点抢回表格；重建时旧编辑框被移除触发 focusout 导致二次提交、取消新编辑（加 `rendering` 标记）；部件内 ⌘Z 冒泡到全局导致撤销两次；编辑器处理 ⌘Z 后焦点移入表格，全局处理器又撤销一次（全局改为跳过 `defaultPrevented`）。撤销/重做把光标送回表格时改为选中单元格，上下方向键从正文进入表格同理，不再切回源码；表格只在“编辑源码”或在源码中输入时显示 Markdown。
- **多标签页**：useDoc 仍只装当前文档；`session.ts` 增加 `useTabs`、`parked` 快照与 `serial()` 队列。切换时先写回、存档，再停放 `meta/data/past/future/文件状态/sess/冲突/模式与折叠/滚动位置`；切回 `useDoc.restore()` 原样恢复并立即 `checkDisk()`，恢复期间 `quiet` 跳过自动写回调度。所有打开入口统一走 `present()`：已在前台只检查磁盘、在后台切回、否则新开并插到当前标签页之后；另存为会把标签页改成新 id。关闭当前标签页切到右侧相邻页；`+` 停放当前文档回到文档列表（列表中标出“已打开”）。`TabStrip` 支持横排/竖排、中键与 × 关闭、拖动排序、右键菜单、Alt+1…9；未保存/出错/需授权以圆点表示。设置新增 `tabsPosition`、`leftPanel`：标签页移到左侧栏时用“大纲 / 标签页”开关切换。标签页列表存 `writee.tabs`，刷新后恢复列表，点选再载入。工作目录迁移同步更新后台快照的路径。开发模式 StrictMode 双挂载会提前消费滚动位置，改为按 id 读取、应用后再清除。
- **验证**：类型检查、19 项单元测试、生产构建通过（主包约 1.24MB，仍有分包提示）。新增 `e2e/tabs.mjs`（含一个 OPFS 文件型标签页：切走写回、后台外部修改切回载入、关闭前写回），扩充 `cards.mjs`（幽灵层、标题不动、时长与曲线）与 `editing.mjs`（表格交互 12 项 × 两种模式、pwid）。云端容器 9 组 E2E 中 7 组通过；`file-sync`、`workspace` 因容器 headless Chromium 对 IndexedDB 取回的 OPFS 句柄调用任何方法即崩溃而无法运行，改动前同样失败，需在本机 Chrome 补跑。截图检查：折叠两方向逐帧、表格静止/悬停/编辑/输入/菜单/拖选、标签栏顶部与左侧、文档列表、360/720px、墨夜主题。
- 本次在云端会话完成，未接触用户本机 `node_modules` 与服务器；提交并推送到分支 `claude/adoring-thompson-ml3vu0`，未部署线上。

---

## 2026-10-27 · 公式、完整表格、卡片动效、本机链接与窄屏

- 新增 `core/math.ts` 与 KaTeX 部件，支持 `$…$`、`$$…$$`、`\(…\)`、`\[…\]`；排除代码、HTML、图片、表格源码和转义美元，避免普通金额误配对。主编辑器、卡片与表格单元格共用渲染，源 Markdown 不变，点击公式回到源码。
- 新增不可变 `core/table.ts` 和独立 `TableWidget`：单元格直接编辑、Enter/失焦提交、Esc、Tab、方向键与范围选择，行列增删/拖放/对齐、TSV 网格复制粘贴、整表 Markdown 复制。差异按表格坐标生成后加 `this.from`，再交给视图构造变更集，避免错误文档长度与错位；每次操作一个全文事务，保留撤销、自动保存与注释映射。修复旧节点失焦误提交和 Tab 焦点竞争。
- 三级卡片展开时目标与所有祖先共享高度和 FLIP 时间线，去掉新子卡缩放；高度动画按元素管理，快速切换先恢复旧 overflow。用户复查仍有回弹后，逐帧测得三级卡片动画终点 44px、编辑器挂载后自然高度 278px（父级 325px → 559px）：根因是 `useEffect` 晚于 FLIP 测量，而非缓动曲线。`CardEditor` 改为 `useLayoutEffect` 先挂载再测高；新增动画终点与最终自然高度误差 ≤ 2px 的回归断言，并检查展开中间帧。折叠按钮同步 `aria-expanded`。继续统一折叠 DOM 标题与 CodeMirror 标题的字号、行高、padding、字体特性及东亚字体变体，修复标题微动和中文双引号间距差异；摘要展开时保留 320ms 的无布局幽灵层并模糊淡出，正文同步模糊淡入，收缩时摘要轻微淡入，减少动态效果时不创建幽灵层。新增中文引号标题同宽同位、摘要过渡和 reduced-motion 回归。
- 本机文件服务继续校验 Host、Origin、Fetch Metadata、能力令牌与串行队列，新增 POST open/reveal；GET 返回真实绝对路径。路径相对当前 Markdown 解析，支持 file URL、http/https/mailto；拒绝危险协议、错误编码和缺失目标。Windows 使用无 shell 的 explorer/rundll32 参数数组，macOS/Linux 走 open/xdg-open。OS 边界通过注入测试，没有自动化弹出外部应用。
- 文件菜单新增另存为、复制路径、在文件夹中显示、系统默认打开；旧存档缺路径时按需读取，仍缺失则明确报错，不复制 `undefined`。正文支持 Markdown 链接、裸 URL、自动链接、表格链接和 `[[路径|别名]]`，普通点击编辑，Ctrl/Cmd+点击才打开；纯网页只打开网页链接，本地链接说明降级。
- 顶栏按宽度分行，680px 以下把 AI、外观和侧栏总开关收进“更多”；修复通用 `.icon-btn` 的 `flex:none` 覆盖文件按钮收缩。900px 以下侧栏改为覆盖，进入窄屏先收起，之后大纲与右栏互斥（含快捷键和选区间接打开）；320px 正文实测 288px。
- 验证：19 项单元测试、8 组 Chrome E2E、类型检查、生产构建通过；320/480/720/900px 顶栏无重叠、无横向溢出，公式/表格/窄屏稳定截图已检查。Vite 更新到 8.3.5 后 `npm audit` 为 0；主包约 1.21MB，仍有 chunkSizeWarningLimit 提示。保留此前未提交改动，本次按用户要求提交并推送 GitHub，未部署线上。

---

## 2026-10-16 · Windows Markdown 默认打开入口

- 用户反馈首次注册后列表没有 Writee：原因是初版直接使用 WScript 作为宿主入口。改为从 `scripts/WriteeLauncher.cs` 生成带名称/图标的 `scripts/bin/Writee.exe`（生成目录忽略），补齐 `Applications/Writee.exe`、`SupportedTypes` 与 `App Paths`。Windows Shell `SHAssocEnumHandlers` 已实际枚举到 Writee 与正确 EXE 路径；无控制台启动原 Node 脚本。用户在系统选择框内确认最终默认应用。
- Node / VBS 启动器支持传入真实文件路径，经 URL fragment 中的随机能力令牌让本地编辑器打开指定文件；无参数的桌面快捷方式继续正常启动。
- 新增 `scripts/local-files.cjs` 与仅在 localhost:5173 开发服务生效的 Vite 中间件。授权记录在用户临时目录，不进入同步盘；校验 Host、Origin、Fetch Metadata 与令牌，不提供 CORS。只允许启动器授权的 Markdown 文件，不提供任意路径读写接口。
- `FileHandle` 显式区分原生 FSA 句柄与可持久化的本地路径授权引用。路径身份支持刷新、最近文档、文件被 Agent 替换后继续对齐注释；保持原有自动保存、外部修改轮询与冲突弹窗。该入口与旧 FSA 入口的存档独立，不按同名猜测合并；临时授权清理后重新双击恢复连接。
- 读写前严格核验 UTF-8，保持原 BOM 和纯 CRLF/LF；非 UTF-8、二进制或乱码文件拒绝打开/写入。基于内容版本串行核对写入，不创建丢失文件，写入后复核是否被替换。
- 新增当前用户注册脚本 `scripts/register-markdown.ps1`，声明 `.md` / `.markdown` / `.mdown`，配置 Writee 图标、应用名及带引号的 VBS 打开命令，支持 `-OpenSettings`。遵循 Windows 默认应用流程，不修改受保护 UserChoice；已在本机注册并打开设置，最后核验 `.md` 仍为 `Typora.md`，需用户在系统界面选 Writee。
- 验证：类型检查、10 项单元测试、7 组 Chrome E2E、生产构建通过。新增真实本机文件 E2E 覆盖中文/空格/特殊字符路径、真实 CodeMirror 输入自动写回、UTF-8 BOM/CRLF 保持、同时间戳原路径替换、注释映射/刷新/最近文档恢复、冲突、未知编码不改字节、不同目录同名隔离、无令牌/跨站/过期版本拒绝与缺失文件不重建。沙箱临时目录与本机服务隔离，真实文件 E2E 使用同一用户的常规运行环境。
- 修改前确认目标文件均为 UTF-8 无 BOM、LF，保持编码及已有未提交改动；本次按用户要求提交并推送 GitHub，未部署线上。

---

## 2026-10-06 · 复制后清理注释、删除关联标号与夜色光标

- 复制弹窗新增“复制后清除所选注释”，默认关闭；兼容旧 `writee.copyopts`，记住选择，仅清理实际复制的注释。复制失败保留注释并允许重试；成功清理提供“撤销清除”，复制期间禁止重复提交，切换文档后不清理新文档。
- 单条 / 批量删除注释时同步清理其失去关联的数字标签；保留共用标签和未参与删除的独立标签，注释与标号作为同一份不可变快照进入撤销历史。无效删除不增加历史记录，正文与手动修改记录不受影响。
- 主编辑器与卡片编辑器的原生光标使用主题强调色，覆盖 CodeMirror 默认黑色样式，修复暮山 / 墨夜下光标不清晰的问题。
- 扩展注释 E2E：真实 Chrome 剪贴板复制、默认保留、只清理所选、剪贴板与兼容回退均失败时保留、单条 / 批量删除的共用标签保护、撤销与刷新存档、选项持久化；Windows 剪贴板读回按 CRLF 归一后比较。布局 E2E 覆盖五套主题 × 编辑 / 卡片的实际光标计算颜色。
- 已通过类型检查、10 项单元测试、6 组 Chrome E2E 与生产构建；复制选项与夜色主题截图检查通过。源码及文档保持原有 UTF-8 无 BOM、LF；保留此前启动器的未提交改动。本次按用户要求提交并推送 GitHub，未部署线上。

---

## 2026-10-04 · 工作目录与稳定文件身份

- IndexedDB 新增授权目录记录及可选 `DocArchive.location`（目录 ID + 相对路径），兼容旧存档；同名目录依据句柄身份区分，重叠授权目录保留原关联。
- 打开文件优先匹配路径，再匹配句柄；目录授权自动迁移仍有效的旧句柄。首页和文件菜单提供工作目录弹窗，可明确重新关联失效旧存档或移动后的文件，拒绝静默覆盖目标已有存档。
- 外部轮询与写回按路径重取文件句柄；文件短暂消失保留笔记并继续重试，写入不创建缺失文件。写入前核对正文，异步同步检查会话身份，避免已切换文档被旧任务更新。
- 修复打开时未解决冲突的基线持久化：再次打开仍提示冲突，不自动覆盖外部新稿。失去所有标签位置的笔记显示“待重新定位”，保留笔记文本与重新关联入口。
- 验证：类型检查、10 项单元测试、6 组 Chrome E2E 和生产构建通过。工作目录 E2E 覆盖三轮删除重建/重新打开、注释位置、子目录同名文件、同名根目录隔离、重叠授权、刷新恢复、关闭期间替换、改名关联、历史失效存档恢复、冲突持续保护、缺失文件不重建、已有目标存档保护。弹窗视觉检查通过。
- 边界：E2E 在真实 Chrome OPFS 上运行，系统选择框替换为返回真实句柄；真实 Windows 文件夹选择与权限弹窗尚未人工验证。未部署或推送，保留此前启动器及部署文档的未提交改动。

---

## 2026-10-03 · Writee 首次上线

- 已部署 https://writee.sakisaki.top/；固定提交 `4925a1c4a96c0921079bb8909bd3b13ea4f264d1` 的隔离构建通过 10 项单元测试，静态包上传后逐包 SHA-256 校验。
- 用户在雨云添加 DNS 并使用 root VNC 执行受控首次部署脚本；现有 Nginx 新增独立静态站点和 HTTPS，证书到期 2027-01-01 22:42:18（Asia/Shanghai），自动续期 active。
- 17 项公网与 5 项隔离 Chrome 生产验收通过，原有六站 HTTPS 200；中文编辑、卡片切换、刷新后浏览器存档恢复正常。
- 本地/线上浏览器存档各自独立；生产无 AI 代理或服务器同步，未测试真实 API Key、系统文件选择框写回。不改用户 node_modules 或仓库历史。部署事实和后续更新协议见服务器格子 `projects/writee/`。

---

## 2026-10-03 · Windows 任务栏图标清晰度修复

- 换用 Chrome 后任务栏图标仍模糊；实机确认 150% 缩放下浏览器提供的 48×48 图标已被低清缩放，而 ICO 文件中的原生 48×48 图像清晰。
- 新增 `scripts/window-icons.ps1`：只处理标题为 Writee 的 Chrome / Edge 应用窗口，按窗口 DPI 和系统图标指标加载原生 ICO，并设置窗口大小图标。
- 两个启动器均自动启动无界面的图标维护进程；具名互斥锁防止重复运行，刷新 / DPI 变化后恢复原生图标，窗口全部关闭后退出并释放句柄。
- 系统 PowerShell 显式按 UTF-8 读取脚本，适配中文路径；错误仅写入被忽略的 `writee-icon-error.log`。
- 验证：Node / PowerShell 语法与 C# 编译通过，Chrome 优先 / Edge 回退 / 无浏览器回退的启动路由检查通过，两种服务就绪检查通过。实机窗口图标读回与原生 48×48 资源逐像素一致（修复前 1997 / 2304 像素不同，修复后 0）；用户确认任务栏已清晰。
- 图标资源与浏览器存储未修改；同步更新 README 和 AGENTS.md。

---

## 2026-10-03 · Windows 启动器优先使用 Chrome

- 按用户要求调整 Node 与 PowerShell 启动器：优先选择 Chrome（系统 / 当前用户 / 32 位安装路径），找不到时回退到 Edge。
- 保持原有 `localhost:5173` 地址与应用窗口启动方式；桌面快捷方式无需重建。
- 更新 README 与 AGENTS.md；所有修改保持 UTF-8 无 BOM、LF。
- Node 语法检查、PowerShell 语法解析、两种启动器的服务就绪检查通过；已运行 Node 启动器打开 Chrome 应用窗口。
- Chrome 与 Edge 的浏览器存储独立，BYOK 配置与文档存档需在各自浏览器内使用；本次未迁移浏览器数据。

---

## 2026-10-03 · GitHub 公开仓库首次上传

- 按用户要求初始化 Git（`main` 分支），创建公开仓库 [LioraRndr/Writee](https://github.com/LioraRndr/Writee)，配置 `origin` 并推送首次提交（87 个文件）。
- 检查源码与资源文件，未发现真实 API Key、GitHub Token 或私钥；BYOK 配置、注释和文档存档位于浏览器，不在上传文件内。
- 保留原有依赖 / 构建 / 日志忽略规则，增加 `.env`、`.env.*` 和 `*.partial`，保留 `.env.example` 可提交。
- 新增 `Agent.md` 入口，链接现有 `CLAUDE.md` 与 `AGENTS.md`。
- 类型检查、10 项单元测试、生产构建通过；构建产物写入系统临时目录。
- 更新本机 GitHub CLI 登录授权；凭据保存和 Git 写入需在沙箱外执行，现已完成登录、建仓与推送。

---

## 2026-10-03 · 会话 2：通用 AI 接口、动效、侧栏调宽、交接文档

**通用 AI 接口**（`src/analysis/ai.ts`、`components/dialogs/AIDialog.tsx`）
- 配置改为两种接口格式：OpenAI 兼容（`{base}/chat/completions`）与 Anthropic 兼容（官方 SDK，`{base}/v1/messages`），各自保存 Base URL / Key / 模型名（自由填写）。旧配置自动迁移。
- 官方专属参数（自适应思考 + effort、`fallbacks: "default"`、提示词缓存）只在 Base URL 为 `api.anthropic.com` 时发送；第三方不走 beta 端点，避免未知参数报错。
- 新增：快速填写预设、获取模型列表、测试连接、高级选项（最大输出 tokens、认证方式、额外请求参数 JSON）、输出截断提示。
- 本地代理路径改为 `/__proxy/<scheme>/<host>/<path>`，支持 `http://`（如本地 Ollama）。

**动效**（`src/components/motion.ts` 等）
- 卡片与大纲：FLIP 重排动画（嵌套元素只补偿相对位移）、折叠/展开高度动画、新卡片入场、删除退场后再删。
- 注释卡片与结构标签：入场动画；修复首次定位时从屏幕外“飞入”的问题（`usePlacementClass`）。
- 平滑滚动跳转（远处位置到达后再校正一次）、模式与侧栏切换淡入、配色切换颜色过渡、弹窗与提示条退场、连线绘制动画、按钮按压反馈；尊重“减少动态效果”。

**侧栏调宽**（`src/components/Resizer.tsx`）
- 大纲右边缘、注释/结构栏左边缘可拖拽调宽，拖动时直接改 CSS 变量，松手写入设置；双击恢复默认。大纲收起改为宽度过渡。

**测试与文档**
- 新增 `e2e/` 端到端测试套件（5 组，带断言）和 `npm run e2e`；新增 `AGENTS.md`、`CLAUDE.md`、本日志；README 更新。
- 回归中发现并修复：注释卡片定位前处于隐藏状态导致输入框无法聚焦，新建注释后的输入落进了正文。

**事故记录**
- 本会话早先在 box 上清理挂载盘里残留的 `node_modules` 时，后台的 `rm -rf` 一直运行到用户在 Windows 上重新 `npm install` 之后，删掉了同步过来的部分依赖（例如 `@anthropic-ai/sdk/lib/middleware.mjs`）。已停止，需在 Windows 上 `npm ci` 修复。教训已写入 AGENTS.md 第 0 节：box 上不要碰 `node_modules`。

**同期其他会话的改动（非本会话）**
- `public/`（favicon、apple-touch-icon、logo、`writee-launch.json`）、`scripts/`（Windows 启动器与桌面快捷方式）、`index.html` 的图标引用。

---

## 2026-10-03 · 会话 1：从零搭建

- 技术选型：Vite + React + TypeScript + CodeMirror 6 + zustand；File System Access API 直接读写本地文件；IndexedDB 存档。
- 编辑器：实时预览（光标处显示 Markdown 标记，表格块级渲染，任务列表可点击），全局撤销（DocData 快照）。
- 大纲导航与拖拽排序；卡片视图（相对层级嵌套、拖拽改顺序与层级、按钮与快捷键操作、聚焦时推迟结构重排）。
- 注释：数字标签、多标签注释、与正文对齐的注释栏和连线、端口拖拽连线、关联模式、标签弹出框、搜索/筛选/批量。
- 复制给 AI：三种上下文范围、【n】标记、附加指令、“手动修改”提醒与改动句子列表。
- 结构分析：8 类 90 个标签、按句编号的提示词、JSON Lines 流式标注、writee-structure/1 文件格式、手动标注、图例筛选、总评。
- 文件同步：自动写回、2 秒轮询外部修改并按 diff 对齐注释、冲突处理、最近文档、示例文章。
- 外观：思源宋体 + Instrument Serif（数字与中文标点交给思源宋体）、五套配色、字号/行距/版心可调。
- 性能：长文（4 万字、160 个小节）逐键开销压到一帧以内（字数防抖、大纲行 memo、注释卡片只订阅自身原文）。


## 2026-10-31 macOS 本地安装准备

- 新增 macOS 双击启动器及资源清单，使用独立 fnm Node.js 24.16.0。
- 固定 localhost:5173，复用已运行的 Writee；严格端口避免浏览器存档分散。
- 首次启动按原始 Git blob SHA 校验图标，npm ci 后执行类型检查、测试及构建。
- 启动脚本语法检查和 --check 预检通过；105 个原始文本文件已按 Git blob SHA 校验。
- 未完成：Codex 执行环境禁止网络，依赖未安装、服务未运行、浏览器功能未验证。


## 2026-10-31 macOS 默认 .md 打开方式

- 生成本地签名的原生 Writee.app，接收 Finder open 文件事件；支持多个文件、参数数组调用和后台启动。
- 文件入口复用 registerFile 令牌通道，保留原有冲突、编码和自动写回逻辑。
- 类型检查、19 项单元测试、应用签名校验通过。
- UI 实测验证文档在 Chrome 中打开并显示已保存；Finder 全部更改后显示 Writee（默认），作用范围为全部 .md。
- 之前默认 Typora；恢复时在 Finder 显示简介中改回 Typora 并全部更改。
- 本次复用了已有服务，未单独验收后台服务冷启动。
