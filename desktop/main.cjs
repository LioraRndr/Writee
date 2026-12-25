const fs = require('node:fs')
const path = require('node:path')
const { app, BrowserWindow, dialog, ipcMain, Menu, shell } = require('electron')
const { registerFile } = require('../scripts/local-files.cjs')
const { createLaunchQueue } = require('../scripts/local-launch.cjs')
const { startDesktopServer } = require('./server.cjs')
const { createUpdater } = require('./updater.cjs')

const origin = 'http://127.0.0.1:5183'
const isWin = process.platform === 'win32'
const pendingPaths = []
let mainWindow = null
let launchQueue = null
let server = null
let updater = null
let windowBgColor = '#f5f0e6'

function assertTrustedEvent(event) {
  if (!mainWindow || event.sender !== mainWindow.webContents || !event.senderFrame.url.startsWith(origin + '/')) {
    throw new Error('桌面请求被拒绝')
  }
}

function markdownArguments(argv, workingDirectory) {
  return argv.filter((value) => !value.startsWith('-') && /\.(md|markdown|mdown)$/i.test(value))
    .map((value) => path.resolve(workingDirectory, value))
}

function focusWindow() {
  if (!mainWindow) return
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

function openFiles(files) {
  if (!launchQueue) {
    pendingPaths.push(...files)
    return
  }
  for (const file of files) {
    try {
      launchQueue.enqueue(registerFile(file))
    } catch (error) {
      dialog.showErrorBox('Writee 未能打开文件', `${file}\n\n${error.message}`)
    }
  }
  if (!mainWindow) createWindow()
  else focusWindow()
}

async function showFileDialog(action, suggestedName) {
  if (!mainWindow) return null
  const filters = [{ name: 'Markdown', extensions: ['md', 'markdown', 'mdown'] }]
  if (action === 'open') {
    const result = await dialog.showOpenDialog(mainWindow, { properties: ['openFile'], filters })
    if (result.canceled || !result.filePaths[0]) return null
    const file = result.filePaths[0]
    const capability = registerFile(file)
    return { kind: 'file', name: path.basename(file), path: file, localKey: capability.key, token: capability.token }
  }
  if (action === 'save' && typeof suggestedName === 'string') {
    const result = await dialog.showSaveDialog(mainWindow, {
      defaultPath: path.basename(suggestedName),
      filters,
    })
    if (result.canceled || !result.filePath) return null
    const file = result.filePath
    if (!/\.(md|markdown|mdown)$/i.test(file)) throw new Error('请使用 .md、.markdown 或 .mdown 扩展名')
    try {
      fs.writeFileSync(file, '', { flag: 'wx' })
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
    }
    const capability = registerFile(file)
    return { kind: 'file', name: path.basename(file), path: file, localKey: capability.key, token: capability.token }
  }
  throw new Error('不支持的文件对话框')
}

ipcMain.handle('writee:save-pdf', async (event, suggestedName) => {
  assertTrustedEvent(event)
  if (typeof suggestedName !== 'string' || !suggestedName.trim() || suggestedName.length > 255) throw new Error('PDF 文件名无效')
  const result = await dialog.showSaveDialog(mainWindow, {
    defaultPath: path.basename(suggestedName),
    filters: [{ name: 'PDF', extensions: ['pdf'] }],
  })
  if (result.canceled || !result.filePath) return { saved: false }
  if (!/\.pdf$/i.test(result.filePath)) throw new Error('请使用 .pdf 扩展名')
  let bytes
  mainWindow.setBackgroundColor('#ffffff')
  try {
    bytes = await mainWindow.webContents.printToPDF({
      printBackground: true,
      preferCSSPageSize: true,
      displayHeaderFooter: false,
    })
  } finally {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setBackgroundColor(windowBgColor)
  }
  await fs.promises.writeFile(result.filePath, bytes)
  return { saved: true, path: result.filePath }
})

ipcMain.handle('writee:set-titlebar-theme', (event, theme) => {
  assertTrustedEvent(event)
  if (!theme || typeof theme !== 'object') return
  const hex = /^#[0-9a-fA-F]{6}$/
  if (typeof theme.backgroundColor === 'string' && hex.test(theme.backgroundColor)) {
    windowBgColor = theme.backgroundColor
    mainWindow.setBackgroundColor(windowBgColor)
  }
  if (isWin && typeof mainWindow.setTitleBarOverlay === 'function') {
    const symbolColor = typeof theme.symbolColor === 'string' && hex.test(theme.symbolColor) ? theme.symbolColor : '#2a2521'
    mainWindow.setTitleBarOverlay({ color: '#00000000', symbolColor, height: 52 })
  }
})

ipcMain.handle('writee:updater-state', (event) => {
  assertTrustedEvent(event)
  return updater?.getState() ?? null
})

ipcMain.handle('writee:updater-check', (event, opts) => {
  assertTrustedEvent(event)
  return updater?.checkForUpdates({ silent: Boolean(opts?.silent) }) ?? null
})

ipcMain.handle('writee:updater-download', (event) => {
  assertTrustedEvent(event)
  return updater?.downloadUpdate() ?? null
})

ipcMain.handle('writee:updater-install', (event) => {
  assertTrustedEvent(event)
  return updater?.installUpdate() ?? { ok: false }
})

ipcMain.handle('writee:updater-open-release', (event) => {
  assertTrustedEvent(event)
  updater?.openReleasePage()
})

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 720,
    minHeight: 520,
    show: false,
    title: 'Writee',
    backgroundColor: windowBgColor,
    icon: path.join(__dirname, '../public/writee-logo.png'),
    autoHideMenuBar: isWin,
    ...(isWin
      ? {
          titleBarStyle: 'hidden',
          titleBarOverlay: { color: '#00000000', symbolColor: '#2a2521', height: 52 },
        }
      : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      devTools: !app.isPackaged,
    },
  })
  if (isWin) {
    mainWindow.setMenuBarVisibility(false)
    if (!app.isPackaged) {
      mainWindow.webContents.on('before-input-event', (event, input) => {
        if (input.type !== 'keyDown') return
        if (input.key === 'F12' || (input.control && input.shift && input.key.toLowerCase() === 'i')) {
          event.preventDefault()
          mainWindow?.webContents.toggleDevTools()
        }
      })
    }
  }
  mainWindow.once('ready-to-show', () => mainWindow?.show())
  mainWindow.on('closed', () => { mainWindow = null })
  mainWindow.webContents.on('did-finish-load', () => {
    if (updater && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('writee:updater-state', updater.getState())
    }
  })
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^(https?:|mailto:)/i.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (url.startsWith(origin + '/')) return
    event.preventDefault()
    if (/^(https?:|mailto:)/i.test(url)) void shell.openExternal(url)
  })
  void mainWindow.loadURL(origin + '/')
  return mainWindow
}

const singleInstance = app.requestSingleInstanceLock()
if (!singleInstance) app.quit()
else {
  app.on('second-instance', (_event, argv, workingDirectory) => {
    openFiles(markdownArguments(argv, workingDirectory))
    focusWindow()
  })
  app.on('open-file', (event, file) => {
    event.preventDefault()
    openFiles([file])
  })
  app.on('activate', () => {
    if (app.isReady() && !mainWindow) createWindow()
  })
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
  app.on('before-quit', () => {
    updater?.stop()
    server?.close()
  })
  void app.whenReady().then(async () => {
    if (isWin) Menu.setApplicationMenu(null)
    launchQueue = createLaunchQueue(path.join(app.getPath('userData'), 'launch-queue'))
    server = await startDesktopServer({
      root: path.join(__dirname, '../dist'),
      origin,
      launchQueue,
      showFileDialog,
    })
    updater = createUpdater({
      app,
      getWindow: () => mainWindow,
      onBeforeInstall: () => server?.close(),
    })
    createWindow()
    updater.startSchedule()
    const initial = markdownArguments(process.argv, process.cwd())
    openFiles([...pendingPaths.splice(0), ...initial])
  }).catch((error) => {
    dialog.showErrorBox('Writee 启动失败', error.message)
    app.quit()
  })
}
