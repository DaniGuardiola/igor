import path from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'

// The dev server proxies everything server-side to igor (or the mock server via IGOR_API).
const api = process.env.IGOR_API ?? 'http://127.0.0.1:7420'

/** Text follows the size the browser is set to. The phone has the same classes, and takes pixels. */
const textInRem: Plugin = {
  name: 'text-in-rem',
  enforce: 'pre',
  transform: {
    filter: { id: /\.css$/ },
    handler: (css) => css.replace(/(font-size: ?)([\d.]+)px/g, (_, name: string, px: string) => `${name}${Number(px) / 16}rem`),
  },
}

export default defineConfig({
  plugins: [react(), tailwindcss(), textInRem],
  resolve: {
    alias: [
      { find: '@shared', replacement: path.resolve(import.meta.dirname, 'src/shared') },
      { find: '@client', replacement: path.resolve(import.meta.dirname, 'src/client') },
      { find: '@screens', replacement: path.resolve(import.meta.dirname, 'src/screens') },
      { find: '@ui', replacement: path.resolve(import.meta.dirname, 'src/web/components/ui') },
      { find: '@web', replacement: path.resolve(import.meta.dirname, 'src/web') },
      // only languages that igor may include, instead of all of Shiki's
      { find: /^shiki$/, replacement: path.resolve(import.meta.dirname, 'src/web/lib/shiki.ts') },
      // GLSL, which C++ may have inside it
      { find: /^\.\/glsl\.mjs$/, replacement: path.resolve(import.meta.dirname, 'src/web/lib/no-grammar.ts') },
    ],
  },
  build: {
    outDir: 'dist/web',
    emptyOutDir: true,
    target: 'es2022',
    chunkSizeWarningLimit: 1200,
    rolldownOptions: {
      input: {
        index: path.resolve(import.meta.dirname, 'index.html'),
        // the Mac app's first page, which the app shows itself: no server runs yet
        welcome: path.resolve(import.meta.dirname, 'welcome.html'),
      },
    },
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
