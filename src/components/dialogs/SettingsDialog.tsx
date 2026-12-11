import { Modal } from './Modal'
import { THEMES, useUI } from '../../store/uiStore'
import { useDoc } from '../../store/docStore'
import { checkUpdates, useUpdater } from '../../store/updater'

export function SettingsDialog() {
  const s = useUI((st) => st.settings)
  const set = useUI((st) => st.setSettings)
  const edits = useDoc((st) => st.data.edits.length)
  const updaterSupported = useUpdater((st) => st.supported)
  const updateState = useUpdater((st) => st.state)
  const close = () => useUI.setState({ dialog: null })
  return (
    <Modal title="外观与偏好" onClose={close} width={620}>
      <div className="field-label">配色</div>
      <div className="theme-grid">
        {THEMES.map((t) => (
          <button key={t.id} className={'theme-card' + (s.theme === t.id ? ' is-on' : '')} onClick={() => set({ theme: t.id })}>
            <span className="theme-swatch" style={{ background: t.swatch[0], color: t.swatch[1] }}>
              <span className="theme-swatch-text">文</span>
              <span className="theme-swatch-accent" style={{ background: t.swatch[2] }} />
            </span>
            <b>{t.name}</b>
            <small>{t.desc}</small>
          </button>
        ))}
      </div>

      <div className="settings-rows">
        <label className="setting-row">
          <span>字号</span>
          <input type="range" min={15} max={23} step={0.5} value={s.fontSize} onChange={(e) => set({ fontSize: +e.target.value })} />
          <span className="setting-val">{s.fontSize}px</span>
        </label>
        <label className="setting-row">
          <span>行距</span>
          <input type="range" min={1.6} max={2.3} step={0.05} value={s.lineHeight} onChange={(e) => set({ lineHeight: +e.target.value })} />
          <span className="setting-val">{s.lineHeight.toFixed(2)}</span>
        </label>
        <label className="setting-row">
          <span>版心宽度</span>
          <input type="range" min={560} max={960} step={20} value={s.width} onChange={(e) => set({ width: +e.target.value })} />
          <span className="setting-val">{s.width}px</span>
        </label>
        <div className="setting-row">
          <span>标签页</span>
          <div className="seg small">
            <button className={s.tabsPosition === 'top' ? 'is-on' : ''} onClick={() => set({ tabsPosition: 'top', leftPanel: 'outline' })}>
              顶部
            </button>
            <button
              className={s.tabsPosition === 'left' ? 'is-on' : ''}
              onClick={() => set({ tabsPosition: 'left', leftPanel: 'tabs', outlineOpen: true })}
            >
              左侧栏（与大纲切换）
            </button>
          </div>
          <span className="setting-val" />
        </div>
        <label className="setting-row check">
          <input type="checkbox" checked={s.livePreview} onChange={(e) => set({ livePreview: e.target.checked })} />
          <span>
            实时预览
            <small>隐藏 Markdown 标记，光标所在处再显示；关闭后为源码模式</small>
          </span>
        </label>
        <label className="setting-row check">
          <input type="checkbox" checked={s.showEdits} onChange={(e) => set({ showEdits: e.target.checked })} />
          <span>
            显示修改痕迹
            <small>用虚线标出在本编辑器中手动修改过的文字（当前 {edits} 处）</small>
          </span>
        </label>
      </div>
      {edits > 0 && (
        <div className="settings-note">
          <span className="muted small">
            修改痕迹用于在复制注释时提醒 AI“不要替换成原来的文字”。把文章交给 AI 改完、确认新版本后，可以清除痕迹，以新版本为基准。
          </span>
          <button
            className="btn"
            onClick={() => {
              useDoc.getState().clearEdits()
              useUI.getState().toast('已清除修改痕迹', { action: { label: '撤销', run: () => useDoc.getState().undo() } })
            }}
          >
            清除修改痕迹
          </button>
        </div>
      )}
      {updaterSupported && (
        <div className="settings-note">
          <span className="muted small">
            桌面版 Writee {updateState?.currentVersion ? `v${updateState.currentVersion}` : ''}
            {updateState?.status === 'available' && updateState.version
              ? ` · 发现新版本 v${updateState.version}`
              : updateState?.status === 'downloading'
                ? ` · 正在下载更新（${updateState.percent}%）`
                : updateState?.status === 'downloaded' && updateState.version
                  ? ` · v${updateState.version} 已下载就绪`
                  : updateState?.status === 'not-available'
                    ? ' · 当前已是最新版本'
                    : ' · 启动时自动检查 GitHub 更新'}
          </span>
          {updateState && (updateState.status === 'available' || updateState.status === 'downloading' || updateState.status === 'downloaded') ? (
            <button className="btn is-primary" onClick={() => useUI.setState({ dialog: 'update' })}>
              {updateState.status === 'downloaded' ? '立即安装' : '查看更新'}
            </button>
          ) : (
            <button className="btn" disabled={updateState?.status === 'checking'} onClick={() => void checkUpdates(false)}>
              {updateState?.status === 'checking' ? '检查中…' : '检查更新'}
            </button>
          )}
        </div>
      )}
    </Modal>
  )
}
