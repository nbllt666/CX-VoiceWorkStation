import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const BACKEND = 'http://127.0.0.1:8200'

const proxyTargets = ['/api', '/tools', '/skills', '/call', '/mcp'] as const

export default defineConfig(({ mode }) => {
  const fontBase = mode === 'production' ? '/ui/fonts/vexflow/' : '/fonts/vexflow/'
  const vexflowFontLocalize = {
    name: 'vexflow-font-localize',
    enforce: 'pre' as const,
    transform(code: string) {
      const cdn = 'https://cdn.jsdelivr.net/npm/@vexflow-fonts/'
      if (!code.includes(cdn)) return null
      return { code: code.split(cdn).join(fontBase), map: null }
    },
  }

  const proxy = Object.fromEntries(
    proxyTargets.map((prefix) => [
      prefix,
      {
        target: BACKEND,
        changeOrigin: true,
        ws: prefix === '/mcp',
      },
    ]),
  )

  return {
    // 生产环境由 FastAPI 托管在 /ui/ 下，静态资源必须带该前缀
    base: mode === 'production' ? '/ui/' : '/',
    plugins: [react(), vexflowFontLocalize],
    resolve: {
      alias: {
        '@': fileURLToPath(new URL('./src', import.meta.url)),
      },
    },
    server: {
      host: '127.0.0.1',
      port: 5173,
      strictPort: true,
      proxy,
    },
    preview: {
      port: 4173,
      strictPort: true,
      proxy,
    },
    build: {
      outDir: 'dist',
      sourcemap: false,
      chunkSizeWarningLimit: 1200,
    },
  }
})
