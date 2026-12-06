import path from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// The dev server proxies everything server-side to igor (or the mock server via IGOR_API).
const api = process.env.IGOR_API ?? 'http://127.0.0.1:7420'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@shared': path.resolve(import.meta.dirname, 'src/shared'),
      '@web': path.resolve(import.meta.dirname, 'src/web'),
    },
  },
  build: {
    outDir: 'dist/web',
    emptyOutDir: true,
    target: 'es2022',
    chunkSizeWarningLimit: 1200,
  },
  server: {
    port: 5173,
    proxy: {
      // ws: the Computer page's terminal (/api/computer/terminal)
      '/api': { target: api, changeOrigin: false, ws: true },
      '/mcp': { target: api },
      '/avatars': { target: api },
      // The mock API's stand-in for the live view (the real one has its own port). The bare /computer is the SPA's page.
      '^/computer/.*': { target: api, ws: true },
    },
  },
})
