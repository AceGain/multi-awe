import { readFile } from 'node:fs/promises'
import { fileURLToPath, URL } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import MarkdownIt from 'markdown-it'
import { defineConfig } from 'vite'

export default defineConfig({
  clearScreen: false,
  assetsInclude: ['**/licenses/*.txt'],
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: 'react', test: /[\\/]node_modules[\\/](?:react|react-dom|react-router|scheduler)[\\/]/ },
            { name: 'i18n', test: /[\\/](?:intl-messageformat|i18n[\\/](?:messages|generated-locales))[\\/]/ },
            // Keep components used only by lazy pages and forms out of the initial UI bundle.
            { name: 'astryx', test: /[\\/]node_modules[\\/]@astryxdesign[\\/]/, tags: ['$initial'], minShareCount: 2 },
          ],
        },
      },
    },
  },
  plugins: [
    react(), tailwindcss(),
    {
      name: 'maintenance-guide',
      enforce: 'pre',
      async load(id) {
        if (!id.endsWith('/docs/login-maintenance.md?guide')) return
        const path = id.split('?')[0]
        this.addWatchFile(path)
        // Only compile the checked-in guide. No Markdown parser or remote
        // document is needed in the installed application.
        const html = new MarkdownIt({ html: false }).render(await readFile(path, 'utf8'))
        return `export default ${JSON.stringify(html)}`
      },
    },
  ],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    port: 1420,
    strictPort: true,
    watch: {
      ignored: ['**/src-tauri/**'],
    },
  },
})
