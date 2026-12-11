const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

const OWNER = 'LioraRndr'
const REPO = 'Writee'
const RELEASES_PAGE = `https://github.com/${OWNER}/${REPO}/releases/latest`
const LATEST_API = `https://api.github.com/repos/${OWNER}/${REPO}/releases/latest`
const CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000
const INITIAL_DELAY_MS = 4000

function parseSemver(raw) {
  const clean = String(raw ?? '').trim().replace(/^v/i, '')
  const [core, pre = ''] = clean.split('-', 2)
  const parts = core.split('.').map((n) => Number.parseInt(n, 10))
  if (parts.length < 3 || parts.some((n) => !Number.isFinite(n) || n < 0)) return null
  return { major: parts[0], minor: parts[1], patch: parts[2], pre }
}

/** 比较两个语义化版本号：a > b 返回 1，a < b 返回 -1，相等返回 0 */
function compareSemver(a, b) {
  const pa = parseSemver(a)
  const pb = parseSemver(b)
  if (!pa || !pb) return 0
  if (pa.major !== pb.major) return pa.major > pb.major ? 1 : -1
  if (pa.minor !== pb.minor) return pa.minor > pb.minor ? 1 : -1
  if (pa.patch !== pb.patch) return pa.patch > pb.patch ? 1 : -1
  if (pa.pre === pb.pre) return 0
  if (!pa.pre) return 1
  if (!pb.pre) return -1
  return pa.pre > pb.pre ? 1 : -1
}

/** 把 GitHub / electron-updater 的更新说明清洗为安全纯文本 */
function formatReleaseNotes(notes) {
  if (!notes) return ''
  let raw = ''
  if (typeof notes === 'string') raw = notes
  else if (Array.isArray(notes)) {
    raw = notes
      .map((item) => {
        if (typeof item === 'string') return item
        if (!item || typeof item !== 'object') return ''
        const title = item.version ? `v${String(item.version).replace(/^v/i, '')}\n` : ''
        return title + String(item.note ?? '')
      })
      .filter(Boolean)
      .join('\n\n')
  }
  return raw
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6])>/gi, '\n')
    .replace(/<li[^>]*>/gi, '• ')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, 4000)
}

function isAllowedGithubDownloadUrl(url) {
  try {
    const u = new URL(url)
    if (u.protocol !== 'https:') return false
    return (
      u.hostname === 'github.com' ||
      u.hostname === 'objects.githubusercontent.com' ||
      u.hostname.endsWith('.githubusercontent.com')
    )
  } catch {
    return false
  }
}

/** 为未签名的 macOS 安装包挑选对应架构的 .dmg 附件 */
function pickMacDmgAsset(assets, arch = process.arch) {
  if (!Array.isArray(assets)) return null
  const dmgs = assets.filter(
    (a) =>
      a &&
      typeof a.name === 'string' &&
      /\.dmg$/i.test(a.name) &&
      typeof a.browser_download_url === 'string' &&
      isAllowedGithubDownloadUrl(a.browser_download_url),
  )
  const exact = dmgs.find((a) => a.name.toLowerCase().includes(arch.toLowerCase()))
  return exact ?? dmgs[0] ?? null
}

function isMacSigned(appPath) {
  if (process.platform !== 'darwin') return false
  try {
    const out = execFileSync('codesign', ['-dv', '--verbose=2', appPath], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    return !/Signature=adhoc/i.test(out)
  } catch (err) {
    const stderr = String(err?.stderr ?? '')
    return /Authority=/i.test(stderr) && !/Signature=adhoc/i.test(stderr)
  }
}

function createUpdater({ app, getWindow, onBeforeInstall }) {
  const { net, shell } = require('electron')
  const currentVersion = app.getVersion()
  const mockVersion = !app.isPackaged && process.env.WRITEE_MOCK_UPDATE ? process.env.WRITEE_MOCK_UPDATE.trim() : ''
  const useNativeAutoUpdater =
    app.isPackaged &&
    (process.platform === 'win32' || (process.platform === 'darwin' && isMacSigned(path.resolve(app.getAppPath(), '../..'))))

  let autoUpdater = null
  if (useNativeAutoUpdater) {
    try {
      ;({ autoUpdater } = require('electron-updater'))
      autoUpdater.autoDownload = false
      autoUpdater.autoInstallOnAppQuit = true
      autoUpdater.allowPrerelease = false
      autoUpdater.setFeedURL({
        provider: 'github',
        owner: OWNER,
        repo: REPO,
        releaseType: 'release',
      })
    } catch {
      autoUpdater = null
    }
  }

  let state = {
    status: 'idle',
    currentVersion,
    version: null,
    releaseNotes: '',
    releaseDate: null,
    releaseUrl: RELEASES_PAGE,
    percent: 0,
    transferred: 0,
    total: 0,
    bytesPerSecond: 0,
    autoInstallSupported: Boolean(autoUpdater),
    mode: autoUpdater ? 'auto' : process.platform === 'darwin' ? 'dmg' : 'preview',
    error: null,
    checkedAt: null,
    silent: true,
  }

  let pendingDmgUrl = null
  let downloadedDmgPath = null
  let checkTimer = null
  let initialTimer = null
  let busy = false

  function broadcast() {
    const win = getWindow()
    if (win && !win.isDestroyed()) {
      win.webContents.send('writee:updater-state', state)
    }
  }

  function patch(next) {
    state = { ...state, ...next }
    broadcast()
    return state
  }

  if (autoUpdater) {
    autoUpdater.on('checking-for-update', () => {
      patch({ status: 'checking', error: null })
    })
    autoUpdater.on('update-available', (info) => {
      busy = false
      const ver = String(info?.version ?? '').replace(/^v/i, '')
      patch({
        status: 'available',
        version: ver || null,
        releaseNotes: formatReleaseNotes(info?.releaseNotes),
        releaseDate: info?.releaseDate ?? null,
        releaseUrl: ver ? `https://github.com/${OWNER}/${REPO}/releases/tag/v${ver}` : RELEASES_PAGE,
        percent: 0,
        transferred: 0,
        total: 0,
        bytesPerSecond: 0,
        error: null,
        checkedAt: Date.now(),
      })
    })
    autoUpdater.on('update-not-available', () => {
      busy = false
      patch({
        status: 'not-available',
        version: null,
        releaseNotes: '',
        error: null,
        checkedAt: Date.now(),
      })
    })
    autoUpdater.on('download-progress', (p) => {
      patch({
        status: 'downloading',
        percent: Math.max(0, Math.min(100, Math.round(p?.percent ?? 0))),
        transferred: Number(p?.transferred ?? 0),
        total: Number(p?.total ?? 0),
        bytesPerSecond: Number(p?.bytesPerSecond ?? 0),
        error: null,
      })
    })
    autoUpdater.on('update-downloaded', (info) => {
      busy = false
      const ver = String(info?.version ?? state.version ?? '').replace(/^v/i, '')
      patch({
        status: 'downloaded',
        version: ver || state.version,
        releaseNotes: formatReleaseNotes(info?.releaseNotes) || state.releaseNotes,
        percent: 100,
        error: null,
      })
    })
    autoUpdater.on('error', (err) => {
      busy = false
      patch({
        status: 'error',
        error: err instanceof Error ? err.message : String(err || '检查更新失败'),
        checkedAt: Date.now(),
      })
    })
  }

  async function fetchJson(url) {
    const response = await net.fetch(url, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': `Writee/${currentVersion}`,
      },
    })
    if (!response.ok) throw new Error(`GitHub 接口返回 ${response.status}`)
    return response.json()
  }

  async function checkViaGithubApi({ silent }) {
    patch({ status: 'checking', silent, error: null })
    if (mockVersion) {
      await new Promise((r) => setTimeout(r, 250))
      if (compareSemver(mockVersion, currentVersion) > 0) {
        return patch({
          status: 'available',
          version: mockVersion.replace(/^v/i, ''),
          releaseNotes: '• 去掉 Windows 原生标题栏与菜单栏，融入应用顶栏\n• 新增 GitHub 自动更新推送与一键安装\n• 修复多标签页切换位置偏移与关闭清空标签页',
          releaseDate: new Date().toISOString(),
          releaseUrl: `https://github.com/${OWNER}/${REPO}/releases/tag/v${mockVersion.replace(/^v/i, '')}`,
          autoInstallSupported: true,
          mode: 'preview',
          checkedAt: Date.now(),
        })
      }
      return patch({ status: 'not-available', version: null, checkedAt: Date.now() })
    }
    try {
      const release = await fetchJson(LATEST_API)
      const latest = String(release?.tag_name ?? '').replace(/^v/i, '')
      const url = typeof release?.html_url === 'string' && release.html_url.startsWith('https://github.com/')
        ? release.html_url
        : RELEASES_PAGE
      if (latest && compareSemver(latest, currentVersion) > 0) {
        const macAsset = process.platform === 'darwin' ? pickMacDmgAsset(release?.assets) : null
        pendingDmgUrl = macAsset?.browser_download_url ?? null
        return patch({
          status: 'available',
          version: latest,
          releaseNotes: formatReleaseNotes(release?.body),
          releaseDate: release?.published_at ?? null,
          releaseUrl: url,
          percent: 0,
          transferred: 0,
          total: 0,
          bytesPerSecond: 0,
          error: null,
          checkedAt: Date.now(),
        })
      }
      return patch({
        status: 'not-available',
        version: null,
        releaseNotes: '',
        releaseUrl: url,
        error: null,
        checkedAt: Date.now(),
      })
    } catch (err) {
      return patch({
        status: 'error',
        error: err instanceof Error ? err.message : '无法连接 GitHub 检查更新',
        checkedAt: Date.now(),
      })
    }
  }

  async function checkForUpdates({ silent = false } = {}) {
    if (busy || state.status === 'downloading') return state
    if (state.status === 'downloaded') return state
    busy = true
    state = { ...state, silent }
    try {
      if (autoUpdater) {
        patch({ status: 'checking', silent, error: null })
        await autoUpdater.checkForUpdates()
        return state
      }
      return await checkViaGithubApi({ silent })
    } catch (err) {
      return patch({
        status: 'error',
        error: err instanceof Error ? err.message : '检查更新失败',
        checkedAt: Date.now(),
      })
    } finally {
      busy = false
    }
  }

  async function downloadDmgFile() {
    if (!pendingDmgUrl || !isAllowedGithubDownloadUrl(pendingDmgUrl)) {
      throw new Error('未找到适用于当前系统的安装包')
    }
    const response = await net.fetch(pendingDmgUrl, {
      headers: { 'User-Agent': `Writee/${currentVersion}` },
    })
    if (!response.ok || !response.body) throw new Error(`下载失败（HTTP ${response.status}）`)
    const total = Number(response.headers.get('content-length') ?? 0)
    const dir = path.join(os.tmpdir(), 'writee-updates')
    await fs.promises.mkdir(dir, { recursive: true })
    const safeVersion = String(state.version ?? 'latest').replace(/[^0-9a-zA-Z._-]/g, '')
    const dest = path.join(dir, `Writee-${safeVersion}-${process.arch}.dmg`)
    const file = fs.createWriteStream(dest)
    let transferred = 0
    let lastEmit = Date.now()
    let lastBytes = 0
    try {
      for await (const chunk of response.body) {
        file.write(chunk)
        transferred += chunk.length
        const now = Date.now()
        if (now - lastEmit >= 160) {
          const speed = Math.round(((transferred - lastBytes) * 1000) / Math.max(1, now - lastEmit))
          lastEmit = now
          lastBytes = transferred
          patch({
            status: 'downloading',
            transferred,
            total,
            percent: total > 0 ? Math.min(99, Math.round((transferred / total) * 100)) : 0,
            bytesPerSecond: speed,
          })
        }
      }
      await new Promise((resolve, reject) => {
        file.on('finish', resolve)
        file.on('error', reject)
        file.end()
      })
      downloadedDmgPath = dest
      return patch({ status: 'downloaded', percent: 100, transferred, total: total || transferred, bytesPerSecond: 0 })
    } catch (err) {
      file.destroy()
      try { await fs.promises.unlink(dest) } catch { /* ignore */ }
      throw err
    }
  }

  async function downloadUpdate() {
    if (state.status === 'downloading') return state
    if (state.status === 'downloaded') return state
    if (mockVersion) {
      patch({ status: 'downloading', percent: 0, transferred: 0, total: 68_000_000, bytesPerSecond: 12_000_000, error: null })
      for (const p of [24, 58, 86, 100]) {
        await new Promise((r) => setTimeout(r, 220))
        patch({
          status: p === 100 ? 'downloaded' : 'downloading',
          percent: p,
          transferred: Math.round((68_000_000 * p) / 100),
          total: 68_000_000,
          bytesPerSecond: p === 100 ? 0 : 12_000_000,
        })
      }
      return state
    }
    try {
      if (autoUpdater) {
        patch({ status: 'downloading', percent: 0, error: null })
        await autoUpdater.downloadUpdate()
        return state
      }
      if (process.platform === 'darwin' && pendingDmgUrl) {
        patch({ status: 'downloading', percent: 0, error: null })
        return await downloadDmgFile()
      }
      // 未打包开发模式（无 mock）：直接打开 Release 页面作为兜底
      void shell.openExternal(state.releaseUrl)
      return state
    } catch (err) {
      return patch({
        status: 'error',
        error: err instanceof Error ? err.message : '下载更新失败',
      })
    }
  }

  async function installUpdate() {
    if (state.status !== 'downloaded') return { ok: false, reason: '更新尚未下载完成' }
    if (mockVersion) {
      return { ok: true, simulated: true }
    }
    if (autoUpdater) {
      onBeforeInstall?.()
      setImmediate(() => autoUpdater.quitAndInstall(false, true))
      return { ok: true }
    }
    if (downloadedDmgPath) {
      const err = await shell.openPath(downloadedDmgPath)
      if (err) throw new Error(err)
      return { ok: true }
    }
    void shell.openExternal(state.releaseUrl)
    return { ok: true }
  }

  function openReleasePage() {
    if (state.releaseUrl && state.releaseUrl.startsWith('https://github.com/')) {
      void shell.openExternal(state.releaseUrl)
    }
  }

  function startSchedule() {
    if (process.env.WRITEE_DISABLE_AUTO_UPDATE === '1') return
    clearTimeout(initialTimer)
    clearInterval(checkTimer)
    initialTimer = setTimeout(() => {
      void checkForUpdates({ silent: true })
    }, INITIAL_DELAY_MS)
    checkTimer = setInterval(() => {
      void checkForUpdates({ silent: true })
    }, CHECK_INTERVAL_MS)
  }

  function stop() {
    clearTimeout(initialTimer)
    clearInterval(checkTimer)
  }

  return {
    getState: () => state,
    checkForUpdates,
    downloadUpdate,
    installUpdate,
    openReleasePage,
    startSchedule,
    stop,
  }
}

module.exports = {
  createUpdater,
  compareSemver,
  formatReleaseNotes,
  pickMacDmgAsset,
  isAllowedGithubDownloadUrl,
}
