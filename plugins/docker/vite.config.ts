import { resolve } from 'node:path'
import { defineConfig } from 'vite'

// Bundled Docker plugin (docs/features/plugin-system/spec.md rule 28): the
// TypeScript source compiles to one CommonJS file, `dist/index.cjs`, that
// NeKode runs with its own executable in Node mode. Packaging copies only
// plugin.json and this file (electron-builder.yml).
const root = resolve(import.meta.dirname)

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
