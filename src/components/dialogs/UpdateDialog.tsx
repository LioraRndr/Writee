import { Modal } from './Modal'
import { useUI } from '../../store/uiStore'
import {
  checkUpdates,
  installReadyUpdate,
  openUpdateRelease,
  skipUpdateVersion,
  startOneClickUpdate,
  useUpdater,
} from '../../store/updater'

function fmtBytes(n: number) {
  if (!Number.isFinite(n) || n <= 0) return '0 MB'
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`
  return `${(n / (1024 * 1024)).toFixed(1)} MB`
}

function fmtDate(iso: string | null) {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export function UpdateDialog() {
  const st = useUpdater((s) => s.state)
  const installing = useUpdater((s) => s.installing)
  const close = () => useUI.setState({ dialog: null })

  const status = st?.status ?? 'idle'
  const current = st?.currentVersion ?? ''
  const latest = st?.version ?? ''
  const isDmg = st?.mode === 'dmg'

  return (
    <Modal title="软件更新" onClose={close} width={520}>
      <div className="update-dialog">
        <div className="update-head">
          <div>
            <div className="update-title">
              {status === 'available' || status === 'downloading' || status === 'downloaded'
                ? `Writee v${latest}`
                : status === 'checking'
                  ? '正在检查更新…'
                  : status === 'error'
                    ? '检查更新失败'
                    : `Writee v${current}`}
            </div>
            <div className="muted small">
              {status === 'available' || status === 'downloading' || status === 'downloaded'
                ? `当前版本 v${current}${st?.releaseDate ? ' · 发布于 ' + fmtDate(st.releaseDate) : ''}`
                : status === 'checking'
                  ? '正在从 GitHub Releases 获取最新版本信息'
                  : status === 'error'
                    ? '请检查网络连接，或直接前往 GitHub 下载页面'
                    : '当前已是最新版本'}
            </div>
          </div>
          {status === 'downloaded' && <span className="update-badge is-ready">已就绪</span>}
          {status === 'available' && <span className="update-badge">有新版本</span>}
        </div>

        {st?.releaseNotes && (status === 'available' || status === 'downloading' || status === 'downloaded') && (
          <div className="update-notes">{st.releaseNotes}</div>
        )}

        {status === 'downloading' && (
          <div className="update-progress">
            <div className="update-bar">
              <div className="update-bar-fill" style={{ width: `${st?.percent ?? 0}%` }} />
            </div>
            <div className="update-progress-meta muted small">
              <span>
                {st?.total ? `${fmtBytes(st.transferred)} / ${fmtBytes(st.total)}` : '正在下载更新包…'}
                {st?.bytesPerSecond ? ` · ${fmtBytes(st.bytesPerSecond)}/s` : ''}
              </span>
              <span>{st?.percent ?? 0}%</span>
            </div>
          </div>
        )}

        {status === 'downloaded' && (
          <div className="update-hint muted small">
            {isDmg
              ? '安装包已下载到本地，点击下方按钮将直接打开 .dmg 镜像，无需手动访问 GitHub。'
              : '安装包已下载并校验完成。安装前会自动保存当前打开的文档，完成后自动重启 Writee。'}
          </div>
        )}

        {status === 'error' && st?.error && <div className="update-error">{st.error}</div>}

        <div className="dialog-actions update-actions">
          {status === 'available' && latest && (
            <>
              <button className="btn is-ghost" onClick={() => skipUpdateVersion(latest)}>
                跳过此版本
              </button>
              <span className="spacer" />
              <button className="btn" onClick={close}>
                稍后再说
              </button>
              <button className="btn is-primary" onClick={() => void startOneClickUpdate()}>
                {isDmg ? '下载安装包' : '一键下载并安装'}
              </button>
            </>
          )}

          {status === 'downloading' && (
            <>
              <span className="muted small">下载完成后将自动提示安装，可以继续写作</span>
              <span className="spacer" />
              <button className="btn" onClick={close}>
                后台下载
              </button>
            </>
          )}

          {status === 'downloaded' && (
            <>
              <span className="spacer" />
              <button className="btn" onClick={close} disabled={installing}>
                {isDmg ? '稍后打开' : '退出时再安装'}
              </button>
              <button className="btn is-primary" onClick={() => void installReadyUpdate()} disabled={installing}>
                {installing ? '正在保存并安装…' : isDmg ? '打开安装包' : '立即保存并重启安装'}
              </button>
            </>
          )}

          {status === 'error' && (
            <>
              <button className="btn is-ghost" onClick={openUpdateRelease}>
                前往 GitHub 下载
              </button>
              <span className="spacer" />
              <button className="btn" onClick={close}>
                关闭
              </button>
              <button className="btn is-primary" onClick={() => void checkUpdates(false)}>
                重试
              </button>
            </>
          )}

          {(status === 'idle' || status === 'not-available' || status === 'checking') && (
            <>
              <span className="spacer" />
              <button className="btn" onClick={close}>
                关闭
              </button>
              <button className="btn is-primary" onClick={() => void checkUpdates(false)} disabled={status === 'checking'}>
                {status === 'checking' ? '检查中…' : '重新检查'}
              </button>
            </>
          )}
        </div>
      </div>
    </Modal>
  )
}
