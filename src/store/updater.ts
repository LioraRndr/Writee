import { create } from 'zustand'
import { useUI } from './uiStore'
import { flushBeforeUpdate } from './session'

export type UpdateStatus =
  | 'idle'
  | 'checking'
  | 'available'
  | 'not-available'
  | 'downloading'
  | 'downloaded'
  | 'error'

export interface DesktopUpdateState {
  status: UpdateStatus
  currentVersion: string
  version: string | null
  releaseNotes: string
  releaseDate: string | null
  releaseUrl: string
  percent: number
  transferred: number
  total: number
  bytesPerSecond: number
  autoInstallSupported: boolean
  mode: 'auto' | 'dmg' | 'preview'
  error: string | null
  checkedAt: number | null
  silent: boolean
}

export interface WriteeDesktopBridge {
  platform?: string
  hasCustomTitleBar?: boolean
  savePdf(suggestedName: string): Promise<{ saved: boolean; path?: string }>
  setTitleBarTheme?(theme: { backgroundColor: string; symbolColor: string }): Promise<void>
  getUpdateState?(): Promise<DesktopUpdateState | null>
  checkForUpdates?(opts?: { silent?: boolean }): Promise<DesktopUpdateState | null>
  downloadUpdate?(): Promise<DesktopUpdateState | null>
  installUpdate?(): Promise<{ ok: boolean; reason?: string; simulated?: boolean }>
  openReleasePage?(): Promise<void>
  onUpdateState?(listener: (state: DesktopUpdateState) => void): () => void
}

declare global {
  interface Window {
    writeeDesktop?: WriteeDesktopBridge
  }
}

const SKIP_KEY = 'writee.update.skip'

function loadSkipped(): string | null {
  try {
    return localStorage.getItem(SKIP_KEY)
  } catch {
    return null
  }
}

interface UpdaterStore {
  supported: boolean
  state: DesktopUpdateState | null
  skippedVersion: string | null
  installing: boolean
}

export const useUpdater = create<UpdaterStore>()(() => ({
  supported: typeof window !== 'undefined' && Boolean(window.writeeDesktop?.checkForUpdates),
  state: null,
  skippedVersion: loadSkipped(),
  installing: false,
}))

let initialized = false
let notifiedVersion: string | null = null
let installAfterDownload = false

function applyUpdateState(next: DesktopUpdateState | null) {
  if (!next) return
  const prev = useUpdater.getState().state
  useUpdater.setState({ supported: true, state: next })

  if (next.status === 'available' && next.version) {
    const skipped = useUpdater.getState().skippedVersion
    if (skipped !== next.version && notifiedVersion !== next.version) {
      notifiedVersion = next.version
      useUI.getState().toast(`发现新版本 v${next.version}`, {
        ms: 7000,
        action: {
          label: '查看更新',
          run: () => useUI.setState({ dialog: 'update' }),
        },
      })
    }
  }

  if (next.status === 'downloaded' && prev?.status !== 'downloaded') {
    if (installAfterDownload) {
      installAfterDownload = false
      void installReadyUpdate()
    } else {
      useUI.getState().toast(`v${next.version ?? ''} 已下载完成`, {
        ms: 8000,
        action: {
          label: next.mode === 'dmg' ? '打开安装包' : '立即安装',
          run: () => void installReadyUpdate(),
        },
      })
    }
  }

  if (next.status === 'error') {
    installAfterDownload = false
    if (!next.silent && next.error) {
      useUI.getState().toast('检查更新失败：' + next.error, { tone: 'error', ms: 5000 })
    }
  }

  if (next.status === 'not-available' && !next.silent && prev?.status === 'checking') {
    useUI.getState().toast(`当前已是最新版本（v${next.currentVersion}）`)
  }
}

export function initUpdater() {
  if (initialized) return
  const bridge = window.writeeDesktop
  if (!bridge?.getUpdateState || !bridge?.onUpdateState) return
  initialized = true
  useUpdater.setState({ supported: true })
  bridge.onUpdateState((next) => applyUpdateState(next))
  void bridge.getUpdateState().then((cur) => applyUpdateState(cur)).catch(() => undefined)
}

export async function checkUpdates(silent = false) {
  const bridge = window.writeeDesktop
  if (!bridge?.checkForUpdates) return
  try {
    const next = await bridge.checkForUpdates({ silent })
    if (next) applyUpdateState(next)
  } catch (e) {
    if (!silent) useUI.getState().toast('检查更新失败：' + (e instanceof Error ? e.message : String(e)), { tone: 'error' })
  }
}

/** 一键下载并在完成后自动保存当前文档并启动安装 */
export async function startOneClickUpdate() {
  const bridge = window.writeeDesktop
  const cur = useUpdater.getState().state
  if (!bridge?.downloadUpdate || !cur) return
  if (cur.status === 'downloaded') {
    await installReadyUpdate()
    return
  }
  installAfterDownload = true
  try {
    const next = await bridge.downloadUpdate()
    if (next) applyUpdateState(next)
  } catch (e) {
    installAfterDownload = false
    useUI.getState().toast('下载更新失败：' + (e instanceof Error ? e.message : String(e)), { tone: 'error' })
  }
}

/** 保存所有文档后触发安装更新 */
export async function installReadyUpdate() {
  const bridge = window.writeeDesktop
  if (!bridge?.installUpdate || useUpdater.getState().installing) return
  useUpdater.setState({ installing: true })
  try {
    const flushed = await flushBeforeUpdate()
    if (!flushed.ok) {
      useUI.getState().toast(flushed.reason ?? '请先保存或解决当前文档冲突后再安装更新', { tone: 'error', ms: 6000 })
      return
    }
    const res = await bridge.installUpdate()
    if (res?.simulated) {
      useUI.getState().toast('预览模式：已模拟保存并触发一键安装（打包正式版会自动安装并重启）', { ms: 5000 })
      useUI.setState({ dialog: null })
    } else if (res && !res.ok && res.reason) {
      useUI.getState().toast(res.reason, { tone: 'error' })
    }
  } catch (e) {
    useUI.getState().toast('安装更新失败：' + (e instanceof Error ? e.message : String(e)), { tone: 'error', ms: 6000 })
  } finally {
    useUpdater.setState({ installing: false })
  }
}

export function skipUpdateVersion(version: string) {
  try {
    localStorage.setItem(SKIP_KEY, version)
  } catch {
    /* ignore */
  }
  useUpdater.setState({ skippedVersion: version })
  useUI.setState({ dialog: null })
}

export function openUpdateRelease() {
  void window.writeeDesktop?.openReleasePage?.()
}
