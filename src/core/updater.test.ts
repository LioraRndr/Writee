import { describe, expect, it } from 'vitest'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { compareSemver, formatReleaseNotes, pickMacDmgAsset, isAllowedGithubDownloadUrl } = require('../../desktop/updater.cjs')

describe('desktop updater helpers', () => {
  it('正确比较语义化版本号与预发布版本', () => {
    expect(compareSemver('0.2.1', '0.2.0')).toBe(1)
    expect(compareSemver('v0.10.0', 'v0.2.9')).toBe(1)
    expect(compareSemver('0.2.0', '0.2.0')).toBe(0)
    expect(compareSemver('0.2.0', '0.2.1')).toBe(-1)
    expect(compareSemver('0.3.0', '0.3.0-beta.1')).toBe(1)
  })

  it('将 HTML 与数组形式的更新说明清洗为纯文本', () => {
    expect(formatReleaseNotes('<p>修复问题</p><ul><li>去掉原生顶栏</li><li>支持&amp;更新</li></ul>')).toBe(
      '修复问题\n• 去掉原生顶栏\n• 支持&更新',
    )
    expect(formatReleaseNotes([{ version: '0.2.1', note: '<p>优化体验</p>' }])).toBe('v0.2.1\n优化体验')
  })

  it('只允许 GitHub HTTPS 下载域名并为 macOS 匹配当前架构 DMG', () => {
    expect(isAllowedGithubDownloadUrl('https://github.com/LioraRndr/Writee/releases/download/v0.2.1/Writee-0.2.1-mac-arm64.dmg')).toBe(true)
    expect(isAllowedGithubDownloadUrl('https://objects.githubusercontent.com/file.dmg')).toBe(true)
    expect(isAllowedGithubDownloadUrl('http://github.com/a.dmg')).toBe(false)
    expect(isAllowedGithubDownloadUrl('https://evil.example/Writee.dmg')).toBe(false)

    const assets = [
      { name: 'Writee-0.2.1-win-x64.exe', browser_download_url: 'https://github.com/LioraRndr/Writee/releases/download/v0.2.1/Writee-0.2.1-win-x64.exe' },
      { name: 'Writee-0.2.1-mac-x64.dmg', browser_download_url: 'https://github.com/LioraRndr/Writee/releases/download/v0.2.1/Writee-0.2.1-mac-x64.dmg' },
      { name: 'Writee-0.2.1-mac-arm64.dmg', browser_download_url: 'https://github.com/LioraRndr/Writee/releases/download/v0.2.1/Writee-0.2.1-mac-arm64.dmg' },
    ]
    expect(pickMacDmgAsset(assets, 'arm64')?.name).toBe('Writee-0.2.1-mac-arm64.dmg')
    expect(pickMacDmgAsset(assets, 'x64')?.name).toBe('Writee-0.2.1-mac-x64.dmg')
  })
})
