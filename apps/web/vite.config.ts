import react from '@vitejs/plugin-react'
import tailwind from '@tailwindcss/vite'
import { defineConfig } from 'vite'
import { fileURLToPath } from 'node:url'

const server = {
  host: 'localhost',
  port: 4311,
  strictPort: true,
  proxy: { '/api': { target: 'http://127.0.0.1:4310', changeOrigin: true } },
}
export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  plugins: [react(), tailwind()],
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: 'editor-engine', test: /node_modules\/prosemirror-/ },
            { name: 'navigation', test: /node_modules\/@tanstack\// },
          ],
        },
      },
    },
  },
  server,
  preview: server,
})
