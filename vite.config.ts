import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { createRequire } from 'node:module'

const { localFiles } = createRequire(import.meta.url)('./scripts/local-files.cjs')

/**
 * 本地转发代理：/__proxy/<scheme>/<host>/<path> → <scheme>://<host>/<path>
 * 用于某些不允许浏览器跨域访问的 AI 服务（仅在 dev / preview 服务器中可用）。
 */
function aiProxy(): Plugin {
  const handler = async (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    const url = req.url ?? ''
    if (!url.startsWith('/__proxy/')) return next()
    if (url === '/__proxy/health') {
      res.end('ok')
      return
    }
    const m = /^\/__proxy\/(https?)\/(.+)$/.exec(url)
    if (!m) {
      res.statusCode = 400
      res.end('bad proxy url')
      return
    }
    const target = m[1] + '://' + m[2]
    try {
      const chunks: Buffer[] = []
      for await (const c of req) chunks.push(c as Buffer)
      const headers: Record<string, string> = {}
      for (const [k, v] of Object.entries(req.headers)) {
        if (!v || ['host', 'origin', 'referer', 'connection', 'content-length', 'accept-encoding'].includes(k)) continue
        if (k.startsWith('sec-')) continue
        headers[k] = Array.isArray(v) ? v.join(',') : v
      }
      const upstream = await fetch(target, {
        method: req.method,
        headers,
        body: ['GET', 'HEAD'].includes(req.method ?? 'GET') ? undefined : Buffer.concat(chunks),
      })
      res.statusCode = upstream.status
      upstream.headers.forEach((v, k) => {
        if (['content-encoding', 'content-length', 'transfer-encoding', 'connection'].includes(k)) return
        res.setHeader(k, v)
      })
      if (!upstream.body) return res.end()
      const reader = upstream.body.getReader()
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        res.write(value)
      }
      res.end()
    } catch (e) {
      res.statusCode = 502
      res.end('proxy error: ' + (e instanceof Error ? e.message : String(e)))
    }
  }
  return {
    name: 'writee-ai-proxy',
    configureServer(server) {
      server.middlewares.use(handler)
    },
    configurePreviewServer(server) {
      server.middlewares.use(handler)
    },
  }
}

/**
 * 仅保留 WOFF2 字体源：现代浏览器与 Electron（Chromium）均完整支持 WOFF2，
 * 剔除同一 @font-face 中冗余的 .woff / .ttf 回退声明，避免打包数百个重复字体文件。
 */
function woff2Only(): Plugin {
  const faceRe = /@font-face\s*\{[^}]*\}/g
  const fallbackRe = /,\s*url\([^)]*\.(?:woff|ttf)(?:[?#][^)]*)?\)\s*format\((['"]?)(?:woff|truetype)\1\)/gi
  return {
    name: 'writee-woff2-only',
    enforce: 'pre',
    transform(code, id) {
      const cleanId = id.split('?')[0]
      if (!cleanId.endsWith('.css') || !code.includes('@font-face') || !code.includes('woff2')) return null
      let changed = false
      const next = code.replace(faceRe, (block) => {
        if (!/format\((['"]?)woff2\1\)/i.test(block)) return block
        const stripped = block.replace(fallbackRe, '')
        if (stripped !== block) changed = true
        return stripped
      })
      return changed ? { code: next, map: null } : null
    },
  }
}

export default defineConfig({
  plugins: [woff2Only(), react(), aiProxy(), {
    name: 'writee-local-files',
    configureServer(server) { server.middlewares.use(localFiles()) },
  }],
  resolve: {
    dedupe: ['katex'],
  },
  server: { port: 5173 },
  preview: { port: 4173 },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 1500,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: 'vendor-react', test: /[\\/]node_modules[\\/](?:react|react-dom|scheduler)[\\/]/, priority: 30 },
            { name: 'vendor-codemirror', test: /[\\/]node_modules[\\/](?:@codemirror|@lezer|style-mod|w3c-keyname|crelt)[\\/]/, priority: 25 },
            { name: 'vendor-katex', test: /[\\/]node_modules[\\/]katex[\\/]/, priority: 25 },
            { name: 'vendor-markdown', test: /[\\/]node_modules[\\/](?:markdown-it|linkify-it|mdurl|uc\.micro|entities|punycode\.js)[\\/]/, priority: 20 },
          ],
        },
      },
    },
  },
})
