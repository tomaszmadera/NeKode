import { resolve } from 'node:path'
import { defineConfig } from 'vite'

const root = import.meta.dirname

export default defineConfig({
  root,
  logLevel: 'warn',
  build: {
    outDir: resolve(root, 'dist'),
    emptyOutDir: true,
    target: 'node20',
    minify: false,
    ssr: resolve(root, 'src/index.ts'),
    rollupOptions: { output: { format: 'cjs', entryFileNames: 'index.cjs' } },
  },
})
