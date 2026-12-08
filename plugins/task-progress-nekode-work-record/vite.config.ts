import { resolve } from 'node:path'
import { defineConfig } from 'vite'

// Bundled task-progress plugin (docs/features/task-progress-adapters/spec.md):
// the source compiles to one CommonJS file, `dist/index.cjs`, that NeKode
// runs with its own executable in Node mode. Packaging copies only
// plugin.json and this file (electron-builder.yml).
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
